// Manual top-up while payments are not live.
// Usage: node --env-file-if-exists=.secrets.local scripts/credit.mjs <email> <usd> [reason]
import { createClient } from "@libsql/client";
import { randomUUID } from "node:crypto";

const [email, usd, reason = "manual_topup"] = process.argv.slice(2);
const micros = Math.round(Number(usd) * 1_000_000);
if (!email || !Number.isFinite(micros) || micros === 0) {
  console.error("Usage: node scripts/credit.mjs <email> <usd> [reason]");
  process.exit(1);
}

const db = createClient({
  url: process.env.DATABASE_URL ?? "file:./data/tollvex.db",
  authToken: process.env.DATABASE_AUTH_TOKEN,
});

const u = await db.execute({ sql: "SELECT id, balance_micros FROM users WHERE email = ?", args: [email.toLowerCase()] });
if (!u.rows[0]) {
  console.error(`No user ${email}`);
  process.exit(1);
}
const id = String(u.rows[0].id);
await db.batch(
  [
    { sql: "UPDATE users SET balance_micros = balance_micros + ? WHERE id = ?", args: [micros, id] },
    {
      sql: "INSERT INTO ledger (id, user_id, delta_micros, reason, created_at) VALUES (?, ?, ?, ?, ?)",
      args: [randomUUID(), id, micros, reason, Date.now()],
    },
  ],
  "write",
);
const after = await db.execute({ sql: "SELECT balance_micros FROM users WHERE id = ?", args: [id] });
console.log(`${email}: balance now $${(Number(after.rows[0].balance_micros) / 1e6).toFixed(6)}`);
