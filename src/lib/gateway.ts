import "server-only";
import { createHmac } from "node:crypto";
import { BUILTIN_TOOLS } from "./tools";
import { getListing, type Listing, type SellerListing } from "./catalog";
import { db, newId, now } from "./db";
import { SESSION_COOKIE, userFromApiKey, userFromSessionToken, type User } from "./auth";
import { safeFetch } from "./net";
import { assertAiBudget, assertToolCall, QuotaError, quotaStatus, resetsAt, startOfUtcDay, type QuotaStatus } from "./quota";
import { validateInput } from "./schema";
import { cacheGet, cachePut } from "./cache";
import { toolAllowed, type KeyPolicy } from "./keys";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** `key` is set for API-key callers; session (web) callers have no key policy. */
export type Caller = { user: User; apiKeyId: string | null; key?: KeyPolicy };

/** Throws 403 when the caller's key may not use this tool. */
export function assertToolScope(caller: Caller, slug: string) {
  if (!toolAllowed(caller.key, slug)) {
    throw new ApiError(403, "scope_denied", `This API key is not allowed to use "${slug}". Change its allowed tools in the dashboard.`);
  }
}

/** Throws 403 when the caller's key may not use the models API. */
export function assertModelScope(caller: Caller) {
  if (caller.key && !caller.key.models) throw new ApiError(403, "scope_denied", "This API key is not allowed to use models. Change it in the dashboard.");
}

/** Throws 429 when `n` more calls would go over the key's own daily limit. One query, only for limited keys. */
export async function assertKeyLimit(caller: Caller, n = 1) {
  const limit = caller.key?.dailyLimit;
  if (!limit || !caller.apiKeyId) return;
  const c = await db();
  const r = await c.execute({
    sql: "SELECT COUNT(*) AS n FROM usage WHERE api_key_id = ? AND created_at >= ? AND status = 'ok'",
    args: [caller.apiKeyId, startOfUtcDay()],
  });
  const used = Number(r.rows[0].n);
  if (used + n > limit) {
    throw new ApiError(429, "key_limit_reached", `This API key's daily limit of ${limit} calls is reached (${used} used). Resets at ${resetsAt()}.`);
  }
}

export const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, x-api-key, mcp-protocol-version, mcp-session-id",
};

