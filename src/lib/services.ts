import "server-only";
import { db, newId, now } from "./db";
import { sendEmail, serviceRequestEmail } from "./email";
import { ApiError } from "./gateway";
import { SERVICE_CATEGORIES } from "./categories";
import { assertPublicUrl } from "./net";
import { startOfUtcDay } from "./quota";
import type { User } from "./auth";

/*
 * Services: work that people (or the agents they run) do on request, unlike tools, which answer a
 * call. A provider describes the service; a buyer, or the buyer's agent, sends a request; the
 * provider gets it by email and in the dashboard and answers the buyer directly. Price and payment
 * are between the two: Tollvex takes no part in them.
 */

export const SERVICE_LIMITS = { perProvider: 10, requestsPerDay: 5, requestsPerServiceDay: 20, emailsPerDay: 40 };
export const MESSAGE_MIN = 20;
export const MESSAGE_MAX = 2000;
/** Scoped API keys need this name (or services.*) in their allowed tools to send requests. */
export const REQUEST_SCOPE = "services.request";

export type Service = {
  slug: string;
  name: string;
  provider: string;
  category: string;
  summary: string;
  description: string;
  price: string;
  turnaround: string;
  url: string | null;
  /** Requests the provider marked as done. */
  completed: number;
};
export type OwnService = Service & { id: string; status: "live" | "paused" | "blocked" };
export type RequestStatus = "open" | "done" | "declined";
export type ServiceRequest = { id: string; slug: string; service: string; message: string; status: RequestStatus; createdAt: number; buyer: string };

type Row = Record<string, unknown>;
const fromRow = (r: Row): OwnService & { providerId: string } => ({
  id: String(r.id),
  providerId: String(r.provider_id),
  slug: String(r.slug),
  name: String(r.name),
  provider: String(r.provider_name),
  category: String(r.category),
  summary: String(r.summary),
  description: String(r.description),
  price: String(r.price),
  turnaround: String(r.turnaround),
  url: r.url ? String(r.url) : null,
  completed: Number(r.completed ?? 0),
  status: r.status as OwnService["status"],
});
const toPublic = ({ slug, name, provider, category, summary, description, price, turnaround, url, completed }: Service): Service => ({
  slug, name, provider, category, summary, description, price, turnaround, url, completed,
});

const SELECT = `SELECT s.*, (SELECT COUNT(*) FROM service_requests q WHERE q.service_id = s.id AND q.status = 'done') AS completed FROM services s`;

const TTL_MS = 30_000;
let cache: { at: number; data: Promise<Service[]> } | null = null;
const bust = () => void (cache = null);

async function load(): Promise<Service[]> {
  const c = await db();
  const r = await c.execute(`${SELECT} WHERE s.status = 'live' ORDER BY s.created_at DESC LIMIT 500`);
  return r.rows.map((x) => toPublic(fromRow(x as unknown as Row)));
}

