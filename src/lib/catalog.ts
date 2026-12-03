import "server-only";
import { BUILTIN_TOOLS } from "./builtin-tools";
import { db } from "./db";
import type { InputSchema } from "./schema";

export type Listing = {
  slug: string;
  name: string;
  category: string;
  summary: string;
  description: string;
  priceMicros: number;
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

const builtins: Listing[] = BUILTIN_TOOLS.map((t) => ({
  slug: t.slug,
  name: t.name,
  category: t.category,
  summary: t.summary,
  description: t.description,
  priceMicros: t.priceMicros,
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
    category: String(r.category),
    summary: String(r.summary),
    description: String(r.description ?? ""),
    priceMicros: Number(r.price_micros),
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
  const { slug, name, category, summary, description, priceMicros, seller, firstParty, upstream, inputSchema, example, status } = l;
  return { slug, name, category, summary, description, priceMicros, seller, firstParty, upstream, inputSchema, example, status };
}

export async function listListings(filter: { category?: string; q?: string } = {}): Promise<Listing[]> {
  const c = await db();
  const r = await c.execute(`${SELECT} WHERE l.status = 'live' ORDER BY l.created_at DESC`);
  let all = [...builtins, ...r.rows.map((row) => toPublic(fromRow(row as unknown as Row)))];
  if (filter.category) all = all.filter((l) => l.category === filter.category);
  if (filter.q) {
    const needle = filter.q.toLowerCase();
    all = all.filter((l) => `${l.slug} ${l.name} ${l.summary} ${l.category}`.toLowerCase().includes(needle));
  }
  return all;
}

export async function getListing(slug: string): Promise<Listing | SellerListing | null> {
  const b = builtins.find((l) => l.slug === slug);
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

export const isBuiltinSlug = (slug: string) => builtins.some((b) => b.slug === slug);
