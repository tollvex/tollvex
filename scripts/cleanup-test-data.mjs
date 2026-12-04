// Deletes every account created by the smoke tests (emails ending in @test.local) and their rows.
// Usage: DATABASE_URL=... DATABASE_AUTH_TOKEN=... node scripts/cleanup-test-data.mjs
import { createClient } from "@libsql/client";

const db = createClient({ url: process.env.DATABASE_URL ?? "file:./data/tollvex.db", authToken: process.env.DATABASE_AUTH_TOKEN });
const sub = "(SELECT id FROM users WHERE email LIKE '%@test.local')";
const r = await db.batch(
  [
    `DELETE FROM reviews WHERE user_id IN ${sub}`,
    `DELETE FROM usage WHERE user_id IN ${sub}`,
    `DELETE FROM ledger WHERE user_id IN ${sub}`,
    `DELETE FROM api_keys WHERE user_id IN ${sub}`,
    `DELETE FROM sessions WHERE user_id IN ${sub}`,
    `DELETE FROM email_codes WHERE user_id IN ${sub}`,
    `DELETE FROM listings WHERE seller_id IN ${sub}`,
    `DELETE FROM users WHERE email LIKE '%@test.local'`,
  ],
  "write",
);
console.log(`removed ${r.at(-1).rowsAffected} test users`);
const left = await db.execute("SELECT (SELECT COUNT(*) FROM users) u, (SELECT COUNT(*) FROM usage) g, (SELECT COUNT(*) FROM listings) l");
console.log("remaining rows:", left.rows[0]);
