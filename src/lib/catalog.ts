import "server-only";
import { BUILTIN_TOOLS } from "./tools";
import { isAvailable } from "./tools/shared";
import { db } from "./db";
import { ratingOf, ratingSummaries, verifiedSlugs, verifiedStats, type Rating, type VerifiedStats } from "./reviews";
import type { Kind } from "./categories";
import type { InputSchema } from "./schema";

export type Listing = {
  slug: string;
  name: string;
  kind: Kind;
  category: string;
  summary: string;
  description: string;
  /** Set on AI skills: worst-case Claude cost per call, counted against the free AI limit. */
  aiCostMicros?: number;
  attribution?: string;
  /** First-party tools: what the upstream free plan allows or cannot do. */
  limits?: string;
  /** First-party tools: a shared daily cap across all users (small upstream quota). */
  globalDailyLimit?: number;
  userDailyLimit?: number;
  seller: string;
  firstParty: boolean;
  upstream: string | null;
  inputSchema: InputSchema;
  example: Record<string, unknown>;
  status: "live" | "paused";
  /** Average of user reviews, null when there are none. */
  rating?: Rating | null;
  /** User listings only: meets the computed verified bar (see reviews.ts). */
  verified?: boolean;
};

/** Seller listing with private fields, for the gateway and the owner only. */
export type SellerListing = Listing & {
  id: string;
  sellerId: string;
  endpointUrl: string;
  secret: string;
  createdAt: number;
};

export { CATEGORIES_CLIENT as CATEGORIES } from "./categories";
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,30}\.[a-z0-9][a-z0-9-]{1,30}$/;

/** First-party tools only. Needs no database, so static pages can be prerendered from it. */
export const builtins = (): Listing[] => BUILTIN_TOOLS.filter(isAvailable).map((t) => ({
  slug: t.slug,
  name: t.name,
  kind: t.kind,
  category: t.category,
  summary: t.summary,
  description: t.description,
  aiCostMicros: t.aiCostMicros,
  attribution: t.attribution,
  limits: t.limits,
  globalDailyLimit: t.globalDailyLimit,
  userDailyLimit: t.userDailyLimit,
  seller: "Tollvex",
  firstParty: true,
  upstream: t.upstream,
  inputSchema: t.inputSchema,
  example: t.example,
  status: "live",
}));

/** What a market card needs. The whole catalog goes to the browser in this shape, so keep it small. */
export type CardItem = Pick<Listing, "slug" | "name" | "kind" | "category" | "summary" | "seller" | "upstream" | "aiCostMicros" | "rating" | "verified">;
export const cardItem = (l: Listing): CardItem => ({
  slug: l.slug,
  name: l.name,
  kind: l.kind,
  category: l.category,
  summary: l.summary,
  seller: l.seller,
  upstream: l.upstream,
  ...(l.aiCostMicros ? { aiCostMicros: l.aiCostMicros } : {}),
  ...(l.rating ? { rating: l.rating } : {}),
  ...(l.verified ? { verified: true } : {}),
});

type Row = Record<string, string | number | null>;

function fromRow(r: Row): SellerListing {
  return {
    id: String(r.id),
    slug: String(r.slug),
    name: String(r.name),
    kind: "api",
    category: String(r.category),
    summary: String(r.summary),
    description: String(r.description ?? ""),
    seller: String(r.seller_email ?? "").replace(/@.*/, ""),
    firstParty: false,
    upstream: null,
    inputSchema: JSON.parse(String(r.input_schema)),
    example: JSON.parse(String(r.example_input)),
    status: r.status === "paused" ? "paused" : "live",
    sellerId: String(r.seller_id),
    endpointUrl: String(r.endpoint_url),
    secret: String(r.secret),
    createdAt: Number(r.created_at),
  };
}

const SELECT = `SELECT l.*, u.email AS seller_email FROM listings l JOIN users u ON u.id = l.seller_id`;

export function toPublic(l: Listing | SellerListing): Listing {
  const { slug, name, kind, category, summary, description, aiCostMicros, attribution, limits, globalDailyLimit, userDailyLimit, seller, firstParty, upstream, inputSchema, example, status, rating, verified } = l;
  return { slug, name, kind, category, summary, description, aiCostMicros, attribution, limits, globalDailyLimit, userDailyLimit, seller, firstParty, upstream, inputSchema, example, status, rating, verified };
}

