/**
 * Tollvex seller endpoint template (Cloudflare Worker, also runs on any
 * runtime with the Fetch API and Web Crypto: Deno, Bun, Node 18+).
 *
 * Tollvex calls your endpoint with:
 *   POST, JSON body {"request_id": "...", "listing": "you.tool", "input": {...}}
 *   x-tollvex-timestamp: unix seconds
 *   x-tollvex-signature: hex HMAC-SHA256 of "<timestamp>.<raw body>" with your listing secret
 * Reply with JSON (any shape); it is returned to the agent as `output`.
 * Any non-2xx status is reported to the agent as a failed call (not counted).
 */

export interface Env {
  /** The signing secret shown when you created the listing on tollvex.com/sellers. */
  TOLLVEX_SECRET: string;
}

type Call = { request_id: string; listing: string; input: Record<string, unknown> };

/** Requests older than this are refused, so a captured request cannot be replayed later. */
const MAX_AGE_SECONDS = 300;

const enc = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time comparison of two hex strings. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verify(req: Request, secret: string): Promise<{ ok: true; body: string } | { ok: false; reason: string }> {
  const ts = req.headers.get("x-tollvex-timestamp") ?? "";
  const sig = req.headers.get("x-tollvex-signature") ?? "";
  const body = await req.text(); // the raw body: re-serialised JSON would not match the signature
  if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > MAX_AGE_SECONDS) return { ok: false, reason: "stale or missing timestamp" };
  if (!safeEqual(await hmacHex(secret, `${ts}.${body}`), sig)) return { ok: false, reason: "bad signature" };
  return { ok: true, body };
}

/** Your tool. Replace this with the real work; `input` already matches your listing's input schema. */
async function handle(call: Call): Promise<unknown> {
  const name = String(call.input.name ?? "world");
  return { greeting: `Hello, ${name}!`, request_id: call.request_id };
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    if (!env.TOLLVEX_SECRET) return json({ error: "TOLLVEX_SECRET is not configured" }, 500);
    const v = await verify(req, env.TOLLVEX_SECRET);
    if (!v.ok) return json({ error: v.reason }, 401);
    let call: Call;
    try {
      call = JSON.parse(v.body);
    } catch {
      return json({ error: "invalid JSON" }, 400);
    }
    try {
      return json(await handle(call));
    } catch (e) {
      return json({ error: e instanceof Error ? e.message : "failed" }, 500);
    }
  },
};
