import { neon } from "@neondatabase/serverless";
import { timingSafeEqual } from "node:crypto";
import { streamFreeModel } from "../lib/freemodel.js";

const sql = () => neon(process.env.DATABASE_URL);

function authorized(req) {
  const expected = process.env.R3NZAI_API_KEY;
  const header = req.headers.authorization || "";
  if (!expected || !header.startsWith("Bearer ")) return false;

  const supplied = Buffer.from(header.slice(7));
  const known = Buffer.from(expected);
  return supplied.length === known.length && timingSafeEqual(supplied, known);
}

function send(res, status, body) {
  return res.status(status).json(body);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return send(res, 405, { error: "Method not allowed" });
  }

  if (!authorized(req)) {
    return send(res, 401, { error: "Unauthorized" });
  }

  if (!process.env.DATABASE_URL || !process.env.FREEMODEL_API_KEY) {
    return send(res, 503, { error: "R3NZ-AI is not fully configured" });
  }

  try {
    const body = req.body || {};
    const input = Array.isArray(body.messages) ? body.messages : null;

    let messages;
    if (input?.length) {
      if (input.length > 16) {
        return send(res, 400, { error: "Too many conversation messages" });
      }

      messages = [];
      for (const item of input) {
        if (!item || !["user", "assistant"].includes(item.role) ||
            typeof item.content !== "string" || !item.content.trim() ||
            item.content.length > 12000) {
          return send(res, 400, { error: "Invalid conversation message" });
        }
        messages.push({ role: item.role, content: item.content.trim() });
      }
    } else {
      const message = String(body.message || body.query || "").trim();
      if (!message) return send(res, 400, { error: "A message is required" });
      if (message.length > 12000) {
        return send(res, 413, { error: "Message is too long" });
      }
      messages = [{ role: "user", content: message }];
    }

    if (messages[messages.length - 1]?.role !== "user") {
      return send(res, 400, { error: "The last conversation message must be from the user" });
    }

    const db = sql();
    const [settings] = await db`SELECT bot_enabled, default_model, system_prompt FROM app_settings WHERE id = 1`;

    if (!settings) return send(res, 503, { error: "R3NZ-AI settings are not configured" });
    if (!settings.bot_enabled) return send(res, 503, { error: "R3NZ-AI is currently disabled" });
    if (!settings.default_model || !settings.system_prompt) {
      return send(res, 503, { error: "R3NZ-AI model or system prompt is not configured" });
    }

    const answer = await streamFreeModel({
      model: settings.default_model,
      systemPrompt: settings.system_prompt,
      messages
    });

    return send(res, 200, {
      ok: true,
      answer,
      model: settings.default_model
    });
  } catch (error) {
    console.error("Chat API error:", error?.message || error);
    return send(res, 502, { error: "The AI service is temporarily unavailable. Please try again." });
  }
}
