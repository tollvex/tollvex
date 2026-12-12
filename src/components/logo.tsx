import Link from "next/link";

/** Two arms of an open gate around a single dot: the way through, and an electron's orbit. */
export function Mark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="currentColor" aria-hidden="true" className="text-toll">
      <path d="M32 4a28 28 0 0 1 28 28H46a14 14 0 0 0-14-14Z" />
      <path d="M32 60A28 28 0 0 1 4 32h14a14 14 0 0 0 14 14Z" />
      <circle cx="32" cy="32" r="8.5" />
    </svg>
  );
}

export function Logo() {
  return (
    <Link href="/" className="flex items-center gap-2 font-bold tracking-[-0.03em] text-fg">
      <Mark />
      <span className="text-[19px]">Tollvex</span>
    </Link>
  );
}
