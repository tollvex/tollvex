import { ApiError, assertToolScope, authenticate, CORS_HEADERS, errorResponse } from "@/lib/gateway";
import { REQUEST_SCOPE, requestService } from "@/lib/services";

/** Sends the caller's request to the provider, who answers at the caller's account email. */
export async function POST(req: Request, ctx: RouteContext<"/api/v1/services/[slug]/requests">) {
  try {
    const caller = await authenticate(req);
    assertToolScope(caller, REQUEST_SCOPE);
    const body = (await req.json().catch(() => null)) as { message?: unknown } | null;
    if (!body) throw new ApiError(400, "invalid_json", 'Body must be JSON: {"message": "..."}');
    const r = await requestService(caller.user, (await ctx.params).slug, body.message);
    return Response.json({ request_id: r.id, status: "open", service: r.service, provider: r.provider, answer_by_email_to: caller.user.email }, { status: 201, headers: CORS_HEADERS });
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
