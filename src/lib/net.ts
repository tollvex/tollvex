import "server-only";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/**
 * Outbound fetch to user-supplied URLs (seller endpoints, web.read).
 * Blocks private / loopback / link-local targets, re-checks every redirect hop,
 * and caps the response size. DNS rebinding between check and connect is not
 * covered; that needs a pinned-IP agent and is out of MVP scope.
 */

export const USER_AGENT = process.env.NEXT_PUBLIC_BASE_URL
  ? `TollvexBot/0.1 (+${process.env.NEXT_PUBLIC_BASE_URL})`
  : "TollvexBot/0.1";

function v4Private(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

export function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) return v4Private(ip);
  const x = ip.toLowerCase();
  if (x === "::" || x === "::1") return true;
  const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return v4Private(mapped[1]);
  return /^(fc|fd|fe[89ab]|ff)/.test(x) || x.startsWith("64:ff9b:");
}

const allowPrivate = () => process.env.TOLLVEX_DEV_ALLOW_PRIVATE === "1";

/**
 * Resolves A/AAAA records. Uses the OS resolver on Node; on runtimes without a
 * working node:dns (Cloudflare Workers) falls back to DNS-over-HTTPS.
 */
async function resolveAll(host: string): Promise<string[]> {
  try {
    return (await lookup(host, { all: true })).map((a) => a.address);
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "ENOTFOUND" || code === "ENODATA") throw new Error("host not found");
  }
  const out: string[] = [];
  for (const type of ["A", "AAAA"]) {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error("DNS lookup failed");
    const j = (await res.json()) as { Answer?: { type: number; data: string }[] };
    for (const a of j.Answer ?? []) if (a.type === 1 || a.type === 28) out.push(a.data);
  }
  if (out.length === 0) throw new Error("host not found");
  return out;
}

export async function assertPublicUrl(raw: string, opts: { httpsOnly?: boolean } = {}): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("invalid URL");
  }
  const okProto = opts.httpsOnly && !allowPrivate() ? ["https:"] : ["https:", "http:"];
  if (!okProto.includes(url.protocol)) throw new Error(`URL must use ${okProto.join(" or ")}`);
  if (url.username || url.password) throw new Error("URL must not contain credentials");
  if (allowPrivate()) return url;

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    throw new Error("URL points to a private host");
  }
  const addrs = isIP(host) ? [host] : await resolveAll(host);
  if (addrs.length === 0 || addrs.some(isPrivateIp)) {
    throw new Error("URL points to a private network address");
  }
  return url;
}

export async function safeFetch(
  raw: string,
  init: RequestInit & { timeoutMs?: number; maxBytes?: number; httpsOnly?: boolean } = {},
): Promise<{ status: number; headers: Headers; body: string; url: string }> {
  const { timeoutMs = 20_000, maxBytes = 1_000_000, httpsOnly, ...rest } = init;
  const signal = AbortSignal.timeout(timeoutMs);
  let current = raw;
  for (let hop = 0; hop < 4; hop++) {
    const url = await assertPublicUrl(current, { httpsOnly });
    const res = await fetch(url, { ...rest, redirect: "manual", signal });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      current = new URL(res.headers.get("location")!, url).toString();
      continue;
    }
    return { status: res.status, headers: res.headers, body: await readCapped(res, maxBytes), url: url.toString() };
  }
  throw new Error("too many redirects");
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`response larger than ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
