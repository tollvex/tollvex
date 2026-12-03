// Real x402 top-up against a deployment, paid by X402_TEST_PRIVATE_KEY (EIP-3009, gasless for the payer).
// Creates a throwaway @test.local account to receive the credit; clean up with cleanup-test-data.mjs.
// Usage: BASE=https://tollvex.com NETWORK=eip155:137 AMOUNT=1 DATABASE_URL=... DATABASE_AUTH_TOKEN=... node scripts/x402-topup.mjs
import { createClient } from "@libsql/client";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";

try {
  process.loadEnvFile(".secrets.local");
} catch {}
const BASE = process.env.BASE ?? "https://tollvex.com";
const NETWORK = process.env.NETWORK ?? "eip155:137";
const AMOUNT = process.env.AMOUNT ?? "1";
const account = privateKeyToAccount(process.env.X402_TEST_PRIVATE_KEY);
const db = createClient({ url: process.env.DATABASE_URL, authToken: process.env.DATABASE_AUTH_TOKEN });

const uid = randomUUID();
await db.execute({ sql: "INSERT INTO users (id,email,password_hash,balance_micros,created_at,email_verified_at) VALUES (?,?,?,?,?,?)", args: [uid, `x402-${uid}@test.local`, "x", 0, Date.now(), Date.now()] });
const key = `tvx_${randomBytes(24).toString("base64url")}`;
await db.execute({ sql: "INSERT INTO api_keys (id,user_id,name,prefix,key_hash,created_at) VALUES (?,?,?,?,?,?)", args: [randomUUID(), uid, "t", key.slice(0, 12), createHash("sha256").update(key).digest("hex"), Date.now()] });

const url = `${BASE}/api/v1/topup?amount=${AMOUNT}`;
const headers = { "content-type": "application/json", authorization: `Bearer ${key}` };
const first = await fetch(url, { method: "POST", headers, body: "{}" });
const pr = await first.json();
const accepted = pr.accepts?.find((a) => a.network === NETWORK);
console.log("402:", first.status, "| networks offered:", (pr.accepts ?? []).map((a) => a.network).join(", "));
if (!accepted) throw new Error(`network ${NETWORK} not offered`);

const now = Math.floor(Date.now() / 1000);
const authorization = { from: account.address, to: accepted.payTo, value: accepted.amount, validAfter: String(now - 60), validBefore: String(now + accepted.maxTimeoutSeconds), nonce: "0x" + randomBytes(32).toString("hex") };
const signature = await account.signTypedData({
  domain: { name: accepted.extra.name, version: accepted.extra.version, chainId: Number(accepted.network.split(":")[1]), verifyingContract: accepted.asset },
  types: { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] },
  primaryType: "TransferWithAuthorization",
  message: { ...authorization, value: BigInt(authorization.value), validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore) },
});
const payment = Buffer.from(JSON.stringify({ x402Version: 2, accepted, payload: { signature, authorization } })).toString("base64");
const paid = await fetch(url, { method: "POST", headers: { ...headers, "payment-signature": payment }, body: "{}", signal: AbortSignal.timeout(120_000) });
const out = await paid.json();
console.log("paid:", paid.status, JSON.stringify(out).slice(0, 400));
const pres = paid.headers.get("payment-response");
if (pres) console.log("PAYMENT-RESPONSE:", Buffer.from(pres, "base64").toString("utf8").slice(0, 300));
process.exit(paid.status === 200 ? 0 : 1);
