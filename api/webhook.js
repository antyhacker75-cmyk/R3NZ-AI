import { neon } from "@neondatabase/serverless";
import { askFreeModel } from "../lib/freemodel.js";
import { sendTelegramMessage } from "../lib/telegram.js";

const sql = () => neon(process.env.DATABASE_URL);

function response(statusCode, body = "ok") {
  return { statusCode, headers: { "content-type": "text/plain; charset=utf-8" }, body };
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
    if (!message?.from || !message.chat || typeof message.text !== "string") {
      return res.status(200).send("ignored");
    }

    const telegramId = String(message.from.id);
    const chatId = String(message.chat.id);
    const username = message.from.username || null;
    const firstName = message.from.first_name || "Telegram user";
    const text = message.text.trim().slice(0, 12000);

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
        "Welcome to R3NZ-AI.\n\nSend a message to chat with the AI once an administrator approves your account.\nCommands: /start, /help, /clear, /model");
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

    let answer;
    try {
      answer = await askFreeModel({
        model: settings.default_model,
        systemPrompt: settings.system_prompt,
        messages: history
      });
    } catch (error) {
      console.error("FreeModel request failed:", error?.message || error);
      await sendTelegramMessage(chatId, "The AI service is temporarily unavailable. Your message is saved; please try again shortly.");
      return res.status(200).send("ai_error");
    }

    await db`INSERT INTO messages (telegram_id, role, content) VALUES (${telegramId}, 'assistant', ${answer})`;
    await sendTelegramMessage(chatId, answer);
    return res.status(200).send("ok");
  } catch (error) {
    console.error("Telegram webhook error:", error?.message || error);
    return res.status(200).send("handled");
  }
}
