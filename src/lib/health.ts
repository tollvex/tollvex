import "server-only";
import { BUILTIN_TOOLS } from "./tools";
import { isAvailable } from "./tools/shared";
import { db, newId, now } from "./db";
import type { BuiltinTool } from "./tools/shared";
import { validateInput } from "./schema";

/**
 * Health checks for first-party tools. A cron runs a small slice every few
 * minutes (oldest-checked first), calling each tool with its example input.
 * Slices are small because Workers on the free plan allow about 50
 * subrequests per invocation. AI skills are not probed (each call costs
 * Claude tokens); their status comes from real calls only.
 */

const DAY = 86_400_000;
const KEEP_MS = 8 * DAY;
/** Rough subrequests per check: geocoding tools may retry or fall back; runs call several tools. */
const HEAVY: Record<string, number> = { "sec.financials": 10, "met.artworks": 13, "gbif.species": 4, "web.sitemap": 4, "web.robots": 2 };
const weight = (t: BuiltinTool) =>
  (t.probe ? t.probe.weight : undefined) ?? HEAVY[t.slug] ?? (t.upstream === "Computed" ? 1 : t.kind === "run" ? 10 : 3);
const SLICE_BUDGET = 36;
const CHECK_TIMEOUT_MS = 25_000;

export const probed = (t: BuiltinTool) => isAvailable(t) && !t.aiCostMicros && t.probe !== false;
/** Tools with a probe interval wait that long between probes (small upstream quotas). */
const due = (t: BuiltinTool, lastAt: number | undefined, at: number) => {
  const every = t.probe ? t.probe.everyMinutes : undefined;
  return !every || !lastAt || at - lastAt >= every * 60_000;
};

