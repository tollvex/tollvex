import "server-only";
import { createHmac } from "node:crypto";
import { BUILTIN_TOOLS } from "./tools";
import { getListing, type Listing, type SellerListing } from "./catalog";
import { db, newId, now } from "./db";
import { SESSION_COOKIE, userFromApiKey, userFromSessionToken, type User } from "./auth";
import { SELLER_SHARE } from "./money";
import { safeFetch } from "./net";
import { validateInput } from "./schema";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export type Caller = { user: User; apiKeyId: string | null };

export const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, x-api-key, mcp-protocol-version, mcp-session-id, payment-signature",
  "access-control-expose-headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE",
};

/** True when the request carries any Tollvex credential (API key or web session marker). */
export const hasCredentials = (req: Request) =>
  !!(req.headers.get("authorization") || req.headers.get("x-api-key") || req.headers.get("x-tollvex-client") === "web");

export function errorResponse(e: unknown): Response {
  const err =
    e instanceof ApiError ? e : new ApiError(500, "internal_error", e instanceof Error ? e.message : "internal error");
  if (!(e instanceof ApiError)) console.error(e);
  return Response.json({ error: { code: err.code, message: err.message } }, { status: err.status, headers: CORS_HEADERS });
}

function cookieValue(req: Request, name: string): string | undefined {
  const raw = req.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
}

/**
 * API key via `Authorization: Bearer` or `x-api-key`. The web UI may use its
 * session cookie instead, but only with the custom `x-tollvex-client: web`
 * header, which a cross-site page cannot send without a CORS preflight we never grant
 * with credentials.
 */
export async function authenticate(req: Request): Promise<Caller> {
  const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const key = bearer ?? req.headers.get("x-api-key") ?? undefined;
  if (key) {
    const found = await userFromApiKey(key.trim());
    if (!found) throw new ApiError(401, "invalid_api_key", "API key is invalid or revoked");
    return found;
  }
  if (req.headers.get("x-tollvex-client") === "web") {
    const user = await userFromSessionToken(cookieValue(req, SESSION_COOKIE));
    if (user) return { user, apiKeyId: null };
  }
  throw new ApiError(401, "missing_api_key", "Send your key as `Authorization: Bearer tvx_...`");
}

export async function getBalance(userId: string): Promise<number> {
  const c = await db();
  const r = await c.execute({ sql: "SELECT balance_micros FROM users WHERE id = ?", args: [userId] });
  return Number(r.rows[0]?.balance_micros ?? 0);
}

type UsageRecord = {
  userId: string;
  apiKeyId: string | null;
  resource: string;
  kind: "tool" | "model";
  units: string;
  costMicros: number;
  status: "ok" | "error";
  error?: string;
  latencyMs: number;
};

