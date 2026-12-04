import { getListingDetail, toolJson, toPublic } from "@/lib/catalog";
import { ApiError, CORS_HEADERS, errorResponse } from "@/lib/gateway";

export async function GET(_req: Request, ctx: RouteContext<"/api/v1/tools/[slug]">) {
  try {
    const { slug } = await ctx.params;
    const l = await getListingDetail(slug);
    if (!l || l.status !== "live") throw new ApiError(404, "not_found", `No live listing "${slug}"`);
    return Response.json({ data: toolJson(toPublic(l)) }, { headers: CORS_HEADERS });
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
