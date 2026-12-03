// E2E smoke test against a running Tollvex server. Run from the project dir.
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

// Seed a user with $0.01 and a key (bypasses the signup form).
const email = `e2e-${Date.now()}@test.local`;
const uid = randomUUID();
await db.execute({ sql: "INSERT INTO users (id,email,password_hash,balance_micros,created_at) VALUES (?,?,?,?,?)", args: [uid, email, "x", 10_000, Date.now()] });
const key = `tvx_${randomBytes(24).toString("base64url")}`;
await db.execute({ sql: "INSERT INTO api_keys (id,user_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,?)", args: [randomUUID(), uid, "e2e", key.slice(0, 12), sha(key), Date.now()] });
const H = { authorization: `Bearer ${key}`, "content-type": "application/json" };

for (const p of ["/", "/market", "/market/weather.current", "/docs", "/sellers", "/login", "/signup", "/SKILL.md", "/llms.txt"]) {
  const r = await fetch(BASE + p);
  check(`GET ${p}`, r.status === 200, String(r.status));
}
const dash = await fetch(BASE + "/dashboard", { redirect: "manual" });
check("dashboard redirects when signed out", dash.status >= 300 && dash.status < 400, String(dash.status));

const cat = await (await fetch(BASE + "/api/v1/tools")).json();
check("catalog lists 50+ resources", cat.data.length >= 50, String(cat.data.length));

const run = async (slug, input, headers = H) => {
  const r = await fetch(`${BASE}/api/v1/tools/${slug}/run`, { method: "POST", headers, body: JSON.stringify({ input }) });
  return { status: r.status, json: await r.json() };
};

const bal = async () => Number((await db.execute({ sql: "SELECT balance_micros FROM users WHERE id=?", args: [uid] })).rows[0].balance_micros);

// Full per-tool coverage lives in catalog-smoke.mjs; this runs a cheap core set.
const CORE = ["weather.current", "wikipedia.search", "fx.rates", "web.read"];
for (const t of cat.data.filter((x) => CORE.includes(x.slug))) {
  const before = await bal();
  const r = await run(t.slug, t.example_input);
  const after = await bal();
  const preview = JSON.stringify(r.json.output ?? r.json.error).slice(0, 110);
  check(`run ${t.slug}`, r.status === 200 && before - after === t.price_usd_micros, `${r.status} charged=${before - after} ${preview}`);
}

let r = await run("weather.current", {}, H);
check("missing required field → 400", r.status === 400, r.json.error?.message);
r = await run("weather.current", { city: "Lisbon" }, { ...H, authorization: "Bearer tvx_nope" });
check("bad key → 401", r.status === 401);
r = await run("nope.nothing", {});
check("unknown slug → 404", r.status === 404);

let before = await bal();
r = await run("web.read", { url: "http://127.0.0.1:3100/" });
check("SSRF: web.read to 127.0.0.1 refused & not charged", r.status === 502 && (await bal()) === before, r.json.error?.message);
r = await run("web.read", { url: "http://169.254.169.254/latest/meta-data" });
check("SSRF: metadata IP refused", r.status === 502, r.json.error?.message);
r = await run("weather.current", { city: "zzzqqqxxnotaplace" });
check("upstream failure not charged", r.status === 502 && (await bal()) === before, r.json.error?.message);

await db.execute({ sql: "UPDATE users SET balance_micros = 100 WHERE id=?", args: [uid] });
r = await run("weather.current", { city: "Lisbon" });
check("insufficient balance → 402", r.status === 402);
await db.execute({ sql: "UPDATE users SET balance_micros = 10000 WHERE id=?", args: [uid] });

const balApi = await (await fetch(BASE + "/api/v1/balance", { headers: H })).json();
check("balance API shows usage", balApi.recent_usage.length > 0 && balApi.balance_usd_micros === 10000, `${balApi.recent_usage.length} rows`);

// MCP
const rpc = async (body, headers = H) => {
  const res = await fetch(BASE + "/mcp", { method: "POST", headers: { ...headers, accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });
  return { status: res.status, json: res.status === 202 ? null : await res.json() };
};
let m = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "0" } } });
check("mcp initialize", m.json.result?.protocolVersion === "2025-06-18", m.json.result?.serverInfo?.name);
m = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" });
check("mcp notification → 202", m.status === 202);
m = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
check("mcp tools/list", m.json.result?.tools?.length === 3);
m = await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search_tools", arguments: { query: "crypto" } } }, { "content-type": "application/json" });
check("mcp search_tools without key", m.json.result?.content?.[0]?.text.includes("crypto.price"));
m = await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "run_tool", arguments: { slug: "fx.rates", input: { base: "EUR", symbols: ["USD"] } } } });
check("mcp run_tool fx.rates", m.json.result && !m.json.result.isError, m.json.result?.content?.[0]?.text.slice(0, 120).replace(/\s+/g, " "));
m = await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "get_balance", arguments: {} } }, { "content-type": "application/json" });
check("mcp get_balance without key → isError", m.json.result?.isError === true, m.json.result?.content?.[0]?.text);
m = await rpc({ jsonrpc: "2.0", id: 6, method: "nope" });
check("mcp unknown method → -32601", m.json.error?.code === -32601);

console.log(`\n${fails === 0 ? "ALL PASSED" : fails + " FAILED"}`);
await db.execute({ sql: "DELETE FROM api_keys WHERE user_id=?", args: [uid] });
process.exit(fails ? 1 : 0);
