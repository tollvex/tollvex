import { getListing } from "@/lib/catalog";
import { ApiError, CORS_HEADERS, errorResponse } from "@/lib/gateway";
import { listReviews, ratingOf } from "@/lib/reviews";

/** Public: a tool's rating, its 1-5 star breakdown and the latest reviews (authors masked). */
export async function GET(req: Request, ctx: RouteContext<"/api/v1/tools/[slug]/reviews">) {
  try {
    const { slug } = await ctx.params;
    const l = await getListing(slug);
    if (!l || l.status !== "live") throw new ApiError(404, "not_found", `No live listing "${slug}"`);
    const limit = Math.min(100, Math.max(1, Number(new URL(req.url).searchParams.get("limit")) || 20));
    const [rating, { reviews, breakdown }] = await Promise.all([ratingOf(slug), listReviews(slug, undefined, limit)]);
    return Response.json(
      {
        slug,
        rating,
        breakdown: Object.fromEntries(breakdown.map((n, i) => [String(i + 1), n])),
        data: reviews.map((r) => ({ rating: r.rating, body: r.body, author: r.author, created_at: new Date(r.createdAt).toISOString(), updated_at: new Date(r.updatedAt).toISOString() })),
      },
      { headers: CORS_HEADERS },
    );
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
