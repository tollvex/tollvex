// Tests the published-package code (packages/sdk-js/dist) and its CLI against a running Tollvex.
// Build first: cd packages/sdk-js && npm.cmd run build
import { createClient } from "@libsql/client";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Tollvex, TollvexError } from "../packages/sdk-js/dist/index.js";

const BASE = process.env.BASE ?? "http://localhost:3100";
const db = createClient({ url: process.env.DATABASE_URL ?? "file:./data/tollvex.db", authToken: process.env.DATABASE_AUTH_TOKEN });
const sha = (s) => createHash("sha256").update(s).digest("hex");
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
  if (!cond) fails++;
};

const uid = randomUUID();
await db.execute({ sql: "INSERT INTO users (id,email,password_hash,balance_micros,created_at,email_verified_at) VALUES (?,?,?,?,?,?)", args: [uid, `sdk-${Date.now()}@test.local`, "x", 0, Date.now(), Date.now()] });
const key = `tvx_${randomBytes(24).toString("base64url")}`;
await db.execute({ sql: "INSERT INTO api_keys (id,user_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,?)", args: [randomUUID(), uid, "sdk", key.slice(0, 12), sha(key), Date.now()] });

const tv = new Tollvex({ apiKey: key, baseUrl: BASE });
const tools = await tv.listTools({ q: "weather" });
check("listTools", tools.some((t) => t.slug === "weather.current"), tools.map((t) => t.slug).join(","));
const t = await tv.getTool("fx.rates");
check("getTool", t.slug === "fx.rates" && !!t.input_schema);
const r = await tv.run("fx.rates", { base: "EUR", symbols: ["USD"] });
check("run", typeof r.output === "object" && !!r.attribution && r.quota.tool_calls.used >= 1, JSON.stringify(r.output).slice(0, 80));
const b = await tv.batch([{ tool: "weather.current", input: { city: "Lisbon" } }, { tool: "nope.nothing" }]);
check("batch", b.results[0].ok === true && b.results[1].ok === false);
const u = await tv.usage();
check("usage", u.quota.tool_calls.used >= 2 && u.key?.tools === "all");
const s = await tv.status();
check("status", s.total > 50, `${s.up}/${s.total}`);
try {
  await tv.run("weather.current", {});
  check("400 raises TollvexError", false);
} catch (e) {
  check("400 raises TollvexError", e instanceof TollvexError && e.status === 400 && e.code === "invalid_input", e.message);
}
try {
  await new Tollvex({ apiKey: "tvx_nope", baseUrl: BASE }).run("fx.rates", {});
  check("bad key raises 401", false);
} catch (e) {
  check("bad key raises 401", e instanceof TollvexError && e.status === 401);
}

// CLI
const cli = (...args) =>
  execFileSync(process.execPath, ["packages/sdk-js/dist/cli.js", ...args], { env: { ...process.env, TOLLVEX_API_KEY: key, TOLLVEX_BASE_URL: BASE }, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
const searchOut = cli("search", "exchange", "rate");
check("cli search", searchOut.includes("fx.rates"), searchOut.split("\n")[0]);
const runOut = cli("run", "weather.current", "city=Oslo");
check("cli run key=value", JSON.parse(runOut).place?.name === "Oslo", runOut.slice(0, 80).replace(/\s+/g, " "));
const runJson = cli("run", "fx.rates", '{"base":"USD","symbols":["JPY"]}', "--json");
check("cli run JSON --json", JSON.parse(runJson).output?.rates?.JPY > 0);
try {
  cli("run", "weather.current");
  check("cli error exits 1", false);
} catch (e) {
  check("cli error exits 1 with message", e.status === 1 && /invalid_input/.test(e.stderr), e.stderr.trim());
}
const spec = await (await fetch(`${BASE}/openapi.json`)).json();
check("openapi.json lists per-tool operations", spec.openapi === "3.1.0" && !!spec.paths["/api/v1/tools/weather.current/run"]?.post?.operationId, `${Object.keys(spec.paths).length} paths`);

console.log(`\n${fails === 0 ? "ALL PASSED" : fails + " FAILED"}`);
await db.execute({ sql: "DELETE FROM api_keys WHERE user_id=?", args: [uid] });
process.exit(fails ? 1 : 0);
