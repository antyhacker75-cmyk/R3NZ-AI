# R3NZ-AI

A Telegram AI bot deployed as Vercel serverless functions. Uses FreeModel for chat completions and Neon PostgreSQL for persistent users, settings, and conversation history. No Firebase.

## Features

- Telegram webhook on Vercel (no always-on server required)
- Admin dashboard bot switching: validate a new Telegram token, encrypt it in Neon, and register its webhook without changing Vercel token variables
- FreeModel OpenAI-compatible chat completions
- Neon PostgreSQL persistence for users and conversation history
- New users are pending until approved in the admin dashboard
- Admin can approve/block users, clear or remove users, browse each account's conversation history, change the model/system prompt, and enable/disable the bot
- Configurable access gates: toggle manual approval and required Telegram channel membership independently; channel membership is checked automatically with Telegram
- Persistent Telegram reply-keyboard menu for chat, model selection, history, profile, clear, and help
- Each Telegram account can independently select one of FreeModel's six currently documented free chat models; the preference is saved per account and applies to chat and generated-file requests
- Per-user conversation context, `/clear`, `/model`, and `/help`
- Telegram photo/image-document analysis on FreeModel models with Vision capability (5 MB image limit)
- Document reading for TXT, Markdown, JSON, CSV, XML, source code, PDF, DOCX, and ZIP archives (10 MB upload limit; ZIP extraction is bounded)
- File exports of the latest AI response as TXT, Markdown, JSON, CSV, PDF, or ZIP using `/export <format> [filename]`
- Live response streaming by editing a temporary Telegram message as tokens arrive
- Secrets are environment variables, not committed to the repository

## Deploy

1. Import this repository into Vercel and deploy with the default settings (Node.js runtime).
2. Create a Neon PostgreSQL database. Copy its connection string and add it to Vercel as `DATABASE_URL`.
3. In the Neon SQL Editor, run the complete contents of `database/schema.sql`. If the database was already initialized before the access-control update, run the updated schema again; its `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` statements safely add the new settings.
4. Add the environment variables listed in `.env.example` to Vercel:
   - `DATABASE_URL`: Neon connection string
   - `TELEGRAM_BOT_TOKEN`: optional bootstrap/fallback token from BotFather; after saving a bot in the dashboard, the encrypted database token takes precedence
   - `TELEGRAM_TOKEN_ENCRYPTION_KEY`: a persistent 32-byte AES key encoded as 64 hexadecimal characters (generate once with `openssl rand -hex 32`; never rotate it unless you re-encrypt the stored token)
   - `TELEGRAM_WEBHOOK_SECRET`: a random secret of 1–256 characters using Telegram's allowed characters (A–Z, a–z, 0–9, underscore, hyphen)
   - `FREEMODEL_API_KEY`: your FreeModel API key
   - `ADMIN_PASSWORD`: a long, unique dashboard password
5. Redeploy after setting the environment variables.
6. Open the admin dashboard, sign in, and use **Bot connection** to paste a token from BotFather. Click **Save & Connect**; the dashboard validates the bot, stores the token encrypted, and registers its webhook. You do not need to redeploy when switching bots after the encryption key is configured. The legacy manual webhook command below is optional:
   ```bash
   curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{"url":"https://YOUR-VERCEL-DOMAIN.vercel.app/api/webhook","secret_token":"YOUR_TELEGRAM_WEBHOOK_SECRET"}'
   ```
7. Open `https://YOUR-VERCEL-DOMAIN.vercel.app/admin.html`, enter `ADMIN_PASSWORD`, and configure access under **Settings & access**. For channel gating, enter the channel's `@username` or numeric ID plus its HTTPS join URL. Add the bot as a channel administrator so Telegram can verify membership. Turn off **Require administrator approval** to allow users without manual approval.

## Model selection

The initial model ID is `deepseek/deepseek-chat`. Confirm the exact model identifier available to your FreeModel account and change it in the dashboard if needed. The integration expects an OpenAI-compatible `/v1/chat/completions` response. For image analysis, choose a model marked with the `vision` capability in FreeModel; models without Vision return an unsupported-content error. For example, FreeModel's Vision guide demonstrates `deepseek-v4.1-flash-1017` with image input.

## Important

- Never commit real API keys, bot tokens, database URLs, or admin passwords.
- Use a private repository if you prefer not to expose source code.
- Vercel and Neon free tiers have usage limits; check their current plans and quotas.
- The webhook records processed Telegram update IDs to avoid duplicate replies. Periodically remove old rows from `processed_updates` using the optional cleanup query in the schema.
- The admin API uses HTTP Basic authentication over HTTPS. The dashboard keeps the password only in the current page session.
