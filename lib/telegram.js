const TELEGRAM_API = "https://api.telegram.org";

async function telegramRequest(method, payload) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  const response = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) {
    throw new Error(data.description || `Telegram API HTTP ${response.status}`);
  }
  return data.result;
}

export async function sendTelegramMessage(chatId, text) {
  const chunks = [];
  const value = String(text || " ");
  for (let i = 0; i < value.length; i += 3900) chunks.push(value.slice(i, i + 3900));

  let firstMessage = null;
  for (const chunk of chunks) {
    const sent = await telegramRequest("sendMessage", {
      chat_id: chatId,
      text: chunk,
      disable_web_page_preview: true
    });
    if (!firstMessage) firstMessage = sent;
  }
  return firstMessage;
}

export async function editTelegramMessage(chatId, messageId, text) {
  return telegramRequest("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: String(text || " ")
  });
}

export async function getTelegramFile(fileId) {
  const file = await telegramRequest("getFile", { file_id: fileId });
  if (!file?.file_path) throw new Error("Telegram did not return an image file path");

  const token = process.env.TELEGRAM_BOT_TOKEN;
  const response = await fetch(`${TELEGRAM_API}/file/bot${token}/${file.file_path}`, {
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) throw new Error(`Telegram image download failed (HTTP ${response.status})`);

  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > 5 * 1024 * 1024) {
    throw new Error("Images must be 5 MB or smaller for image analysis.");
  }

  const extension = file.file_path.split(".").pop()?.toLowerCase();
  const mimeTypes = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    gif: "image/gif"
  };
  const mimeType = mimeTypes[extension];
  if (!mimeType) throw new Error("Supported image formats are JPG, PNG, WebP, and GIF.");

  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}
