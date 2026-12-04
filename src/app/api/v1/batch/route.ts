import { ApiError, authenticate, CORS_HEADERS, errorResponse, MAX_BATCH, runBatch } from "@/lib/gateway";

/**
 * Runs several tools in one request, in parallel.
 * Body: {"calls": [{"tool": "weather.current", "input": {...}}, ...]} (at most MAX_BATCH).
 * Each result has `ok`; one failing call does not fail the others.
 */
export async function POST(req: Request) {
  try {
    const caller = await authenticate(req);
    let body: { calls?: unknown };
    try {
      body = await req.json();
    } catch {
      throw new ApiError(400, "invalid_json", 'Body must be JSON: {"calls": [{"tool": "...", "input": {...}}]}');
    }
    const calls = body?.calls;
    if (!Array.isArray(calls) || calls.length === 0) throw new ApiError(400, "invalid_request", '"calls" must be a non-empty array');
    if (calls.length > MAX_BATCH) throw new ApiError(400, "batch_too_large", `At most ${MAX_BATCH} calls per batch`);
    for (const [i, c] of calls.entries()) {
      if (!c || typeof c !== "object" || typeof (c as { tool?: unknown }).tool !== "string") {
        throw new ApiError(400, "invalid_request", `calls[${i}] must be {"tool": "<slug>", "input": {...}}`);
      }
    }
    const out = await runBatch(caller, calls as { tool: string; input?: unknown }[]);
    return Response.json(out, { headers: CORS_HEADERS });
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
