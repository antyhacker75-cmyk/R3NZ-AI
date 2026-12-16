import { neon } from "@neondatabase/serverless";
import { timingSafeEqual } from "node:crypto";
import { encryptBotToken, decryptBotToken } from "../lib/bot-token.js";

const sql = () => neon(process.env.DATABASE_URL);

function authorized(req) {
  const password = process.env.ADMIN_PASSWORD;
  const header = req.headers.authorization || "";
  if (!password || !header.startsWith("Basic ")) return false;
  let decoded;
  try { decoded = Buffer.from(header.slice(6), "base64").toString("utf8"); } catch { return false; }
  const supplied = decoded.slice(decoded.indexOf(":") + 1);
  const a = Buffer.from(supplied);
  const b = Buffer.from(password);
  return a.length === b.length && timingSafeEqual(a, b);
}

function send(res, status, data) {
  return res.status(status).json(data);
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") return send(res, 405, { error: "Method not allowed" });
  if (!authorized(req)) {
    res.setHeader("WWW-Authenticate", 'Basic realm="R3NZ-AI Admin"');
    return send(res, 401, { error: "Unauthorized" });
  }

  try {
    const db = sql();
    if (req.method === "GET") {
      const [settings] = await db`SELECT bot_enabled, default_model, system_prompt, require_approval, channel_gate_enabled, required_channel_id, required_channel_url FROM app_settings WHERE id = 1`;
      const [botConnection] = await db`SELECT bot_username, bot_name, updated_at FROM telegram_bot_config WHERE id = 1`;
      const users = await db`
        SELECT telegram_id, username, first_name, status, created_at, updated_at
        FROM users ORDER BY created_at DESC LIMIT 250
      `;
      const [counts] = await db`
        SELECT COUNT(*)::int AS users,
          COUNT(*) FILTER (WHERE status = 'pending')::int AS pending,
          COUNT(*) FILTER (WHERE status = 'approved')::int AS approved,
          (SELECT COUNT(*)::int FROM messages) AS messages
        FROM users
      `;
      return send(res, 200, { settings, users, counts, bot_connection: botConnection || null });
    }

    const body = req.body || {};
    await db`CREATE TABLE IF NOT EXISTS telegram_bot_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      token_ciphertext TEXT NOT NULL,
      token_iv TEXT NOT NULL,
      token_tag TEXT NOT NULL,
      bot_username TEXT,
      bot_name TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`;
    if (body.action === "save_bot_token") {
      const token = String(body.bot_token || "").trim();
      if (!/^\d{5,15}:[A-Za-z0-9_-]{20,}$/.test(token)) {
        return send(res, 400, { error: "That does not look like a valid Telegram bot token." });
      }
      const key = process.env.TELEGRAM_TOKEN_ENCRYPTION_KEY || "";
      if (!/^[a-fA-F0-9]{64}$/.test(key)) {
        return send(res, 503, { error: "One-time setup required: configure TELEGRAM_TOKEN_ENCRYPTION_KEY in Vercel (64 hexadecimal characters), then redeploy." });
      }
      const meResponse = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
        signal: AbortSignal.timeout(12000)
      });
      const meData = await meResponse.json().catch(() => ({}));
      if (!meResponse.ok || !meData.ok || !meData.result?.is_bot) {
        return send(res, 400, { error: meData.description || "Telegram could not validate this bot token." });
      }
      const encrypted = encryptBotToken(token);
      await db`
        INSERT INTO telegram_bot_config (id, token_ciphertext, token_iv, token_tag, bot_username, bot_name)
        VALUES (1, ${encrypted.token_ciphertext}, ${encrypted.token_iv}, ${encrypted.token_tag}, ${meData.result.username || null}, ${meData.result.first_name || null})
        ON CONFLICT (id) DO UPDATE SET
          token_ciphertext = EXCLUDED.token_ciphertext,
          token_iv = EXCLUDED.token_iv,
          token_tag = EXCLUDED.token_tag,
          bot_username = EXCLUDED.bot_username,
          bot_name = EXCLUDED.bot_name,
          updated_at = NOW()
      `;
      const webhookUrl = process.env.TELEGRAM_WEBHOOK_URL || "https://r3nzai.vercel.app/api/webhook";
      const webhookPayload = { url: webhookUrl, allowed_updates: ["message", "chat_member", "callback_query"] };
      if (process.env.TELEGRAM_WEBHOOK_SECRET) webhookPayload.secret_token = process.env.TELEGRAM_WEBHOOK_SECRET;
      const webhookResponse = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(webhookPayload),
        signal: AbortSignal.timeout(15000)
      });
      const webhookData = await webhookResponse.json().catch(() => ({}));
      if (!webhookResponse.ok || !webhookData.ok) {
        console.error("Telegram webhook registration failed:", webhookData.description || webhookResponse.status);
        return send(res, 502, { error: "Token was saved, but webhook registration failed: " + (webhookData.description || "Telegram error") });
      }
      return send(res, 200, {
        ok: true,
        bot_username: meData.result.username || null,
        bot_name: meData.result.first_name || null,
        webhook_url: webhookUrl,
        secret_enabled: Boolean(process.env.TELEGRAM_WEBHOOK_SECRET)
      });
    }
    if (body.action === "register_webhook") {
      const [stored] = await db`SELECT token_ciphertext, token_iv, token_tag FROM telegram_bot_config WHERE id = 1`;
      const token = stored ? decryptBotToken(stored) : process.env.TELEGRAM_BOT_TOKEN;
      if (!token) return send(res, 503, { error: "No Telegram bot token is configured. Enter one in Bot connection." });

      const webhookUrl = process.env.TELEGRAM_WEBHOOK_URL || "https://r3nzai.vercel.app/api/webhook";
      const payload = { url: webhookUrl, allowed_updates: ["message", "chat_member", "callback_query"] };
      if (process.env.TELEGRAM_WEBHOOK_SECRET) {
        payload.secret_token = process.env.TELEGRAM_WEBHOOK_SECRET;
      }

      const telegramResponse = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000)
      });
      const telegramData = await telegramResponse.json().catch(() => ({}));
      if (!telegramResponse.ok || !telegramData.ok) {
        console.error("Webhook registration failed:", telegramData.description || telegramResponse.status);
        return send(res, 502, { error: telegramData.description || "Telegram rejected webhook registration." });
      }
      return send(res, 200, { ok: true, webhook_url: webhookUrl, secret_enabled: Boolean(process.env.TELEGRAM_WEBHOOK_SECRET) });
    }
    if (body.action === "user_status") {
      const id = String(body.telegram_id || "");
      const status = body.status;
      if (!/^\d{1,22}$/.test(id) || !["approved", "pending", "blocked"].includes(status)) {
        return send(res, 400, { error: "Invalid user or status" });
      }
      await db`UPDATE users SET status = ${status}, updated_at = NOW() WHERE telegram_id = ${id}`;
      return send(res, 200, { ok: true });
    }

    if (body.action === "conversation") {
      const id = String(body.telegram_id || "");
      if (!/^\d{1,22}$/.test(id)) return send(res, 400, { error: "Invalid Telegram ID" });
      const messages = await db`
        SELECT id, role, content, created_at FROM messages
        WHERE telegram_id = ${id} ORDER BY id DESC LIMIT 200
      `;
      return send(res, 200, { messages: messages.reverse() });
    }

    if (body.action === "delete_history") {
      const id = String(body.telegram_id || "");
      if (!/^\d{1,22}$/.test(id)) return send(res, 400, { error: "Invalid Telegram ID" });
      await db`DELETE FROM messages WHERE telegram_id = ${id}`;
      return send(res, 200, { ok: true });
    }

    if (body.action === "settings") {
      const enabled = Boolean(body.bot_enabled);
      const requireApproval = Boolean(body.require_approval);
      const channelGateEnabled = Boolean(body.channel_gate_enabled);
      const channelId = String(body.required_channel_id || "").trim().slice(0, 128);
      const channelUrl = String(body.required_channel_url || "").trim().slice(0, 500);
      const model = String(body.default_model || "").trim().slice(0, 160);
      const prompt = String(body.system_prompt || "").trim().slice(0, 6000);
      if (!/^[a-zA-Z0-9._:/-]{2,160}$/.test(model) || !prompt || (channelGateEnabled && (!channelId || !/^https:\/\//i.test(channelUrl)))) {
        return send(res, 400, { error: "Enter a valid model and prompt. When channel access is enabled, provide a channel ID/username and an HTTPS join URL." });
      }
      await db`
        INSERT INTO app_settings (id, bot_enabled, default_model, system_prompt, require_approval, channel_gate_enabled, required_channel_id, required_channel_url)
        VALUES (1, ${enabled}, ${model}, ${prompt}, ${requireApproval}, ${channelGateEnabled}, ${channelId || null}, ${channelUrl || null})
        ON CONFLICT (id) DO UPDATE SET
          bot_enabled = EXCLUDED.bot_enabled,
          default_model = EXCLUDED.default_model,
          system_prompt = EXCLUDED.system_prompt,
          require_approval = EXCLUDED.require_approval,
          channel_gate_enabled = EXCLUDED.channel_gate_enabled,
          required_channel_id = EXCLUDED.required_channel_id,
          required_channel_url = EXCLUDED.required_channel_url,
          updated_at = NOW()
      `;
      return send(res, 200, { ok: true });
    }

    if (body.action === "delete_user") {
      const id = String(body.telegram_id || "");
      if (!/^\d{1,22}$/.test(id)) return send(res, 400, { error: "Invalid Telegram ID" });
      await db`DELETE FROM messages WHERE telegram_id = ${id}`;
      await db`DELETE FROM users WHERE telegram_id = ${id}`;
      return send(res, 200, { ok: true });
    }

    return send(res, 400, { error: "Unknown action" });
  } catch (error) {
    console.error("Admin API error:", error?.message || error);
    return send(res, 500, { error: "Internal server error" });
  }
}
