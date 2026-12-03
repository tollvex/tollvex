// Submits the real signup / verify / login forms (no-JS server-action path).
// Email delivery is bypassed: the test plants its own known code in the DB, exactly as the email would carry it.
// Usage: BASE=... DATABASE_URL=... DATABASE_AUTH_TOKEN=... node scripts/auth-smoke.mjs
import { createClient } from "@libsql/client";
import { createHash, randomUUID } from "node:crypto";

const BASE = process.env.BASE ?? "http://localhost:3100";
const db = createClient({ url: process.env.DATABASE_URL ?? "file:./data/tollvex.db", authToken: process.env.DATABASE_AUTH_TOKEN });
const sha = (s) => createHash("sha256").update(s).digest("hex");
let fails = 0;
const check = (n, c, x = "") => (console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`), c || fails++);

async function submit(page, fields, cookie = "") {
  const html = await (await fetch(BASE + page, { headers: { cookie } })).text();
  const form = new FormData();
  // Only the first form on the page (e.g. /verify also has a "send a new code" form).
  const first = html.match(/<form[\s\S]*?<\/form>/)?.[0] ?? html;
  for (const m of first.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
    const name = m[0].match(/name="([^"]*)"/)?.[1];
    const value = (m[0].match(/value="([^"]*)"/)?.[1] ?? "").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    if (name && !(name in fields)) form.append(name, value);
  }
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return fetch(BASE + page, { method: "POST", body: form, redirect: "manual", headers: { cookie } });
}
const balanceOf = async (id) => Number((await db.execute({ sql: "SELECT balance_micros FROM users WHERE id=?", args: [id] })).rows[0].balance_micros);

const email = `auth-${Date.now()}@test.local`;
let r = await submit("/signup", { email, password: "correct-horse-1" });
const cookie = r.headers.get("set-cookie")?.match(/tvx_session=[^;]+/)?.[0] ?? "";
check("signup sets session, redirects to /verify", !!cookie && (r.headers.get("location") ?? "").startsWith("/verify"), `${r.status} ${r.headers.get("location")}`);

const uid = String((await db.execute({ sql: "SELECT id FROM users WHERE email=?", args: [email] })).rows[0].id);
const sent = await db.execute({ sql: "SELECT COUNT(*) n FROM email_codes WHERE user_id=?", args: [uid] });
check("a verification code was issued", Number(sent.rows[0].n) === 1);

r = await fetch(BASE + "/dashboard", { headers: { cookie }, redirect: "manual" });
const dash = await r.text();
check("dashboard shows verify banner", r.status === 200 && dash.includes("Verify your email to unlock"), String(r.status));

r = await submit("/signup", { email: `x${Date.now()}@mailinator.com`, password: "correct-horse-1" });
check("disposable email rejected", (await r.text()).includes("permanent email"));

// Plant a known code (as the email would contain).
const code = "482913";
await db.batch([
  { sql: "UPDATE email_codes SET expires_at = 0 WHERE user_id = ?", args: [uid] },
  { sql: "INSERT INTO email_codes (id,user_id,code_hash,expires_at,created_at) VALUES (?,?,?,?,?)", args: [randomUUID(), uid, sha(`${uid}:${code}`), Date.now() + 600_000, Date.now()] },
], "write");

r = await submit("/verify", { code: "000000" }, cookie);
check("wrong code rejected with attempts left", (await r.text()).includes("Wrong code. 4 attempts left"));

r = await submit("/verify", { code }, cookie);
check("right code verifies and redirects", r.status >= 300 && r.status < 400, `${r.status} ${r.headers.get("location")}`);
const verified = (await db.execute({ sql: "SELECT email_verified_at FROM users WHERE id=?", args: [uid] })).rows[0].email_verified_at;
check("email marked verified", !!verified);
check("no credit is granted (Tollvex is free)", (await balanceOf(uid)) === 0);

r = await submit("/verify", { code }, cookie);
check("re-verifying changes nothing", (await balanceOf(uid)) === 0);

r = await fetch(BASE + "/dashboard", { headers: { cookie }, redirect: "manual" });
check("banner gone after verification", !(await r.text()).includes("Verify your email to unlock"));

r = await submit("/login", { email, password: "wrong-password" });
check("wrong password rejected", !r.headers.get("set-cookie")?.includes("tvx_session") && (await r.text()).includes("Wrong email or password"));
r = await submit("/login", { email, password: "correct-horse-1" });
check("login with right password", !!r.headers.get("set-cookie")?.includes("tvx_session="), String(r.status));

console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
