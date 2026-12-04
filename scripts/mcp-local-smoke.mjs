// Tests packages/mcp (tollvex-mcp) as an MCP client would: spawn it, talk JSON-RPC over stdio.
// Build first: cd packages/mcp && npm.cmd run build
import { createClient } from "@libsql/client";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

const BASE = process.env.BASE ?? "http://localhost:3100";
const db = createClient({ url: process.env.DATABASE_URL ?? "file:./data/tollvex.db", authToken: process.env.DATABASE_AUTH_TOKEN });
const sha = (s) => createHash("sha256").update(s).digest("hex");
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
  if (!cond) fails++;
};

const uid = randomUUID();
await db.execute({ sql: "INSERT INTO users (id,email,password_hash,balance_micros,created_at,email_verified_at) VALUES (?,?,?,?,?,?)", args: [uid, `mcp-${Date.now()}@test.local`, "x", 0, Date.now(), Date.now()] });
const key = `tvx_${randomBytes(24).toString("base64url")}`;
await db.execute({ sql: "INSERT INTO api_keys (id,user_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,?)", args: [randomUUID(), uid, "mcp", key.slice(0, 12), sha(key), Date.now()] });

function start(env) {
  const child = spawn(process.execPath, ["packages/mcp/dist/index.js"], { env: { ...process.env, TOLLVEX_BASE_URL: BASE, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  const waiting = new Map();
  let stderr = "";
  const stray = [];
  child.stderr.on("data", (d) => (stderr += d));
  createInterface({ input: child.stdout }).on("line", (line) => {
    const msg = JSON.parse(line);
    const w = waiting.get(msg.id);
    if (w) {
      waiting.delete(msg.id);
      w(msg);
    } else stray.push(msg);
  });
  const request = (id, method, params) =>
    new Promise((resolve, reject) => {
      waiting.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }) + "\n");
      setTimeout(() => reject(new Error(`timeout waiting for ${method}`)), 60_000);
    });
  const notify = (method) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n");
  return { child, request, notify, stray, stderr: () => stderr };
}

const s = start({ TOLLVEX_API_KEY: key });
let m = await s.request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "local-smoke", version: "0" } });
check("initialize via stdio", m.result?.serverInfo?.name === "tollvex", m.result?.protocolVersion);
s.notify("notifications/initialized");
m = await s.request(2, "tools/list");
check("tools/list", m.result?.tools?.map((t) => t.name).join(",") === "search_tools,run_tool,get_usage", m.result?.tools?.map((t) => t.name).join(","));
// Two calls in flight at once; replies matched by id.
const [a, b] = await Promise.all([
  s.request(3, "tools/call", { name: "run_tool", arguments: { slug: "weather.current", input: { city: "Lisbon" } } }),
  s.request(4, "tools/call", { name: "search_tools", arguments: { query: "npm" } }),
]);
check("run_tool through the bridge", !a.result?.isError && /Lisbon/.test(a.result?.content?.[0]?.text ?? ""), (a.result?.content?.[0]?.text ?? "").slice(0, 60).replace(/\s+/g, " "));
check("concurrent search_tools", /npm\.package/.test(b.result?.content?.[0]?.text ?? ""));
m = await s.request(5, "nope");
check("unknown method error passes through", m.error?.code === -32601);
s.child.stdin.write("not json\n");
await new Promise((r) => setTimeout(r, 300));
check("bad JSON → parse error", s.stray.some((x) => x.error?.code === -32700));
check("notification produced no stdout", !s.stray.some((x) => x.id === undefined && !x.error));
s.child.stdin.end();
const code = await new Promise((r) => s.child.on("exit", r));
check("exits cleanly when stdin closes", code === 0);

const nokey = start({ TOLLVEX_API_KEY: "" });
m = await nokey.request(1, "tools/call", { name: "run_tool", arguments: { slug: "fx.rates", input: {} } });
check("without key: run_tool returns isError, warning on stderr", m.result?.isError === true && /TOLLVEX_API_KEY is not set/.test(nokey.stderr()), m.result?.content?.[0]?.text);
nokey.child.stdin.end();

const down = start({ TOLLVEX_API_KEY: key, TOLLVEX_BASE_URL: "http://127.0.0.1:9" });
m = await down.request(1, "tools/list");
check("unreachable server → JSON-RPC error, no crash", m.error?.code === -32603, m.error?.message.slice(0, 80));
down.child.stdin.end();

console.log(`\n${fails === 0 ? "ALL PASSED" : fails + " FAILED"}`);
await db.execute({ sql: "DELETE FROM api_keys WHERE user_id=?", args: [uid] });
process.exit(fails ? 1 : 0);
