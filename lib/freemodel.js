const API_URL = "https://freemodel.in/v1/chat/completions";

function providerError(message, details = {}) {
  const error = new Error(String(message || "FreeModel request failed"));
  error.name = "FreeModelError";
  error.providerStatus = details.status ?? null;
  error.providerCode = details.code ?? null;
  error.providerType = details.type ?? null;
  return error;
}

function errorDetails(data, status) {
  const source = data?.error || data;
  return {
    status,
    code: source?.code || source?.type || data?.code || null,
    type: source?.type || data?.type || null,
    message: source?.message || data?.message || `FreeModel returned HTTP ${status}`
  };
}

export async function streamFreeModel({ model, systemPrompt, messages, onDelta, timeoutMs = 38000 }) {
  const apiKey = process.env.FREEMODEL_API_KEY;
  if (!apiKey) throw providerError("FREEMODEL_API_KEY is not configured");
  if (!model) throw providerError("No model configured");

  const payload = {
    model,
    stream: true,
    messages: [
      { role: "system", content: systemPrompt || "You are R3NZ-AI, a helpful assistant." },
      ...messages.map(item => ({ role: item.role, content: item.content }))
    ],
    temperature: 0.7
  };

  let response;
  try {
    response = await fetch(API_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json"
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (cause) {
    throw providerError(cause?.name === "TimeoutError" || cause?.name === "AbortError"
      ? "FreeModel request timed out"
      : cause?.message || "Could not connect to FreeModel");
  }

  if (!response.ok) {
    const raw = await response.text().catch(() => "");
    let data = {};
    try { data = JSON.parse(raw); } catch {}
    const details = errorDetails(data, response.status);
    throw providerError(details.message, details);
  }
  if (!response.body) throw providerError("FreeModel returned no response stream", { status: response.status });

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
      const details = errorDetails(chunk, response.status);
      throw providerError(details.message, details);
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
      const lines = buffer.split(/\\r?\\n/);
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
  } catch (error) {
    if (error?.name === "FreeModelError") throw error;
    throw providerError(error?.message || "FreeModel stream interrupted", { status: response.status });
  } finally {
    reader.releaseLock();
  }

  if (!answer.trim()) throw providerError("FreeModel returned an empty response", { status: response.status });
  return answer.trim().slice(0, 16000);
}
