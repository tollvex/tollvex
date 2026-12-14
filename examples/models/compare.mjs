// Ask several AI models the same question with one key. Node 18+, no dependencies.
//
//   TOLLVEX_API_KEY=tvx_... node compare.mjs "Pick a random number from 1 to 100. Reply with only the number."
//
// The endpoint follows the OpenAI format, so the official `openai` package works too:
// set baseURL to https://tollvex.com/api/v1 and apiKey to your Tollvex key.

const KEY = process.env.TOLLVEX_API_KEY;
const BASE = (process.env.TOLLVEX_BASE_URL ?? "https://tollvex.com").replace(/\/+$/, "");
const MODELS = ["gpt-oss-120b", "qwen3.8-27b", "llama-3.3-70b", "gemma-4-26b"]; // all of them: GET /api/v1/models
const question = process.argv.slice(2).join(" ") || "Pick a random number from 1 to 100. Reply with only the number.";

if (!KEY) {
  console.error("Set TOLLVEX_API_KEY (free at https://tollvex.com/signup)");
  process.exit(1);
}

async function ask(model) {
  const res = await fetch(`${BASE}/api/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: question }], max_tokens: 1000 }),
  });
  const json = await res.json();
  return res.ok ? json.choices[0].message.content.trim() : `failed: ${json.error?.message}`;
}

const answers = await Promise.all(MODELS.map(ask));
MODELS.forEach((m, i) => console.log(`${m.padEnd(16)} ${answers[i]}`));
