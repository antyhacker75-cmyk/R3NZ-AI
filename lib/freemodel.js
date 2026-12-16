const API_URL = "https://freemodel.in/v1/chat/completions";

export async function streamFreeModel({ model, systemPrompt, messages, onDelta, timeoutMs = 38000 }) {
  const apiKey = process.env.FREEMODEL_API_KEY;
  if (!apiKey) throw new Error("FREEMODEL_API_KEY is not configured");
  if (!model) throw new Error("No model configured");

  const payload = {
    model,
    stream: true,
    messages: [
      { role: "system", content: systemPrompt || "You are R3NZ-AI, a helpful assistant." },
      ...messages.map(item => ({ role: item.role, content: item.content }))
    ],
    temperature: 0.7
  };

  const response = await fetch(API_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data?.error?.message || data?.message || `FreeModel returned HTTP ${response.status}`);
  }
  if (!response.body) throw new Error("FreeModel returned no response stream");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let answer = "";

  const handleLine = async line => {
    if (!line.startsWith("data:")) return false;
    const raw = line.slice(5).trim();
    if (!raw) return false;
    if (raw === "[DONE]") return true;

    let chunk;
    try {
      chunk = JSON.parse(raw);
    } catch {
      return false;
    }
    if (chunk?.error) {
      throw new Error(chunk.error.message || "FreeModel stream failed");
    }

    const piece = chunk?.choices?.[0]?.delta?.content;
    if (typeof piece === "string" && piece) {
      answer += piece;
      if (onDelta) await onDelta(answer);
    }
    return false;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (await handleLine(line)) {
          await reader.cancel().catch(() => {});
          return answer.trim().slice(0, 16000);
        }
      }
      if (done) break;
    }
    if (buffer.trim()) await handleLine(buffer.trim());
  } finally {
    reader.releaseLock();
  }

  if (!answer.trim()) throw new Error("FreeModel returned an empty response");
  return answer.trim().slice(0, 16000);
}
