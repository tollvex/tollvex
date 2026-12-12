import { HoverLink } from "./hover-link";
import type { CardItem } from "@/lib/catalog";
import { Stars, VerifiedBadge } from "./stars";
import { Pill } from "./ui";

export function ListingCard({ l }: { l: CardItem }) {
  return (
    <HoverLink
      href={`/market/${l.slug}`}
      className="group flex min-w-0 flex-col rounded-xl border border-line bg-surface p-5 transition-colors hover:border-line-strong hover:bg-raised"
    >
      <div className="flex items-start justify-between gap-3">
        <code className="font-mono text-[13px] text-fg group-hover:text-toll">{l.slug}</code>
        <div className="flex shrink-0 gap-1.5">
          {l.kind !== "api" && <Pill tone="toll">{l.kind}</Pill>}
          <Pill>{l.category}</Pill>
        </div>
      </div>
      <p className="mt-3 flex-1 text-sm leading-relaxed text-muted">{l.summary}</p>
      {(l.rating || l.verified) && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          {l.rating && (
            <span className="inline-flex items-center gap-1.5 text-muted">
              <Stars value={l.rating.average} />
              <span className="font-mono">{l.rating.average.toFixed(1)}</span>
              <span className="text-dim">({l.rating.count})</span>
            </span>
          )}
          {l.verified && <VerifiedBadge />}
        </div>
      )}
      <div className="mt-5 flex items-center justify-between border-t border-line pt-3 text-xs">
        <span className="min-w-0 truncate text-dim">
          by <span className="text-muted">{l.seller}</span>
          {l.upstream && <> · via {l.upstream}</>}
        </span>
        <span className="shrink-0 font-mono text-toll">{l.aiCostMicros ? "free · AI" : "free"}</span>
      </div>
    </HoverLink>
  );
}
