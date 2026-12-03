// x402 end-to-end test on Base Sepolia (testnet USDC, no real money).
// Needs: server started with X402_TESTNET=1 and X402_PAY_TO set; X402_TEST_PRIVATE_KEY (funded with
// Base Sepolia USDC) in .secrets.local; DATABASE_URL for the top-up test.
// Usage: BASE=http://localhost:3100 node scripts/x402-smoke.mjs
import { createClient } from "@libsql/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";

try {
  process.loadEnvFile(".secrets.local");
} catch {}
const BASE = process.env.BASE ?? "http://localhost:3100";
const account = privateKeyToAccount(process.env.X402_TEST_PRIVATE_KEY);
const db = createClient({ url: process.env.DATABASE_URL ?? "file:./data/tollvex.db", authToken: process.env.DATABASE_AUTH_TOKEN });
let fails = 0;
const check = (n, c, x = "") => (console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  — " + x : ""}`), c || fails++);
const b64d = (s) => JSON.parse(Buffer.from(s, "base64").toString("utf8"));
const b64e = (o) => Buffer.from(JSON.stringify(o)).toString("base64");

async function usdcBalance() {
  const data = "0x70a08231" + account.address.slice(2).toLowerCase().padStart(64, "0");
  const r = await (await fetch("https://sepolia.base.org", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", data }, "latest"] }) })).json();
  return Number(BigInt(r.result));
}

/** Signs an EIP-3009 TransferWithAuthorization for the chosen accepts entry and builds the v2 payload. */
async function pay(accepted, override = {}) {
  const now = Math.floor(Date.now() / 1000);
  const authorization = {
    from: account.address,
    to: accepted.payTo,
    value: accepted.amount,
    validAfter: String(now - 60),
    validBefore: String(now + accepted.maxTimeoutSeconds),
    nonce: "0x" + randomBytes(32).toString("hex"),
    ...override,
  };
  const signature = await account.signTypedData({
    domain: { name: accepted.extra.name, version: accepted.extra.version, chainId: Number(accepted.network.split(":")[1]), verifyingContract: accepted.asset },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: { ...authorization, value: BigInt(authorization.value), validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore) },
  });
  return b64e({ x402Version: 2, accepted, payload: { signature, authorization } });
}

const post = (path, body, headers = {}) =>
  fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) });

console.log("payer:", account.address, "USDC (testnet):", (await usdcBalance()) / 1e6);

// 1. Unpaid call -> 402 with requirements in header and body
let r = await post("/api/v1/tools/time.convert/run", { input: { zones: ["Asia/Tokyo"] } });
const hdr = r.headers.get("payment-required");
const pr = hdr ? b64d(hdr) : null;
check("unpaid call returns 402 + PAYMENT-REQUIRED", r.status === 402 && pr?.x402Version === 2, `status ${r.status}`);
const accepted = pr?.accepts?.find((a) => a.network === "eip155:84532");
check("requirements list Base Sepolia USDC", !!accepted, JSON.stringify(accepted ?? pr).slice(0, 160));
check("amount respects per-call floor ($0.001)", accepted?.amount === "1000", accepted?.amount);
if (!accepted) process.exit(1);

// 2. Tampered amount -> rejected before settlement
r = await post("/api/v1/tools/time.convert/run", { input: { zones: ["Asia/Tokyo"] } }, { "payment-signature": await pay({ ...accepted, amount: "1" }, { value: "1" }) });
check("underpaid payload rejected with 402", r.status === 402, (await r.json()).error?.slice(0, 90));

// 3. Paid call that fails upstream -> not settled
const before = await usdcBalance();
r = await post("/api/v1/tools/web.read/run", { input: { url: "http://127.0.0.1/" } }, { "payment-signature": await pay((await (await post("/api/v1/tools/web.read/run", { input: { url: "http://127.0.0.1/" } })).json()).accepts.find((a) => a.network === "eip155:84532")) });
check("failed tool call returns 502 and is not settled", r.status === 502 && (await usdcBalance()) === before, `status ${r.status}`);

// 4. Valid paid call -> 200, settled on-chain
r = await post("/api/v1/tools/time.convert/run", { input: { zones: ["Asia/Tokyo"] } }, { "payment-signature": await pay(accepted) });
const j = await r.json();
const settle = r.headers.get("payment-response") ? b64d(r.headers.get("payment-response")) : null;
check("paid call returns 200 with output", r.status === 200 && !!j.output, `status ${r.status} ${JSON.stringify(j.error ?? "").slice(0, 120)}`);
check("PAYMENT-RESPONSE reports success + tx", settle?.success === true && /^0x[0-9a-f]{64}$/i.test(settle?.transaction ?? ""), settle?.transaction);
if (settle?.transaction) console.log("      explorer:", j.payment?.explorer);
check("payer USDC decreased by 0.001", before - (await usdcBalance()) === 1000);

// 5. Top-up with an API key
const uid = randomUUID();
await db.execute({ sql: "INSERT INTO users (id,email,password_hash,balance_micros,created_at,email_verified_at) VALUES (?,?,?,?,?,?)", args: [uid, `x402-${uid}@test.local`, "x", 0, Date.now(), Date.now()] });
const key = `tvx_${randomBytes(24).toString("base64url")}`;
await db.execute({ sql: "INSERT INTO api_keys (id,user_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,?)", args: [randomUUID(), uid, "t", key.slice(0, 12), createHash("sha256").update(key).digest("hex"), Date.now()] });
const auth = { authorization: `Bearer ${key}` };
r = await post("/api/v1/topup?amount=1", {}, auth);
const tpr = await r.json();
const tacc = tpr.accepts?.find((a) => a.network === "eip155:84532");
check("top-up without payment returns 402 for $1", r.status === 402 && tacc?.amount === "1000000", tacc?.amount);
r = await post("/api/v1/topup?amount=1", {}, { ...auth, "payment-signature": await pay(tacc) });
const tj = await r.json();
check("top-up settles and credits $1", r.status === 200 && tj.credited_usd_micros === 1_000_000 && tj.balance_usd_micros === 1_000_000, JSON.stringify(tj).slice(0, 160));
if (tj.payment?.explorer) console.log("      explorer:", tj.payment.explorer);

console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
