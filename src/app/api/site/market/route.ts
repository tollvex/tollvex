import { cardItem, listListings } from "@/lib/catalog";

/** What the prerendered market page cannot know: community listings and current ratings. */
export async function GET() {
  const all = await listListings();
  return Response.json(
    {
      listings: all.filter((l) => !l.firstParty).map(cardItem),
      ratings: Object.fromEntries(all.filter((l) => l.firstParty && l.rating).map((l) => [l.slug, l.rating])),
    },
    { headers: { "cache-control": "public, max-age=30" } },
  );
}