const usageStmt = (id: string, u: UsageRecord) => ({
  sql: `INSERT INTO usage (id, user_id, api_key_id, resource, kind, units, cost_micros, status, error, latency_ms, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  args: [id, u.userId, u.apiKeyId, u.resource, u.kind, u.units, u.costMicros, u.status, u.error ?? null, u.latencyMs, now()],
});

export async function recordFailure(u: Omit<UsageRecord, "costMicros" | "status">) {
  const c = await db();
  await c.execute(usageStmt(newId(), { ...u, costMicros: 0, status: "error" }));
}

/**
 * Debits the caller and records usage in one transaction.
 * `allowNegative` is for token-billed calls that are already served.
 * Returns false when the balance was too low (strict mode only).
 */
export async function charge(
  u: Omit<UsageRecord, "status">,
  opts: { allowNegative?: boolean; sellerId?: string; usageId?: string } = {},
): Promise<{ ok: boolean; usageId: string }> {
  const c = await db();
  const usageId = opts.usageId ?? newId();
  const tx = await c.transaction("write");
  try {
    const r = await tx.execute({
      sql: opts.allowNegative
        ? "UPDATE users SET balance_micros = balance_micros - ? WHERE id = ?"
        : "UPDATE users SET balance_micros = balance_micros - ? WHERE id = ? AND balance_micros >= ?",
      args: opts.allowNegative ? [u.costMicros, u.userId] : [u.costMicros, u.userId, u.costMicros],
    });
    if (r.rowsAffected === 0) {
      await tx.rollback();
      return { ok: false, usageId };
    }
    const ts = now();
    await tx.execute({
      sql: "INSERT INTO ledger (id, user_id, delta_micros, reason, ref, created_at) VALUES (?, ?, ?, 'usage', ?, ?)",
      args: [newId(), u.userId, -u.costMicros, usageId, ts],
    });
    await tx.execute(usageStmt(usageId, { ...u, status: "ok" }));
    if (opts.sellerId) {
      const share = Math.floor(u.costMicros * SELLER_SHARE);
      await tx.execute({
        sql: "UPDATE users SET earnings_micros = earnings_micros + ? WHERE id = ?",
        args: [share, opts.sellerId],
      });
      await tx.execute({
        sql: "INSERT INTO ledger (id, user_id, delta_micros, reason, ref, created_at) VALUES (?, ?, ?, 'seller_earning', ?, ?)",
        args: [newId(), opts.sellerId, share, usageId, ts],
      });
    }
    await tx.commit();
    return { ok: true, usageId };
  } finally {
    tx.close();
  }
}

export function signPayload(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

async function callSeller(listing: SellerListing, input: Record<string, unknown>, requestId: string) {
  const body = JSON.stringify({ request_id: requestId, listing: listing.slug, input });
  const ts = String(Math.floor(Date.now() / 1000));
  const res = await safeFetch(listing.endpointUrl, {
    method: "POST",
    httpsOnly: true,
    timeoutMs: 30_000,
    headers: {
      "content-type": "application/json",
      "user-agent": "Tollvex-Gateway/0.1",
      "x-tollvex-request-id": requestId,
      "x-tollvex-timestamp": ts,
      "x-tollvex-signature": signPayload(listing.secret, ts, body),
    },
    body,
  });
  if (res.status < 200 || res.status >= 300) throw new Error(`seller endpoint returned HTTP ${res.status}`);
  try {
    return JSON.parse(res.body);
  } catch {
    return res.body;
  }
}

export type RunResult = {
  request_id: string;
  resource: string;
  output: unknown;
  cost_usd_micros: number;
  balance_usd_micros: number;
  latency_ms: number;
};

/** Run a listing for a caller. Failed calls are recorded but never charged. */
/** Looks up a live listing and validates input against its schema. */
export async function prepareRun(slug: string, rawInput: unknown): Promise<{ listing: Listing | SellerListing; input: Record<string, unknown> }> {
  const listing = await getListing(slug);
  if (!listing || listing.status !== "live") throw new ApiError(404, "not_found", `No live listing "${slug}"`);
  try {
    return { listing, input: validateInput(listing.inputSchema, rawInput) };
  } catch (e) {
    throw new ApiError(400, "invalid_input", (e as Error).message);
  }
}

/** Runs a listing without any billing. Throws the upstream error as-is. */
export async function executeListing(listing: Listing | SellerListing, input: Record<string, unknown>, requestId: string): Promise<unknown> {
  if (listing.firstParty) return BUILTIN_TOOLS.find((t) => t.slug === listing.slug)!.run(input);
  return callSeller(listing as SellerListing, input, requestId);
}

export async function runListing(caller: Caller, slug: string, rawInput: unknown): Promise<RunResult> {
  const { listing, input } = await prepareRun(slug, rawInput);

  const price = listing.priceMicros;
  if ((await getBalance(caller.user.id)) < price) {
    throw new ApiError(402, "insufficient_balance", "Balance too low for this call. Top up in the dashboard.");
  }

  const requestId = newId();
  const started = Date.now();
  const base = { userId: caller.user.id, apiKeyId: caller.apiKeyId, resource: slug, kind: "tool" as const, units: "1 call" };
  let output: unknown;
  try {
    output = await executeListing(listing, input, requestId);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await recordFailure({ ...base, error: message.slice(0, 500), latencyMs: Date.now() - started });
    throw new ApiError(502, "upstream_error", `${slug} failed: ${message} (not charged)`);
  }

  const latencyMs = Date.now() - started;
  const charged = await charge(
    { ...base, costMicros: price, latencyMs },
    { usageId: requestId, sellerId: listing.firstParty ? undefined : (listing as SellerListing).sellerId },
  );
  if (!charged.ok) throw new ApiError(402, "insufficient_balance", "Balance changed during the call; not charged, result withheld.");

  return {
    request_id: charged.usageId,
    resource: slug,
    output,
    cost_usd_micros: price,
    balance_usd_micros: await getBalance(caller.user.id),
    latency_ms: latencyMs,
  };
}

/**
 * Records a settled x402 payment exactly once (unique per network + tx).
 * Top-ups credit the user's balance; paid calls to seller listings credit the seller's share.
 */
export async function recordX402Payment(p: {
  kind: "call" | "topup";
  userId: string | null;
  resource: string;
  network: string;
  payer: string;
  amountMicros: number;
  tx: string;
  sellerId?: string;
}): Promise<{ id: string; duplicate: boolean }> {
  const c = await db();
  const id = newId();
  const ts = now();
  const tx = await c.transaction("write");
  try {
    const dup = await tx.execute({ sql: "SELECT id FROM payments WHERE network = ? AND tx = ?", args: [p.network, p.tx] });
    if (dup.rows.length) {
      await tx.rollback();
      return { id: String(dup.rows[0].id), duplicate: true };
    }
    await tx.execute({
      sql: "INSERT INTO payments (id, kind, user_id, resource, network, payer, amount_micros, tx, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      args: [id, p.kind, p.userId, p.resource, p.network, p.payer, p.amountMicros, p.tx, ts],
    });
    if (p.kind === "topup" && p.userId) {
      await tx.execute({ sql: "UPDATE users SET balance_micros = balance_micros + ? WHERE id = ?", args: [p.amountMicros, p.userId] });
      await tx.execute({
        sql: "INSERT INTO ledger (id, user_id, delta_micros, reason, ref, created_at) VALUES (?, ?, ?, 'x402_topup', ?, ?)",
        args: [newId(), p.userId, p.amountMicros, `${p.network}:${p.tx}`, ts],
      });
    }
    if (p.sellerId) {
      const share = Math.floor(p.amountMicros * SELLER_SHARE);
      await tx.execute({ sql: "UPDATE users SET earnings_micros = earnings_micros + ? WHERE id = ?", args: [share, p.sellerId] });
      await tx.execute({
        sql: "INSERT INTO ledger (id, user_id, delta_micros, reason, ref, created_at) VALUES (?, ?, ?, 'seller_earning', ?, ?)",
        args: [newId(), p.sellerId, share, id, ts],
      });
    }
    await tx.commit();
    return { id, duplicate: false };
  } finally {
    tx.close();
  }
}
