// Per-key policy test: tool scopes, models on/off, the key's own daily limit.
// Run from the project dir with DATABASE_URL, DATABASE_AUTH_TOKEN and BASE set.
import { createClient } from "@libsql/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";

const BASE = process.env.BASE ?? "http://localhost:3100";
const db = createClient({ url: process.env.DATABASE_URL ?? "file:./data/tollvex.db", authToken: process.env.DATABASE_AUTH_TOKEN });
const sha = (s) => createHash("sha256").update(s).digest("hex");
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
  if (!cond) fails++;
};

const uid = randomUUID();
await db.execute({ sql: "INSERT INTO users (id,email,password_hash,balance_micros,created_at,email_verified_at) VALUES (?,?,?,?,?,?)", args: [uid, `keys-${Date.now()}@test.local`, "x", 0, Date.now(), Date.now()] });

async function makeKey(scopes, dailyLimit, models) {
  const key = `tvx_${randomBytes(24).toString("base64url")}`;
  await db.execute({
    sql: "INSERT INTO api_keys (id,user_id,name,prefix,key_hash,created_at,scopes,daily_limit,allow_models) VALUES (?,?,?,?,?,?,?,?,?)",
    args: [randomUUID(), uid, "keys-smoke", key.slice(0, 12), sha(key), Date.now(), scopes ? JSON.stringify(scopes) : null, dailyLimit, models ? 1 : 0],
  });
  return { authorization: `Bearer ${key}`, "content-type": "application/json" };
}

const post = async (path, body, headers) => {
  const r = await fetch(BASE + path, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const run = (slug, input, h) => post(`/api/v1/tools/${slug}/run`, { input }, h);

// Narrow key: weather tools only, 2 calls a day, no models.
const narrow = await makeKey(["weather.*"], 2, false);
let r = await run("fx.rates", { base: "EUR" }, narrow);
check("tool outside scope → 403 scope_denied", r.status === 403 && r.json?.error?.code === "scope_denied", r.json?.error?.message);
r = await run("weather.current", { city: "Lisbon" }, narrow);
check("tool inside scope (pattern) runs", r.status === 200, String(r.status));
r = await post("/api/v1/batch", { calls: [{ tool: "weather.forecast", input: { city: "Oslo" } }, { tool: "fx.rates", input: {} }] }, narrow);
const byIdx = r.json?.results ?? [];
check("batch: out-of-scope call fails alone", r.status === 200 && byIdx[0]?.ok === true && byIdx[1]?.error?.code === "scope_denied", JSON.stringify(byIdx.map((x) => x.ok || x.error.code)));
r = await run("weather.current", { city: "Oslo" }, narrow);
check("key's own daily limit → 429 key_limit_reached", r.status === 429 && r.json?.error?.code === "key_limit_reached", r.json?.error?.message);
r = await post("/api/v1/chat/completions", { model: "llama-3.3-70b", messages: [{ role: "user", content: "hi" }] }, narrow);
check("models off → 403", r.status === 403 && r.json?.error?.code === "scope_denied", r.json?.error?.message);
const usage = await (await fetch(BASE + "/api/v1/usage", { headers: narrow })).json();
check("usage shows the key policy and its count", JSON.stringify(usage.key?.tools) === '["weather.*"]' && usage.key?.daily_limit === 2 && usage.key?.models === false && usage.key?.calls_today === 2, JSON.stringify(usage.key));

const rpc = async (body, headers) => (await post("/mcp", body, { ...headers, accept: "application/json, text/event-stream" })).json;
let m = await rpc({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_tools", arguments: { limit: 50 } } }, narrow);
const slugs = JSON.parse(m.result.content[0].text).map((x) => x.slug);
check("mcp search_tools lists only allowed tools", slugs.length > 0 && slugs.every((s) => s.startsWith("weather.")), slugs.join(","));
m = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search_tools", arguments: { limit: 50 } } }, { "content-type": "application/json" });
check("mcp search_tools without key lists everything", (m.result.content[0].text.match(/"slug"/g) ?? []).length === 50 && /more match/.test(m.result.content[0].text));

// Open key (no policy) is unaffected.
const open = await makeKey(null, null, true);
r = await run("fx.rates", { base: "EUR" }, open);
check("key without policy runs any tool", r.status === 200 && !(await (await fetch(BASE + "/api/v1/usage", { headers: open })).json()).key?.daily_limit);

// Exact slug scope.
const exact = await makeKey(["fx.rates"], null, true);
r = await run("fx.convert", { from: "EUR", to: "USD", amount: 1 }, exact);
check("exact slug scope denies a sibling tool", r.status === 403);

console.log(`\n${fails === 0 ? "ALL PASSED" : fails + " FAILED"}`);
await db.execute({ sql: "DELETE FROM api_keys WHERE user_id=?", args: [uid] });
process.exit(fails ? 1 : 0);
