import { neon } from "@neondatabase/serverless";
import { timingSafeEqual } from "node:crypto";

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
      return send(res, 200, { settings, users, counts });
    }

    const body = req.body || {};
    if (body.action === "register_webhook") {
      const token = process.env.TELEGRAM_BOT_TOKEN;
      if (!token) return send(res, 503, { error: "TELEGRAM_BOT_TOKEN is not configured in Vercel." });

      const webhookUrl = process.env.TELEGRAM_WEBHOOK_URL || "https://r3nzai.vercel.app/api/webhook";
      const payload = { url: webhookUrl, allowed_updates: ["message"] };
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
