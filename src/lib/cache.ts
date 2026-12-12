import "server-only";
import { createHash } from "node:crypto";

/**
 * Result cache for first-party tools, on the Cloudflare Cache API (free, per
 * data center). Identical input within the TTL returns the stored output
 * instead of calling the upstream again: faster for agents, kinder to the
 * free public APIs Tollvex relies on. Not available in local Node dev, where
 * every call goes upstream.
 *
 * TTLs are in seconds; tools missing here (or 0) are never cached, for example
 * local utilities, live checks and positions that change by the second.
 */
const TTL: Record<string, number> = {
  // geo and weather
  "weather.current": 600,
  "weather.forecast": 1800,
  "air.quality": 600,
  "earthquakes.recent": 300,
  "sun.times": 3600,
  "geo.search": 86_400,
  "geo.reverse": 86_400,
  "country.info": 86_400,
  "holidays.list": 86_400,
  "zip.lookup": 86_400,
  // finance
  "crypto.price": 60,
  "crypto.ticker": 60,
  "fx.rates": 3600,
  "fx.convert": 3600,
  "fx.history": 86_400,
  "defi.chains": 600,
  "defi.protocol": 600,
  "macro.indicator": 21_600,
  "treasury.rates": 21_600,
  "polymarket.markets": 300,
  // dev
  "npm.package": 3600,
  "npm.search": 3600,
  "pypi.package": 3600,
  "crates.package": 3600,
  "osv.vulns": 3600,
  "github.repo": 1800,
  "github.repos": 1800,
  "stackoverflow.search": 3600,
  "hf.models": 3600,
  // web
  "dns.lookup": 300,
  "ip.lookup": 3600,
  "rdap.domain": 3600,
  "feed.read": 600,
  "web.read": 900,
  "web.links": 900,
  "web.metadata": 900,
  // search and science
  "wikipedia.search": 3600,
  "wikipedia.trending": 3600,
  "wikidata.search": 3600,
  "hn.search": 600,
  "hn.top": 300,
  "openlibrary.search": 86_400,
  "arxiv.search": 3600,
  "crossref.works": 3600,
  "openalex.works": 3600,
  "pubmed.search": 3600,
  "clinicaltrials.search": 3600,
  "fda.drug_label": 86_400,
  "food.product": 86_400,
  "dictionary.define": 86_400,
  // multi-step runs and AI skills (a hit costs no Claude tokens)
  "run.package_health": 600,
  "run.domain_audit": 600,
  "run.paper_scan": 600,
  "run.city_brief": 600,
  "run.market_snapshot": 120,
  "skill.classify": 3600,
  "skill.extract": 3600,
  // gov / culture / more
  "sec.company": 86_400,
  "sec.filings": 1800,
  "sec.financials": 21_600,
  "nws.alerts": 300,
  "federalregister.search": 3600,
  "nasa.events": 1800,
  "nasa.images": 86_400,
  "fred.series": 21_600,
  "met.artworks": 86_400,
  "openverse.images": 86_400,
  "gbif.species": 86_400,
  "wikipedia.onthisday": 21_600,
  "zenodo.search": 3600,
  "endoflife.product": 21_600,
  "depsdev.package": 3600,
  "rubygems.package": 3600,
  "go.module": 3600,
  "maven.search": 3600,
  "nuget.package": 3600,
  "packagist.package": 3600,
  "carbon.intensity_uk": 900,
  "wayback.lookup": 3600,
  "web.robots": 900,
  "web.headers": 300,
  "web.sitemap": 900,
  "email.validate": 3600,
  "skill.translate": 3600,
  "skill.summarize_url": 3600,
  "skill.research_brief": 3600,
};

/** Tools may declare their own TTL; set once by the tools index to avoid an import cycle. */
const declared = new Map<string, number>();
export const declareCacheTtl = (slug: string, seconds: number) => void declared.set(slug, seconds);

export const cacheTtl = (slug: string) => TTL[slug] ?? declared.get(slug) ?? 0;

/**
 * How long a result is kept after its TTL, only to answer while the upstream is refusing or down
 * (the caller sees stale: true and its age). Spoonacular's terms cap caching at one hour.
 */
const keepSeconds = (slug: string) => (slug.startsWith("spoonacular.") ? cacheTtl(slug) : Math.min(86_400, Math.max(cacheTtl(slug), cacheTtl(slug) * 6)));

/** JSON with sorted keys, so {a,b} and {b,a} share one cache entry. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

function store(): Cache | null {
  const c = (globalThis as unknown as { caches?: { default?: Cache } }).caches;
  return c?.default ?? null;
}

const keyOf = (slug: string, input: Record<string, unknown>) =>
  `https://tollvex.com/__tool-cache/v2/${slug}/${createHash("sha256").update(canonical(input)).digest("hex")}`;

export type CacheHit = { output: unknown; ageSeconds: number; stale: boolean };

export async function cacheGet(slug: string, input: Record<string, unknown>): Promise<CacheHit | null> {
  const s = store();
  if (!s || !cacheTtl(slug)) return null;
  try {
    const res = await s.match(keyOf(slug, input));
    if (!res) return null;
    const storedAt = Number(res.headers.get("x-tollvex-stored-at"));
    const ageSeconds = storedAt ? Math.max(0, Math.round((Date.now() - storedAt) / 1000)) : 0;
    return { output: await res.json(), ageSeconds, stale: ageSeconds > cacheTtl(slug) };
  } catch {
    return null;
  }
}

export async function cachePut(slug: string, input: Record<string, unknown>, output: unknown): Promise<void> {
  const s = store();
  const ttl = cacheTtl(slug);
  if (!s || !ttl) return;
  try {
    await s.put(
      keyOf(slug, input),
      new Response(JSON.stringify(output), {
        headers: { "content-type": "application/json", "cache-control": `public, max-age=${keepSeconds(slug)}`, "x-tollvex-stored-at": String(Date.now()) },
      }),
    );
  } catch {
    /* a failed cache write never fails the call */
  }
}
