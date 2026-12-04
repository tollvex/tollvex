// Runs the playground agent end to end for each model. Real model + tool calls.
// Usage: BASE=https://tollvex.com DATABASE_URL=... DATABASE_AUTH_TOKEN=... node scripts/playground-smoke.mjs [model ...]
import { createClient } from "@libsql/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";

const BASE = process.env.BASE ?? "http://localhost:3100";
const db = createClient({ url: process.env.DATABASE_URL ?? "file:./data/tollvex.db", authToken: process.env.DATABASE_AUTH_TOKEN });
const sha = (s) => createHash("sha256").update(s).digest("hex");
let fails = 0;
const check = (n, c, x = "") => (console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`), c || fails++);

const uid = randomUUID();
const token = randomBytes(32).toString("base64url");
await db.batch(
  [
    { sql: "INSERT INTO users (id,email,password_hash,balance_micros,created_at,email_verified_at) VALUES (?,?,?,?,?,?)", args: [uid, `pg-${uid}@test.local`, "x", 0, Date.now(), Date.now()] },
    { sql: "INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)", args: [sha(token), uid, Date.now() + 3600_000] },
  ],
  "write",
);
const H = { "content-type": "application/json", "x-tollvex-client": "web", cookie: `tvx_session=${token}` };

const all = (await (await fetch(BASE + "/api/v1/models")).json()).data.map((m) => m.id);
const models = process.argv.slice(2).length ? process.argv.slice(2) : all.filter((m) => !m.startsWith("claude-") || m === "claude-haiku-5-5");
const question = "What's the weather in Tokyo right now, and how many Japanese yen is 100 US dollars today?";

for (const model of models) {
  const t0 = Date.now();
  const r = await fetch(BASE + "/api/playground", { method: "POST", headers: H, body: JSON.stringify({ model, messages: [{ role: "user", content: question }] }) });
  const events = (await r.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const runs = events.filter((e) => e.type === "tool_call" && e.name === "run_tool").map((e) => e.input?.slug);
  const answer = events.find((e) => e.type === "answer")?.text ?? "";
  const err = events.find((e) => e.type === "error")?.message;
  check(
    `${model}: used weather + fx tools and answered`,
    r.status === 200 && runs.some((s) => /weather/.test(s)) && runs.some((s) => /^fx\./.test(s)) && /yen|JPY|¥/i.test(answer),
    `${Date.now() - t0}ms runs=${runs.join(",")} ${err ? "error=" + err : ""} answer=${answer.slice(0, 120).replace(/\s+/g, " ")}`,
  );
}

const unauth = await fetch(BASE + "/api/playground", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
check("no session → 401", unauth.status === 401);

console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
