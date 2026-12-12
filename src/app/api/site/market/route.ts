import { cardItem, listListings } from "@/lib/catalog";
import { listServices } from "@/lib/services";

/** What the prerendered market page cannot know: community listings, services and current ratings. */
export async function GET() {
  const [all, services] = await Promise.all([listListings(), listServices()]);
  return Response.json(
    {
      listings: all.filter((l) => !l.firstParty).map(cardItem),
      services: services.map(({ slug, name, provider, category, summary, price, turnaround, completed }) => ({ slug, name, provider, category, summary, price, turnaround, completed })),
      ratings: Object.fromEntries(all.filter((l) => l.firstParty && l.rating).map((l) => [l.slug, l.rating])),
    },
    { headers: { "cache-control": "public, max-age=30" } },
  );
}