/** Public JSON shape of a tool, shared by the list and single-tool endpoints. */
export const toolJson = (t: Listing) => ({
  slug: t.slug,
  name: t.name,
  kind: t.kind,
  category: t.category,
  summary: t.summary,
  description: t.description,
  seller: t.seller,
  free: true,
  rating: t.rating ?? null,
  ...(t.firstParty ? {} : { verified: !!t.verified }),
  ...(t.attribution ? { attribution: t.attribution } : {}),
  ...(t.limits ? { upstream_limits: t.limits } : {}),
  ...(t.globalDailyLimit ? { shared_daily_cap: t.globalDailyLimit } : {}),
  ...(t.userDailyLimit ? { user_daily_cap: t.userDailyLimit } : {}),
  input_schema: t.inputSchema,
  example_input: t.example,
});

export type ListingFilter = { category?: string; kind?: string; q?: string };

/**
 * In-memory filter. Results that contain every query word come first, then
 * those that contain at least one, so a loose query still finds something.
 */
export function filterListings(list: Listing[], filter: ListingFilter = {}): Listing[] {
  let all = list;
  if (filter.kind) all = all.filter((l) => l.kind === filter.kind);
  if (filter.category) all = all.filter((l) => l.category === filter.category);
  if (filter.q) {
    const words = filter.q.toLowerCase().split(/\s+/).filter(Boolean);
    const scored = all
      .map((l) => {
        const hay = `${l.slug} ${l.name} ${l.summary} ${l.description} ${l.category} ${l.kind} ${l.upstream ?? ""}`.toLowerCase();
        return { l, hits: words.filter((w) => hay.includes(w)).length };
      })
      .filter((x) => x.hits > 0);
    const full = scored.filter((x) => x.hits === words.length);
    all = (full.length ? full : scored.sort((a, b) => b.hits - a.hits)).map((x) => x.l);
  }
  return all;
}

/** The full public catalog is the same for every visitor, so each isolate reuses it briefly instead of three DB queries per page. */
const LIST_TTL_MS = 30_000;
let listCache: { at: number; data: Promise<Listing[]> } | null = null;

async function loadListings(): Promise<Listing[]> {
  const c = await db();
  const [r, ratings, verified] = await Promise.all([c.execute(`${SELECT} WHERE l.status = 'live' ORDER BY l.created_at DESC`), ratingSummaries(), verifiedSlugs()]);
  return [...builtins(), ...r.rows.map((row) => toPublic(fromRow(row as unknown as Row)))].map((l) => ({
    ...l,
    rating: ratings.get(l.slug) ?? null,
    ...(l.firstParty ? {} : { verified: verified.has(l.slug) }),
  }));
}

export async function listListings(filter: ListingFilter = {}): Promise<Listing[]> {
  if (!listCache || Date.now() - listCache.at > LIST_TTL_MS) {
    const data = loadListings();
    listCache = { at: Date.now(), data };
    data.catch(() => {
      if (listCache?.data === data) listCache = null;
    });
  }
  return filterListings(await listCache.data, filter);
}

export async function getListing(slug: string): Promise<Listing | SellerListing | null> {
  const b = builtins().find((l) => l.slug === slug);
  if (b) return b;
  const c = await db();
  const r = await c.execute({ sql: `${SELECT} WHERE l.slug = ?`, args: [slug] });
  return r.rows[0] ? fromRow(r.rows[0] as unknown as Row) : null;
}

/** getListing plus its rating and, for user listings, the verified numbers. For pages and the public API, not the hot path. */
export async function getListingDetail(slug: string): Promise<((Listing | SellerListing) & { verifiedStats?: VerifiedStats }) | null> {
  const l = await getListing(slug);
  if (!l) return null;
  const [rating, stats] = await Promise.all([ratingOf(slug), "sellerId" in l ? verifiedStats(slug, l.sellerId) : Promise.resolve(undefined)]);
  return { ...l, rating, ...(stats ? { verified: stats.verified, verifiedStats: stats } : {}) };
}

export async function listingsBySeller(sellerId: string): Promise<SellerListing[]> {
  const c = await db();
  const r = await c.execute({ sql: `${SELECT} WHERE l.seller_id = ? ORDER BY l.created_at DESC`, args: [sellerId] });
  return r.rows.map((row) => fromRow(row as unknown as Row));
}

export const isBuiltinSlug = (slug: string) => BUILTIN_TOOLS.some((b) => b.slug === slug);
