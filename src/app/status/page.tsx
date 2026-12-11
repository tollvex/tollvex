import type { Metadata } from "next";
import Link from "next/link";
import { HoverLink } from "@/components/hover-link";
import { statusSummary, type ToolHealth } from "@/lib/health";
import { Eyebrow } from "@/components/ui";

export const metadata: Metadata = { title: "Status", description: "Live health of every Tollvex tool, checked every few minutes." };
export const dynamic = "force-dynamic";

const STATE = {
  up: { label: "Up", dot: "bg-ok", text: "text-ok" },
  degraded: { label: "Degraded", dot: "bg-toll", text: "text-toll" },
  down: { label: "Down", dot: "bg-bad", text: "text-bad" },
  unknown: { label: "No data yet", dot: "bg-dim", text: "text-dim" },
} as const;

const pct = (v: number | null) => (v === null ? "–" : `${(v * 100).toFixed(v === 1 ? 0 : 1)}%`);

function ago(ms: number | null, now: number) {
  if (ms === null) return "never";
  const m = Math.round((now - ms) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

function Bars({ hours }: { hours: (number | null)[] }) {
  return (
    <div className="flex h-5 items-end gap-[2px]" aria-label="Last 24 hours, one bar per hour">
      {hours.map((h, i) => (
        <span
          key={i}
          title={`${24 - i} h ago: ${h === null ? "no check" : h ? "ok" : "failing"}`}
          className={`w-1.5 rounded-sm ${h === null ? "h-2 bg-line" : h ? "h-5 bg-ok/80" : "h-5 bg-bad"}`}
        />
      ))}
    </div>
  );
}

function Row({ t, now }: { t: ToolHealth; now: number }) {
  const s = STATE[t.state];
  return (
    <div className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 border-b border-line px-4 py-3 last:border-0 md:grid-cols-[minmax(0,1.4fr)_auto_7rem_6rem_7rem]">
      <div className="min-w-0">
        <HoverLink href={`/market/${t.slug}`} className="font-mono text-sm hover:text-toll">
          {t.slug}
        </HoverLink>
        <div className="truncate text-xs text-dim" title={t.last_error ?? undefined}>
          {t.last_error ? `Last error: ${t.last_error}` : t.probed ? `checked ${ago(t.last_checked_at, now)}` : "AI skill: from real calls, not probed"}
        </div>
      </div>
      <div className={`flex items-center gap-2 text-xs ${s.text}`}>
        <span className={`h-2 w-2 rounded-full ${s.dot}`} />
        {s.label}
      </div>
      <div className="hidden md:block">{t.probed ? <Bars hours={t.hours} /> : <span className="text-xs text-dim">–</span>}</div>
      <div className="hidden text-right font-mono text-xs text-muted md:block">{pct(t.uptime_24h)}</div>
      <div className="hidden text-right font-mono text-xs text-muted md:block">{t.p50_latency_ms === null ? "–" : `${t.p50_latency_ms} ms`}</div>
    </div>
  );
}

export default async function Status() {
  const s = await statusSummary();
  const overall = STATE[s.total ? s.overall : "unknown"];
  const order = { down: 0, degraded: 1, up: 2, unknown: 3 };
  const tools = [...s.tools].sort((a, b) => order[a.state] - order[b.state] || a.slug.localeCompare(b.slug));
  const probedTools = s.tools.filter((t) => t.probed && t.uptime_7d !== null);
  const uptime7 = probedTools.length ? probedTools.reduce((x, t) => x + (t.uptime_7d ?? 0), 0) / probedTools.length : null;

  return (
    <div className="mx-auto max-w-5xl px-6 py-14">
      <Eyebrow>Status</Eyebrow>
      <h1 className="mt-3 text-4xl font-semibold tracking-tight">Tool health</h1>
      <p className="mt-4 max-w-2xl text-muted">
        Every tool is called with its example input every 30 minutes or so. The bars show the last 24 hours, one per
        hour. AI skills are not probed because each call costs tokens; their status comes from real calls.
      </p>

      <div className="mt-8 grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-line p-4">
          <div className="text-xs text-dim">Overall</div>
          <div className={`mt-1 flex items-center gap-2 text-lg font-medium ${overall.text}`}>
            <span className={`h-2.5 w-2.5 rounded-full ${overall.dot}`} />
            {s.total ? (s.overall === "up" ? "All tools up" : overall.label) : overall.label}
          </div>
        </div>
        <div className="rounded-lg border border-line p-4">
          <div className="text-xs text-dim">Tools up now</div>
          <div className="mt-1 font-mono text-lg">
            {s.up} / {s.total}
          </div>
        </div>
        <div className="rounded-lg border border-line p-4">
          <div className="text-xs text-dim">Average uptime, 7 days</div>
          <div className="mt-1 font-mono text-lg">{pct(uptime7)}</div>
        </div>
      </div>

      <div className="mt-8 overflow-hidden rounded-lg border border-line">
        <div className="hidden grid-cols-[minmax(0,1.4fr)_auto_7rem_6rem_7rem] gap-x-4 border-b border-line bg-surface px-4 py-2 text-xs text-dim md:grid">
          <span>Tool</span>
          <span>State</span>
          <span>Last 24 h</span>
          <span className="text-right">Uptime 24 h</span>
          <span className="text-right">Median latency</span>
        </div>
        {tools.map((t) => (
          <Row key={t.slug} t={t} now={s.generated_at} />
        ))}
      </div>
      <p className="mt-4 text-xs text-dim">
        Machine-readable: <Link href="/api/v1/status" className="font-mono hover:text-fg">/api/v1/status</Link>. Seller APIs
        are not checked here.
      </p>
    </div>
  );
}
