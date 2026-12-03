import Link from "next/link";

/** Mark: a toll gate seen head-on, with the barrier arm raised into a "V". */
export function Mark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="#ffb020" />
      <path d="M8 8 L16 24 L24 8" fill="none" stroke="#161000" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="16" cy="24" r="2.4" fill="#161000" />
    </svg>
  );
}

export function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight text-fg">
      <Mark />
      <span className="text-[17px]">Tollvex</span>
    </Link>
  );
}
