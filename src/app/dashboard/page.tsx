import type { Metadata } from "next";
import Link from "next/link";
import { logout, revokeApiKey, toggleListing } from "@/app/actions";
import { requireUser } from "@/lib/auth";
import { listingsBySeller } from "@/lib/catalog";
import { db } from "@/lib/db";
import { formatUsd } from "@/lib/money";
import { NewKeyForm } from "@/components/forms";
import { TopUp } from "@/components/topup";
import { Card, Eyebrow, Pill } from "@/components/ui";

export const metadata: Metadata = { title: "Dashboard" };

const fmtTime = (ms: number) =>
  new Date(ms).toISOString().replace("T", " ").slice(0, 16) + " UTC";

export default async function Dashboard() {
  const user = await requireUser();
  const c = await db();
  const [keys, usage, totals, listings] = await Promise.all([
    c.execute({
      sql: "SELECT id, name, prefix, created_at, last_used_at FROM api_keys WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC",
      args: [user.id],
    }),
    c.execute({
      sql: "SELECT id, resource, kind, units, cost_micros, status, error, latency_ms, created_at FROM usage WHERE user_id = ? ORDER BY created_at DESC LIMIT 50",
      args: [user.id],
    }),
    c.execute({
      sql: "SELECT COUNT(*) AS calls, COALESCE(SUM(cost_micros), 0) AS spent FROM usage WHERE user_id = ? AND status = 'ok'",
      args: [user.id],
    }),
    listingsBySeller(user.id),
  ]);

  const stats = [
    { label: "Balance", value: formatUsd(user.balance_micros), toll: true },
    { label: "Spent", value: formatUsd(Number(totals.rows[0].spent)) },
    { label: "Paid calls", value: Number(totals.rows[0].calls).toLocaleString("en-US") },
    { label: "Seller earnings", value: formatUsd(user.earnings_micros) },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-12 px-6 py-14">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <Eyebrow>Dashboard</Eyebrow>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight">{user.email}</h1>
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
      <section>
        <h2 className="text-xl font-semibold">Top up</h2>
        <p className="mt-1 text-sm text-muted">
          Pay with USDC from a browser wallet. Agents can also top up themselves with x402: <code className="font-mono text-xs">POST /api/v1/topup?amount=5</code>.
        </p>
        <Card className="mt-4 p-5">
          <TopUp />
        </Card>
      </section>

      {!user.email_verified_at && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-toll/40 bg-toll-soft p-5">
          <div>
            <p className="font-medium text-toll">Verify your email to unlock API keys and your free credit.</p>
            <p className="mt-1 text-sm text-muted">We sent a 6-digit code to {user.email}.</p>
          </div>
          <Link href="/verify" className="inline-flex h-10 items-center rounded-md bg-toll px-4 text-sm font-medium text-ink hover:bg-[#ffc24d]">
            Enter code
          </Link>
        </div>
      )}

      <section>
        <h2 className="text-xl font-semibold">API keys</h2>
        <p className="mt-1 text-sm text-muted">Use a separate key per agent so you can revoke one without breaking the rest.</p>
        <Card className="mt-4 p-5">
          <NewKeyForm />
          {keys.rows.length > 0 && (
            <ul className="mt-5 divide-y divide-line border-t border-line">
              {keys.rows.map((k) => (
                <li key={String(k.id)} className="flex flex-wrap items-center gap-4 py-3 text-sm">
                  <span className="font-medium">{String(k.name)}</span>
                  <code className="font-mono text-xs text-dim">{String(k.prefix)}…</code>
                  <span className="text-xs text-dim">
                    {k.last_used_at ? `used ${fmtTime(Number(k.last_used_at))}` : "never used"}
                  </span>
                  <form action={revokeApiKey} className="ml-auto">
                    <input type="hidden" name="id" value={String(k.id)} />
                    <button className="text-xs text-bad hover:underline cursor-pointer">Revoke</button>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </section>

      <section>
        <h2 className="text-xl font-semibold">Usage</h2>
        <p className="mt-1 text-sm text-muted">Last 50 calls. Failed calls are listed but never charged.</p>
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
                  <th className="px-4 py-3 font-normal">Resource</th>
                  <th className="px-4 py-3 font-normal">Units</th>
                  <th className="px-4 py-3 font-normal">Status</th>
                  <th className="px-4 py-3 text-right font-normal">Latency</th>
                  <th className="px-4 py-3 text-right font-normal">Cost</th>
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
                    <td className="px-4 py-2.5 text-right font-mono text-xs">{formatUsd(Number(u.cost_micros))}</td>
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
            <h2 className="text-xl font-semibold">Your listings</h2>
            <p className="mt-1 text-sm text-muted">APIs you sell on Tollvex.</p>
          </div>
          <Link href="/sellers#new" className="text-sm text-toll">
            + New listing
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
                <span className="font-mono text-xs text-toll">{formatUsd(l.priceMicros)}/call</span>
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
    </div>
  );
}
