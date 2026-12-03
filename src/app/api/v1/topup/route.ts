import { baseUrlFromRequest } from "@/lib/base-url";
import { ApiError, authenticate, CORS_HEADERS, errorResponse, getBalance, recordX402Payment } from "@/lib/gateway";
import { formatUsd } from "@/lib/money";
import {
  decodePayment,
  explorerUrl,
  matchRequirement,
  paymentRequired,
  paymentRequiredResponse,
  paymentResponseHeader,
  PaymentError,
  settlePayment,
  TOPUP_MAX_MICROS,
  TOPUP_MIN_MICROS,
  verifyPayment,
  X402_CORS,
  x402Enabled,
  x402Info,
} from "@/lib/x402";

/** Public: which networks and limits apply. */
export function GET() {
  return Response.json(x402Info(), { headers: CORS_HEADERS });
}

/**
 * Top up the caller's prepaid balance with USDC over x402.
 * POST /api/v1/topup?amount=5  (USD). Without PAYMENT-SIGNATURE: 402 with requirements.
 * With it: verify, settle, then credit the balance once per on-chain transaction.
 */
export async function POST(req: Request) {
  try {
    if (!x402Enabled()) throw new ApiError(503, "topup_unavailable", "Crypto top-ups are not enabled on this deployment.");
    const caller = await authenticate(req);
    const usd = Number(new URL(req.url).searchParams.get("amount"));
    const amount = Math.round(usd * 1_000_000);
    if (!Number.isFinite(usd) || amount < TOPUP_MIN_MICROS || amount > TOPUP_MAX_MICROS) {
      throw new ApiError(400, "invalid_amount", `amount must be between ${formatUsd(TOPUP_MIN_MICROS)} and ${formatUsd(TOPUP_MAX_MICROS)} (USD)`);
    }
    const url = `${baseUrlFromRequest(req)}/api/v1/topup?amount=${usd}`;
    const pr = paymentRequired(amount, url, `Tollvex balance top-up of ${formatUsd(amount)}`);

    const header = req.headers.get("payment-signature");
    if (!header) return paymentRequiredResponse(pr, CORS_HEADERS);

    let payload, requirement, payer;
    try {
      payload = decodePayment(header);
      requirement = matchRequirement(payload, pr);
      ({ payer } = await verifyPayment(requirement, payload));
    } catch (e) {
      if (e instanceof PaymentError) return paymentRequiredResponse({ ...pr, error: `${e.reason}: ${e.message}` }, CORS_HEADERS);
      throw e;
    }

    const settlement = await settlePayment(requirement, payload);
    if (!settlement.success) {
      return paymentRequiredResponse(
        { ...pr, error: `${settlement.errorReason ?? "settlement_failed"}: ${settlement.errorMessage ?? "payment could not be settled"}` },
        { ...CORS_HEADERS, ...paymentResponseHeader(settlement) },
      );
    }
    const rec = await recordX402Payment({
      kind: "topup",
      userId: caller.user.id,
      resource: "topup",
      network: settlement.network,
      payer,
      amountMicros: amount,
      tx: settlement.transaction,
    });
    return Response.json(
      {
        credited_usd_micros: rec.duplicate ? 0 : amount,
        duplicate: rec.duplicate,
        balance_usd_micros: await getBalance(caller.user.id),
        payment: { network: settlement.network, transaction: settlement.transaction, explorer: explorerUrl(settlement.network, settlement.transaction), payer },
      },
      { headers: { ...CORS_HEADERS, ...X402_CORS, ...paymentResponseHeader(settlement) } },
    );
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
