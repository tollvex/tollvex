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

// Seed a user and a key (bypasses the signup form).
const email = `e2e-${Date.now()}@test.local`;
const uid = randomUUID();
await db.execute({ sql: "INSERT INTO users (id,email,password_hash,balance_micros,created_at) VALUES (?,?,?,?,?)", args: [uid, email, "x", 0, Date.now()] });
const key = `tvx_${randomBytes(24).toString("base64url")}`;
await db.execute({ sql: "INSERT INTO api_keys (id,user_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,?)", args: [randomUUID(), uid, "e2e", key.slice(0, 12), sha(key), Date.now()] });
const H = { authorization: `Bearer ${key}`, "content-type": "application/json" };

for (const p of ["/", "/market", "/market/weather.current", "/docs", "/sellers", "/legal", "/login", "/signup", "/SKILL.md", "/llms.txt"]) {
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

const okCalls = async () => Number((await db.execute({ sql: "SELECT COUNT(*) AS n FROM usage WHERE user_id=? AND status='ok'", args: [uid] })).rows[0].n);

// Full per-tool coverage lives in catalog-smoke.mjs; this runs a cheap core set.
const CORE = ["weather.current", "wikipedia.search", "fx.rates", "web.read"];
for (const t of cat.data.filter((x) => CORE.includes(x.slug))) {
  const before = await okCalls();
  const r = await run(t.slug, t.example_input);
  const preview = JSON.stringify(r.json.output ?? r.json.error).slice(0, 110);
  check(`run ${t.slug}`, r.status === 200 && (await okCalls()) === before + 1 && !!r.json.attribution && r.json.quota?.tool_calls?.used >= 1, `${r.status} ${preview}`);
}

let r = await run("weather.current", {}, H);
check("missing required field → 400", r.status === 400, r.json.error?.message);
r = await run("weather.current", { city: "Lisbon" }, { ...H, authorization: "Bearer tvx_nope" });
check("bad key → 401", r.status === 401);
r = await run("nope.nothing", {});
check("unknown slug → 404", r.status === 404);

let before = await okCalls();
r = await run("web.read", { url: "http://127.0.0.1:3100/" });
check("SSRF: web.read to 127.0.0.1 refused & not counted", r.status === 502 && (await okCalls()) === before, r.json.error?.message);
r = await run("web.read", { url: "http://169.254.169.254/latest/meta-data" });
check("SSRF: metadata IP refused", r.status === 502, r.json.error?.message);
r = await run("weather.current", { city: "zzzqqqxxnotaplace" });
check("upstream failure not counted", r.status === 502 && (await okCalls()) === before, r.json.error?.message);

const usageApi = await (await fetch(BASE + "/api/v1/usage", { headers: H })).json();
check("usage API shows quota and calls", usageApi.recent_usage.length > 0 && usageApi.quota?.tool_calls?.used >= 4, JSON.stringify(usageApi.quota?.tool_calls));

// Result cache: an identical call (key order aside) is served from cache and still counted.
const q = `tollvex cache test ${Date.now()}`;
const c1 = await run("wikipedia.search", { query: q, limit: 3 });
before = await okCalls();
const c2 = await run("wikipedia.search", { limit: 3, query: q });
check(
  "second identical call served from cache and counted",
  c1.status === 200 && !c1.json.cached && c2.status === 200 && c2.json.cached === true && typeof c2.json.cache_age_s === "number" &&
    JSON.stringify(c1.json.output) === JSON.stringify(c2.json.output) && (await okCalls()) === before + 1,
  `first cached=${c1.json.cached ?? false} second cached=${c2.json.cached} age=${c2.json.cache_age_s}s ${c2.json.latency_ms}ms vs ${c1.json.latency_ms}ms`,
);
const c3 = await run("hash.text", { text: q });
const c4 = await run("hash.text", { text: q });
check("uncached tools never report cached", c3.status === 200 && !c4.json.cached);

// Batch: mixed good and bad calls, run in parallel, only successes count.
const batch = async (calls, headers = H) => {
  const res = await fetch(`${BASE}/api/v1/batch`, { method: "POST", headers, body: JSON.stringify({ calls }) });
  return { status: res.status, json: await res.json() };
};
before = await okCalls();
const goodCalls = [
  { tool: "weather.current", input: { city: "Lisbon" } },
  { tool: "fx.rates", input: { base: "EUR", symbols: ["USD"] } },
  { tool: "wikipedia.search", input: { query: "Lisbon" } },
  { tool: "crypto.price", input: { symbols: ["BTC"] } },
  { tool: "time.convert", input: { zones: ["Asia/Tokyo"] } },
  { tool: "weather.current", input: { city: "Oslo" } },
  { tool: "fx.rates", input: { base: "USD", symbols: ["JPY"] } },
  { tool: "weather.current", input: { city: "Tokyo" } },
];
const startedBatch = Date.now();
r = await batch([...goodCalls, { tool: "weather.current", input: {} }, { tool: "nope.nothing" }]);
const batchMs = Date.now() - startedBatch;
const okN = r.json.results?.filter((x) => x.ok).length ?? 0;
const failed = r.json.results?.filter((x) => !x.ok).map((x) => `${x.index}:${x.error.code}`) ?? [];
check(
  "batch of 10: results in order, bad calls fail alone, only successes counted",
  r.status === 200 && r.json.results.length === 10 && r.json.results.every((x, i) => x.index === i) &&
    failed.includes("8:invalid_input") && failed.includes("9:not_found") &&
    (await okCalls()) === before + okN && r.json.quota?.tool_calls?.used >= okN,
  `${r.status} ok=${okN} failed=${failed.join(",")} ${batchMs}ms`,
);
check("batch outputs carry attribution", r.json.results?.filter((x) => x.ok && x.tool === "weather.current").every((x) => !!x.attribution));
r = await batch(Array.from({ length: 11 }, () => ({ tool: "fx.rates", input: {} })));
check("batch of 11 → 400", r.status === 400 && r.json.error?.code === "batch_too_large");
r = await batch([]);
check("empty batch → 400", r.status === 400);
r = await batch([{ tool: "fx.rates" }], { ...H, authorization: "Bearer tvx_nope" });
check("batch bad key → 401", r.status === 401);

// Fill today's tool-call limit with fake rows, expect 429, then remove them.
const limit = usageApi.quota.tool_calls.limit;
const usedNow = Number((await db.execute({ sql: "SELECT COUNT(*) AS n FROM usage WHERE user_id=? AND status='ok'", args: [uid] })).rows[0].n);
const nearly = Array.from({ length: limit - usedNow - 1 }, () => ({
  sql: "INSERT INTO usage (id,user_id,api_key_id,resource,kind,units,cost_micros,status,latency_ms,created_at) VALUES (?,?,NULL,'fake.fill','tool','1 call',0,'ok',0,?)",
  args: [randomUUID(), uid, Date.now()],
}));
await db.batch(nearly, "write");
before = await okCalls();
r = await batch([{ tool: "fx.rates", input: { base: "EUR" } }, { tool: "fx.rates", input: { base: "USD" } }]);
check("batch larger than what is left → 429, nothing run", r.status === 429 && (await okCalls()) === before, r.json.error?.message);
await db.execute({ sql: "DELETE FROM usage WHERE user_id=? AND resource='fake.fill'", args: [uid] });
const fill = Array.from({ length: limit }, () => ({
  sql: "INSERT INTO usage (id,user_id,api_key_id,resource,kind,units,cost_micros,status,latency_ms,created_at) VALUES (?,?,NULL,'fake.fill','tool','1 call',0,'ok',0,?)",
  args: [randomUUID(), uid, Date.now()],
}));
await db.batch(fill, "write");
r = await run("fx.rates", { base: "EUR" });
check("daily limit → 429", r.status === 429 && r.json.error?.code === "daily_limit_reached", r.json.error?.message);
await db.execute({ sql: "DELETE FROM usage WHERE user_id=? AND resource='fake.fill'", args: [uid] });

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
m = await rpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "get_usage", arguments: {} } }, { "content-type": "application/json" });
check("mcp get_usage without key → isError", m.json.result?.isError === true, m.json.result?.content?.[0]?.text);
m = await rpc({ jsonrpc: "2.0", id: 6, method: "nope" });
check("mcp unknown method → -32601", m.json.error?.code === -32601);

console.log(`\n${fails === 0 ? "ALL PASSED" : fails + " FAILED"}`);
await db.execute({ sql: "DELETE FROM api_keys WHERE user_id=?", args: [uid] });
process.exit(fails ? 1 : 0);
