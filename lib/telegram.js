const TELEGRAM_API = "https://api.telegram.org";

async function telegramRequest(method, payload, botToken) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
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

function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}


function balanceTelegramHtml(value) {
  const allowed = new Set(["b", "i", "u", "s", "code", "pre", "a"]);
  const tokens = String(value || "").match(/<[^>]*>|[\s\S]/gu) || [];
  const stack = [];
  let output = "";

  for (const token of tokens) {
    if (!(token.startsWith("<") && token.endsWith(">"))) {
      output += token;
      continue;
    }

    const closeMatch = token.match(/^<\/([a-zA-Z0-9]+)\s*>$/);
    if (closeMatch) {
      const name = closeMatch[1].toLowerCase();
      const index = stack.lastIndexOf(name);
      if (index < 0) continue;
      while (stack.length - 1 > index) output += "</" + stack.pop() + ">";
      output += "</" + stack.pop() + ">";
      continue;
    }

    const openMatch = token.match(/^<([a-zA-Z0-9]+)(\s[^>]*)?>$/);
    if (!openMatch) {
      output += escapeHtml(token);
      continue;
    }

    const name = openMatch[1].toLowerCase();
    if (!allowed.has(name)) {
      output += escapeHtml(token);
      continue;
    }

    if (name === "a") {
      const href = token.match(/\bhref="([^"]*)"/i)?.[1];
      if (!href || !/^https?:\/\//i.test(href)) {
        output += escapeHtml(token);
        continue;
      }
      output += '<a href="' + href + '">';
    } else if (name === "code") {
      const language = token.match(/\bclass="language-([a-zA-Z0-9_+.-]+)"/i)?.[1];
      output += language ? '<code class="language-' + language + '">' : "<code>";
    } else {
      output += "<" + name + ">";
    }
    stack.push(name);
  }

  while (stack.length) output += "</" + stack.pop() + ">";
  return output;
}

