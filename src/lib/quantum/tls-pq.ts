import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { openTcp } from "./tcp";

/*
 * Post-quantum TLS probe: sends a real TLS 1.3 ClientHello and reads only the server's
 * first reply (ServerHello / HelloRetryRequest / alert). No handshake is completed and no
 * application data is sent.
 */

export const GROUPS: Record<number, string> = {
  0x11ec: "X25519MLKEM768",
  0x11eb: "SecP256r1MLKEM768",
  0x11ed: "SecP384r1MLKEM1024",
  0x6399: "X25519Kyber768Draft00 (obsolete)",
  0x001d: "x25519",
  0x0017: "secp256r1",
  0x0018: "secp384r1",
  0x0019: "secp521r1",
  0x001e: "x448",
};
const PQ_GROUPS = new Set([0x11ec, 0x11eb, 0x11ed, 0x6399]);
const SUITES: Record<number, string> = { 0x1301: "TLS_AES_128_GCM_SHA256", 0x1302: "TLS_AES_256_GCM_SHA384", 0x1303: "TLS_CHACHA20_POLY1305_SHA256" };
const ALERTS: Record<number, string> = {
  10: "unexpected_message", 40: "handshake_failure", 47: "illegal_parameter", 50: "decode_error", 70: "protocol_version",
  71: "insufficient_security", 80: "internal_error", 112: "unrecognized_name", 109: "missing_extension",
};
/** SHA-256("HelloRetryRequest"): the ServerHello.random value that marks a HelloRetryRequest (RFC 8446 4.1.3). */
const HRR_RANDOM = "cf21ad74e59a6111be1d8c021e65b891c2a211167abb8c5e079e09e2c8a8339c";