export function errorResponse(e: unknown): Response {
  const err =
    e instanceof ApiError
      ? e
      : e instanceof QuotaError
        ? new ApiError(429, "daily_limit_reached", e.message)
        : new ApiError(500, "internal_error", e instanceof Error ? e.message : "internal error");
  if (!(e instanceof ApiError) && !(e instanceof QuotaError)) console.error(e);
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

type UsageRecord = {
  userId: string;
  apiKeyId: string | null;
  resource: string;
  kind: "tool" | "model";
  units: string;
  /** Upstream AI cost in micro-USD (0 for plain tools); counts against the free AI limit. */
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

/** Records a successful call. Tollvex is free: nothing is debited, usage only counts toward daily limits. */
export async function recordUsage(u: Omit<UsageRecord, "status">, usageId = newId()): Promise<string> {
  const c = await db();
  await c.execute(usageStmt(usageId, { ...u, status: "ok" }));
  return usageId;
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
  /** Where the data comes from and under which license; keep it when you show or reuse the output. */
  attribution?: string;
  /** Set when the output came from the result cache; cache_age_s is how old it is. */
  cached?: true;
  cache_age_s?: number;
  /** The upstream is refusing or down; this is the last good result, cache_age_s old. */
  stale?: true;
  latency_ms: number;
  quota?: QuotaStatus;
};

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

const UPSTREAM_DOWN = /HTTP (408|425|429|5\d\d)|timeout|timed out|rate limit|quota|too many|fetch failed|network/i;

/**
 * Runs a listing, from the result cache when an identical first-party call is
 * fresh there. When the upstream is refusing or down, the last good result for
 * the same input is returned instead, marked stale. Other errors are thrown
 * as-is; errors are never cached.
 */
export async function executeListing(
  listing: Listing | SellerListing,
  input: Record<string, unknown>,
  requestId: string,
  userId: string,
): Promise<{ output: unknown; cachedAgeSeconds?: number; stale?: boolean }> {
  if (!listing.firstParty) return { output: await callSeller(listing as SellerListing, input, requestId) };
  const hit = await cacheGet(listing.slug, input);
  if (hit && !hit.stale) return { output: hit.output, cachedAgeSeconds: hit.ageSeconds };
  const tool = BUILTIN_TOOLS.find((t) => t.slug === listing.slug)!;
  try {
    const usedToday = tool.globalDailyLimit ? await assertSmallQuota(tool.slug, tool.globalDailyLimit, userId, tool.userDailyLimit) : 0;
    const output = await tool.run(input, { usedToday });
    await cachePut(listing.slug, input, output);
    return { output };
  } catch (e) {
    if (hit && UPSTREAM_DOWN.test(e instanceof Error ? `${e.name} ${e.message}` : String(e))) return { output: hit.output, cachedAgeSeconds: hit.ageSeconds, stale: true };
    throw e;
  }
}

/**
 * Some upstreams give a small free quota for the whole service (quantum hardware,
 * hardware random numbers). Uncached successful calls today, across all users,
 * must stay under the tool's global limit, and one user's under their share of it.
 */
async function assertSmallQuota(slug: string, limit: number, userId: string, userLimit?: number): Promise<number> {
  const c = await db();
  const r = await c.execute({
    sql: "SELECT COUNT(*) AS n, COALESCE(SUM(user_id = ?), 0) AS mine FROM usage WHERE resource = ? AND created_at >= ? AND status = 'ok' AND units NOT LIKE '%cached%'",
    args: [userId, slug, startOfUtcDay()],
  });
  if (userLimit && Number(r.rows[0].mine) >= userLimit) {
    throw new ApiError(429, "upstream_quota_reached", `${slug} runs on a small shared free quota, so each user gets ${userLimit} fresh calls a day and yours are used up. Resets at ${resetsAt()}.`);
  }
  if (Number(r.rows[0].n) >= limit) {
    throw new ApiError(429, "upstream_quota_reached", `${slug} has a small shared free quota upstream and it is used up for today. Resets at ${resetsAt()}.`);
  }
  return Number(r.rows[0].n);
}

/** A cache hit costs no AI tokens, so AI tools count nothing for it. */
const costOf = (listing: Listing, cached: boolean) => (cached ? 0 : (listing.aiCostMicros ?? 0));
const cacheFields = (age?: number, stale?: boolean) => (age === undefined ? {} : { cached: true as const, cache_age_s: age, ...(stale ? { stale: true as const } : {}) });

export const MAX_BATCH = 10;

export type BatchItem =
  | { index: number; tool: string; ok: true; request_id: string; output: unknown; attribution?: string; cached?: true; cache_age_s?: number; stale?: true; latency_ms: number }
  | { index: number; tool: string; ok: false; error: { code: string; message: string }; latency_ms: number };

/**
 * Runs up to MAX_BATCH tool calls in parallel. The whole batch must fit in the
 * caller's remaining daily limits; after that each call succeeds or fails on its
 * own. Quota is read once and usage is written in one round trip, which keeps a
 * full batch under the Workers per-request subrequest limit.
 */
export async function runBatch(caller: Caller, calls: { tool: string; input?: unknown }[]): Promise<{ results: BatchItem[]; quota: QuotaStatus }> {
  const [q, prepared] = await Promise.all([
    quotaStatus(caller.user.id),
    Promise.all(
      calls.map((c) =>
        Promise.resolve()
          .then(() => assertToolScope(caller, c.tool))
          .then(() => prepareRun(c.tool, c.input ?? {}))
          .then(
          (p) => ({ ok: true as const, ...p }),
          (e: unknown) => ({ ok: false as const, error: e instanceof ApiError ? e : new ApiError(400, "invalid_request", String(e)) }),
        ),
      ),
    ),
  ]);

  const plain = prepared.filter((p) => p.ok && !(p.listing.aiCostMicros ?? 0)).length;
  const ai = prepared.reduce((s, p) => s + (p.ok ? (p.listing.aiCostMicros ?? 0) : 0), 0);
  if (q.tool_calls.used + plain > q.tool_calls.limit) {
    throw new QuotaError(`This batch needs ${plain} tool calls but only ${Math.max(0, q.tool_calls.limit - q.tool_calls.used)} are left today. Resets at ${q.resets_at}.`);
  }
  await assertKeyLimit(caller, prepared.filter((p) => p.ok).length);
  if (ai > 0) {
    const left = Math.min(q.ai_usd_micros.limit - q.ai_usd_micros.used, q.claude_pool_usd_micros.limit - q.claude_pool_usd_micros.used);
    if (left < ai) throw new QuotaError(`Free AI limit for today is not enough for this batch. Resets at ${q.resets_at}.`);
  }

  const rows: ReturnType<typeof usageStmt>[] = [];
  const results = await Promise.all(
    prepared.map(async (p, index): Promise<BatchItem> => {
      const tool = calls[index].tool;
      if (!p.ok) return { index, tool, ok: false, error: { code: p.error.code, message: p.error.message }, latency_ms: 0 };
      const requestId = newId();
      const started = Date.now();
      const base = { userId: caller.user.id, apiKeyId: caller.apiKeyId, resource: tool, kind: "tool" as const, units: "1 call (batch)" };
      try {
        const { output, cachedAgeSeconds, stale } = await executeListing(p.listing, p.input, requestId, caller.user.id);
        const latency = Date.now() - started;
        const cached = cachedAgeSeconds !== undefined;
        rows.push(usageStmt(requestId, { ...base, units: cached ? "1 call (batch, cached)" : base.units, costMicros: costOf(p.listing, cached), status: "ok", latencyMs: latency }));
        return { index, tool, ok: true, request_id: requestId, output, ...(p.listing.attribution ? { attribution: p.listing.attribution } : {}), ...cacheFields(cachedAgeSeconds, stale), latency_ms: latency };
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const latency = Date.now() - started;
        if (e instanceof ApiError) return { index, tool, ok: false, error: { code: e.code, message }, latency_ms: latency };
        rows.push(usageStmt(newId(), { ...base, costMicros: 0, status: "error", error: message.slice(0, 500), latencyMs: latency }));
        return { index, tool, ok: false, error: { code: "upstream_error", message: `${tool} failed: ${message}` }, latency_ms: latency };
      }
    }),
  );
  if (rows.length) await (await db()).batch(rows, "write");

  // Quota after the batch, computed locally instead of a second read.
  const costs = results.filter((r) => r.ok).map((r) => {
    const p = prepared[r.index];
    return { cost: p.ok ? costOf(p.listing, "cached" in r && !!r.cached) : 0, claude: r.tool.startsWith("skill.") };
  });
  const sum = (xs: { cost: number }[]) => xs.reduce((s, x) => s + x.cost, 0);
  return {
    results,
    quota: {
      ...q,
      tool_calls: { ...q.tool_calls, used: q.tool_calls.used + costs.filter((c) => !c.cost).length },
      ai_usd_micros: { ...q.ai_usd_micros, used: q.ai_usd_micros.used + sum(costs) },
      claude_pool_usd_micros: { ...q.claude_pool_usd_micros, used: q.claude_pool_usd_micros.used + sum(costs.filter((c) => c.claude)) },
    },
  };
}

/** Run a listing for a caller, within the free daily limits. Failed calls do not count. */
export async function runListing(caller: Caller, slug: string, rawInput: unknown, opts: { quota?: boolean } = {}): Promise<RunResult> {
  assertToolScope(caller, slug);
  const { listing, input } = await prepareRun(slug, rawInput);
  await assertKeyLimit(caller);

  // AI-backed tools (Claude skills) count their upstream cost against the AI limit; all others count as one call.
  const aiCost = listing.aiCostMicros ?? 0;
  if (aiCost > 0) await assertAiBudget(caller.user.id, true, aiCost);
  else await assertToolCall(caller.user.id);

  const requestId = newId();
  const started = Date.now();
  const base = { userId: caller.user.id, apiKeyId: caller.apiKeyId, resource: slug, kind: "tool" as const, units: "1 call" };
  let output: unknown;
  let cachedAgeSeconds: number | undefined;
  let stale: boolean | undefined;
  try {
    ({ output, cachedAgeSeconds, stale } = await executeListing(listing, input, requestId, caller.user.id));
  } catch (e) {
    if (e instanceof ApiError) throw e;
    const message = e instanceof Error ? e.message : String(e);
    await recordFailure({ ...base, error: message.slice(0, 500), latencyMs: Date.now() - started });
    throw new ApiError(502, "upstream_error", `${slug} failed: ${message}`);
  }

  const latencyMs = Date.now() - started;
  const cached = cachedAgeSeconds !== undefined;
  await recordUsage({ ...base, units: cached ? "1 call (cached)" : base.units, costMicros: costOf(listing, cached), latencyMs }, requestId);
  return {
    request_id: requestId,
    resource: slug,
    output,
    ...(listing.attribution ? { attribution: listing.attribution } : {}),
    ...cacheFields(cachedAgeSeconds, stale),
    latency_ms: latencyMs,
    // The playground skips this read to stay under the Workers subrequest limit.
    ...(opts.quota === false ? {} : { quota: await quotaStatus(caller.user.id) }),
  };
}
