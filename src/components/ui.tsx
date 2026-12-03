import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";

export function Button({
  variant = "primary",
  className = "",
  ...props
}: ComponentProps<"button"> & { variant?: "primary" | "ghost" | "danger" }) {
  return <button className={`${btn(variant)} ${className}`} {...props} />;
}

export function ButtonLink({
  variant = "primary",
  className = "",
  ...props
}: ComponentProps<typeof Link> & { variant?: "primary" | "ghost" }) {
  return <Link className={`${btn(variant)} ${className}`} {...props} />;
}

function btn(variant: "primary" | "ghost" | "danger") {
  const base =
    "inline-flex items-center justify-center gap-2 rounded-md px-4 h-10 text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer";
  if (variant === "primary") return `${base} bg-toll text-ink hover:bg-[#ffc24d]`;
  if (variant === "danger") return `${base} border border-line text-bad hover:border-bad`;
  return `${base} border border-line-strong text-fg hover:border-muted hover:bg-raised`;
}

export function Card({ className = "", children }: { className?: string; children: ReactNode }) {
  return <div className={`rounded-xl border border-line bg-surface ${className}`}>{children}</div>;
}

export function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="font-mono text-xs uppercase tracking-[0.18em] text-toll">{children}</p>;
}

export function Pill({ children, tone = "default" }: { children: ReactNode; tone?: "default" | "toll" | "ok" | "bad" }) {
  const tones = {
    default: "border-line text-muted",
    toll: "border-toll/40 text-toll bg-toll-soft",
    ok: "border-ok/40 text-ok",
    bad: "border-bad/40 text-bad",
  };
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[11px] ${tones[tone]}`}>{children}</span>;
}

export function Input(props: ComponentProps<"input">) {
  return (
    <input
      {...props}
      className={`h-10 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none placeholder:text-dim focus:border-toll ${props.className ?? ""}`}
    />
  );
}

export function Textarea(props: ComponentProps<"textarea">) {
  return (
    <textarea
      {...props}
      className={`w-full rounded-md border border-line bg-bg px-3 py-2 font-mono text-xs outline-none placeholder:text-dim focus:border-toll ${props.className ?? ""}`}
    />
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="block text-xs text-dim">{hint}</span>}
    </label>
  );
}
