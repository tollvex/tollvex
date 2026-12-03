/** AI cost tracking uses integer micro-dollars: 1_000_000 = $1. Tollvex itself is free. */
export const MICROS = 1_000_000;

export function formatUsd(micros: number): string {
  const sign = micros < 0 ? "-" : "";
  const abs = Math.abs(micros);
  if (abs % 10_000 === 0) return `${sign}$${(abs / MICROS).toFixed(2)}`;
  // Show up to 6 decimals, trimmed, but never fewer than 2.
  let s = (abs / MICROS).toFixed(6).replace(/0+$/, "");
  const decimals = s.split(".")[1]?.length ?? 0;
  if (decimals < 2) s = (abs / MICROS).toFixed(2);
  return `${sign}$${s}`;
}

export function usdToMicros(input: string): number | null {
  const n = Number(input.trim().replace(/^\$/, ""));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * MICROS);
}

