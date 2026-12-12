import { baseUrl } from "@/lib/base-url";
import { ApiError, CORS_HEADERS, errorResponse } from "@/lib/gateway";
import { getService, serviceJson } from "@/lib/services";

export async function GET(_req: Request, ctx: RouteContext<"/api/v1/services/[slug]">) {
  try {
    const { slug } = await ctx.params;
    const found = await getService(slug);
    if (!found) throw new ApiError(404, "not_found", `No live service "${slug}"`);
    return Response.json({ data: serviceJson(found.service, await baseUrl()) }, { headers: CORS_HEADERS });
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
