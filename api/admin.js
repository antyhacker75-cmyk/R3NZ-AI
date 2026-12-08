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
      const [settings] = await db`SELECT bot_enabled, default_model, system_prompt FROM app_settings WHERE id = 1`;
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
    if (body.action === "user_status") {
      const id = String(body.telegram_id || "");
      const status = body.status;
      if (!/^\d{1,22}$/.test(id) || !["approved", "pending", "blocked"].includes(status)) {
        return send(res, 400, { error: "Invalid user or status" });
      }
      await db`UPDATE users SET status = ${status}, updated_at = NOW() WHERE telegram_id = ${id}`;
      return send(res, 200, { ok: true });
    }

    if (body.action === "delete_history") {
      const id = String(body.telegram_id || "");
      if (!/^\d{1,22}$/.test(id)) return send(res, 400, { error: "Invalid Telegram ID" });
      await db`DELETE FROM messages WHERE telegram_id = ${id}`;
      return send(res, 200, { ok: true });
    }

    if (body.action === "settings") {
      const enabled = Boolean(body.bot_enabled);
      const model = String(body.default_model || "").trim().slice(0, 160);
      const prompt = String(body.system_prompt || "").trim().slice(0, 6000);
      if (!/^[a-zA-Z0-9._:/-]{2,160}$/.test(model) || !prompt) {
        return send(res, 400, { error: "Enter a valid model identifier and non-empty system prompt" });
      }
      await db`
        INSERT INTO app_settings (id, bot_enabled, default_model, system_prompt)
        VALUES (1, ${enabled}, ${model}, ${prompt})
        ON CONFLICT (id) DO UPDATE SET
          bot_enabled = EXCLUDED.bot_enabled,
          default_model = EXCLUDED.default_model,
          system_prompt = EXCLUDED.system_prompt,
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
