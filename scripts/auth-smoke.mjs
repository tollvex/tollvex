// Submits the real signup/login forms (no-JS server-action path) and checks the session works.
// Usage: BASE=http://localhost:8787 node scripts/auth-smoke.mjs   (account uses an @test.local email; clean up after)
const BASE = process.env.BASE ?? "http://localhost:3100";
let fails = 0;
const check = (n, c, x = "") => (console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`), c || fails++);

async function submit(page, fields) {
  const html = await (await fetch(BASE + page)).text();
  const form = new FormData();
  for (const m of html.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
    const name = m[0].match(/name="([^"]*)"/)?.[1];
    const value = (m[0].match(/value="([^"]*)"/)?.[1] ?? "").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
    if (name) form.append(name, value);
  }
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return fetch(BASE + page, { method: "POST", body: form, redirect: "manual" });
}

const email = `auth-${Date.now()}@test.local`;
let r = await submit("/signup", { email, password: "correct-horse-1" });
const cookie = r.headers.get("set-cookie")?.match(/tvx_session=[^;]+/)?.[0];
check("signup sets session + redirects", !!cookie && r.status >= 300 && r.status < 400, `${r.status} ${r.headers.get("location")}`);

r = await fetch(BASE + "/dashboard", { headers: { cookie: cookie ?? "" }, redirect: "manual" });
const dash = await r.text();
check("dashboard loads with session", r.status === 200 && dash.includes(email), String(r.status));
check("signup credit shown", dash.includes("$0.10"));

r = await submit("/login", { email, password: "wrong-password" });
const bad = await r.text();
check("wrong password rejected", !r.headers.get("set-cookie")?.includes("tvx_session") && bad.includes("Wrong email or password"), String(r.status));

r = await submit("/login", { email, password: "correct-horse-1" });
check("login with right password", !!r.headers.get("set-cookie")?.includes("tvx_session="), String(r.status));

console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
