// Run: node test.mjs (Node 22.6+ runs the TypeScript source directly).
// Signs requests exactly like the Tollvex gateway and checks the template accepts and refuses the right ones.
import { createHmac } from "node:crypto";
import worker from "./src/index.ts";

const secret = "whsec_test";
const env = { TOLLVEX_SECRET: secret };
const sign = (ts, body, s = secret) => createHmac("sha256", s).update(`${ts}.${body}`).digest("hex");
const call = (body, headers) => worker.fetch(new Request("https://seller.example/tool", { method: "POST", body, headers }), env);
let fails = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  — " + extra : ""}`);
  if (!cond) fails++;
};

const now = String(Math.floor(Date.now() / 1000));
const body = JSON.stringify({ request_id: "r1", listing: "you.hello", input: { name: "Tollvex" } });
let r = await call(body, { "x-tollvex-timestamp": now, "x-tollvex-signature": sign(now, body) });
check("valid signature → 200", r.status === 200 && (await r.json()).greeting === "Hello, Tollvex!");
r = await call(body, { "x-tollvex-timestamp": now, "x-tollvex-signature": sign(now, body, "wrong") });
check("wrong secret → 401", r.status === 401);
r = await call(body.replace("Tollvex", "Mallory"), { "x-tollvex-timestamp": now, "x-tollvex-signature": sign(now, body) });
check("tampered body → 401", r.status === 401);
const old = String(Math.floor(Date.now() / 1000) - 3600);
r = await call(body, { "x-tollvex-timestamp": old, "x-tollvex-signature": sign(old, body) });
check("replayed old request → 401", r.status === 401);
r = await worker.fetch(new Request("https://seller.example/tool"), env);
check("GET → 405", r.status === 405);
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