/** Live services, newest first. With a query, those containing every word, else the best partial matches. */
export async function listServices(filter: { q?: string; category?: string } = {}): Promise<Service[]> {
  if (!cache || Date.now() - cache.at > TTL_MS) {
    const data = load();
    cache = { at: Date.now(), data };
    data.catch(() => {
      if (cache?.data === data) cache = null;
    });
  }
  let all = await cache.data;
  if (filter.category) all = all.filter((s) => s.category === filter.category);
  const words = (filter.q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return all;
  const scored = all
    .map((s) => {
      const hay = `${s.name} ${s.summary} ${s.description} ${s.category} ${s.provider}`.toLowerCase();
      return { s, hits: words.filter((w) => hay.includes(w)).length };
    })
    .filter((x) => x.hits > 0);
  const full = scored.filter((x) => x.hits === words.length);
  return (full.length ? full : scored.sort((a, b) => b.hits - a.hits)).map((x) => x.s);
}

async function find(slug: string) {
  const c = await db();
  const r = await c.execute({ sql: `${SELECT} WHERE s.slug = ? AND s.status = 'live'`, args: [slug] });
  return r.rows[0] ? fromRow(r.rows[0] as unknown as Row) : null;
}

/** One live service, and whether `viewerId` is its provider. */
export async function getService(slug: string, viewerId?: string): Promise<{ service: Service; own: boolean } | null> {
  const s = await find(slug);
  return s ? { service: toPublic(s), own: !!viewerId && s.providerId === viewerId } : null;
}

export async function servicesByProvider(userId: string): Promise<OwnService[]> {
  const c = await db();
  const r = await c.execute({ sql: `${SELECT} WHERE s.provider_id = ? AND s.status != 'deleted' ORDER BY s.created_at DESC`, args: [userId] });
  return r.rows.map((x) => fromRow(x as unknown as Row));
}

export type ServiceFields = Omit<Service, "slug" | "completed">;

/** Checks the form fields; returns clean values or a message for the user. */
export async function parseServiceFields(get: (k: string) => string): Promise<{ fields: ServiceFields } | { error: string }> {
  const line = (k: string) => get(k).replace(/\s+/g, " ").trim();
  const fields: ServiceFields = {
    name: line("name"),
    provider: line("provider"),
    category: line("category"),
    summary: line("summary"),
    description: get("description").replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim(),
    price: line("price"),
    turnaround: line("turnaround"),
    url: line("url") || null,
  };
  const sizes: [string, string, number, number][] = [
    ["Service name", fields.name, 3, 60],
    ["Your name or team", fields.provider, 2, 40],
    ["Summary", fields.summary, 10, 160],
    ["Description", fields.description, 30, 3000],
    ["Price", fields.price, 2, 40],
    ["Delivery time", fields.turnaround, 2, 40],
  ];
  for (const [label, v, min, max] of sizes) if (v.length < min || v.length > max) return { error: `${label} must be ${min}-${max} characters.` };
  if (/tollvex/i.test(fields.provider)) return { error: "Use your own name, not Tollvex." };
  if (!(SERVICE_CATEGORIES as readonly string[]).includes(fields.category)) return { error: "Pick a category." };
  if (fields.url) {
    try {
      fields.url = (await assertPublicUrl(fields.url, { httpsOnly: true })).toString();
    } catch (e) {
      return { error: `Link: ${(e as Error).message}` };
    }
  }
  return { fields };
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48).replace(/^-+|-+$/g, "") || "service";

export async function createService(userId: string, f: ServiceFields): Promise<{ slug: string } | { error: string }> {
  const c = await db();
  const n = await c.execute({ sql: "SELECT COUNT(*) AS n FROM services WHERE provider_id = ? AND status != 'deleted'", args: [userId] });
  if (Number(n.rows[0].n) >= SERVICE_LIMITS.perProvider) return { error: `Limit is ${SERVICE_LIMITS.perProvider} services per account.` };
  const base = slugify(f.name);
  const taken = await c.execute({ sql: "SELECT 1 FROM services WHERE slug = ?", args: [base] });
  const slug = taken.rows.length ? `${base}-${newId().slice(0, 6)}` : base;
  await c.execute({
    sql: `INSERT INTO services (id, slug, provider_id, provider_name, name, category, summary, description, price, turnaround, url, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live', ?)`,
    args: [newId(), slug, userId, f.provider, f.name, f.category, f.summary, f.description, f.price, f.turnaround, f.url, now()],
  });
  bust();
  return { slug };
}

export async function updateService(userId: string, id: string, f: ServiceFields): Promise<boolean> {
  const c = await db();
  const r = await c.execute({
    sql: `UPDATE services SET provider_name = ?, name = ?, category = ?, summary = ?, description = ?, price = ?, turnaround = ?, url = ?
          WHERE id = ? AND provider_id = ? AND status IN ('live', 'paused')`,
    args: [f.provider, f.name, f.category, f.summary, f.description, f.price, f.turnaround, f.url, id, userId],
  });
  bust();
  return r.rowsAffected > 0;
}

/** Pause, resume or delete. A service blocked by Tollvex can only be deleted. */
export async function setServiceStatus(userId: string, id: string, status: "live" | "paused" | "deleted") {
  const c = await db();
  const from = status === "deleted" ? "('live', 'paused', 'blocked')" : "('live', 'paused')";
  await c.execute({ sql: `UPDATE services SET status = ? WHERE id = ? AND provider_id = ? AND status IN ${from}`, args: [status, id, userId] });
  bust();
}

/** Stores a buyer's request and tells the provider by email. Used by the web form, REST and MCP. */
export async function requestService(buyer: User, slug: string, rawMessage: unknown): Promise<{ id: string; service: string; provider: string; emailed: boolean }> {
  if (!buyer.email_verified_at) throw new ApiError(403, "email_not_verified", "Verify your email first, so the provider can answer you.");
  const message = typeof rawMessage === "string" ? rawMessage.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim() : "";
  if (message.length < MESSAGE_MIN || message.length > MESSAGE_MAX) {
    throw new ApiError(400, "invalid_input", `Describe what you need in ${MESSAGE_MIN}-${MESSAGE_MAX} characters.`);
  }
  const s = await find(slug);
  if (!s) throw new ApiError(404, "not_found", `No live service "${slug}"`);
  if (s.providerId === buyer.id) throw new ApiError(400, "own_service", "This is your own service.");

  const c = await db();
  const day = startOfUtcDay();
  const [mine, open, incoming, mailed, owner] = await c.batch(
    [
      { sql: "SELECT COUNT(*) AS n FROM service_requests WHERE buyer_id = ? AND created_at >= ?", args: [buyer.id, day] },
      { sql: "SELECT 1 FROM service_requests WHERE buyer_id = ? AND service_id = ? AND status = 'open' LIMIT 1", args: [buyer.id, s.id] },
      { sql: "SELECT COUNT(*) AS n FROM service_requests WHERE service_id = ? AND created_at >= ?", args: [s.id, day] },
      { sql: "SELECT COUNT(*) AS n FROM service_requests WHERE emailed = 1 AND created_at >= ?", args: [day] },
      { sql: "SELECT email FROM users WHERE id = ?", args: [s.providerId] },
    ],
    "read",
  );
  if (open.rows.length) throw new ApiError(409, "already_requested", "You already have an open request for this service. The provider will answer by email.");
  if (Number(mine.rows[0].n) >= SERVICE_LIMITS.requestsPerDay) {
    throw new ApiError(429, "daily_limit_reached", `You can send ${SERVICE_LIMITS.requestsPerDay} service requests per day. Resets at 00:00 UTC.`);
  }
  if (Number(incoming.rows[0].n) >= SERVICE_LIMITS.requestsPerServiceDay) throw new ApiError(429, "service_busy", "This service has too many requests today. Try again tomorrow.");

  const id = newId();
  await c.execute({
    sql: "INSERT INTO service_requests (id, service_id, buyer_id, message, status, emailed, created_at) VALUES (?, ?, ?, ?, 'open', 0, ?)",
    args: [id, s.id, buyer.id, message, now()],
  });
  // Email shares its free quota with sign-up codes, so requests only use part of it. The dashboard always has the request.
  let emailed = false;
  if (Number(mailed.rows[0].n) < SERVICE_LIMITS.emailsPerDay) {
    try {
      await sendEmail({ to: String(owner.rows[0].email), replyTo: buyer.email, ...serviceRequestEmail({ service: s.name, buyer: buyer.email, message }) });
      emailed = true;
      await c.execute({ sql: "UPDATE service_requests SET emailed = 1 WHERE id = ?", args: [id] });
    } catch (e) {
      console.error("service request email failed", e instanceof Error ? e.message : e);
    }
  }
  return { id, service: s.name, provider: s.provider, emailed };
}

const toRequest = (r: Row): ServiceRequest => ({
  id: String(r.id),
  slug: String(r.slug),
  service: String(r.name),
  message: String(r.message),
  status: r.status as RequestStatus,
  createdAt: Number(r.created_at),
  buyer: String(r.buyer ?? ""),
});

export async function requestsReceived(userId: string): Promise<ServiceRequest[]> {
  const c = await db();
  const r = await c.execute({
    sql: `SELECT q.id, q.message, q.status, q.created_at, s.slug, s.name, u.email AS buyer
          FROM service_requests q JOIN services s ON s.id = q.service_id JOIN users u ON u.id = q.buyer_id
          WHERE s.provider_id = ? ORDER BY q.status = 'open' DESC, q.created_at DESC LIMIT 50`,
    args: [userId],
  });
  return r.rows.map((x) => toRequest(x as unknown as Row));
}

export async function requestsSent(userId: string): Promise<ServiceRequest[]> {
  const c = await db();
  const r = await c.execute({
    sql: `SELECT q.id, q.message, q.status, q.created_at, s.slug, s.name
          FROM service_requests q JOIN services s ON s.id = q.service_id
          WHERE q.buyer_id = ? ORDER BY q.created_at DESC LIMIT 20`,
    args: [userId],
  });
  return r.rows.map((x) => toRequest(x as unknown as Row));
}

/** Only the provider can close a request. */
export async function closeRequest(userId: string, id: string, status: "done" | "declined") {
  const c = await db();
  await c.execute({
    sql: "UPDATE service_requests SET status = ? WHERE id = ? AND status = 'open' AND service_id IN (SELECT id FROM services WHERE provider_id = ?)",
    args: [status, id, userId],
  });
  bust();
}

export const serviceJson = (s: Service, base: string) => ({ ...s, page: `${base}/services/${s.slug}` });
