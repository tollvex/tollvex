import { getSessionUser } from "@/lib/auth";
import { getListing } from "@/lib/catalog";
import { listReviews, ratingOf, reviewEligibility } from "@/lib/reviews";

/** Reviews and the viewer's own state for a (prerendered) tool page. */
export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const l = await getListing(slug);
  if (!l || l.status !== "live") return Response.json({ error: "not_found" }, { status: 404 });
  const user = await getSessionUser();
  const [{ reviews, breakdown }, rating, eligibility] = await Promise.all([
    listReviews(slug, user?.id),
    ratingOf(slug),
    user ? reviewEligibility(user.id, slug, "sellerId" in l ? l.sellerId : undefined) : Promise.resolve(null),
  ]);
  return Response.json({ signedIn: !!user, reviews, breakdown, rating, eligibility }, { headers: { "cache-control": "private, no-store" } });
}
