const API_URL = "https://freemodel.in/v1/chat/completions";

export async function askFreeModel({ model, systemPrompt, messages }) {
  const apiKey = process.env.FREEMODEL_API_KEY;
  if (!apiKey) throw new Error("FREEMODEL_API_KEY is not configured");
  if (!model) throw new Error("No model configured");

  const payload = {
    model,
    messages: [
      { role: "system", content: systemPrompt || "You are R3NZ-AI, a helpful assistant." },
      ...messages.map(item => ({ role: item.role, content: item.content }))
    ],
    temperature: 0.7
  };

  const response = await fetch(API_URL, {
    method: "POST",
    headers: {
      "authorization": `Bearer ${apiKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25000)
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || data?.message || `FreeModel returned HTTP ${response.status}`);
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("FreeModel returned an empty response");
  return content.trim().slice(0, 16000);
}
