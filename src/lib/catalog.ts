import "server-only";
import { BUILTIN_TOOLS } from "./tools";
import { isAvailable } from "./tools/shared";
import { db } from "./db";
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
  seller: string;
  firstParty: boolean;
  upstream: string | null;
  inputSchema: InputSchema;
  example: Record<string, unknown>;
  status: "live" | "paused";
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

const builtins = (): Listing[] => BUILTIN_TOOLS.filter(isAvailable).map((t) => ({
  slug: t.slug,
  name: t.name,
  kind: t.kind,
  category: t.category,
  summary: t.summary,
  description: t.description,
  aiCostMicros: t.aiCostMicros,
  attribution: t.attribution,
  seller: "Tollvex",
  firstParty: true,
  upstream: t.upstream,
  inputSchema: t.inputSchema,
  example: t.example,
  status: "live",
}));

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
  const { slug, name, kind, category, summary, description, aiCostMicros, attribution, seller, firstParty, upstream, inputSchema, example, status } = l;
  return { slug, name, kind, category, summary, description, aiCostMicros, attribution, seller, firstParty, upstream, inputSchema, example, status };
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
  ...(t.attribution ? { attribution: t.attribution } : {}),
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

export async function listListings(filter: ListingFilter = {}): Promise<Listing[]> {
  const c = await db();
  const r = await c.execute(`${SELECT} WHERE l.status = 'live' ORDER BY l.created_at DESC`);
  return filterListings([...builtins(), ...r.rows.map((row) => toPublic(fromRow(row as unknown as Row)))], filter);
}

export async function getListing(slug: string): Promise<Listing | SellerListing | null> {
  const b = builtins().find((l) => l.slug === slug);
  if (b) return b;
  const c = await db();
  const r = await c.execute({ sql: `${SELECT} WHERE l.slug = ?`, args: [slug] });
  return r.rows[0] ? fromRow(r.rows[0] as unknown as Row) : null;
}

export async function listingsBySeller(sellerId: string): Promise<SellerListing[]> {
  const c = await db();
  const r = await c.execute({ sql: `${SELECT} WHERE l.seller_id = ? ORDER BY l.created_at DESC`, args: [sellerId] });
  return r.rows.map((row) => fromRow(row as unknown as Row));
}

export const isBuiltinSlug = (slug: string) => BUILTIN_TOOLS.some((b) => b.slug === slug);
