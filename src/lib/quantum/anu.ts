import { USER_AGENT } from "../net";
import { UpstreamError } from "../tools/shared";

/*
 * ANU Quantum Random Numbers: one request returns up to 1024 uint16 values measured from
 * vacuum fluctuations. The free key has a small monthly quota, so this isolate keeps an
 * unused pool of bits and serves later calls from it. Every bit is handed out at most once.
 */

const POOL_VALUES = 1024;

let bits: Uint8Array = new Uint8Array(0); // one bit per byte, unused bits only
let pos = 0;
let fetchedAt: string | null = null;
let inflight: Promise<void> | null = null;

async function refill(): Promise<void> {
  const key = process.env.ANU_QRNG_API_KEY;
  if (!key) throw new UpstreamError("ANU Quantum Random Numbers is not configured");
  const res = await fetch(`https://api.quantumnumbers.anu.edu.au?length=${POOL_VALUES}&type=uint16`, {
    headers: { "x-api-key": key, accept: "application/json", "user-agent": USER_AGENT },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 403 || res.status === 429) {
    throw new UpstreamError(`ANU quantum random number quota is used up (HTTP ${res.status}); the free plan allows only a few requests per month`);
  }
  if (!res.ok) throw new UpstreamError(`ANU Quantum Random Numbers returned HTTP ${res.status}`);
  const j = (await res.json()) as { success?: boolean; data?: number[]; message?: string };
  if (!j.success || !Array.isArray(j.data) || j.data.length === 0) {
    throw new UpstreamError(`ANU Quantum Random Numbers: ${String(j.message ?? "no data returned").slice(0, 120)}`);
  }
  const fresh = new Uint8Array(j.data.length * 16);
  j.data.forEach((v, i) => {
    for (let b = 0; b < 16; b++) fresh[i * 16 + b] = (v >> (15 - b)) & 1;
  });
  // Keep leftover unused bits, then the new ones.
  const left = bits.subarray(pos);
  const merged = new Uint8Array(left.length + fresh.length);
  merged.set(left);
  merged.set(fresh, left.length);
  bits = merged;
  pos = 0;
  fetchedAt = new Date().toISOString();
}

export const poolRemainingBits = () => bits.length - pos;
export const poolFetchedAt = () => fetchedAt;

/** Makes sure at least `n` unused bits are in the pool (at most one upstream request). */
export async function ensureBits(n: number): Promise<boolean> {
  if (poolRemainingBits() >= n) return false;
  inflight ??= refill().finally(() => (inflight = null));
  await inflight;
  if (poolRemainingBits() < n) throw new UpstreamError("not enough quantum random bits for this request; ask for fewer values");
  return true;
}

/** Takes `k` (≤ 48) unused bits as an integer. */
export function takeBits(k: number): number {
  if (poolRemainingBits() < k) throw new UpstreamError("quantum random pool ran out in the middle of a request; retry");
  let v = 0;
  for (let i = 0; i < k; i++) v = v * 2 + bits[pos++];
  return v;
}

/** Uniform integer in [0, n) by rejection sampling (no modulo bias). */
export function uniform(n: number): number {
  if (n <= 1) return 0;
  const k = Math.ceil(Math.log2(n));
  for (;;) {
    const v = takeBits(k);
    if (v < n) return v;
  }
}
