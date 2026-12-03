import { ApiError, authenticate, CORS_HEADERS, errorResponse, runListing } from "@/lib/gateway";

/** Runs a tool for an authenticated caller. Free, within the daily limits. */
export async function POST(req: Request, ctx: RouteContext<"/api/v1/tools/[slug]/run">) {
  try {
    const { slug } = await ctx.params;
    const caller = await authenticate(req);
    let body: { input?: unknown };
    try {
      body = await req.json();
    } catch {
      throw new ApiError(400, "invalid_json", 'Body must be JSON: {"input": {...}}');
    }
    return Response.json(await runListing(caller, slug, body?.input), { headers: CORS_HEADERS });
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
