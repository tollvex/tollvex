// Function-calling + streaming test for every model. Makes real model calls (counts against the AI limits).
// Usage: BASE=https://tollvex.com DATABASE_URL=... DATABASE_AUTH_TOKEN=... node scripts/tools-smoke.mjs [model ...]
import { createClient } from "@libsql/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";

const BASE = process.env.BASE ?? "http://localhost:3100";
const db = createClient({ url: process.env.DATABASE_URL ?? "file:./data/tollvex.db", authToken: process.env.DATABASE_AUTH_TOKEN });
const sha = (s) => createHash("sha256").update(s).digest("hex");
let fails = 0;
const check = (n, c, x = "") => (console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`), c || fails++);

const uid = randomUUID();
await db.execute({ sql: "INSERT INTO users (id,email,password_hash,balance_micros,created_at) VALUES (?,?,?,?,?)", args: [uid, `tools-${uid}@test.local`, "x", 0, Date.now()] });
const key = `tvx_${randomBytes(24).toString("base64url")}`;
await db.execute({ sql: "INSERT INTO api_keys (id,user_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,?)", args: [randomUUID(), uid, "t", key.slice(0, 12), sha(key), Date.now()] });
const H = { authorization: `Bearer ${key}`, "content-type": "application/json" };
const chat = (body) => fetch(BASE + "/api/v1/chat/completions", { method: "POST", headers: H, body: JSON.stringify(body) });

const tools = [
  {
    type: "function",
    function: {
      name: "get_weather",
      description: "Get the current temperature for a city.",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    },
  },
];

const all = (await (await fetch(BASE + "/api/v1/models")).json()).data.map((m) => m.id);
const models = process.argv.slice(2).length ? process.argv.slice(2) : all;

for (const model of models) {
  console.log(`\n== ${model}`);
  const msgs = [{ role: "user", content: "What's the weather in Oslo right now? Use the tool." }];
  let r = await chat({ model, messages: msgs, tools, max_tokens: 400 });
  let j = await r.json();
  const call = j.choices?.[0]?.message?.tool_calls?.[0];
  let args = {};
  try {
    args = JSON.parse(call?.function?.arguments ?? "{}");
  } catch {}
  const okCall = r.status === 200 && call?.function?.name === "get_weather" && /oslo/i.test(String(args.city ?? ""));
  check("asks for get_weather(Oslo)", okCall, JSON.stringify(j.error ?? j.choices?.[0]?.message).slice(0, 160));

  if (okCall) {
    msgs.push({ role: "assistant", content: j.choices[0].message.content ?? null, tool_calls: [call] });
    msgs.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ city: "Oslo", temperature_c: -3 }) });
    r = await chat({ model, messages: msgs, tools, max_tokens: 400 });
    j = await r.json();
    const text = j.choices?.[0]?.message?.content ?? "";
    check("uses the tool result in its answer", r.status === 200 && /[-‐-―−]\s?3|minus 3/i.test(text), JSON.stringify(j.error ?? text).slice(0, 160));
  }

  // Streaming without tools: expect several content chunks for a longer answer.
  r = await chat({ model, messages: [{ role: "user", content: "Count from 1 to 15, one number per line." }], stream: true, max_tokens: 400 });
  const body = await r.text();
  const pieces = body.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6))).filter((c) => c.choices?.[0]?.delta?.content);
  const text = pieces.map((c) => c.choices[0].delta.content).join("");
  check("streams in several chunks", r.status === 200 && pieces.length > 2 && /15/.test(text) && body.includes("[DONE]"), `${pieces.length} chunks`);
}

await db.execute({ sql: "DELETE FROM api_keys WHERE user_id=?", args: [uid] });
console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
