import "server-only";

/**
 * x402 v2 (seller side), `exact` scheme on EVM with USDC (EIP-3009).
 * Wire format per the x402 v2 spec: requirements in the PAYMENT-REQUIRED header,
 * the buyer's signed payload in PAYMENT-SIGNATURE, the settlement result in
 * PAYMENT-RESPONSE; all three are base64-encoded JSON.
 * Verification and on-chain settlement are delegated to a facilitator, so the
 * server never holds keys and payments go straight to X402_PAY_TO.
 *
 * USDC has 6 decimals, so one atomic unit is exactly one Tollvex micro-dollar.
 */

type Network = {
  caip2: string;
  label: string;
  asset: string;
  domain: { name: string; version: string };
  facilitator: string;
  explorerTx: string;
  testnet?: boolean;
};

const PAYAI = "https://facilitator.payai.network";

// EIP-712 domains read from each token contract on 2026-12-03.
const NETWORKS: Network[] = [
  { caip2: "eip155:8453", label: "Base", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", domain: { name: "USD Coin", version: "2" }, facilitator: PAYAI, explorerTx: "https://basescan.org/tx/" },
  { caip2: "eip155:137", label: "Polygon", asset: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", domain: { name: "USD Coin", version: "2" }, facilitator: PAYAI, explorerTx: "https://polygonscan.com/tx/" },
  { caip2: "eip155:42161", label: "Arbitrum", asset: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", domain: { name: "USD Coin", version: "2" }, facilitator: PAYAI, explorerTx: "https://arbiscan.io/tx/" },
  { caip2: "eip155:43114", label: "Avalanche", asset: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", domain: { name: "USD Coin", version: "2" }, facilitator: PAYAI, explorerTx: "https://snowtrace.io/tx/" },
  { caip2: "eip155:84532", label: "Base Sepolia (testnet)", asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e", domain: { name: "USDC", version: "2" }, facilitator: "https://x402.org/facilitator", explorerTx: "https://sepolia.basescan.org/tx/", testnet: true },
];

/** Smallest per-call x402 charge; cheaper tools cost this much when paid per call (use top-up for list prices). */
export const X402_MIN_CALL_MICROS = Number(process.env.X402_MIN_CALL_MICROS ?? 1_000);
export const TOPUP_MIN_MICROS = 1_000_000;
export const TOPUP_MAX_MICROS = 500_000_000;
const MAX_TIMEOUT_SECONDS = 120;

export const payTo = () => process.env.X402_PAY_TO ?? "";
export const x402Enabled = () => /^0x[0-9a-fA-F]{40}$/.test(payTo());

export function enabledNetworks(): Network[] {
  const testnet = process.env.X402_TESTNET === "1";
  const only = process.env.X402_NETWORKS?.split(",").map((s) => s.trim()).filter(Boolean);
  return NETWORKS.filter((n) => (testnet ? n.testnet : !n.testnet) && (!only || only.includes(n.caip2)));
}

export type Requirement = {
  scheme: "exact";
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { name: string; version: string };
};

export type PaymentRequired = {
  x402Version: 2;
  error?: string;
  resource: { url: string; description: string; mimeType: string; serviceName?: string };
  accepts: Requirement[];
};

export function paymentRequired(amountMicros: number, resourceUrl: string, description: string, error?: string): PaymentRequired {
  return {
    x402Version: 2,
    ...(error ? { error } : {}),
    resource: { url: resourceUrl, description, mimeType: "application/json", serviceName: "Tollvex" },
    accepts: enabledNetworks().map((n) => ({
      scheme: "exact",
      network: n.caip2,
      amount: String(amountMicros),
      asset: n.asset,
      payTo: payTo(),
      maxTimeoutSeconds: MAX_TIMEOUT_SECONDS,
      extra: { ...n.domain },
    })),
  };
}

export const X402_CORS = {
  "access-control-expose-headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE",
};

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v), "utf8").toString("base64");

export function paymentRequiredResponse(pr: PaymentRequired, cors: Record<string, string>): Response {
  // The header is canonical; the JSON body is the same object for humans and simple clients.
  return Response.json(pr, { status: 402, headers: { ...cors, ...X402_CORS, "PAYMENT-REQUIRED": b64(pr) } });
}

export type PaymentPayload = {
  x402Version: number;
  accepted: Requirement;
  payload: {
    signature: string;
    authorization: { from: string; to: string; value: string; validAfter: string; validBefore: string; nonce: string };
  };
  resource?: unknown;
  extensions?: unknown;
};

export class PaymentError extends Error {
  constructor(public reason: string, message: string) {
    super(message);
  }
}

export function decodePayment(header: string): PaymentPayload {
  let p: PaymentPayload;
  try {
    p = JSON.parse(Buffer.from(header.trim(), "base64").toString("utf8"));
  } catch {
    throw new PaymentError("invalid_payload", "PAYMENT-SIGNATURE is not base64-encoded JSON");
  }
  const a = p?.payload?.authorization;
  if (p?.x402Version !== 2) throw new PaymentError("invalid_x402_version", "Only x402 version 2 is supported");
  if (!p.accepted || typeof p.payload?.signature !== "string" || !a || typeof a.from !== "string") {
    throw new PaymentError("invalid_payload", "Payment payload is missing accepted, signature or authorization");
  }
  return p;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Finds the requirement the buyer paid against and checks the authorization matches it exactly. */
export function matchRequirement(p: PaymentPayload, pr: PaymentRequired): Requirement {
  const req = pr.accepts.find(
    (r) => r.scheme === p.accepted.scheme && r.network === p.accepted.network && same(r.asset, p.accepted.asset) && same(r.payTo, p.accepted.payTo) && r.amount === p.accepted.amount,
  );
  if (!req) throw new PaymentError("invalid_payment_requirements", "Payment does not match any accepted option for this request (network, asset, payTo or amount differ)");
  const a = p.payload.authorization;
  if (!same(a.to, req.payTo)) throw new PaymentError("invalid_exact_evm_payload_recipient_mismatch", "Authorization recipient is not the payTo address");
  if (a.value !== req.amount) throw new PaymentError("invalid_exact_evm_payload_authorization_value_mismatch", "Authorization value does not equal the required amount");
  if (Number(a.validBefore) < Date.now() / 1000 + 6) throw new PaymentError("invalid_exact_evm_payload_authorization_valid_before", "Authorization expires too soon");
  return req;
}

const networkOf = (caip2: string) => NETWORKS.find((n) => n.caip2 === caip2)!;

async function facilitatorCall<T>(req: Requirement, payload: PaymentPayload, path: "verify" | "settle"): Promise<T> {
  const res = await fetch(`${networkOf(req.network).facilitator}/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ x402Version: 2, paymentPayload: payload, paymentRequirements: req }),
    signal: AbortSignal.timeout(path === "settle" ? 60_000 : 20_000),
  });
  const text = await res.text();
  let json: T;
  try {
    json = JSON.parse(text) as T;
  } catch {
    throw new PaymentError(`unexpected_${path}_error`, `Facilitator ${path} returned HTTP ${res.status}: ${text.slice(0, 160)}`);
  }
  return json;
}

export type Verified = { payer: string };
export type Settlement = { success: boolean; transaction: string; network: string; payer?: string; errorReason?: string; errorMessage?: string };

export async function verifyPayment(req: Requirement, payload: PaymentPayload): Promise<Verified> {
  const v = await facilitatorCall<{ isValid: boolean; invalidReason?: string; invalidMessage?: string; payer?: string }>(req, payload, "verify");
  if (!v.isValid) throw new PaymentError(v.invalidReason ?? "invalid_payload", v.invalidMessage ?? v.invalidReason ?? "Payment is not valid");
  return { payer: v.payer ?? payload.payload.authorization.from };
}

export async function settlePayment(req: Requirement, payload: PaymentPayload): Promise<Settlement> {
  return facilitatorCall<Settlement>(req, payload, "settle");
}

export const paymentResponseHeader = (s: Settlement) => ({ "PAYMENT-RESPONSE": b64(s) });

export const explorerUrl = (network: string, tx: string) => (tx ? `${networkOf(network)?.explorerTx ?? ""}${tx}` : null);

/** Public description for docs, SKILL.md and the dashboard. */
export function x402Info() {
  return {
    enabled: x402Enabled(),
    payTo: payTo(),
    networks: enabledNetworks().map((n) => ({ network: n.caip2, label: n.label, asset: n.asset, token: "USDC" })),
    minCallMicros: X402_MIN_CALL_MICROS,
    topupMinMicros: TOPUP_MIN_MICROS,
    topupMaxMicros: TOPUP_MAX_MICROS,
  };
}
