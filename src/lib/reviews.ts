import "server-only";
import { db, newId, now } from "./db";

/*
 * Ratings and reviews. Only someone who has called a tool successfully can
 * review it (one review per person per tool, editable), and a seller cannot
 * review their own listing, so every review comes from real use.
 *
 * "Verified" on a user listing is computed, never granted by hand: the seller's
 * email is verified and, over the last 7 days, the listing served at least
 * VERIFIED_MIN_CALLS calls with a success rate of VERIFIED_MIN_SUCCESS or more.
 */

export const VERIFIED_MIN_CALLS = 20;
export const VERIFIED_MIN_SUCCESS = 0.95;
const VERIFIED_WINDOW_MS = 7 * 86_400_000;
export const REVIEW_MAX = 1000;

export type Rating = { average: number; count: number };
export type Review = { id: string; rating: number; body: string; author: string; mine: boolean; createdAt: number; updatedAt: number };

/** "ada.lovelace@x.com" → "ad…" : enough to tell reviewers apart, never the address. */
const maskAuthor = (email: string) => `${email.replace(/@.*/, "").slice(0, 2)}…`;

const round1 = (n: number) => Math.round(n * 10) / 10;

export async function ratingSummaries(): Promise<Map<string, Rating>> {
  const c = await db();
  const r = await c.execute("SELECT slug, AVG(rating) AS avg, COUNT(*) AS n FROM reviews GROUP BY slug");
  return new Map(r.rows.map((x) => [String(x.slug), { average: round1(Number(x.avg)), count: Number(x.n) }]));
}

export async function ratingOf(slug: string): Promise<Rating | null> {
  const c = await db();
  const r = await c.execute({ sql: "SELECT AVG(rating) AS avg, COUNT(*) AS n FROM reviews WHERE slug = ?", args: [slug] });
  const n = Number(r.rows[0]?.n ?? 0);
  return n ? { average: round1(Number(r.rows[0].avg)), count: n } : null;
}

export async function listReviews(slug: string, viewerId?: string, limit = 50): Promise<{ reviews: Review[]; breakdown: number[] }> {
  const c = await db();
  const [rows, dist] = await c.batch(
    [
      {
        sql: `SELECT r.id, r.rating, r.body, r.user_id, r.created_at, r.updated_at, u.email FROM reviews r JOIN users u ON u.id = r.user_id
              WHERE r.slug = ? ORDER BY r.updated_at DESC LIMIT ?`,
        args: [slug, limit],
      },
      { sql: "SELECT rating, COUNT(*) AS n FROM reviews WHERE slug = ? GROUP BY rating", args: [slug] },
    ],
    "read",
  );
  const breakdown = [0, 0, 0, 0, 0];
  for (const d of dist.rows) breakdown[Number(d.rating) - 1] = Number(d.n);
  return {
    breakdown,
    reviews: rows.rows.map((r) => ({
      id: String(r.id),
      rating: Number(r.rating),
      body: String(r.body ?? ""),
      author: maskAuthor(String(r.email)),
      mine: !!viewerId && r.user_id === viewerId,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    })),
  };
}

export type ReviewEligibility = { ok: true; existing: { rating: number; body: string } | null } | { ok: false; reason: string };

export async function reviewEligibility(userId: string, slug: string, sellerId?: string): Promise<ReviewEligibility> {
  if (sellerId && sellerId === userId) return { ok: false, reason: "You can't review your own listing." };
  const c = await db();
  const [used, mine] = await c.batch(
    [
      { sql: "SELECT 1 FROM usage WHERE user_id = ? AND resource = ? AND status = 'ok' LIMIT 1", args: [userId, slug] },
      { sql: "SELECT rating, body FROM reviews WHERE user_id = ? AND slug = ?", args: [userId, slug] },
    ],
    "read",
  );
  if (!used.rows.length) return { ok: false, reason: "Run this tool successfully once (Try it, the API or MCP) to review it." };
  const m = mine.rows[0];
  return { ok: true, existing: m ? { rating: Number(m.rating), body: String(m.body ?? "") } : null };
}

export async function saveReview(userId: string, slug: string, rating: number, body: string) {
  const c = await db();
  const t = now();
  await c.execute({
    sql: `INSERT INTO reviews (id, slug, user_id, rating, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (slug, user_id) DO UPDATE SET rating = excluded.rating, body = excluded.body, updated_at = excluded.updated_at`,
    args: [newId(), slug, userId, rating, body, t, t],
  });
}

export async function deleteReview(userId: string, slug: string) {
  const c = await db();
  await c.execute({ sql: "DELETE FROM reviews WHERE user_id = ? AND slug = ?", args: [userId, slug] });
}

export type VerifiedStats = { calls: number; successRate: number | null; emailVerified: boolean; verified: boolean };

/** Slugs of user listings that meet the verified bar right now. */
export async function verifiedSlugs(): Promise<Set<string>> {
  const c = await db();
  const r = await c.execute({
    sql: `SELECT l.slug, COUNT(us.id) AS calls, SUM(us.status = 'ok') AS ok
          FROM listings l JOIN users u ON u.id = l.seller_id
          JOIN usage us ON us.resource = l.slug AND us.created_at >= ?
          WHERE l.status = 'live' AND u.email_verified_at IS NOT NULL
          GROUP BY l.slug`,
    args: [now() - VERIFIED_WINDOW_MS],
  });
  return new Set(r.rows.filter((x) => Number(x.calls) >= VERIFIED_MIN_CALLS && Number(x.ok) / Number(x.calls) >= VERIFIED_MIN_SUCCESS).map((x) => String(x.slug)));
}

export async function verifiedStats(slug: string, sellerId: string): Promise<VerifiedStats> {
  const c = await db();
  const [u, s] = await c.batch(
    [
      { sql: "SELECT email_verified_at FROM users WHERE id = ?", args: [sellerId] },
      { sql: "SELECT COUNT(*) AS calls, SUM(status = 'ok') AS ok FROM usage WHERE resource = ? AND created_at >= ?", args: [slug, now() - VERIFIED_WINDOW_MS] },
    ],
    "read",
  );
  const emailVerified = u.rows[0]?.email_verified_at != null;
  const calls = Number(s.rows[0]?.calls ?? 0);
  const successRate = calls ? Number(s.rows[0].ok ?? 0) / calls : null;
  return { calls, successRate, emailVerified, verified: emailVerified && calls >= VERIFIED_MIN_CALLS && (successRate ?? 0) >= VERIFIED_MIN_SUCCESS };
}
