/** Read-only star rating; the number is always shown next to it, so it never relies on the stars alone. */
export function Stars({ value, size = "sm" }: { value: number; size?: "sm" | "lg" }) {
  const pct = Math.max(0, Math.min(100, (value / 5) * 100));
  const cls = size === "lg" ? "text-xl tracking-[0.15em]" : "text-xs tracking-[0.1em]";
  return (
    <span className={`relative inline-block leading-none ${cls}`} role="img" aria-label={`${value} out of 5 stars`}>
      <span className="text-line-strong" aria-hidden>
        ★★★★★
      </span>
      <span className="absolute inset-0 overflow-hidden whitespace-nowrap text-toll" style={{ width: `${pct}%` }} aria-hidden>
        ★★★★★
      </span>
    </span>
  );
}

export function VerifiedBadge() {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border border-ok/40 bg-ok/10 px-2 py-0.5 text-xs text-ok"
      title="Seller email verified, 20+ calls in the last 7 days, 95%+ succeeded"
    >
      <svg viewBox="0 0 16 16" className="h-3 w-3" aria-hidden>
        <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      verified
    </span>
  );
}
