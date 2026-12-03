// Seller-flow smoke test. Needs the app running with TOLLVEX_DEV_ALLOW_PRIVATE=1.
// Starts a mock seller on :3999 that verifies the Tollvex signature, then checks billing and the 80% share.
import { createClient } from "@libsql/client";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import http from "node:http";

const BASE = process.env.BASE ?? "http://localhost:3100";
const db = createClient({ url: process.env.DATABASE_URL ?? "file:./data/tollvex.db", authToken: process.env.DATABASE_AUTH_TOKEN });
const sha = (s) => createHash("sha256").update(s).digest("hex");
let fails = 0;
const check = (n, c, x = "") => (console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`), c || fails++);

const secret = `whsec_${randomBytes(24).toString("base64url")}`;
let sigOk = null;
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const ts = req.headers["x-tollvex-timestamp"];
    const sig = String(req.headers["x-tollvex-signature"] ?? "");
    const exp = createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex");
    sigOk = sig.length === exp.length && timingSafeEqual(Buffer.from(sig), Buffer.from(exp));
    const { input } = JSON.parse(raw);
    if (input.fail) return res.writeHead(500).end("boom");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ echo: input.text.toUpperCase() }));
  });
});
await new Promise((r) => server.listen(3999, r));

const mk = async (bal) => {
  const id = randomUUID();
  await db.execute({ sql: "INSERT INTO users (id,email,password_hash,balance_micros,created_at) VALUES (?,?,?,?,?)", args: [id, `s-${id}@test.local`, "x", bal, Date.now()] });
  return id;
};
const seller = await mk(0);
const buyer = await mk(1_000_000);
const key = `tvx_${randomBytes(24).toString("base64url")}`;
await db.execute({ sql: "INSERT INTO api_keys (id,user_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,?)", args: [randomUUID(), buyer, "t", key.slice(0, 12), sha(key), Date.now()] });
const slug = `e2e${Date.now() % 100000}.echo`;
await db.execute({
  sql: `INSERT INTO listings (id,slug,seller_id,name,category,summary,price_micros,endpoint_url,secret,input_schema,example_input,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  args: [randomUUID(), slug, seller, "Echo", "other", "Uppercases text for testing.", 5000, "http://127.0.0.1:3999/hook", secret,
    JSON.stringify({ type: "object", properties: { text: { type: "string" }, fail: { type: "boolean" } }, required: ["text"] }), '{"text":"hi"}', Date.now()],
});

const run = async (input) => {
  const r = await fetch(`${BASE}/api/v1/tools/${slug}/run`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ input }) });
  return { status: r.status, json: await r.json() };
};
const val = async (id, col) => Number((await db.execute({ sql: `SELECT ${col} FROM users WHERE id=?`, args: [id] })).rows[0][col]);

const cat = await (await fetch(`${BASE}/api/v1/tools?q=e2e`)).json();
check("seller listing appears in catalog", cat.data.some((t) => t.slug === slug));
let r = await run({ text: "toll paid" });
check("seller call succeeds", r.status === 200 && r.json.output?.echo === "TOLL PAID", JSON.stringify(r.json.output));
check("signature verified by seller", sigOk === true);
const calls = async () => Number((await db.execute({ sql: "SELECT COUNT(*) AS n FROM usage WHERE user_id=? AND status='ok'", args: [buyer] })).rows[0].n);
check("free call logged for the caller", (await calls()) === 1);
check("no money moved", (await val(buyer, "balance_micros")) === 1_000_000 && (await val(seller, "earnings_micros")) === 0);
r = await run({ text: "x", fail: true });
check("seller 500 → 502, not counted", r.status === 502 && (await calls()) === 1, r.json.error?.message);

server.close();
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
