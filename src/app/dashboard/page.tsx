import type { Metadata } from "next";
import Link from "next/link";
import { logout, revokeApiKey, toggleListing } from "@/app/actions";
import { requireUser } from "@/lib/auth";
import { listingsBySeller } from "@/lib/catalog";
import { requestsReceived, requestsSent, servicesByProvider } from "@/lib/services";
import { DashboardServices } from "@/components/dashboard-services";
import { db } from "@/lib/db";
import { quotaStatus, startOfUtcDay } from "@/lib/quota";
import { formatUsd } from "@/lib/money";
import { KeyPolicyForm, NewKeyForm } from "@/components/forms";
import { policyFromRow } from "@/lib/keys";
import { PageHead } from "@/components/page-head";
import { Card, Pill } from "@/components/ui";
import { DailyCallsChart, TopToolsChart, type DayUsage } from "@/components/usage-charts";

const DAYS = 14;
const DAY_MS = 86_400_000;

export const metadata: Metadata = { title: "Dashboard" };

const fmtTime = (ms: number) =>
  new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";

export default async function Dashboard() {
  const user = await requireUser();
  const c = await db();
  const since = startOfUtcDay() - (DAYS - 1) * DAY_MS;
  const today = startOfUtcDay();
  const [keys, usage, totals, listings, quota, daily, top, perKey, services, received, sent] = await Promise.all([
    c.execute({
      sql: "SELECT id, name, prefix, created_at, last_used_at, scopes, daily_limit, allow_models FROM api_keys WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC",
      args: [user.id],
    }),
    c.execute({
      sql: "SELECT id, resource, kind, units, cost_micros, status, error, latency_ms, created_at FROM usage WHERE user_id = ? ORDER BY created_at DESC LIMIT 50",
      args: [user.id],
    }),
    c.execute({
      sql: "SELECT COUNT(*) AS calls FROM usage WHERE user_id = ? AND status = 'ok'",
      args: [user.id],
    }),
    listingsBySeller(user.id),
    quotaStatus(user.id),
    c.execute({
      sql: `SELECT created_at / ${DAY_MS} AS d,
              SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok,
              SUM(CASE WHEN status = 'ok' THEN 0 ELSE 1 END) AS failed,
              SUM(cost_micros) AS ai
            FROM usage WHERE user_id = ? AND created_at >= ? GROUP BY d`,
      args: [user.id, since],
    }),
    c.execute({
      sql: `SELECT resource,
              SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS calls,
              SUM(CASE WHEN status = 'ok' THEN 0 ELSE 1 END) AS failed
            FROM usage WHERE user_id = ? AND created_at >= ? GROUP BY resource ORDER BY calls DESC, failed DESC LIMIT 8`,
      args: [user.id, since],
    }),
    c.execute({
      sql: `SELECT api_key_id,
              SUM(CASE WHEN status = 'ok' AND created_at >= ? THEN 1 ELSE 0 END) AS today,
              SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) AS ok,
              SUM(CASE WHEN status = 'ok' THEN 0 ELSE 1 END) AS failed
            FROM usage WHERE user_id = ? AND created_at >= ? AND api_key_id IS NOT NULL GROUP BY api_key_id`,
      args: [today, user.id, since],
    }),
    servicesByProvider(user.id),
    requestsReceived(user.id),
    requestsSent(user.id),
  ]);
  const keyStats = new Map(perKey.rows.map((r) => [String(r.api_key_id), { today: Number(r.today), ok: Number(r.ok), failed: Number(r.failed) }]));

  // One entry per UTC day, zero-filled, oldest first.
  const byDay = new Map(daily.rows.map((r) => [Number(r.d), r]));
  const days: DayUsage[] = Array.from({ length: DAYS }, (_, i) => {
    const d = since / DAY_MS + i;
    const r = byDay.get(d);
    return { day: new Date(d * DAY_MS).toISOString().slice(0, 10), ok: Number(r?.ok ?? 0), failed: Number(r?.failed ?? 0), aiMicros: Number(r?.ai ?? 0) };
  });
  const topTools = top.rows.map((r) => ({ resource: String(r.resource), calls: Number(r.calls), failed: Number(r.failed), p50: null }));

  const stats = [
    { label: "Plan", value: "Free", toll: true },
    { label: "Tool calls today", value: `${quota.tool_calls.used.toLocaleString("en-US")} / ${quota.tool_calls.limit.toLocaleString("en-US")}` },
    { label: "AI used today", value: `${formatUsd(quota.ai_usd_micros.used)} / ${formatUsd(quota.ai_usd_micros.limit)}` },
    { label: "Calls all time", value: Number(totals.rows[0].calls).toLocaleString("en-US") },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-12 px-6 py-14">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <PageHead title="Dashboard">
            <p className="mt-3 break-all text-muted">{user.email}</p>
          </PageHead>
        </div>
        <form action={logout}>
          <button className="text-sm text-dim hover:text-fg cursor-pointer">Sign out</button>
        </form>
      </div>

      <div className="grid gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="bg-surface p-6">
            <p className="text-sm text-dim">{s.label}</p>
            <p className={`mt-2 font-mono text-2xl ${s.toll ? "text-toll" : ""}`}>{s.value}</p>
          </div>
        ))}
      </div>
      <p className="-mt-8 text-xs text-dim">
        Limits reset at {quota.resets_at.replace("T", " ").slice(0, 16)} UTC. Skills and models use the AI limit. Claude also has a daily pool that everyone shares.
      </p>

      {!user.email_verified_at && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-toll/40 bg-toll-soft p-5">
          <div>
            <p className="font-medium text-toll">Verify your email to get a key.</p>
            <p className="mt-1 text-sm text-muted">We sent a 6-digit code to {user.email}.</p>
          </div>
          <Link href="/verify" className="inline-flex h-10 items-center rounded-full bg-toll px-4 text-sm font-medium text-ink hover:bg-fg">
            Enter code
          </Link>
        </div>
      )}

      <section>
        <h2 className="text-2xl font-semibold tracking-tight">Activity</h2>
        <p className="mt-1 text-sm text-muted">The last {DAYS} days, across all your keys and this site.</p>
        <Card className="mt-4 grid gap-10 p-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
          <DailyCallsChart days={days} />
          <TopToolsChart tools={topTools} />
        </Card>
      </section>

      <section>
        <h2 className="text-2xl font-semibold tracking-tight">Your keys</h2>
        <p className="mt-1 text-sm text-muted">Give each agent its own key, so you can revoke one and keep the rest.</p>
        <Card className="mt-4 p-5">
          <NewKeyForm />
          {keys.rows.length > 0 && (
            <ul className="mt-5 divide-y divide-line border-t border-line">
              {keys.rows.map((k) => {
                const id = String(k.id);
                const p = policyFromRow({ scopes: k.scopes, daily_limit: k.daily_limit, allow_models: k.allow_models });
                const st = keyStats.get(id) ?? { today: 0, ok: 0, failed: 0 };
                return (
                  <li key={id} className="py-3 text-sm">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                      <span className="font-medium">{String(k.name)}</span>
                      <code className="font-mono text-xs text-dim">{String(k.prefix)}…</code>
                      <span className="text-xs text-dim">
                        {k.last_used_at ? `used ${fmtTime(Number(k.last_used_at))}` : "never used"}
                      </span>
                      <form action={revokeApiKey} className="ml-auto">
                        <input type="hidden" name="id" value={id} />
                        <button className="text-xs text-bad hover:underline cursor-pointer">Revoke</button>
                      </form>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Pill tone={p.tools ? "toll" : "default"}>{p.tools ? `tools: ${p.tools.length > 3 ? `${p.tools.slice(0, 3).join(", ")} +${p.tools.length - 3}` : p.tools.join(", ")}` : "all tools"}</Pill>
                      <Pill tone={p.models ? "default" : "toll"}>{p.models ? "models on" : "no models"}</Pill>
                      <Pill tone={p.dailyLimit ? "toll" : "default"}>
                        {p.dailyLimit ? `${st.today.toLocaleString("en-US")} / ${p.dailyLimit.toLocaleString("en-US")} today` : `${st.today.toLocaleString("en-US")} today`}
                      </Pill>
                      <span className="font-mono text-[11px] text-dim">
                        {st.ok.toLocaleString("en-US")} calls in {DAYS} days{st.failed ? ` · ${st.failed} failed` : ""}
                      </span>
                    </div>
                    <details className="mt-1">
                      <summary className="cursor-pointer text-xs text-dim hover:text-fg">Edit limits</summary>
                      <KeyPolicyForm id={id} v={{ tools: p.tools?.join(", ") ?? "", dailyLimit: p.dailyLimit ? String(p.dailyLimit) : "", models: p.models }} />
                    </details>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </section>

      <section>
        <h2 className="text-2xl font-semibold tracking-tight">Calls</h2>
        <p className="mt-1 text-sm text-muted">Your last 50 calls. Failed ones are never counted.</p>
        <Card className="mt-4 overflow-x-auto">
          {usage.rows.length === 0 ? (
            <p className="p-8 text-center text-sm text-dim">
              No calls yet. Try a tool from the{" "}
              <Link href="/market" className="text-toll">
                market
              </Link>
              .
            </p>
          ) : (
            <table className="w-full text-sm">
              <thead className="border-b border-line text-left text-xs text-dim">
                <tr>
                  <th className="px-4 py-3 font-normal">Time</th>
                  <th className="px-4 py-3 font-normal">Tool or model</th>
                  <th className="px-4 py-3 font-normal">Units</th>
                  <th className="px-4 py-3 font-normal">Status</th>
                  <th className="px-4 py-3 text-right font-normal">Latency</th>
                  <th className="px-4 py-3 text-right font-normal">AI cost</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {usage.rows.map((u) => (
                  <tr key={String(u.id)}>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs text-dim">{fmtTime(Number(u.created_at))}</td>
                    <td className="px-4 py-2.5 font-mono text-xs">{String(u.resource)}</td>
                    <td className="px-4 py-2.5 text-xs text-muted">{String(u.units)}</td>
                    <td className="px-4 py-2.5" title={u.error ? String(u.error) : undefined}>
                      <Pill tone={u.status === "ok" ? "ok" : "bad"}>{String(u.status)}</Pill>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs text-muted">{Number(u.latency_ms)} ms</td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs">{Number(u.cost_micros) > 0 ? formatUsd(Number(u.cost_micros)) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </section>

      <section>
        <div className="flex items-end justify-between">
          <div>
            <h2 className="text-2xl font-semibold tracking-tight">Your APIs</h2>
            <p className="mt-1 text-sm text-muted">Endpoints you listed on Tollvex.</p>
          </div>
          <Link href="/sellers#new" className="text-sm text-toll">
            + List an API
          </Link>
        </div>
        {listings.length === 0 ? (
          <p className="mt-4 text-sm text-dim">None yet.</p>
        ) : (
          <Card className="mt-4 divide-y divide-line">
            {listings.map((l) => (
              <div key={l.id} className="flex flex-wrap items-center gap-4 p-4 text-sm">
                <Link href={`/market/${l.slug}`} className="font-mono hover:text-toll">
                  {l.slug}
                </Link>
                <Pill tone={l.status === "live" ? "ok" : "default"}>{l.status}</Pill>
                <span className="truncate text-xs text-dim">{l.endpointUrl}</span>
                <form action={toggleListing} className="ml-auto">
                  <input type="hidden" name="id" value={l.id} />
                  <button className="text-xs text-muted hover:text-fg cursor-pointer">
                    {l.status === "live" ? "Pause" : "Resume"}
                  </button>
                </form>
              </div>
            ))}
          </Card>
        )}
      </section>

      <DashboardServices services={services} received={received} sent={sent} />
    </div>
  );
}
