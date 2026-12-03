// Chat route smoke test (real model calls, costs a fraction of a cent). Needs the app running and ANTHROPIC_API_KEY set.
import { createClient } from "@libsql/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";

const BASE = process.env.BASE ?? "http://localhost:3100";
const MODEL = process.env.MODEL ?? "claude-haiku-5-5";
const db = createClient({ url: process.env.DATABASE_URL ?? "file:./data/tollvex.db", authToken: process.env.DATABASE_AUTH_TOKEN });
const sha = (s) => createHash("sha256").update(s).digest("hex");
let fails = 0;
const check = (n, c, x = "") => (console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`), c || fails++);

await fetch(BASE + "/api/v1/tools"); // make sure schema exists
const uid = randomUUID();
await db.execute({ sql: "INSERT INTO users (id,email,password_hash,balance_micros,created_at) VALUES (?,?,?,?,?)", args: [uid, `chat-${uid}@test.local`, "x", 0, Date.now()] });
const key = `tvx_${randomBytes(24).toString("base64url")}`;
await db.execute({ sql: "INSERT INTO api_keys (id,user_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,?)", args: [randomUUID(), uid, "t", key.slice(0, 12), sha(key), Date.now()] });
const H = { authorization: `Bearer ${key}`, "content-type": "application/json" };
// "bal" goes down as AI cost is counted, so the checks below read like before.
const bal = async () => -Number((await db.execute({ sql: "SELECT COALESCE(SUM(cost_micros),0) AS s FROM usage WHERE user_id=? AND status='ok'", args: [uid] })).rows[0].s);

const models = await (await fetch(BASE + "/api/v1/models")).json();
check("models list has the model", models.data.some((m) => m.id === MODEL), models.data.map((m) => m.id).join(", "));

const msgs = [
  { role: "system", content: "Answer in at most five words." },
  { role: "user", content: "What is a toll road?" },
];
let before = await bal();
let r = await fetch(BASE + "/api/v1/chat/completions", { method: "POST", headers: H, body: JSON.stringify({ model: MODEL, messages: msgs, max_tokens: 200 }) });
let j = await r.json();
let spent = before - (await bal());
check("non-stream 200", r.status === 200, JSON.stringify(j.error ?? j.choices?.[0]?.message?.content));
check("non-stream usage billed", spent > 0 && spent === j.tollvex?.ai_cost_usd_micros, `usage=${JSON.stringify(j.usage)} charged=${spent} micros`);

before = await bal();
r = await fetch(BASE + "/api/v1/chat/completions", { method: "POST", headers: H, body: JSON.stringify({ model: MODEL, messages: msgs, max_tokens: 200, stream: true }) });
const text = await r.text();
const chunks = text.split("\n").filter((l) => l.startsWith("data: ") && l !== "data: [DONE]").map((l) => JSON.parse(l.slice(6)));
const content = chunks.map((c) => c.choices?.[0]?.delta?.content ?? "").join("");
const usage = chunks.find((c) => c.usage)?.usage;
await new Promise((res) => setTimeout(res, 300));
spent = before - (await bal());
check("stream returns text + [DONE]", r.status === 200 && content.length > 0 && text.includes("data: [DONE]"), JSON.stringify(content));
check("stream usage billed", !!usage && spent > 0, `usage=${JSON.stringify(usage)} charged=${spent} micros`);

r = await fetch(BASE + "/api/v1/chat/completions", { method: "POST", headers: H, body: JSON.stringify({ model: MODEL, messages: msgs, tools: [{ type: "function", function: { name: "x" } }] }) });
check("tools refused with 400", r.status === 400, (await r.json()).error?.message);
r = await fetch(BASE + "/api/v1/chat/completions", { method: "POST", headers: H, body: JSON.stringify({ model: "gpt-nope", messages: msgs }) });
check("unknown model 404", r.status === 404);

const u = await db.execute({ sql: "SELECT resource, units, cost_micros FROM usage WHERE user_id=? ORDER BY created_at", args: [uid] });
console.log("usage rows:", u.rows.map((x) => `${x.resource} ${x.units} ${x.cost_micros}µ$`).join(" | "));
await db.execute({ sql: "DELETE FROM api_keys WHERE user_id=?", args: [uid] });
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
