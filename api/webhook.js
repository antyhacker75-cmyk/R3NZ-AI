import { neon } from "@neondatabase/serverless";
import { streamFreeModel } from "../lib/freemodel.js";
import {
  sendTelegramMessage,
  editTelegramMessage,
  getTelegramFile
} from "../lib/telegram.js";

const sql = () => neon(process.env.DATABASE_URL);

function response(statusCode, body = "ok") {
  return { statusCode, headers: { "content-type": "text/plain; charset=utf-8" }, body };
}

function imageFileId(message) {
  if (Array.isArray(message.photo) && message.photo.length) {
    return message.photo[message.photo.length - 1].file_id;
  }
  if (message.document?.file_id && message.document.mime_type?.startsWith("image/")) {
    return message.document.file_id;
  }
  return null;
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).send("Method not allowed");
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret || req.headers["x-telegram-bot-api-secret-token"] !== secret) {
    return res.status(401).send("Unauthorized");
  }

  try {
    const update = req.body;
    if (!update || !Number.isInteger(update.update_id)) return res.status(200).send("ignored");
    const db = sql();

    const claimed = await db`INSERT INTO processed_updates (update_id) VALUES (${update.update_id}) ON CONFLICT DO NOTHING RETURNING update_id`;
    if (!claimed.length) return res.status(200).send("duplicate");

    const message = update.message;
    if (!message?.from || !message.chat) return res.status(200).send("ignored");

    const telegramId = String(message.from.id);
    const chatId = String(message.chat.id);
    const username = message.from.username || null;
    const firstName = message.from.first_name || "Telegram user";
    const imageId = imageFileId(message);
    const text = String(message.text || message.caption || (imageId ? "Please analyze this image and describe what you see." : "")).trim().slice(0, 12000);
    if (!text) return res.status(200).send("ignored");

    await db`
      INSERT INTO users (telegram_id, username, first_name, status)
      VALUES (${telegramId}, ${username}, ${firstName}, 'pending')
      ON CONFLICT (telegram_id) DO UPDATE SET
        username = EXCLUDED.username,
        first_name = EXCLUDED.first_name,
        updated_at = NOW()
    `;

    if (text.startsWith("/start") || text.startsWith("/help")) {
      await sendTelegramMessage(chatId,
        "Welcome to R3NZ-AI.\n\nSend a text message or image to chat with the AI once an administrator approves your account.\nCommands: /start, /help, /clear, /model");
      return res.status(200).send("ok");
    }

    const [user] = await db`SELECT status FROM users WHERE telegram_id = ${telegramId} LIMIT 1`;
    if (!user || user.status !== "approved") {
      await sendTelegramMessage(chatId, "Your account is awaiting administrator approval. Please try again later.");
      return res.status(200).send("pending");
    }

    if (text === "/clear") {
      await db`DELETE FROM messages WHERE telegram_id = ${telegramId}`;
      await sendTelegramMessage(chatId, "Your conversation history has been cleared.");
      return res.status(200).send("cleared");
    }

    const [settings] = await db`SELECT bot_enabled, default_model, system_prompt FROM app_settings WHERE id = 1`;
    if (!settings?.bot_enabled) {
      await sendTelegramMessage(chatId, "The bot is temporarily disabled. Please try again later.");
      return res.status(200).send("disabled");
    }

    if (text === "/model") {
      await sendTelegramMessage(chatId, `Current model: ${settings.default_model}`);
      return res.status(200).send("model");
    }

    if (text.startsWith("/")) {
      await sendTelegramMessage(chatId, "Unknown command. Use /help to see available commands.");
      return res.status(200).send("command");
    }

    await db`INSERT INTO messages (telegram_id, role, content) VALUES (${telegramId}, 'user', ${text})`;
    const history = await db`
      SELECT role, content FROM (
        SELECT id, role, content FROM messages
        WHERE telegram_id = ${telegramId}
        ORDER BY id DESC LIMIT 16
      ) recent ORDER BY id ASC
    `;

    let imageDataUrl = null;
    let liveMessage = null;
    let answer = "";
    try {
      if (imageId) imageDataUrl = await getTelegramFile(imageId);

      if (imageDataUrl && history.length) {
        const last = history[history.length - 1];
        last.content = [
          { type: "text", text },
          { type: "image_url", image_url: { url: imageDataUrl } }
        ];
      }

      liveMessage = await sendTelegramMessage(chatId, imageId ? "🖼️ Image received. Analyzing…" : "Thinking…");
      let lastEditAt = 0;

      answer = await streamFreeModel({
        model: settings.default_model,
        systemPrompt: settings.system_prompt,
        messages: history,
        onDelta: async partial => {
          const now = Date.now();
          if (!lastEditAt || now - lastEditAt >= 3000) {
            const preview = partial.slice(0, 3898) + "▌";
            await editTelegramMessage(chatId, liveMessage.message_id, preview);
            lastEditAt = now;
          }
        }
      });
    } catch (error) {
      console.error("FreeModel request failed:", error?.message || error);
      const messageText = /does not support image input|unsupported_content/i.test(error?.message || "")
        ? "The selected model cannot analyze images. Choose a model with Vision capability in FreeModel, then try again."
        : imageId && /5 MB|supported image formats|image file path/i.test(error?.message || "")
          ? error.message
          : "The AI service is temporarily unavailable. Please try again shortly.";
      if (liveMessage?.message_id) {
        await editTelegramMessage(chatId, liveMessage.message_id, messageText).catch(() => {});
      } else {
        await sendTelegramMessage(chatId, messageText);
      }
      return res.status(200).send("ai_error");
    }

    await db`INSERT INTO messages (telegram_id, role, content) VALUES (${telegramId}, 'assistant', ${answer})`;

    if (answer.length <= 3900) {
      await editTelegramMessage(chatId, liveMessage.message_id, answer || " ");
    } else {
      await editTelegramMessage(chatId, liveMessage.message_id, answer.slice(0, 3900));
      await sendTelegramMessage(chatId, answer.slice(3900));
    }

    return res.status(200).send("ok");
  } catch (error) {
    console.error("Telegram webhook error:", error?.message || error);
    return res.status(200).send("handled");
  }
}