export async function runHealthSlice(): Promise<{ checked: { slug: string; ok: boolean; latency_ms: number; error?: string }[] }> {
  const c = await db();
  const last = await c.execute(`SELECT slug, MAX(checked_at) AS at FROM health_checks GROUP BY slug`);
  const lastAt = new Map(last.rows.map((r) => [String(r.slug), Number(r.at)]));
  const at = now();
  const queue = BUILTIN_TOOLS.filter((t) => probed(t) && due(t, lastAt.get(t.slug), at)).sort((a, b) => (lastAt.get(a.slug) ?? 0) - (lastAt.get(b.slug) ?? 0));

  const slice: BuiltinTool[] = [];
  let budget = SLICE_BUDGET;
  for (const t of queue) {
    if (weight(t) > budget) continue;
    slice.push(t);
    budget -= weight(t);
  }

  const checked = await Promise.all(
    slice.map(async (t) => {
      const started = Date.now();
      try {
        await Promise.race([
          // Same path as a real call: validation fills in schema defaults.
          t.run(validateInput(t.inputSchema, t.example)),
          new Promise((_, rej) => setTimeout(() => rej(new Error(`timed out after ${CHECK_TIMEOUT_MS / 1000}s`)), CHECK_TIMEOUT_MS)),
        ]);
        return { slug: t.slug, ok: true, latency_ms: Date.now() - started };
      } catch (e) {
        return { slug: t.slug, ok: false, latency_ms: Date.now() - started, error: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
      }
    }),
  );

  await c.batch(
    [
      ...checked.map((r) => ({
        sql: "INSERT INTO health_checks (id, slug, ok, latency_ms, error, checked_at) VALUES (?, ?, ?, ?, ?, ?)",
        args: [newId(), r.slug, r.ok ? 1 : 0, r.latency_ms, r.error ?? null, now()],
      })),
      { sql: "DELETE FROM health_checks WHERE checked_at < ?", args: [now() - KEEP_MS] },
    ],
    "write",
  );
  return { checked };
}

export type ToolHealth = {
  slug: string;
  name: string;
  kind: string;
  category: string;
  /** "up" | "degraded" | "down" from probes; "unknown" before the first probe; skills use real calls. */
  state: "up" | "degraded" | "down" | "unknown";
  probed: boolean;
  last_checked_at: number | null;
  last_ok: boolean | null;
  last_error: string | null;
  last_latency_ms: number | null;
  /** Share of successful probes (or real calls for skills), null with no data. */
  uptime_24h: number | null;
  uptime_7d: number | null;
  checks_24h: number;
  /** Latency of successful probes in the last 24h, median. */
  p50_latency_ms: number | null;
  /** Per-hour results for the last 24 hours, oldest first: 1 ok, 0 failing, null no data. */
  hours: (number | null)[];
};

export type StatusSummary = { generated_at: number; overall: "up" | "degraded" | "down"; up: number; total: number; tools: ToolHealth[] };

function stateOf(last: boolean | null, uptime: number | null): ToolHealth["state"] {
  if (last === null) return "unknown";
  if (!last) return uptime !== null && uptime >= 0.5 ? "degraded" : "down";
  return uptime !== null && uptime < 0.9 ? "degraded" : "up";
}

export async function statusSummary(): Promise<StatusSummary> {
  const c = await db();
  const t = now();
  // Tools that are never probed (AI skills, scarce upstream quotas) get their status from real calls.
  const unprobed = BUILTIN_TOOLS.filter((x) => isAvailable(x) && !probed(x)).map((x) => x.slug);
  const marks = unprobed.map(() => "?").join(",") || "''";
  const hourStart = t - (t % 3_600_000);
  const from24 = hourStart - 23 * 3_600_000;
  const [rows, recent, skills] = await c.batch(
    [
      {
        sql: `SELECT slug,
                SUM(CASE WHEN checked_at >= ? THEN 1 ELSE 0 END) AS n24,
                SUM(CASE WHEN checked_at >= ? AND ok = 1 THEN 1 ELSE 0 END) AS ok24,
                COUNT(*) AS n7, SUM(ok) AS ok7
              FROM health_checks WHERE checked_at >= ? GROUP BY slug`,
        args: [t - DAY, t - DAY, t - 7 * DAY],
      },
      {
        sql: `SELECT slug, ok, latency_ms, error, checked_at FROM health_checks WHERE checked_at >= ? ORDER BY checked_at ASC`,
        args: [from24],
      },
      {
        sql: `SELECT resource AS slug,
                SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS n24,
                SUM(CASE WHEN created_at >= ? AND status = 'ok' THEN 1 ELSE 0 END) AS ok24,
                COUNT(*) AS n7, SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok7,
                MAX(created_at) AS last_at
              FROM usage WHERE created_at >= ? AND resource IN (${marks}) GROUP BY resource`,
        args: [t - DAY, t - DAY, t - 7 * DAY, ...unprobed],
      },
    ],
    "read",
  );
  const agg = new Map(rows.rows.map((r) => [String(r.slug), r]));
  const skillAgg = new Map(skills.rows.map((r) => [String(r.slug), r]));
  const bySlug = new Map<string, { ok: number; latency_ms: number; error: string | null; checked_at: number }[]>();
  for (const r of recent.rows) {
    const list = bySlug.get(String(r.slug)) ?? [];
    list.push({ ok: Number(r.ok), latency_ms: Number(r.latency_ms), error: r.error === null ? null : String(r.error), checked_at: Number(r.checked_at) });
    bySlug.set(String(r.slug), list);
  }
  const ratio = (ok: unknown, n: unknown) => (Number(n) > 0 ? Number(ok) / Number(n) : null);

  const tools: ToolHealth[] = BUILTIN_TOOLS.filter(isAvailable).map((tool) => {
    const base = { slug: tool.slug, name: tool.name, kind: tool.kind, category: tool.category };
    if (!probed(tool)) {
      const s = skillAgg.get(tool.slug);
      const up24 = s ? ratio(s.ok24, s.n24) : null;
      return {
        ...base,
        probed: false,
        state: up24 === null ? "unknown" : up24 >= 0.9 ? "up" : up24 >= 0.5 ? "degraded" : "down",
        last_checked_at: s ? Number(s.last_at) : null,
        last_ok: null,
        last_error: null,
        last_latency_ms: null,
        uptime_24h: up24,
        uptime_7d: s ? ratio(s.ok7, s.n7) : null,
        checks_24h: s ? Number(s.n24) : 0,
        p50_latency_ms: null,
        hours: Array(24).fill(null),
      };
    }
    const list = bySlug.get(tool.slug) ?? [];
    const lastCheck = list[list.length - 1] ?? null;
    const a = agg.get(tool.slug);
    const up24 = a ? ratio(a.ok24, a.n24) : null;
    const okLat = list.filter((x) => x.ok).map((x) => x.latency_ms).sort((x, y) => x - y);
    const hours = Array.from({ length: 24 }, (_, i) => {
      const inHour = list.filter((x) => x.checked_at >= from24 + i * 3_600_000 && x.checked_at < from24 + (i + 1) * 3_600_000);
      return inHour.length ? (inHour.every((x) => x.ok) ? 1 : 0) : null;
    });
    return {
      ...base,
      probed: true,
      state: stateOf(lastCheck ? !!lastCheck.ok : null, up24),
      last_checked_at: lastCheck?.checked_at ?? null,
      last_ok: lastCheck ? !!lastCheck.ok : null,
      last_error: lastCheck && !lastCheck.ok ? lastCheck.error : null,
      last_latency_ms: lastCheck?.latency_ms ?? null,
      uptime_24h: up24,
      uptime_7d: a ? ratio(a.ok7, a.n7) : null,
      checks_24h: a ? Number(a.n24) : 0,
      p50_latency_ms: okLat.length ? okLat[Math.floor(okLat.length / 2)] : null,
      hours,
    };
  });

  const known = tools.filter((x) => x.state !== "unknown");
  const up = known.filter((x) => x.state === "up").length;
  const down = known.filter((x) => x.state === "down").length;
  return {
    generated_at: t,
    overall: down > known.length * 0.25 ? "down" : up === known.length ? "up" : "degraded",
    up,
    total: known.length,
    tools,
  };
}