export function markdownToTelegramHtml(markdown) {
  const protectedParts = [];
  const hold = html => {
    const key = `@@R3NZPART${protectedParts.length}@@`;
    protectedParts.push(html);
    return key;
  };

  let text = String(markdown || "").replace(/```([a-zA-Z0-9_+.-]*)[^\S\r\n]*\r?\n?([\s\S]*?)```/g, (_m, language, code) => {
    const lang = String(language || "").replace(/[^a-zA-Z0-9_+.-]/g, "");
    const classAttr = lang ? ` class="language-${lang}"` : "";
    return hold(`<pre><code${classAttr}>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`);
  });

  text = text.replace(/`([^`\n]+)`/g, (_m, code) => hold(`<code>${escapeHtml(code)}</code>`));
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, label, url) => {
    const safeUrl = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "%3C").replace(/>/g, "%3E");
    return hold(`<a href="${safeUrl}">${escapeHtml(label)}</a>`);
  });

  text = escapeHtml(text);
  text = text.replace(/^#{1,6}\s+(.+)$/gm, "<b>$1</b>");
  text = text.replace(/\*\*(.+?)\*\*/gs, "<b>$1</b>");
  text = text.replace(/__(.+?)__/gs, "<b>$1</b>");
  text = text.replace(/~~(.+?)~~/gs, "<s>$1</s>");
  text = text.replace(/(?<!\w)\*([^*\n]+)\*(?!\w)/g, "<i>$1</i>");
  text = text.replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, "<i>$1</i>");
  text = text.replace(/^\s*[-*]\s+/gm, "• ");
  text = text.replace(/@@R3NZPART(\d+)@@/g, (_m, index) => protectedParts[Number(index)] || "");
  return balanceTelegramHtml(text || " ");
}

export function splitTelegramHtml(html, limit = 3800) {
  const tokens = String(html || " ").match(/<[^>]+>|&(?:amp|lt|gt|quot|#39);|[\s\S]/gu) || [];
  const chunks = [];
  let chunk = "";
  let stack = [];

  const openingTags = items => items.map(tag => tag.raw).join("");
  const closingTags = items => items.slice().reverse().map(tag => `</${tag.name}>`).join("");

  for (const token of tokens) {
    const isTag = token.startsWith("<") && token.endsWith(">");
    const isClosing = isTag && /^<\//.test(token);
    const isSelfClosing = isTag && /\/>$/.test(token);
    const tagMatch = isTag && token.match(/^<([a-zA-Z0-9]+)(?:\s[^>]*)?>$/);
    const tagName = tagMatch?.[1]?.toLowerCase();
    let nextStack = stack;

    if (isClosing) {
      nextStack = stack.slice();
      const index = nextStack.map(tag => tag.name).lastIndexOf(tagName);
      if (index >= 0) nextStack.splice(index, 1);
    } else if (tagMatch && !isSelfClosing) {
      nextStack = [...stack, { name: tagName, raw: token }];
    }

    if (chunk && (chunk + token + closingTags(nextStack)).length > limit) {
      chunks.push(chunk + closingTags(stack));
      chunk = openingTags(stack);
    }

    chunk += token;
    stack = nextStack;
  }

  if (chunk.trim()) chunks.push(chunk + closingTags(stack));
  return (chunks.length ? chunks : [" "]).map(balanceTelegramHtml);
}

export const MAIN_REPLY_KEYBOARD = {
  keyboard: [
    [{ text: "💬 Chat" }, { text: "🤖 Models" }],
    [{ text: "📚 History" }, { text: "👤 Profile" }],
    [{ text: "🧹 Clear" }, { text: "❔ Help" }]
  ],
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: "Message R3NZ-AI…"
};

export const MODEL_REPLY_KEYBOARD = {
  keyboard: [
    [{ text: "GPT-6.2 Astra" }, { text: "GPT-6 Luna" }],
    [{ text: "Grok 4.7" }, { text: "Claude Haiku 5.5" }],
    [{ text: "GLM-5.3 Flash" }, { text: "DeepSeek V4.1 Flash 1017" }],
    [{ text: "⬅️ Main menu" }]
  ],
  resize_keyboard: true,
  is_persistent: true,
  input_field_placeholder: "Choose a model…"
};

export async function sendTelegramMessage(chatId, text, options = {}, botToken) {
  const value = String(text || " ");
  const chunks = options.parseMode === "HTML"
    ? splitTelegramHtml(value)
    : Array.from({ length: Math.ceil(value.length / 3900) || 1 }, (_, i) => value.slice(i * 3900, (i + 1) * 3900));

  let firstMessage = null;
  for (const chunk of chunks) {
    const payload = {
      chat_id: chatId,
      text: chunk,
      disable_web_page_preview: true
    };
    if (options.parseMode) payload.parse_mode = options.parseMode;
    if (options.replyMarkup) payload.reply_markup = options.replyMarkup;
    else if (options.keyboard !== false) payload.reply_markup = MAIN_REPLY_KEYBOARD;
    const sent = await telegramRequest("sendMessage", payload, botToken);
    if (!firstMessage) firstMessage = sent;
  }
  return firstMessage;
}

export async function editTelegramMessage(chatId, messageId, text, options = {}, botToken) {
  const payload = {
    chat_id: chatId,
    message_id: messageId,
    text: String(text || " ")
  };
  if (options.parseMode) payload.parse_mode = options.parseMode;
  return telegramRequest("editMessageText", payload, botToken);
}

export async function getTelegramFile(fileId, botToken) {
  const file = await telegramRequest("getFile", { file_id: fileId }, botToken);
  if (!file?.file_path) throw new Error("Telegram did not return an image file path");

  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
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


export async function downloadTelegramFile(fileId, maxBytes = 10 * 1024 * 1024, botToken) {
  const file = await telegramRequest("getFile", { file_id: fileId }, botToken);
  if (!file?.file_path) throw new Error("Telegram did not return a file path.");
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  const response = await fetch(`${TELEGRAM_API}/file/bot${token}/${file.file_path}`, {
    signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) throw new Error(`Telegram file download failed (HTTP ${response.status}).`);
  const declaredSize = Number(response.headers.get("content-length") || 0);
  if (declaredSize > maxBytes) throw new Error("Files must be 10 MB or smaller.");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Telegram returned an empty file stream.");
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error("Files must be 10 MB or smaller.");
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

export async function sendTelegramDocument(chatId, filename, buffer, mimeType, caption = "", botToken) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("document", new Blob([buffer], { type: mimeType || "application/octet-stream" }), filename);
  if (caption) form.append("caption", String(caption).slice(0, 900));
  const response = await fetch(`${TELEGRAM_API}/bot${token}/sendDocument`, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(30000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) throw new Error(data.description || "Telegram could not send the file.");
  return data.result;
}
