import type { Metadata } from "next";
import Link from "next/link";
import { CATEGORIES, listListings } from "@/lib/catalog";
import { ListingCard } from "@/components/listing-card";
import { Eyebrow } from "@/components/ui";

export const metadata: Metadata = { title: "Market" };

export default async function Market({ searchParams }: PageProps<"/market">) {
  const sp = await searchParams;
  const category = typeof sp.category === "string" ? sp.category : undefined;
  const q = typeof sp.q === "string" ? sp.q : undefined;
  const tools = await listListings({ category, q });

  const chip = (label: string, value?: string) => {
    const active = category === value;
    const params = new URLSearchParams();
    if (value) params.set("category", value);
    if (q) params.set("q", q);
    return (
      <Link
        key={label}
        href={`/market${params.size ? `?${params}` : ""}`}
        className={`rounded-full border px-3 py-1 text-sm ${active ? "border-toll bg-toll-soft text-toll" : "border-line text-muted hover:text-fg"}`}
      >
        {label}
      </Link>
    );
  };

  return (
    <div className="mx-auto max-w-6xl px-6 py-14">
      <Eyebrow>Market</Eyebrow>
      <h1 className="mt-3 text-4xl font-semibold tracking-tight">Tools your agent can call</h1>
      <p className="mt-3 text-muted">Prices are per successful call. Failed calls are not charged.</p>

      <form className="mt-8 flex flex-col gap-4 md:flex-row md:items-center">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search tools…"
          className="h-10 w-full rounded-md border border-line bg-surface px-3 text-sm outline-none focus:border-toll md:max-w-xs"
        />
        {category && <input type="hidden" name="category" value={category} />}
        <div className="flex flex-wrap gap-2">
          {chip("All")}
          {CATEGORIES.map((c) => chip(c, c))}
        </div>
      </form>

      {tools.length ? (
        <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {tools.map((l) => (
            <ListingCard key={l.slug} l={l} />
          ))}
        </div>
      ) : (
        <p className="mt-16 text-center text-muted">Nothing matches yet.</p>
      )}
    </div>
  );
}
