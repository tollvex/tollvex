// Runs every catalog resource with its own example input and checks billing.
// Skills make real Claude calls (a few cents in total).
// Usage: BASE=... DATABASE_URL=... DATABASE_AUTH_TOKEN=... node scripts/catalog-smoke.mjs [slug-filter]
import { createClient } from "@libsql/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";

const BASE = process.env.BASE ?? "http://localhost:3100";
const filter = process.argv[2];
const db = createClient({ url: process.env.DATABASE_URL ?? "file:./data/tollvex.db", authToken: process.env.DATABASE_AUTH_TOKEN });
const sha = (s) => createHash("sha256").update(s).digest("hex");

const { data: tools } = await (await fetch(`${BASE}/api/v1/tools`)).json();
const uid = randomUUID();
await db.execute({ sql: "INSERT INTO users (id,email,password_hash,balance_micros,created_at) VALUES (?,?,?,?,?)", args: [uid, `catalog-${uid}@test.local`, "x", 5_000_000, Date.now()] });
const key = `tvx_${randomBytes(24).toString("base64url")}`;
await db.execute({ sql: "INSERT INTO api_keys (id,user_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,?)", args: [randomUUID(), uid, "t", key.slice(0, 12), sha(key), Date.now()] });

const list = tools.filter((t) => !filter || t.slug.includes(filter));
const results = [];
let i = 0;
async function worker() {
  while (i < list.length) {
    const t = list[i++];
    const t0 = Date.now();
    let status = 0;
    let body;
    try {
      const r = await fetch(`${BASE}/api/v1/tools/${t.slug}/run`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ input: t.example_input }),
        signal: AbortSignal.timeout(90_000),
      });
      status = r.status;
      body = await r.json();
    } catch (e) {
      body = { error: { message: String(e) } };
    }
    const ok = status === 200 && body.cost_usd_micros === t.price_usd_micros;
    const preview = JSON.stringify(ok ? body.output : body.error ?? body).slice(0, 110);
    results.push({ slug: t.slug, kind: t.kind, ok, status, ms: Date.now() - t0, preview });
    console.log(`${ok ? "PASS" : "FAIL"}  ${t.kind.padEnd(5)} ${t.slug.padEnd(24)} ${String(status).padEnd(4)} ${String(Date.now() - t0).padStart(6)}ms  ${preview}`);
  }
}
await Promise.all(Array.from({ length: 4 }, worker));

const bad = results.filter((r) => !r.ok);
const spent = 5_000_000 - Number((await db.execute({ sql: "SELECT balance_micros FROM users WHERE id=?", args: [uid] })).rows[0].balance_micros);
console.log(`\n${results.length - bad.length}/${results.length} passed. Test user spent $${(spent / 1e6).toFixed(4)}.`);
if (bad.length) console.log("FAILED:", bad.map((b) => b.slug).join(", "));
await db.execute({ sql: "DELETE FROM api_keys WHERE user_id=?", args: [uid] });
process.exit(bad.length ? 1 : 0);
