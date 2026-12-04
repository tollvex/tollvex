import { formatUsd } from "@/lib/money";

/**
 * Usage charts for the dashboard. Server-rendered, no client JS: hover and
 * keyboard focus show a tooltip through CSS. A table view of the same numbers
 * sits under each chart for screen readers and exact values.
 */

export type DayUsage = { day: string; ok: number; failed: number; aiMicros: number };
export type ToolUsage = { resource: string; calls: number; failed: number; p50: number | null };

const fmt = (n: number) => n.toLocaleString("en-US");
const label = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** A round axis maximum: 1, 2, 4 × 10^n (even halves) at or above the largest value. */
function niceMax(v: number) {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 4, 10].find((m) => m * p >= v) ?? 10) * p;
}

export function DailyCallsChart({ days }: { days: DayUsage[] }) {
  const max = niceMax(Math.max(...days.map((d) => d.ok)));
  const total = days.reduce((s, d) => s + d.ok, 0);
  const ticks = [max, max / 2, 0];
  return (
    <figure>
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-medium">Successful calls per day</span>
        <span className="font-mono text-xs text-dim">
          {fmt(total)} in {days.length} days (UTC)
        </span>
      </figcaption>
      <div className="mt-4 grid grid-cols-[auto_1fr] gap-x-3">
        <div className="flex h-40 flex-col justify-between text-right font-mono text-[10px] leading-none text-dim">
          {ticks.map((t) => (
            <span key={t}>{fmt(t)}</span>
          ))}
        </div>
        <div className="relative h-40">
          {ticks.map((t) => (
            <div key={t} className="absolute inset-x-0 border-t border-line" style={{ top: `${(1 - t / max) * 100}%` }} />
          ))}
          <div className="absolute inset-0 flex items-end gap-[2px]">
            {days.map((d, i) => {
              const h = d.ok ? Math.max(2, (d.ok / max) * 100) : 0;
              const right = i > days.length / 2;
              return (
                <div key={d.day} tabIndex={0} className="group relative flex h-full flex-1 items-end outline-none" aria-label={`${label(d.day)}: ${d.ok} calls`}>
                  <div className="w-full rounded-t-[4px] bg-toll transition-opacity group-hover:opacity-80 group-focus:opacity-80" style={{ height: `${h}%` }} />
                  <div
                    className={`pointer-events-none absolute bottom-full z-10 mb-2 hidden w-44 rounded-md border border-line-strong bg-raised p-2.5 text-xs shadow-lg group-hover:block group-focus:block ${right ? "right-0" : "left-0"}`}
                  >
                    <div className="font-medium">{label(d.day)}</div>
                    <div className="mt-1.5 flex justify-between text-muted">
                      <span>Successful</span>
                      <span className="font-mono text-fg">{fmt(d.ok)}</span>
                    </div>
                    <div className="flex justify-between text-muted">
                      <span>Failed (not counted)</span>
                      <span className="font-mono text-fg">{fmt(d.failed)}</span>
                    </div>
                    <div className="flex justify-between text-muted">
                      <span>AI used</span>
                      <span className="font-mono text-fg">{d.aiMicros ? formatUsd(d.aiMicros) : "–"}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        <div />
        <div className="mt-2 flex justify-between font-mono text-[10px] text-dim">
          <span>{label(days[0].day)}</span>
          <span>{label(days[days.length - 1].day)}</span>
        </div>
      </div>
      <details className="mt-3 text-xs text-dim">
        <summary className="cursor-pointer hover:text-fg">Show as table</summary>
        <table className="mt-2 w-full">
          <thead className="text-left">
            <tr>
              <th className="py-1 font-normal">Day</th>
              <th className="py-1 text-right font-normal">Successful</th>
              <th className="py-1 text-right font-normal">Failed</th>
              <th className="py-1 text-right font-normal">AI used</th>
            </tr>
          </thead>
          <tbody className="font-mono text-muted">
            {days.map((d) => (
              <tr key={d.day} className="border-t border-line">
                <td className="py-1">{d.day}</td>
                <td className="py-1 text-right">{fmt(d.ok)}</td>
                <td className="py-1 text-right">{fmt(d.failed)}</td>
                <td className="py-1 text-right">{d.aiMicros ? formatUsd(d.aiMicros) : "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

export function TopToolsChart({ tools }: { tools: ToolUsage[] }) {
  const max = Math.max(1, ...tools.map((t) => t.calls));
  return (
    <figure>
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-medium">Most used</span>
        <span className="font-mono text-xs text-dim">successful calls, same period</span>
      </figcaption>
      {tools.length === 0 ? (
        <p className="mt-4 text-sm text-dim">No calls in this period.</p>
      ) : (
        <ul className="mt-4 space-y-2.5">
          {tools.map((t) => (
            <li key={t.resource} className="group" title={`${t.resource}: ${t.calls} successful, ${t.failed} failed${t.p50 !== null ? `, median ${t.p50} ms` : ""}`}>
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span className="truncate font-mono">{t.resource}</span>
                <span className="shrink-0 font-mono text-muted">
                  {fmt(t.calls)}
                  {t.failed > 0 && <span className="text-dim"> · {fmt(t.failed)} failed</span>}
                </span>
              </div>
              <div className="mt-1 h-1.5 rounded-full bg-raised">
                <div className="h-full rounded-full bg-toll group-hover:opacity-80" style={{ width: `${Math.max(1.5, (t.calls / max) * 100)}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </figure>
  );
}