const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const u24 = (n: number) => [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const ext = (type: number, body: number[] | Uint8Array) => [...u16(type), ...u16(body.length), ...body];
/** Random X25519 public value: 32 bytes with the top bit clear (a canonical u-coordinate, RFC 7748). */
const x25519Pub = () => {
  const b = rand(32);
  b[31] &= 0x7f;
  return b;
};
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

function keyShare(group: number): Uint8Array {
  if (group === 0x11ec) {
    // X25519MLKEM768 client share = ML-KEM-768 encapsulation key (1184 B) || X25519 public key (32 B).
    // The ML-KEM key is real (servers check its encoding); the X25519 part is a random
    // canonical u-coordinate. The private keys are discarded: the probe stops at ServerHello.
    const out = new Uint8Array(1216);
    out.set(ml_kem768.keygen().publicKey, 0);
    out.set(x25519Pub(), 1184);
    return out;
  }
  if (group === 0x001d) return x25519Pub();
  throw new Error(`no key share builder for group ${group}`);
}

export function clientHello(host: string, groups: number[], shares: number[]): Uint8Array {
  const sni = new TextEncoder().encode(host);
  const shareBytes = shares.flatMap((g) => {
    const k = keyShare(g);
    return [...u16(g), ...u16(k.length), ...k];
  });
  const exts = [
    ...ext(0x0000, [...u16(sni.length + 3), 0, ...u16(sni.length), ...sni]), // server_name
    ...ext(0x000a, [...u16(groups.length * 2), ...groups.flatMap(u16)]), // supported_groups
    ...ext(0x000d, [...u16(18), ...[0x0403, 0x0804, 0x0401, 0x0503, 0x0805, 0x0501, 0x0806, 0x0601, 0x0807].flatMap(u16)]), // signature_algorithms
    ...ext(0x0010, [...u16(12), 2, ...new TextEncoder().encode("h2"), 8, ...new TextEncoder().encode("http/1.1")]), // ALPN
    ...ext(0x002b, [2, 0x03, 0x04]), // supported_versions: TLS 1.3 only
    ...ext(0x002d, [1, 1]), // psk_key_exchange_modes: psk_dhe_ke
    ...ext(0x0033, [...u16(shareBytes.length), ...shareBytes]), // key_share
  ];
  const body = [
    0x03, 0x03, ...rand(32), // legacy_version, random
    32, ...rand(32), // legacy_session_id (middlebox compatibility)
    ...u16(6), 0x13, 0x01, 0x13, 0x02, 0x13, 0x03, // cipher suites
    1, 0, // compression: null
    ...u16(exts.length), ...exts,
  ];
  const hs = [0x01, ...u24(body.length), ...body];
  return new Uint8Array([0x16, 0x03, 0x01, ...u16(hs.length), ...hs]);
}

export type ProbeResult = {
  outcome: "server_hello" | "hello_retry_request" | "alert" | "tls12_or_older" | "closed" | "error";
  tls_version?: string;
  cipher_suite?: string;
  selected_group?: string;
  selected_group_id?: string;
  post_quantum?: boolean;
  alert?: string;
  error?: string;
  ms: number;
};

function parseServerHello(b: Uint8Array): Omit<ProbeResult, "ms"> {
  let p = 4; // after handshake type + length
  p += 2; // legacy_version
  const random = hex(b.subarray(p, p + 32));
  p += 32;
  const sidLen = b[p];
  p += 1 + sidLen;
  const suite = (b[p] << 8) | b[p + 1];
  p += 3; // suite + compression
  const extEnd = p + 2 + ((b[p] << 8) | b[p + 1]);
  p += 2;
  let version: number | null = null;
  let group: number | null = null;
  while (p + 4 <= extEnd && p + 4 <= b.length) {
    const type = (b[p] << 8) | b[p + 1];
    const len = (b[p + 2] << 8) | b[p + 3];
    const d = b.subarray(p + 4, p + 4 + len);
    if (type === 0x002b && len >= 2) version = (d[0] << 8) | d[1];
    if (type === 0x0033 && len >= 2) group = (d[0] << 8) | d[1];
    p += 4 + len;
  }
  const hrr = random === HRR_RANDOM;
  if (version !== 0x0304) return { outcome: "tls12_or_older", tls_version: "1.2 or older" };
  const g = group ?? undefined;
  return {
    outcome: hrr ? "hello_retry_request" : "server_hello",
    tls_version: "1.3",
    cipher_suite: SUITES[suite] ?? `0x${suite.toString(16)}`,
    ...(g !== undefined ? { selected_group: GROUPS[g] ?? "unknown", selected_group_id: `0x${g.toString(16).padStart(4, "0")}`, post_quantum: PQ_GROUPS.has(g) } : {}),
  };
}

/** Sends one ClientHello and classifies the server's first handshake message. */
export async function probe(host: string, groups: number[], shares: number[], timeoutMs = 5000): Promise<ProbeResult> {
  const t0 = Date.now();
  const deadline = t0 + timeoutMs;
  let sock: Awaited<ReturnType<typeof openTcp>> | null = null;
  const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timed out")), timeoutMs));
  try {
    const work = (async (): Promise<Omit<ProbeResult, "ms">> => {
      sock = await openTcp(host, 443, Math.max(500, deadline - Date.now()));
      await sock.write(clientHello(host, groups, shares));
      let buf = new Uint8Array(0);
      let hs = new Uint8Array(0);
      for await (const chunk of sock.chunks) {
        const merged = new Uint8Array(buf.length + chunk.length);
        merged.set(buf);
        merged.set(chunk, buf.length);
        buf = merged;
        while (buf.length >= 5) {
          const len = (buf[3] << 8) | buf[4];
          if (buf.length < 5 + len) break;
          const type = buf[0];
          const frag = buf.subarray(5, 5 + len);
          buf = buf.slice(5 + len);
          if (type === 0x15) return { outcome: "alert", alert: ALERTS[frag[1]] ?? `alert ${frag[1]}` };
          if (type !== 0x16) continue;
          const m = new Uint8Array(hs.length + frag.length);
          m.set(hs);
          m.set(frag, hs.length);
          hs = m;
          if (hs.length >= 4) {
            const hlen = (hs[1] << 16) | (hs[2] << 8) | hs[3];
            if (hs[0] !== 0x02) return { outcome: "error", error: `unexpected handshake message type ${hs[0]}` };
            if (hs.length >= 4 + hlen) return parseServerHello(hs.subarray(0, 4 + hlen));
          }
        }
      }
      return { outcome: "closed" };
    })();
    const r = await Promise.race([work, timeout]);
    return { ...r, ms: Date.now() - t0 };
  } catch (e) {
    return { outcome: "error", error: e instanceof Error ? e.message : String(e), ms: Date.now() - t0 };
  } finally {
    (sock as { close(): void } | null)?.close();
  }
}

export async function checkPq(host: string) {
  // 1. Only X25519MLKEM768 offered. 2. Browser-like: hybrid + classic shares, which does the server pick?
  const [pqOnly, browser] = await Promise.all([
    probe(host, [0x11ec], [0x11ec]),
    probe(host, [0x11ec, 0x001d, 0x0017, 0x0018], [0x11ec, 0x001d]),
  ]);
  const supported = pqOnly.outcome === "server_hello" && pqOnly.selected_group_id === "0x11ec";
  let verdict: string;
  if (supported) verdict = "supports X25519MLKEM768 (hybrid post-quantum key exchange, FIPS 203 ML-KEM-768 + X25519)";
  else if (pqOnly.outcome === "tls12_or_older") verdict = "no TLS 1.3, so no post-quantum key exchange";
  else if (pqOnly.outcome === "hello_retry_request" || (pqOnly.outcome === "alert" && ["handshake_failure", "insufficient_security"].includes(pqOnly.alert ?? ""))) {
    verdict = "does not accept X25519MLKEM768 (classical key exchange only)";
  } else verdict = "could not tell: the server could not be reached, closed the connection or rejected the probe for another reason";
  const conclusive = supported || verdict.startsWith("does not") || verdict.startsWith("no TLS");
  return { supported: conclusive ? supported : null, verdict, pqOnly, browser };
}
