import { baseUrlFromRequest } from "@/lib/base-url";
import type { SellerListing } from "@/lib/catalog";
import {
  ApiError,
  authenticate,
  CORS_HEADERS,
  errorResponse,
  executeListing,
  hasCredentials,
  prepareRun,
  recordX402Payment,
  runListing,
} from "@/lib/gateway";
import {
  decodePayment,
  explorerUrl,
  matchRequirement,
  paymentRequired,
  paymentRequiredResponse,
  paymentResponseHeader,
  PaymentError,
  settlePayment,
  verifyPayment,
  X402_CORS,
  X402_MIN_CALL_MICROS,
  x402Enabled,
} from "@/lib/x402";

/**
 * Three ways in:
 * 1. API key / web session: billed from the prepaid balance.
 * 2. PAYMENT-SIGNATURE header: pay this one call with x402 (USDC). Settled only if the tool succeeds.
 * 3. Neither: 402 with x402 payment requirements (or 401 when x402 is off).
 */
export async function POST(req: Request, ctx: RouteContext<"/api/v1/tools/[slug]/run">) {
  try {
    const { slug } = await ctx.params;
    let body: { input?: unknown };
    try {
      body = await req.json();
    } catch {
      throw new ApiError(400, "invalid_json", 'Body must be JSON: {"input": {...}}');
    }

    if (hasCredentials(req)) {
      const caller = await authenticate(req);
      return Response.json(await runListing(caller, slug, body?.input), { headers: CORS_HEADERS });
    }
    if (!x402Enabled()) await authenticate(req); // throws the usual 401

    const { listing, input } = await prepareRun(slug, body?.input);
    const amount = Math.max(listing.priceMicros, X402_MIN_CALL_MICROS);
    const url = `${baseUrlFromRequest(req)}/api/v1/tools/${slug}/run`;
    const pr = paymentRequired(amount, url, `${listing.name}: ${listing.summary}`);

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

    // Run first, settle only on success: a failed call never moves the buyer's funds.
    const requestId = crypto.randomUUID();
    const started = Date.now();
    let output: unknown;
    try {
      output = await executeListing(listing, input, requestId);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      throw new ApiError(502, "upstream_error", `${slug} failed: ${message} (payment not settled)`);
    }

    const settlement = await settlePayment(requirement, payload);
    if (!settlement.success) {
      return paymentRequiredResponse(
        { ...pr, error: `${settlement.errorReason ?? "settlement_failed"}: ${settlement.errorMessage ?? "payment could not be settled; result withheld"}` },
        { ...CORS_HEADERS, ...paymentResponseHeader(settlement) },
      );
    }
    await recordX402Payment({
      kind: "call",
      userId: null,
      resource: slug,
      network: settlement.network,
      payer,
      amountMicros: amount,
      tx: settlement.transaction,
      sellerId: listing.firstParty ? undefined : (listing as SellerListing).sellerId,
    });
    return Response.json(
      {
        request_id: requestId,
        resource: slug,
        output,
        paid_via: "x402",
        cost_usd_micros: amount,
        payment: { network: settlement.network, transaction: settlement.transaction, explorer: explorerUrl(settlement.network, settlement.transaction), payer },
        latency_ms: Date.now() - started,
      },
      { headers: { ...CORS_HEADERS, ...X402_CORS, ...paymentResponseHeader(settlement) } },
    );
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
