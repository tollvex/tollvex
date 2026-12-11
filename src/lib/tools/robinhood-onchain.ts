import "server-only";
import { USER_AGENT } from "../net";
import { getJson, q, UpstreamError, type BuiltinTool } from "./shared";

/*
 * Robinhood Chain (chain id 4663) indexer and market-data tools: Blockscout PRO API, Alchemy,
 * Codex (codex.io) and Zerion. Robinhood Chain is the only chain covered: every request is pinned
 * to it and anything about other networks is dropped from responses.
 * Keys are read only inside run() via process.env, sent as headers where the upstream allows,
 * and scrubbed (raw and URL-encoded) from every error message. Nothing returned contains a key.
 */

// Upstream JSON is loosely shaped and trimmed field by field below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type L = any;
type Params = Record<string, unknown>;

const CHAIN = "Robinhood Chain";
const EXPLORER = "https://robinhoodchain.blockscout.com";
const txLink = (h: unknown) => (h ? `${EXPLORER}/tx/${h}` : null);
const addrLink = (a: unknown) => (a ? `${EXPLORER}/address/${a}` : null);
const tokenLink = (a: unknown) => (a ? `${EXPLORER}/token/${a}` : null);

// ---------- shared helpers ----------

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new UpstreamError(`${name} is not configured`);
  return v;
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Runs an upstream call; any error message has the secret (raw and URL-encoded) removed. */
async function keyed<T>(secret: string, fn: () => Promise<T>, map?: (msg: string) => string | undefined): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const scrub = (s: string) => s.split(secret).join("***").split(q(secret)).join("***");
    const msg = scrub(errText(e));
    throw new UpstreamError(scrub(map?.(msg) ?? msg));
  }
}

function qs(params: Params): string {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${q(String(v))}`)
    .join("&");
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
const round = (n: number | null, d = 2) => (n === null ? null : Number(n.toFixed(d)));
/** Fractional change (0.012) -> percent (1.2). */
const pct = (v: unknown, d = 2) => {
  const n = num(v);
  return n === null ? null : Number((n * 100).toFixed(d));
};
const unixIso = (s: unknown) => {
  const n = num(s);
  return n ? new Date(n * 1000).toISOString() : null;
};
const isoOrNull = (s: unknown) => {
  if (!s) return null;
  const d = new Date(String(s));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const clip = (s: unknown, n: number) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v : String(v ?? "").split(","))
    .map((s) => String(s).trim())
    .filter(Boolean);

function addr(v: unknown, field = "address"): string {
  const s = String(v ?? "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(s)) throw new UpstreamError(`${field} must be a 0x-prefixed 40-hex-character Robinhood Chain address`);
  return s.toLowerCase();
}
/** Token/pair address, or a 32-byte pool id (v4-style pools are identified that way). */
function poolOrAddr(v: unknown, field = "address"): string {
  const s = String(v ?? "").trim().toLowerCase();
  if (/^0x[0-9a-f]{64}$/.test(s)) return s;
  return addr(s, field);
}
function txHash(v: unknown): string {
  const s = String(v ?? "").trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(s)) throw new UpstreamError("hash must be a 0x-prefixed 64-hex-character transaction hash");
  return s.toLowerCase();
}

/** Integer in base units (decimal or 0x hex string) -> exact decimal string, trailing zeros trimmed. */
function units(raw: unknown, decimals: unknown): string | null {
  const d = Number(decimals);
  if (raw === null || raw === undefined || raw === "" || !Number.isInteger(d) || d < 0 || d > 77) return null;
  try {
    const s = String(raw);
    let b = s.startsWith("0x") ? BigInt(s) : BigInt(s.split(".")[0] || "0");
    const neg = b < BigInt(0);
    if (neg) b = -b;
    const base = BigInt(10) ** BigInt(d);
    const whole = (b / base).toString();
    const frac = d ? (b % base).toString().padStart(d, "0").replace(/0+$/, "") : "";
    return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
  } catch {
    return null;
  }
}
const rawInt = (v: unknown) => {
  try {
    return v === null || v === undefined || v === "" ? null : BigInt(String(v)).toString();
  } catch {
    return null;
  }
};

/** Opaque pagination cursor (base64 JSON) so agents can pass it straight back. */
const encCursor = (o: unknown) => (o && (typeof o !== "object" || Object.keys(o as object).length) ? btoa(JSON.stringify(o)) : null);
function decCursor<T = Params>(s: unknown): T | null {
  if (!s) return null;
  try {
    return JSON.parse(atob(String(s))) as T;
  } catch {
    throw new UpstreamError("cursor is not valid; pass next_cursor from a previous result unchanged");
  }
}

/** ISO date/time or unix seconds -> unix seconds. */
function toUnix(v: unknown, field: string): number {
  if (typeof v === "number") return Math.floor(v > 1e12 ? v / 1000 : v);
  const s = String(v ?? "").trim();
  if (/^\d+$/.test(s)) return toUnix(Number(s), field);
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new UpstreamError(`${field} must be an ISO date/time or unix seconds`);
  return Math.floor(t / 1000);
}

/** Evenly thins a series to at most `max` points, keeping the last one. */
function thin<T>(arr: T[], max: number): T[] {
  if (arr.length <= max) return arr;
  const step = arr.length / max;
  const out: T[] = [];
  for (let i = 0; i < max - 1; i++) out.push(arr[Math.floor(i * step)]);
  out.push(arr[arr.length - 1]);
  return out;
}

/** Drops inline data: URIs (often 10+ KB of base64) and non-http links. */
const url = (u: unknown) => (typeof u === "string" && /^https?:\/\//.test(u) ? u : null);

// =====================================================================
// Blockscout PRO API
// =====================================================================

const BS_UP = "Blockscout PRO API (Robinhood Chain explorer indexer)";
const BS_ATTR = "Data: Blockscout (blockscout.com), Robinhood Chain explorer robinhoodchain.blockscout.com.";
const BS_LIMITS =
  "Free Blockscout PRO plan: 100,000 credits/day and 5 requests/second (docs; verified via x-credits-remaining / x-ratelimit headers). One REST call costs about 10-30 credits (measured). Pages are fixed at 50 items; follow next_cursor for more. Verified source/ABI exists only for contracts someone verified on the explorer.";
const BS_BASE = "https://api.blockscout.com/4663/api";

async function bs<T = L>(path: string, params: Params = {}): Promise<T> {
  const key = need("BLOCKSCOUT_API_KEY");
  return keyed(key, () => getJson<T>(`${BS_BASE}/v2/${path}?${qs({ ...params, apikey: key })}`, { timeoutMs: 25_000 }), (m) => {
    if (m === "not found") return "not found on Robinhood Chain (Blockscout)";
    if (/HTTP 422/.test(m)) return "Blockscout rejected the input (check the address, hash or filter)";
    if (/HTTP 4(01|03)/.test(m)) return "Blockscout refused the API key";
    if (/HTTP 429/.test(m)) return "Blockscout rate limit or daily credits exhausted; retry later";
    return undefined;
  });
}

/** Etherscan-compatible Blockscout endpoint (module/action). */
async function bsx<T = L>(params: Params): Promise<T> {
  const key = need("BLOCKSCOUT_API_KEY");
  const r = await keyed(key, () => getJson<L>(`${BS_BASE}?${qs({ ...params, apikey: key })}`, { timeoutMs: 20_000 }));
  if (r.status !== "1") throw new UpstreamError(`Blockscout: ${clip(r.message ?? r.result ?? "no result", 160)}`);
  return r.result as T;
}

/** Tag names from Blockscout address metadata (Open Labels Initiative etc.). */
const bsLabels = (a: L): string[] => [
  ...new Set([...(a?.metadata?.tags ?? []).map((t: L) => t.name), ...(a?.public_tags ?? []).map((t: L) => t.display_name ?? t.label)].filter(Boolean)),
];
const bsName = (a: L): string | null => a?.name ?? bsLabels(a)[0] ?? null;
const bsWho = (a: L) =>
  a
    ? {
        address: a.hash,
        name: bsName(a),
        is_contract: !!a.is_contract,
        ...(a.is_verified ? { verified: true } : {}),
        ...(a.is_scam || (a.reputation && a.reputation !== "ok") ? { flagged_scam: true } : {}),
      }
    : null;
const bsToken = (t: L) =>
  t
    ? {
        address: t.address_hash,
        name: t.name,
        symbol: t.symbol,
        type: t.type,
        decimals: num(t.decimals),
        ...(t.reputation && t.reputation !== "ok" ? { flagged_scam: true } : {}),
      }
    : null;
const bsAmount = (total: L, decimals?: unknown) => {
  if (!total) return { amount: null, amount_raw: null, token_id: null };
  const d = total.decimals ?? decimals;
  return { amount: total.value != null ? units(total.value, d ?? 0) : null, amount_raw: rawInt(total.value), token_id: total.token_id ?? null };
};
const bsNext = (r: L) => encCursor(r?.next_page_params);

function bsTxRow(t: L) {
  return {
    hash: t.hash,
    time: isoOrNull(t.timestamp),
    block: t.block_number ?? null,
    status: t.result ?? t.status ?? null,
    method: t.method ?? null,
    from: t.from?.hash ?? null,
    to: t.to?.hash ?? t.created_contract?.hash ?? null,
    to_name: bsName(t.to) ?? undefined,
    value_eth: units(t.value, 18),
    fee_eth: units(t.fee?.value, 18),
    types: t.transaction_types ?? [],
    explorer: txLink(t.hash),
  };
}
function bsTransferRow(t: L) {
  return {
    tx: t.transaction_hash,
    time: isoOrNull(t.timestamp),
    block: t.block_number ?? null,
    log_index: t.log_index ?? null,
    type: t.type ?? null,
    method: t.method ?? null,
    from: t.from?.hash ?? null,
    to: t.to?.hash ?? null,
    token: bsToken(t.token),
    ...bsAmount(t.total, t.token?.decimals),
    explorer: txLink(t.transaction_hash),
  };
}

/** Renders a Blockscout transaction-interpreter template with its variables. */
function bsSummary(s: L): string {
  const vars = s.summary_template_variables ?? {};
  return String(s.summary_template ?? "").replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = vars[k];
    if (!v) return k;
    const x = v.value;
    if (v.type === "address") return bsName(x) ? `${bsName(x)} (${x.hash})` : x?.hash ?? "";
    if (v.type === "token") return x?.symbol ?? x?.address_hash ?? "";
    if (typeof x === "string" || typeof x === "number") return String(x);
    return x?.symbol ?? x?.name ?? x?.hash ?? JSON.stringify(x);
  });
}

// =====================================================================
// Alchemy
// =====================================================================

const AL_UP = "Alchemy (robinhood-mainnet)";
const AL_ATTR = "Data: Alchemy (alchemy.com).";
const AL_LIMITS =
  "Alchemy free tier (docs): 30M compute units/month. On robinhood-mainnet the free key has alchemy_getAssetTransfers, token balances/metadata, NFT API v3 (owners, collections, metadata), current token prices by address and the Portfolio tokens/NFTs endpoints (verified). Refused or unsupported here (verified): historical token prices, transaction-history Data API, NFT floor prices, spam-contract check, NFT sales (deprecated), asset-change simulation (internal error), trace_* (not on this network), debug_* (paid tiers), and eth_getLogs beyond a 10-block range.";
const AL_NET = "robinhood-mainnet";

async function alRpc<T = L>(method: string, params: unknown[]): Promise<T> {
  const key = need("ALCHEMY_API_KEY");
  const r = await keyed(key, () =>
    getJson<L>(`https://robinhood-mainnet.g.alchemy.com/v2/${key}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      timeoutMs: 20_000,
    }),
  );
  if (r.error) throw new UpstreamError(`Alchemy (${method}): ${clip(String(r.error.message).split(key).join("***"), 200)}`);
  return r.result as T;
}
async function alNft<T = L>(path: string, params: Params): Promise<T> {
  const key = need("ALCHEMY_API_KEY");
  return keyed(key, () => getJson<T>(`https://robinhood-mainnet.g.alchemy.com/nft/v3/${key}/${path}?${qs(params)}`, { timeoutMs: 20_000 }), (m) =>
    /HTTP 400/.test(m) ? `Alchemy NFT API: ${clip(m.replace(/^.*?"message":"?/, "").replace(/"?\}+$/, ""), 160)}` : undefined,
  );
}
async function alApi<T = L>(path: string, body?: unknown): Promise<T> {
  const key = need("ALCHEMY_API_KEY");
  return keyed(key, () =>
    getJson<T>(`https://api.g.alchemy.com/${path.replace("{key}", key)}`, {
      ...(body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      timeoutMs: 20_000,
    }),
  );
}

/** USD prices for Robinhood Chain token addresses (25 per request). */
async function alPrices(addresses: string[]): Promise<Map<string, { usd: number | null; updated: string | null }>> {
  const out = new Map<string, { usd: number | null; updated: string | null }>();
  const chunks: string[][] = [];
  for (let i = 0; i < addresses.length; i += 25) chunks.push(addresses.slice(i, i + 25));
  const res = await Promise.all(
    chunks.map((c) => alApi<L>("prices/v1/{key}/tokens/by-address", { addresses: c.map((address) => ({ network: AL_NET, address })) })),
  );
  for (const r of res)
    for (const x of r.data ?? []) {
      const p = (x.prices ?? []).find((y: L) => y.currency === "usd");
      out.set(String(x.address).toLowerCase(), { usd: num(p?.value), updated: isoOrNull(p?.lastUpdatedAt) });
    }
  return out;
}
const alEthPrice = async () => {
  const r = await alApi<L>("prices/v1/{key}/tokens/by-symbol?symbols=ETH");
  return num(r.data?.[0]?.prices?.find((p: L) => p.currency === "usd")?.value);
};

const alNftRow = (n: L) => ({
  contract: n.contract?.address ?? n.contractAddress ?? null,
  collection: n.contract?.name ?? n.collection?.name ?? null,
  token_id: n.tokenId,
  type: n.tokenType ?? n.contract?.tokenType ?? null,
  name: n.name ?? null,
  description: n.description ? clip(n.description, 300) : null,
  image: url(n.image?.cachedUrl) ?? url(n.image?.originalUrl),
  balance: n.balance != null ? Number(n.balance) : undefined,
  attributes: Array.isArray(n.raw?.metadata?.attributes) ? n.raw.metadata.attributes.slice(0, 20) : undefined,
  spam: n.contract?.isSpam ?? n.isSpam ?? undefined,
  explorer: `${EXPLORER}/token/${n.contract?.address ?? n.contractAddress}/instance/${n.tokenId}`,
});
const alContractRow = (c: L) => ({
  contract: c.address,
  name: c.name ?? null,
  symbol: c.symbol ?? null,
  type: c.tokenType ?? null,
  total_supply: c.totalSupply ?? null,
  deployer: c.contractDeployer ?? null,
  deployed_block: c.deployedBlockNumber ?? null,
  owned_count: c.numDistinctTokensOwned != null ? Number(c.numDistinctTokensOwned) : undefined,
  spam: c.isSpam ?? false,
  explorer: tokenLink(c.address),
});

// =====================================================================
// Codex (codex.io)
// =====================================================================

const CX_UP = "Codex GraphQL API (codex.io)";
const CX_ATTR = "Data: Codex (codex.io).";
const CX_LIMITS =
  "Codex free plan (docs): 10,000 compute units per month, 5 requests/second, so calls are capped per day here. Included and verified on Robinhood Chain: token filters/search/trending, token info and prices (current and historical), OHLCV bars, swap events for a token, pair or wallet, pair stats and network stats. Refused on the free plan (verified 'Not authorized: please upgrade'): token holders, wallet balances, wallet stats/PnL, wallet filters and top traders; websockets, webhooks and launchpad events are paid-only (docs).";
const CX_NET = 4663;

async function cx<T = L>(query: string, variables: Params = {}): Promise<T> {
  const key = need("CODEX_API_KEY");
  const r = await keyed(key, () =>
    getJson<L>("https://graph.codex.io/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: key },
      body: JSON.stringify({ query, variables }),
      timeoutMs: 20_000,
    }),
  );
  if (r.errors?.length) {
    const m = String(r.errors[0].message ?? "error");
    throw new UpstreamError(/not authorized/i.test(m) ? "Codex: this data needs a paid Codex plan" : `Codex: ${clip(m.split(key).join("***"), 200)}`);
  }
  return r.data as T;
}

/** symbol/decimals for token addresses in one query. */
async function cxSymbols(addresses: string[]): Promise<Map<string, { symbol: string; name: string; decimals: number }>> {
  const uniq = [...new Set(addresses.filter(Boolean).map((a) => a.toLowerCase()))].slice(0, 50);
  const out = new Map<string, { symbol: string; name: string; decimals: number }>();
  if (!uniq.length) return out;
  const r = await cx<L>("query($ids:[TokenInput!]!){ tokens(ids:$ids){ address symbol name decimals } }", {
    ids: uniq.map((address) => ({ address, networkId: CX_NET })),
  }).catch(() => ({ tokens: [] }));
  for (const t of r.tokens ?? []) if (t) out.set(String(t.address).toLowerCase(), { symbol: t.symbol, name: t.name, decimals: t.decimals });
  return out;
}

type Syms = Map<string, { symbol: string; name: string; decimals: number }>;
const CX_SWAP_FIELDS =
  "eventDisplayType timestamp transactionHash maker quoteToken token0Address token1Address token0SwapValueUsd token1SwapValueUsd address blockNumber data{ ... on SwapEventData { amount0 amount1 } }";

/**
 * A Codex swap seen from one token's side: `focus` when it is in the pair, otherwise the pair's token of
 * interest. amount0/amount1 are raw pool deltas (negative = the pool paid it out, so the trader bought it).
 */
function cxSwap(e: L, syms: Syms, focus?: string) {
  const d = e.data ?? {};
  const t0 = String(e.token0Address ?? "").toLowerCase();
  const t1 = String(e.token1Address ?? "").toLowerCase();
  const f = focus && (focus === t0 || focus === t1) ? focus : e.quoteToken === "token0" ? t0 : t1;
  const isT0 = f === t0;
  const other = isT0 ? t1 : t0;
  const rawF = String((isT0 ? d.amount0 : d.amount1) ?? "");
  const rawO = String((isT0 ? d.amount1 : d.amount0) ?? "");
  const sf = syms.get(f);
  const so = syms.get(other);
  const amount = sf && rawF ? units(rawF.replace(/^-/, ""), sf.decimals) : null;
  const paired = so && rawO ? units(rawO.replace(/^-/, ""), so.decimals) : null;
  const price = num(isT0 ? e.token0SwapValueUsd : e.token1SwapValueUsd);
  return {
    time: unixIso(e.timestamp),
    side: rawF ? (rawF.startsWith("-") ? "Buy" : "Sell") : e.eventDisplayType ?? null,
    token: f,
    symbol: sf?.symbol ?? null,
    amount,
    price_usd: price !== null ? Number(price.toPrecision(10)) : null,
    value_usd: price !== null && amount !== null ? round(Number(amount) * price, 2) : null,
    paired_token: other,
    paired_symbol: so?.symbol ?? null,
    paired_amount: paired,
    maker: e.maker ?? null,
    pair: e.address ?? null,
    block: e.blockNumber ?? null,
    tx: e.transactionHash,
    explorer: txLink(e.transactionHash),
  };
}

const CX_TOKEN_STATS = `token{ address name symbol decimals } priceUSD change1 change4 change12 change24 volume1 volume4 volume12 volume24 buyCount24 sellCount24 uniqueBuys24 uniqueSells24 buyVolume24 sellVolume24 liquidity marketCap circulatingMarketCap fdv holders high24 low24 txnCount24 createdAt lastTransaction pair{ address } exchanges{ name }`;
function cxTokenRow(r: L) {
  return {
    address: r.token?.address ?? null,
    name: r.token?.name ?? null,
    symbol: r.token?.symbol ?? null,
    price_usd: num(r.priceUSD),
    change_1h_pct: pct(r.change1),
    change_4h_pct: pct(r.change4),
    change_12h_pct: pct(r.change12),
    change_24h_pct: pct(r.change24),
    high_24h: num(r.high24),
    low_24h: num(r.low24),
    volume_24h_usd: round(num(r.volume24), 0),
    volume_1h_usd: round(num(r.volume1), 0),
    buy_volume_24h_usd: round(num(r.buyVolume24), 0),
    sell_volume_24h_usd: round(num(r.sellVolume24), 0),
    buys_24h: r.buyCount24 ?? null,
    sells_24h: r.sellCount24 ?? null,
    unique_buyers_24h: r.uniqueBuys24 ?? null,
    unique_sellers_24h: r.uniqueSells24 ?? null,
    transactions_24h: r.txnCount24 ?? null,
    liquidity_usd: round(num(r.liquidity), 0),
    market_cap_usd: round(num(r.circulatingMarketCap) || num(r.marketCap), 0),
    fdv_usd: num(r.fdv) ? round(num(r.fdv), 0) : null,
    holders: r.holders ?? null,
    top_pair: r.pair?.address ?? null,
    dexes: [...new Set((r.exchanges ?? []).map((x: L) => x.name))],
    created: unixIso(r.createdAt),
    last_trade: unixIso(r.lastTransaction),
    explorer: tokenLink(r.token?.address),
  };
}

// =====================================================================
// Zerion
// =====================================================================

const ZR_UP = "Zerion API";
const ZR_ATTR = "Data: Zerion (zerion.io).";
const ZR_LIMITS =
  "Zerion demo/free key: 300 requests per day and 1 request/second for the whole key (verified from ratelimit-org-* headers). Zerion also throttles shared Cloudflare egress IPs, so calls can return 429 with quota left (verified Dec 2026); so every tool here makes one request and is capped per day. All queries are filtered to Robinhood Chain. Fresh wallets can answer 202 (still indexing) or 503 (PnL being computed); retry after ~10 s. NFT positions on Robinhood Chain stayed 'processing' with no data in testing, so no NFT tool is offered.";

async function zr(path: string, params: Params = {}): Promise<{ status: number; body: L }> {
  const key = need("ZERION_API_KEY");
  const auth = `Basic ${btoa(`${key}:`)}`;
  const go = () =>
    fetch(`https://api.zerion.io/v1/${path}?${qs(params)}`, {
      headers: { accept: "application/json", authorization: auth, "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(20_000),
    });
  return keyed(key, async () => {
    let res = await go();
    if (res.status === 429 || res.status === 503) {
      await new Promise((r) => setTimeout(r, res.status === 429 ? 1_100 : 3_000));
      res = await go();
    }
    const text = await res.text();
    let body: L = null;
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    if (res.status === 503) throw new UpstreamError("Zerion is still computing this wallet's data; retry in about 10 seconds");
    if (res.status === 429) throw new UpstreamError("Zerion rate limit or daily quota reached; retry later");
    if (res.status === 404) throw new UpstreamError("not found on Zerion");
    if (!res.ok) {
      const d = body?.errors?.[0];
      throw new UpstreamError(`Zerion HTTP ${res.status}: ${clip(d ? `${d.title}${d.detail ? ` (${d.detail})` : ""}` : text, 160)}`);
    }
    return { status: res.status, body };
  });
}

/** Robinhood Chain implementation of a Zerion fungible (address + decimals). */
const zrImpl = (f: L) => (f?.implementations ?? []).find((i: L) => i.chain_id === "robinhood") ?? null;
/** Zerion names the native coin after its home network; on Robinhood Chain it is plain Ether. */
const zrName = (f: L) => (f?.id === "eth" ? "Ether" : f?.name ?? null);
const zrToken = (f: L) => {
  const impl = zrImpl(f);
  return { symbol: f?.symbol ?? null, name: zrName(f), address: impl ? impl.address || "native" : null, verified: !!f?.flags?.verified };
};
const zrQty = (qty: L) => ({ amount: qty?.numeric ?? null, amount_raw: qty?.int ?? null });
const zrCursor = (next: unknown) => {
  if (!next) return null;
  try {
    return new URL(String(next)).searchParams.get("page[after]");
  } catch {
    return null;
  }
};

// =====================================================================
// Tools
// =====================================================================

export const ROBINHOOD_ONCHAIN_TOOLS: BuiltinTool[] = [
  // ---------------- Blockscout ----------------
  {
    slug: "blockscout.address",
    name: "Robinhood Chain address profile (Blockscout)",
    kind: "data",
    category: "finance",
    summary: "Who is this Robinhood Chain address: name/labels, wallet or contract, verified, scam flag, ETH balance in USD, creator, proxy implementation and lifetime counts of transactions and token transfers.",
    description:
      "Blockscout indexer profile of one address on Robinhood Chain: contract name and public labels, contract/verified/proxy status, creator and creation tx, ETH balance with USD value, and lifetime counters (transactions, token transfers, gas used). Up to 20 extra `addresses` get only their ETH balances (one batched call).",
    upstream: BS_UP,
    attribution: BS_ATTR,
    requiresEnv: "BLOCKSCOUT_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "0x address" },
        addresses: { type: "array", description: "Optional: up to 20 more addresses for an ETH-balance-only comparison" },
      },
      required: ["address"],
    },
    example: { address: "0x8366a39cc670b4001a1121b8f6a443a643e40951" },
    cacheTtl: 120,
    probe: { everyMinutes: 240, weight: 2 },
    globalDailyLimit: 300,
    limits: BS_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const more = list(i.addresses).map((x) => addr(x, "addresses")).slice(0, 20);
      const [info, counters, multi] = await Promise.all([
        bs<L>(`addresses/${a}`),
        bs<L>(`addresses/${a}/counters`).catch(() => null),
        more.length ? bsx<L[]>({ module: "account", action: "balancemulti", address: more.join(",") }).catch(() => null) : Promise.resolve(null),
      ]);
      const eth = units(info.coin_balance ?? "0", 18);
      const rate = num(info.exchange_rate);
      return {
        chain: CHAIN,
        address: info.hash,
        name: bsName(info),
        labels: bsLabels(info),
        is_contract: !!info.is_contract,
        verified: !!info.is_verified,
        flagged_scam: !!info.is_scam || (info.reputation && info.reputation !== "ok") || false,
        proxy_type: info.proxy_type ?? null,
        implementations: (info.implementations ?? []).map((x: L) => ({ address: x.address_hash, name: x.name ?? null })),
        token: info.token ? bsToken(info.token) : null,
        creator: info.creator_address_hash ?? null,
        creation_tx: info.creation_transaction_hash ?? null,
        eth_balance: eth,
        eth_balance_raw: rawInt(info.coin_balance ?? "0"),
        eth_price_usd: rate,
        balance_usd: rate !== null && eth !== null ? round(Number(eth) * rate, 2) : null,
        has_tokens: !!info.has_tokens,
        has_token_transfers: !!info.has_token_transfers,
        counters: counters
          ? {
              transactions: num(counters.transactions_count),
              token_transfers: num(counters.token_transfers_count),
              gas_used: num(counters.gas_usage_count),
            }
          : null,
        other_balances: multi
          ? multi.map((m: L) => ({ address: m.account, eth_balance: units(m.balance, 18), explorer: addrLink(m.account) }))
          : undefined,
        explorer: addrLink(info.hash),
      };
    },
  },
  {
    slug: "blockscout.history",
    name: "Robinhood Chain address history (Blockscout)",
    kind: "data",
    category: "finance",
    summary: "Full, paginated history of a Robinhood Chain address: transactions, token transfers (ERC-20/721/1155), internal ETH transfers, or ETH balance history, newest first.",
    description:
      "kind=transactions | token_transfers | internal | balance_history. `direction` (from|to) filters transactions, token transfers and internal transfers; `token` limits token transfers to one contract; `token_type` filters ERC-20/ERC-721/ERC-1155. Returns up to 50 rows per page; pass next_cursor back as `cursor` for older rows. Unlike robinhood.transfers (recent block window), this covers the address's whole history.",
    upstream: BS_UP,
    attribution: BS_ATTR,
    requiresEnv: "BLOCKSCOUT_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "0x address" },
        kind: { type: "string", enum: ["transactions", "token_transfers", "internal", "balance_history"], default: "transactions" },
        direction: { type: "string", enum: ["any", "from", "to"], default: "any", description: "Sent (from) or received (to)" },
        token: { type: "string", description: "kind=token_transfers: only this token contract" },
        token_type: { type: "string", enum: ["ERC-20", "ERC-721", "ERC-1155", "any"], default: "any" },
        cursor: { type: "string", description: "next_cursor from the previous page" },
      },
      required: ["address"],
    },
    example: { address: "0x0cffe9e78d8d1ec6377d570efb2472919d70e411", kind: "token_transfers", token_type: "ERC-20" },
    cacheTtl: 60,
    probe: { everyMinutes: 240 },
    globalDailyLimit: 400,
    limits: BS_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const page = decCursor(i.cursor) ?? {};
      const dir = i.direction === "from" || i.direction === "to" ? String(i.direction) : undefined;
      const kind = String(i.kind);
      if (kind === "balance_history") {
        const r = await bs<L>(`addresses/${a}/coin-balance-history`, page);
        return {
          chain: CHAIN,
          address: a,
          kind,
          rows: (r.items ?? []).map((x: L) => ({
            time: isoOrNull(x.block_timestamp),
            block: x.block_number,
            eth_balance: units(x.value, 18),
            delta_eth: units(x.delta, 18),
            tx: x.transaction_hash ?? null,
          })),
          next_cursor: bsNext(r),
          explorer: addrLink(a),
        };
      }
      if (kind === "token_transfers") {
        const params: Params = { ...page, filter: dir, type: i.token_type !== "any" ? i.token_type : undefined, token: i.token ? addr(i.token, "token") : undefined };
        const r = await bs<L>(`addresses/${a}/token-transfers`, params);
        return {
          chain: CHAIN,
          address: a,
          kind,
          rows: (r.items ?? []).map((t: L) => ({ ...bsTransferRow(t), direction: t.to?.hash?.toLowerCase() === a ? "in" : "out" })),
          next_cursor: bsNext(r),
          explorer: addrLink(a),
        };
      }
      if (kind === "internal") {
        const r = await bs<L>(`addresses/${a}/internal-transactions`, { ...page, filter: dir });
        return {
          chain: CHAIN,
          address: a,
          kind,
          rows: (r.items ?? []).map((t: L) => ({
            tx: t.transaction_hash,
            time: isoOrNull(t.timestamp),
            block: t.block_number ?? t.block ?? null,
            type: t.type ?? null,
            success: t.success ?? null,
            from: t.from?.hash ?? null,
            to: t.to?.hash ?? t.created_contract?.hash ?? null,
            value_eth: units(t.value, 18),
            direction: t.to?.hash?.toLowerCase() === a ? "in" : "out",
            explorer: txLink(t.transaction_hash),
          })),
          next_cursor: bsNext(r),
          explorer: addrLink(a),
        };
      }
      const r = await bs<L>(`addresses/${a}/transactions`, { ...page, filter: dir });
      return {
        chain: CHAIN,
        address: a,
        kind: "transactions",
        rows: (r.items ?? []).map((t: L) => ({ ...bsTxRow(t), direction: t.from?.hash?.toLowerCase() === a ? "out" : "in" })),
        next_cursor: bsNext(r),
        explorer: addrLink(a),
      };
    },
  },
  {
    slug: "blockscout.holdings",
    name: "Robinhood Chain token holdings (Blockscout)",
    kind: "data",
    category: "finance",
    summary: "Every token a Robinhood Chain address holds (ERC-20, or NFTs with ERC-721/1155), with balances, USD price and value where known, and scam flags; sorted by USD value.",
    description:
      "Blockscout's indexed token balances for one address. ERC-20 rows carry an exact decimal amount, the raw integer, USD price (exchange_rate) and value. Tokens Blockscout marks as scam are hidden unless include_flagged=true. One page holds up to 50 tokens; pass next_cursor as `cursor` for more.",
    upstream: BS_UP,
    attribution: BS_ATTR,
    requiresEnv: "BLOCKSCOUT_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "0x address" },
        token_type: { type: "string", enum: ["ERC-20", "ERC-721", "ERC-1155"], default: "ERC-20" },
        include_flagged: { type: "boolean", default: false, description: "Include tokens Blockscout flags as scam" },
        cursor: { type: "string" },
      },
      required: ["address"],
    },
    example: { address: "0x0cffe9e78d8d1ec6377d570efb2472919d70e411" },
    cacheTtl: 120,
    probe: { everyMinutes: 240 },
    globalDailyLimit: 300,
    limits: BS_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const r = await bs<L>(`addresses/${a}/tokens`, { ...(decCursor(i.cursor) ?? {}), type: i.token_type });
      const all = (r.items ?? []).map((x: L) => {
        const t = x.token ?? {};
        const amount = units(x.value, t.decimals ?? 0);
        const price = num(t.exchange_rate);
        return {
          token: t.address_hash,
          symbol: t.symbol ?? null,
          name: t.name ?? null,
          type: t.type,
          amount,
          amount_raw: rawInt(x.value),
          token_id: x.token_id ?? undefined,
          price_usd: price,
          value_usd: price !== null && amount !== null ? round(Number(amount) * price, 2) : null,
          holders: num(t.holders_count),
          flagged_scam: (t.reputation && t.reputation !== "ok") || false,
          explorer: tokenLink(t.address_hash),
        };
      });
      const rows = i.include_flagged ? all : all.filter((x: L) => !x.flagged_scam);
      rows.sort((x: L, y: L) => (y.value_usd ?? -1) - (x.value_usd ?? -1));
      const priced = rows.filter((x: L) => x.value_usd !== null);
      return {
        chain: CHAIN,
        address: a,
        token_type: i.token_type,
        tokens_on_page: rows.length,
        hidden_flagged: all.length - rows.length,
        priced_value_usd: round(
          priced.reduce((s: number, x: L) => s + x.value_usd, 0),
          2,
        ),
        tokens: rows,
        next_cursor: bsNext(r),
        explorer: addrLink(a),
      };
    },
  },
  {
    slug: "blockscout.token",
    name: "Robinhood Chain token: info, holders, transfers (Blockscout)",
    kind: "data",
    category: "finance",
    summary: "A Robinhood Chain token's indexed profile (holder count, transfer count, supply, price, market cap, 24h volume), its full holder list ranked by balance, or its complete transfer history.",
    description:
      "mode=info: name/symbol/type/decimals, total and circulating supply, USD price, market cap, 24h volume, holder and transfer counts. mode=holders: top holders with balance, share of supply and labels (50 per page). mode=transfers: newest transfers of the token (50 per page). Pass next_cursor as `cursor` to page.",
    upstream: BS_UP,
    attribution: BS_ATTR,
    requiresEnv: "BLOCKSCOUT_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "Token contract address" },
        mode: { type: "string", enum: ["info", "holders", "transfers"], default: "info" },
        cursor: { type: "string" },
      },
      required: ["address"],
    },
    example: { address: "0x0bd7d308f8e1639fab988df18a8011f41eacad73", mode: "holders" },
    cacheTtl: 300,
    probe: { everyMinutes: 240 },
    globalDailyLimit: 300,
    limits: BS_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const page = decCursor(i.cursor) ?? {};
      if (i.mode === "holders" || i.mode === "transfers") {
        const [t, r] = await Promise.all([bs<L>(`tokens/${a}`), bs<L>(`tokens/${a}/${i.mode}`, page)]);
        const supply = t.total_supply ? BigInt(t.total_supply) : null;
        const rows =
          i.mode === "holders"
            ? (r.items ?? []).map((h: L, k: number) => ({
                rank: k + 1 + Number(page.items_count ?? 0),
                address: h.address?.hash,
                name: bsName(h.address),
                labels: bsLabels(h.address),
                is_contract: !!h.address?.is_contract,
                amount: units(h.value, t.decimals ?? 0),
                amount_raw: rawInt(h.value),
                token_id: h.token_id ?? undefined,
                share_pct: supply && supply > BigInt(0) ? Number(((BigInt(h.value) * BigInt(1_000_000)) / supply).toString()) / 10_000 : null,
                explorer: addrLink(h.address?.hash),
              }))
            : (r.items ?? []).map(bsTransferRow);
        return { chain: CHAIN, token: bsToken(t), holders: num(t.holders_count), mode: i.mode, rows, next_cursor: bsNext(r), explorer: tokenLink(a) };
      }
      const [t, c] = await Promise.all([bs<L>(`tokens/${a}`), bs<L>(`tokens/${a}/counters`).catch(() => null)]);
      return {
        chain: CHAIN,
        ...bsToken(t),
        total_supply: t.total_supply != null ? units(t.total_supply, t.decimals ?? 0) : null,
        total_supply_raw: rawInt(t.total_supply),
        circulating_supply: num(t.circulating_supply),
        price_usd: num(t.exchange_rate),
        market_cap_usd: num(t.circulating_market_cap),
        volume_24h_usd: num(t.volume_24h),
        holders: num(c?.token_holders_count ?? t.holders_count),
        transfers: num(c?.transfers_count),
        icon: url(t.icon_url),
        explorer: tokenLink(a),
      };
    },
  },
  {
    slug: "blockscout.tokens",
    name: "Robinhood Chain token list (Blockscout)",
    kind: "data",
    category: "finance",
    summary: "List or search every token on Robinhood Chain (ERC-20 or NFT collections) ranked by holders, market cap or 24h volume, with price and holder counts.",
    description:
      "Blockscout token index for Robinhood Chain. `query` matches name or symbol. `type` ERC-20 | ERC-721 | ERC-1155. `sort` holders_count | circulating_market_cap | fiat_value (price). Tokens flagged as scam are dropped unless include_flagged=true. 50 per page; use next_cursor.",
    upstream: BS_UP,
    attribution: BS_ATTR,
    requiresEnv: "BLOCKSCOUT_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Name or symbol to search" },
        type: { type: "string", enum: ["ERC-20", "ERC-721", "ERC-1155"], default: "ERC-20" },
        sort: { type: "string", enum: ["default", "holders_count", "circulating_market_cap", "fiat_value"], default: "default" },
        include_flagged: { type: "boolean", default: false },
        cursor: { type: "string" },
      },
    },
    example: { query: "BTC", type: "ERC-20", sort: "holders_count" },
    cacheTtl: 600,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 200,
    limits: BS_LIMITS,
    async run(i) {
      const r = await bs<L>("tokens", {
        ...(decCursor(i.cursor) ?? {}),
        type: i.type,
        q: i.query ? String(i.query).trim() : undefined,
        ...(i.sort !== "default" ? { sort: i.sort, order: "desc" } : {}),
      });
      const all = (r.items ?? []).map((t: L) => ({
        ...bsToken(t),
        price_usd: num(t.exchange_rate),
        market_cap_usd: num(t.circulating_market_cap),
        volume_24h_usd: num(t.volume_24h),
        holders: num(t.holders_count),
        total_supply: t.total_supply != null && t.decimals != null ? units(t.total_supply, t.decimals) : null,
        explorer: tokenLink(t.address_hash),
      }));
      const rows = i.include_flagged ? all : all.filter((x: L) => !x.flagged_scam);
      return { chain: CHAIN, type: i.type, query: i.query ?? null, tokens: rows, hidden_flagged: all.length - rows.length, next_cursor: bsNext(r) };
    },
  },
  {
    slug: "blockscout.contract",
    name: "Robinhood Chain verified contract (Blockscout)",
    kind: "data",
    category: "finance",
    summary: "Verified smart-contract data on Robinhood Chain: name, compiler, license, proxy implementation and function list, the full ABI, the Solidity source, or a search of recently verified contracts.",
    description:
      "mode=summary: verification details plus readable/writable function signatures and events from the ABI. mode=abi: the full ABI JSON. mode=source: main source file and up to `max_files` additional files, each clipped to `max_chars`. mode=search: verified contracts whose name matches `query` (newest verification first). Unverified contracts return verified=false (bytecode only).",
    upstream: BS_UP,
    attribution: BS_ATTR,
    requiresEnv: "BLOCKSCOUT_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "Contract address (not needed for mode=search)" },
        mode: { type: "string", enum: ["summary", "abi", "source", "search"], default: "summary" },
        query: { type: "string", description: "mode=search: contract name" },
        max_chars: { type: "integer", minimum: 500, maximum: 60000, default: 12000 },
        max_files: { type: "integer", minimum: 0, maximum: 30, default: 3 },
      },
    },
    example: { address: "0x8366a39cc670b4001a1121b8f6a443a643e40951", mode: "summary" },
    cacheTtl: 3600,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 200,
    limits: BS_LIMITS,
    async run(i) {
      if (i.mode === "search") {
        if (!i.query) throw new UpstreamError("mode=search needs query");
        const r = await bs<L>("smart-contracts", { q: String(i.query).trim() });
        return {
          chain: CHAIN,
          query: i.query,
          contracts: (r.items ?? []).slice(0, 50).map((c: L) => ({
            address: c.address?.hash,
            name: bsName(c.address),
            language: c.language ?? null,
            compiler: c.compiler_version ?? null,
            license: c.license_type ?? null,
            verified_at: isoOrNull(c.verified_at),
            transactions: c.transactions_count ?? null,
            explorer: addrLink(c.address?.hash),
          })),
        };
      }
      if (!i.address) throw new UpstreamError(`mode=${String(i.mode)} needs address`);
      const a = addr(i.address);
      const c = await bs<L>(`smart-contracts/${a}`);
      const verified = !!(c.is_verified ?? c.source_code);
      const abi: L[] = Array.isArray(c.abi) ? c.abi : [];
      const sig = (f: L) => `${f.name}(${(f.inputs ?? []).map((x: L) => `${x.type}${x.name ? ` ${x.name}` : ""}`).join(", ")})${f.outputs?.length ? ` returns (${f.outputs.map((x: L) => x.type).join(", ")})` : ""}`;
      const base = {
        chain: CHAIN,
        address: a,
        verified,
        name: c.name ?? null,
        language: c.language ?? null,
        compiler: c.compiler_version ?? null,
        evm_version: c.evm_version ?? null,
        optimization: c.optimization_enabled ?? null,
        license: c.license_type ?? null,
        verified_at: isoOrNull(c.verified_at),
        proxy_type: c.proxy_type ?? null,
        implementations: (c.implementations ?? []).map((x: L) => ({ address: x.address_hash ?? x.address, name: x.name ?? null })),
        explorer: addrLink(a),
      };
      if (i.mode === "abi") {
        if (!abi.length) throw new UpstreamError("no verified ABI for this contract on Robinhood Chain");
        return { ...base, abi };
      }
      if (i.mode === "source") {
        if (!c.source_code) throw new UpstreamError("contract source is not verified on Robinhood Chain");
        const max = Number(i.max_chars);
        const extra: L[] = c.additional_sources ?? [];
        return {
          ...base,
          file: c.file_path ?? null,
          source: clipCode(c.source_code, max),
          source_chars: String(c.source_code).length,
          constructor_args: c.constructor_args ? clip(c.constructor_args, 400) : null,
          additional_files_total: extra.length,
          additional_files: extra.slice(0, Number(i.max_files)).map((f: L) => ({ file: f.file_path, source: clipCode(f.source_code, Math.floor(max / 2)), chars: String(f.source_code ?? "").length })),
          other_files: extra.slice(Number(i.max_files), Number(i.max_files) + 100).map((f: L) => f.file_path),
        };
      }
      const fns = abi.filter((x) => x.type === "function");
      return {
        ...base,
        read_functions: fns.filter((f) => f.stateMutability === "view" || f.stateMutability === "pure").map(sig),
        write_functions: fns.filter((f) => f.stateMutability !== "view" && f.stateMutability !== "pure").map(sig),
        events: abi.filter((x) => x.type === "event").map((e) => `${e.name}(${(e.inputs ?? []).map((x: L) => `${x.type}${x.indexed ? " indexed" : ""} ${x.name ?? ""}`.trim()).join(", ")})`),
        has_source: !!c.source_code,
        source_files: 1 + (c.additional_sources?.length ?? 0),
      };
    },
  },
  {
    slug: "blockscout.tx",
    name: "Robinhood Chain transaction, decoded (Blockscout)",
    kind: "data",
    category: "finance",
    summary: "A Robinhood Chain transaction decoded: plain-English summary, method name with decoded arguments, token transfers with symbols, fee in ETH and USD, revert reason, and optionally decoded event logs.",
    description:
      "Blockscout's view of one transaction: the transaction interpreter's human-readable summary, decoded input (method signature and named parameters from the verified ABI), token transfers (first 50), fee, gas, status and revert reason. include_logs=true adds event logs decoded against verified ABIs. robinhood.tx gives the raw RPC view; this adds decoding and context.",
    upstream: BS_UP,
    attribution: BS_ATTR,
    requiresEnv: "BLOCKSCOUT_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        hash: { type: "string", description: "0x transaction hash" },
        include_logs: { type: "boolean", default: false },
      },
      required: ["hash"],
    },
    example: { hash: "0x663c3c30212eee4d5756dd8af1e7c6b41fc4c271b3a0da16f996eb1805ba24fc", include_logs: true },
    cacheTtl: 3600,
    probe: { everyMinutes: 360, weight: 3 },
    globalDailyLimit: 300,
    limits: BS_LIMITS,
    async run(i) {
      const h = txHash(i.hash);
      const [t, s, logs] = await Promise.all([
        bs<L>(`transactions/${h}`),
        bs<L>(`transactions/${h}/summary`).catch(() => null),
        i.include_logs ? bs<L>(`transactions/${h}/logs`).catch(() => null) : Promise.resolve(null),
      ]);
      const rate = num(t.exchange_rate);
      const fee = units(t.fee?.value, 18);
      const shortVal = (v: unknown): unknown => {
        if (Array.isArray(v)) return v.slice(0, 10).map(shortVal);
        return typeof v === "string" && v.length > 200 ? `${v.slice(0, 200)}… (${v.length} chars)` : v;
      };
      return {
        chain: CHAIN,
        hash: t.hash,
        status: t.result ?? t.status ?? null,
        revert_reason: t.revert_reason ? clip(typeof t.revert_reason === "string" ? t.revert_reason : JSON.stringify(t.revert_reason), 300) : null,
        time: isoOrNull(t.timestamp),
        block: t.block_number ?? null,
        confirmations: t.confirmations ?? null,
        summary: (s?.data?.summaries ?? []).map(bsSummary),
        from: bsWho(t.from),
        to: bsWho(t.to),
        created_contract: t.created_contract?.hash ?? null,
        value_eth: units(t.value, 18),
        value_usd: rate !== null ? round(Number(units(t.value, 18) ?? 0) * rate, 2) : null,
        fee_eth: fee,
        fee_usd: rate !== null && fee !== null ? round(Number(fee) * rate, 4) : null,
        gas_used: num(t.gas_used),
        gas_limit: num(t.gas_limit),
        gas_price_gwei: t.gas_price != null ? units(t.gas_price, 9) : null,
        nonce: t.nonce ?? null,
        position: t.position ?? null,
        types: t.transaction_types ?? [],
        method: t.method ?? null,
        decoded_input: t.decoded_input
          ? {
              signature: t.decoded_input.method_call,
              selector: `0x${String(t.decoded_input.method_id ?? "").replace(/^0x/, "")}`,
              params: (t.decoded_input.parameters ?? []).slice(0, 20).map((p: L) => ({ name: p.name, type: p.type, value: shortVal(p.value) })),
            }
          : null,
        raw_input_bytes: t.raw_input ? (String(t.raw_input).length - 2) / 2 : 0,
        token_transfers: (t.token_transfers ?? []).map((x: L) => ({
          from: x.from?.hash,
          to: x.to?.hash,
          token: bsToken(x.token),
          ...bsAmount(x.total, x.token?.decimals),
          type: x.type ?? null,
        })),
        token_transfers_truncated: !!t.token_transfers_overflow,
        logs: logs
          ? (logs.items ?? []).slice(0, 50).map((l: L) => ({
              index: l.index,
              address: l.address?.hash,
              contract: bsName(l.address),
              event: l.decoded?.method_call ?? null,
              params: l.decoded ? (l.decoded.parameters ?? []).map((p: L) => ({ name: p.name, type: p.type, indexed: p.indexed ?? undefined, value: shortVal(p.value) })) : undefined,
              topics: l.decoded ? undefined : (l.topics ?? []).filter(Boolean),
              data: l.decoded ? undefined : clip(l.data, 300),
            }))
          : undefined,
        explorer: txLink(t.hash),
      };
    },
  },
  {
    slug: "blockscout.nft",
    name: "Robinhood Chain NFTs (Blockscout)",
    kind: "data",
    category: "finance",
    summary: "Robinhood Chain NFTs: the NFTs an address owns, the items of a collection, or one item's owner, metadata, image and attributes.",
    description:
      "mode=owned: NFTs held by `address` (ERC-721 and ERC-1155) grouped with their collections. mode=collection: items of collection `address` (50 per page). mode=item: one token (`address` + `token_id`) with owner, metadata name/description/attributes and media links. Inline data: images are omitted (too large); open the explorer link to view them.",
    upstream: BS_UP,
    attribution: BS_ATTR,
    requiresEnv: "BLOCKSCOUT_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["owned", "collection", "item"], default: "owned" },
        address: { type: "string", description: "Owner address (owned) or collection contract (collection, item)" },
        token_id: { type: "string", description: "mode=item: token id" },
        cursor: { type: "string" },
      },
      required: ["address"],
    },
    example: { mode: "item", address: "0x14c49e6118f46525de9ab41a51cbaa3c6ebf181d", token_id: "3" },
    cacheTtl: 600,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 200,
    limits: BS_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const page = decCursor(i.cursor) ?? {};
      const inst = (x: L, token?: L) => {
        const md = x.metadata ?? {};
        return {
          collection: token ? bsToken(token) : x.token ? bsToken(x.token) : undefined,
          token_id: x.id,
          owner: x.owner?.hash ?? undefined,
          name: md.name ?? null,
          description: md.description ? clip(md.description, 300) : null,
          image: url(x.image_url),
          animation: url(x.animation_url),
          external_url: url(x.external_app_url ?? md.external_url),
          attributes: Array.isArray(md.attributes) ? md.attributes.slice(0, 20) : undefined,
          image_inline: typeof x.image_url === "string" && x.image_url.startsWith("data:") ? true : undefined,
          amount: x.value != null ? String(x.value) : undefined,
          explorer: `${EXPLORER}/token/${(token ?? x.token)?.address_hash ?? a}/instance/${x.id}`,
        };
      };
      if (i.mode === "item") {
        if (!i.token_id) throw new UpstreamError("mode=item needs token_id");
        const x = await bs<L>(`tokens/${a}/instances/${q(String(i.token_id))}`);
        return { chain: CHAIN, ...inst(x) };
      }
      if (i.mode === "collection") {
        const [t, r] = await Promise.all([bs<L>(`tokens/${a}`), bs<L>(`tokens/${a}/instances`, page)]);
        return { chain: CHAIN, collection: bsToken(t), holders: num(t.holders_count), items: (r.items ?? []).map((x: L) => inst(x, t)).map((x: L) => ({ ...x, collection: undefined })), next_cursor: bsNext(r), explorer: tokenLink(a) };
      }
      const r = await bs<L>(`addresses/${a}/nft`, { ...page, type: "ERC-721,ERC-1155" });
      return { chain: CHAIN, owner: a, items: (r.items ?? []).map((x: L) => inst(x)), next_cursor: bsNext(r), explorer: addrLink(a) };
    },
  },
  {
    slug: "blockscout.stats",
    name: "Robinhood Chain network stats (Blockscout)",
    kind: "data",
    category: "finance",
    summary: "Robinhood Chain network totals (addresses, transactions, blocks, transactions today, gas used today, gas price tiers, ETH price) plus a daily chart of transactions or ETH price/market cap.",
    description:
      "Blockscout indexer stats for Robinhood Chain: total addresses, total transactions and blocks, transactions and gas used today, average block time, slow/average/fast gas prices in gwei, and ETH's USD price. `chart` adds a daily series: transactions (daily transaction count) or market (ETH closing price and market cap), last `days` days.",
    upstream: BS_UP,
    attribution: BS_ATTR,
    requiresEnv: "BLOCKSCOUT_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        chart: { type: "string", enum: ["none", "transactions", "market"], default: "transactions" },
        days: { type: "integer", minimum: 1, maximum: 365, default: 30 },
      },
    },
    example: { chart: "transactions", days: 7 },
    cacheTtl: 600,
    probe: { everyMinutes: 240, weight: 2 },
    globalDailyLimit: 200,
    limits: BS_LIMITS,
    async run(i) {
      const [s, c] = await Promise.all([bs<L>("stats"), i.chart !== "none" ? bs<L>(`stats/charts/${i.chart}`) : Promise.resolve(null)]);
      const days = Number(i.days);
      return {
        chain: CHAIN,
        total_addresses: num(s.total_addresses),
        total_transactions: num(s.total_transactions),
        total_blocks: num(s.total_blocks),
        transactions_today: num(s.transactions_today),
        gas_used_today: num(s.gas_used_today),
        average_block_time_ms: num(s.average_block_time),
        gas_price_gwei: s.gas_prices ? { slow: num(s.gas_prices.slow), average: num(s.gas_prices.average), fast: num(s.gas_prices.fast) } : null,
        eth_price_usd: num(s.coin_price),
        eth_price_change_24h_pct: round(num(s.coin_price_change_percentage), 2),
        chart: c
          ? (c.chart_data ?? [])
              .slice(0, days)
              .map((p: L) =>
                i.chart === "market"
                  ? { date: p.date, eth_close_usd: round(num(p.closing_price), 2), eth_market_cap_usd: round(num(p.market_cap), 0) }
                  : { date: p.date, transactions: num(p.transactions_count ?? p.transaction_count) },
              )
          : undefined,
        explorer: EXPLORER,
      };
    },
  },
  {
    slug: "blockscout.search",
    name: "Robinhood Chain search (Blockscout)",
    kind: "data",
    category: "finance",
    summary: "Search Robinhood Chain by name, symbol, address, tx hash or block: returns matching tokens, contracts, addresses, transactions and blocks.",
    description: "Blockscout's explorer search, limited to Robinhood Chain results (name-service entries from other networks are dropped).",
    upstream: BS_UP,
    attribution: BS_ATTR,
    requiresEnv: "BLOCKSCOUT_API_KEY",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "Name, symbol, address, hash or block number" } }, required: ["query"] },
    example: { query: "WETH" },
    cacheTtl: 600,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 200,
    limits: BS_LIMITS,
    async run(i) {
      const r = await bs<L>("search", { q: String(i.query).trim() });
      const rows = (r.items ?? [])
        .filter((x: L) => x.type !== "ens_domain" && !x.ens_info)
        .slice(0, 30)
        .map((x: L) => ({
          type: x.type,
          name: x.name ?? null,
          symbol: x.symbol ?? undefined,
          token_type: x.token_type ?? undefined,
          address: x.address_hash ?? x.address ?? undefined,
          tx: x.transaction_hash ?? undefined,
          block: x.block_number ?? undefined,
          verified: x.is_smart_contract_verified ?? undefined,
          holders: x.holders_count != null ? num(x.holders_count) : undefined,
          price_usd: x.exchange_rate != null ? num(x.exchange_rate) : undefined,
          flagged_scam: x.reputation && x.reputation !== "ok" ? true : undefined,
          explorer: x.transaction_hash ? txLink(x.transaction_hash) : x.block_number != null && !x.address_hash ? `${EXPLORER}/block/${x.block_number}` : x.type === "token" ? tokenLink(x.address_hash) : addrLink(x.address_hash ?? x.address),
        }));
      return { chain: CHAIN, query: i.query, results: rows };
    },
  },
  {
    slug: "blockscout.block_at",
    name: "Robinhood Chain block at a time (Blockscout)",
    kind: "data",
    category: "finance",
    summary: "The Robinhood Chain block number at a given date/time (closest before or after), for turning dates into block ranges.",
    description: "Blockscout getblocknobytime. `time` is ISO 8601 or unix seconds; `closest` before|after.",
    upstream: BS_UP,
    attribution: BS_ATTR,
    requiresEnv: "BLOCKSCOUT_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        time: { type: "string", description: "ISO date/time (e.g. 2026-12-01T00:00:00Z) or unix seconds" },
        closest: { type: "string", enum: ["before", "after"], default: "before" },
      },
      required: ["time"],
    },
    example: { time: "2026-12-01T00:00:00Z" },
    cacheTtl: 86400,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 200,
    limits: BS_LIMITS,
    async run(i) {
      const ts = toUnix(i.time, "time");
      const r = await bsx<L>({ module: "block", action: "getblocknobytime", timestamp: ts, closest: i.closest });
      const n = num(r.blockNumber);
      return { chain: CHAIN, time: new Date(ts * 1000).toISOString(), closest: i.closest, block: n, explorer: n !== null ? `${EXPLORER}/block/${n}` : null };
    },
  },

  // ---------------- Alchemy ----------------
  {
    slug: "alchemy.transfers",
    name: "Robinhood Chain asset transfers (Alchemy)",
    kind: "data",
    category: "finance",
    summary: "Every ETH, internal, ERC-20, ERC-721 and ERC-1155 transfer into or out of a Robinhood Chain address across its full history, filterable by token and block range, with exact amounts.",
    description:
      "alchemy_getAssetTransfers on Robinhood Chain. direction=in | out | both (both merges the newest of each, no paging). `categories` any of external, internal, erc20, erc721, erc1155. `token` filters to one contract (token categories only). Block range via from_block/to_block. With direction in or out, pass next_page_key as page_key for more.",
    upstream: AL_UP,
    attribution: AL_ATTR,
    requiresEnv: "ALCHEMY_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "0x address" },
        direction: { type: "string", enum: ["both", "in", "out"], default: "both" },
        categories: { type: "array", description: "external, internal, erc20, erc721, erc1155 (default all)" },
        token: { type: "string", description: "Only this token contract" },
        from_block: { type: "integer", minimum: 0 },
        to_block: { type: "integer", minimum: 0 },
        order: { type: "string", enum: ["desc", "asc"], default: "desc" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 25 },
        page_key: { type: "string", description: "next_page_key from a previous in/out call" },
      },
      required: ["address"],
    },
    example: { address: "0x0cffe9e78d8d1ec6377d570efb2472919d70e411", direction: "both", limit: 5 },
    cacheTtl: 60,
    probe: { everyMinutes: 180, weight: 2 },
    globalDailyLimit: 1500,
    limits: AL_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const allowed = ["external", "internal", "erc20", "erc721", "erc1155"];
      const cats = list(i.categories).map((c) => c.toLowerCase());
      const bad = cats.filter((c) => !allowed.includes(c));
      if (bad.length) throw new UpstreamError(`unknown categories: ${bad.join(", ")} (use ${allowed.join(", ")})`);
      const category = cats.length ? cats : allowed;
      const token = i.token ? addr(i.token, "token") : undefined;
      if (token && category.some((c) => c === "external" || c === "internal")) {
        category.splice(0, category.length, ...category.filter((c) => c !== "external" && c !== "internal"));
        if (!category.length) category.push("erc20", "erc721", "erc1155");
      }
      const lim = Number(i.limit);
      const dir = String(i.direction);
      if (dir === "both" && i.page_key) throw new UpstreamError("page_key needs direction in or out");
      const base: Params = {
        category,
        order: i.order,
        withMetadata: true,
        excludeZeroValue: false,
        maxCount: `0x${lim.toString(16)}`,
        fromBlock: i.from_block !== undefined ? `0x${Number(i.from_block).toString(16)}` : "0x0",
        toBlock: i.to_block !== undefined ? `0x${Number(i.to_block).toString(16)}` : "latest",
        ...(token ? { contractAddresses: [token] } : {}),
        ...(i.page_key ? { pageKey: String(i.page_key) } : {}),
      };
      const calls = dir === "both" ? (["in", "out"] as const) : ([dir as "in" | "out"] as const);
      const res = await Promise.all(calls.map((d) => alRpc<L>("alchemy_getAssetTransfers", [{ ...base, ...(d === "in" ? { toAddress: a } : { fromAddress: a }) }])));
      const rows = res
        .flatMap((r) => r.transfers ?? [])
        .map((t: L) => {
          const dec = t.rawContract?.decimal != null ? Number(BigInt(t.rawContract.decimal)) : t.category === "external" || t.category === "internal" ? 18 : null;
          const raw = t.rawContract?.value ? BigInt(t.rawContract.value).toString() : null;
          return {
            time: isoOrNull(t.metadata?.blockTimestamp),
            block: t.blockNum ? Number(BigInt(t.blockNum)) : null,
            hash: t.hash,
            category: t.category,
            direction: String(t.to ?? "").toLowerCase() === a ? "in" : "out",
            from: t.from,
            to: t.to,
            asset: t.asset ?? null,
            token: t.rawContract?.address ?? null,
            amount: raw !== null && dec !== null ? units(raw, dec) : t.value != null ? String(t.value) : null,
            amount_raw: raw,
            token_id: t.tokenId ? BigInt(t.tokenId).toString() : t.erc1155Metadata?.length ? t.erc1155Metadata.map((m: L) => BigInt(m.tokenId).toString()).join(",") : null,
            explorer: txLink(t.hash),
          };
        })
        .sort((x, y) => (i.order === "asc" ? (x.block ?? 0) - (y.block ?? 0) : (y.block ?? 0) - (x.block ?? 0)))
        .slice(0, lim);
      return {
        chain: CHAIN,
        address: a,
        direction: dir,
        categories: category,
        transfers: rows,
        next_page_key: dir === "both" ? null : res[0].pageKey ?? null,
        explorer: addrLink(a),
      };
    },
  },
  {
    slug: "alchemy.portfolio",
    name: "Robinhood Chain wallet portfolio (Alchemy)",
    kind: "data",
    category: "finance",
    summary: "A Robinhood Chain wallet's ETH and ERC-20 balances with token metadata, live USD prices and values, and a total; unpriced (often spam) tokens are counted but hidden by default.",
    description:
      "Alchemy Portfolio API (tokens by address) for balances and metadata, then Alchemy Prices API by contract address for up to 50 held tokens, plus the ETH price. Rows are sorted by USD value. priced_only=false also lists tokens with no market price.",
    upstream: AL_UP,
    attribution: AL_ATTR,
    requiresEnv: "ALCHEMY_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "0x wallet address" },
        priced_only: { type: "boolean", default: true },
      },
      required: ["address"],
    },
    example: { address: "0x0cffe9e78d8d1ec6377d570efb2472919d70e411" },
    cacheTtl: 120,
    probe: { everyMinutes: 240, weight: 4 },
    globalDailyLimit: 800,
    limits: AL_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const r = await alApi<L>("data/v1/{key}/assets/tokens/by-address", {
        addresses: [{ address: a, networks: [AL_NET] }],
        withMetadata: true,
        withPrices: false,
        includeNativeTokens: true,
        includeErc20Tokens: true,
      });
      const held = (r.data?.tokens ?? []).filter((t: L) => t.network === AL_NET && t.tokenBalance && BigInt(t.tokenBalance) > BigInt(0));
      const erc20 = held.filter((t: L) => t.tokenAddress).slice(0, 50);
      const [prices, eth] = await Promise.all([
        erc20.length ? alPrices(erc20.map((t: L) => String(t.tokenAddress).toLowerCase())) : Promise.resolve(new Map()),
        alEthPrice().catch(() => null),
      ]);
      const rows = held.map((t: L) => {
        const native = !t.tokenAddress;
        const dec = native ? 18 : t.tokenMetadata?.decimals;
        const amount = dec != null ? units(BigInt(t.tokenBalance).toString(), dec) : null;
        const p = native ? { usd: eth, updated: null } : prices.get(String(t.tokenAddress).toLowerCase());
        const price = p?.usd ?? null;
        return {
          token: native ? "native" : t.tokenAddress,
          symbol: native ? "ETH" : t.tokenMetadata?.symbol ?? null,
          name: native ? "Ether" : t.tokenMetadata?.name ?? null,
          decimals: dec ?? null,
          amount,
          amount_raw: BigInt(t.tokenBalance).toString(),
          price_usd: price,
          value_usd: price !== null && amount !== null ? round(Number(amount) * price, 2) : null,
          explorer: native ? addrLink(a) : tokenLink(t.tokenAddress),
        };
      });
      rows.sort((x: L, y: L) => (y.value_usd ?? -1) - (x.value_usd ?? -1));
      const shown = i.priced_only ? rows.filter((x: L) => x.value_usd !== null) : rows;
      return {
        chain: CHAIN,
        address: a,
        total_value_usd: round(
          rows.reduce((s: number, x: L) => s + (x.value_usd ?? 0), 0),
          2,
        ),
        tokens_held: rows.length,
        unpriced_hidden: rows.length - shown.length,
        tokens: shown,
        more_tokens: !!r.data?.pageKey || held.filter((t: L) => t.tokenAddress).length > 50,
        explorer: addrLink(a),
      };
    },
  },
  {
    slug: "alchemy.prices",
    name: "Robinhood Chain token prices (Alchemy)",
    kind: "data",
    category: "finance",
    summary: "Live USD prices for up to 50 Robinhood Chain token contracts in one call (stock tokens, stablecoins, WETH, cbBTC, memes), plus the ETH price.",
    description: "Alchemy Prices API by contract address on robinhood-mainnet (25 per upstream request). Tokens without a market price return price_usd null. Historical prices are not available for this network.",
    upstream: AL_UP,
    attribution: AL_ATTR,
    requiresEnv: "ALCHEMY_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        tokens: { type: "array", description: "Robinhood Chain token contract addresses (max 50)" },
        include_eth: { type: "boolean", default: true, description: "Also return the native ETH price" },
      },
      required: ["tokens"],
    },
    example: { tokens: ["0x0bd7d308f8e1639fab988df18a8011f41eacad73", "0xcec185eb182c47d1ba1efc84e6959e18cd620be4"] },
    cacheTtl: 60,
    probe: { everyMinutes: 180, weight: 2 },
    globalDailyLimit: 1500,
    limits: AL_LIMITS,
    async run(i) {
      const toks = [...new Set(list(i.tokens).map((t) => addr(t, "tokens")))].slice(0, 50);
      if (!toks.length) throw new UpstreamError("tokens must not be empty");
      const [p, eth] = await Promise.all([alPrices(toks), i.include_eth ? alEthPrice().catch(() => null) : Promise.resolve(undefined)]);
      const rows = toks.map((t) => ({ token: t, price_usd: p.get(t)?.usd ?? null, updated: p.get(t)?.updated ?? null, explorer: tokenLink(t) }));
      if (rows.every((x) => x.price_usd === null)) throw new UpstreamError("Alchemy has no price for any of these Robinhood Chain tokens");
      return { chain: CHAIN, eth_price_usd: eth, tokens: rows };
    },
  },
  {
    slug: "alchemy.nft",
    name: "Robinhood Chain NFT ownership (Alchemy)",
    kind: "data",
    category: "finance",
    summary: "Robinhood Chain NFT data from Alchemy: NFTs or collections a wallet owns, a collection's metadata and items, one NFT's metadata and owners, or every owner of a collection.",
    description:
      "mode=owned: NFTs held by `address` (optionally only collection `contract`). mode=collections: collections held by `address` with counts. mode=collection: metadata and first items of collection `contract`. mode=token: one NFT (`contract` + `token_id`) with metadata, attributes and current owners. mode=owners: owner addresses of collection `contract`. Paged with page_key.",
    upstream: AL_UP,
    attribution: AL_ATTR,
    requiresEnv: "ALCHEMY_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["owned", "collections", "collection", "token", "owners"], default: "owned" },
        address: { type: "string", description: "Owner wallet (owned, collections)" },
        contract: { type: "string", description: "Collection contract (collection, token, owners; optional filter for owned)" },
        token_id: { type: "string", description: "mode=token" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 25 },
        page_key: { type: "string" },
      },
    },
    example: { mode: "token", contract: "0x14c49e6118f46525de9ab41a51cbaa3c6ebf181d", token_id: "3" },
    cacheTtl: 600,
    probe: { everyMinutes: 360, weight: 2 },
    globalDailyLimit: 800,
    limits: AL_LIMITS,
    async run(i) {
      const mode = String(i.mode);
      const lim = Number(i.limit);
      const pk = i.page_key ? String(i.page_key) : undefined;
      if (mode === "owned" || mode === "collections") {
        if (!i.address) throw new UpstreamError(`mode=${mode} needs address`);
        const a = addr(i.address);
        if (mode === "collections") {
          const r = await alNft<L>("getContractsForOwner", { owner: a, pageSize: lim, pageKey: pk, withMetadata: true });
          return { chain: CHAIN, owner: a, total: r.totalCount ?? null, collections: (r.contracts ?? []).map(alContractRow), next_page_key: r.pageKey ?? null };
        }
        const c = i.contract ? addr(i.contract, "contract") : undefined;
        const r = await alNft<L>(`getNFTsForOwner?${c ? `contractAddresses[]=${c}` : ""}`.replace(/\?$/, ""), { owner: a, pageSize: lim, pageKey: pk, withMetadata: true });
        return { chain: CHAIN, owner: a, total: r.totalCount ?? null, nfts: (r.ownedNfts ?? []).map(alNftRow), next_page_key: r.pageKey ?? null };
      }
      if (!i.contract) throw new UpstreamError(`mode=${mode} needs contract`);
      const c = addr(i.contract, "contract");
      if (mode === "owners") {
        const r = await alNft<L>("getOwnersForContract", { contractAddress: c, pageKey: pk });
        const owners: string[] = r.owners ?? [];
        return { chain: CHAIN, contract: c, owners_on_page: owners.length, owners: owners.slice(0, Math.max(lim, 100)), next_page_key: r.pageKey ?? null, explorer: tokenLink(c) };
      }
      if (mode === "token") {
        if (!i.token_id) throw new UpstreamError("mode=token needs token_id");
        const [n, o] = await Promise.all([
          alNft<L>("getNFTMetadata", { contractAddress: c, tokenId: String(i.token_id), refreshCache: false }),
          alNft<L>("getOwnersForNFT", { contractAddress: c, tokenId: String(i.token_id) }).catch(() => null),
        ]);
        return { chain: CHAIN, ...alNftRow(n), collection_info: alContractRow(n.contract ?? { address: c }), owners: o?.owners ?? null, token_uri: url(n.tokenUri), metadata_error: n.raw?.error ?? null };
      }
      const [meta, items] = await Promise.all([
        alNft<L>("getContractMetadata", { contractAddress: c }),
        alNft<L>("getNFTsForContract", { contractAddress: c, withMetadata: true, limit: lim, startToken: pk }),
      ]);
      return { chain: CHAIN, collection: alContractRow(meta), items: (items.nfts ?? []).map(alNftRow).map((x: L) => ({ ...x, collection: undefined })), next_page_key: items.pageKey ?? null };
    },
  },

  // ---------------- Codex ----------------
  {
    slug: "codex.tokens",
    name: "Robinhood Chain token screener (Codex)",
    kind: "data",
    category: "finance",
    summary: "Screen Robinhood Chain DEX tokens: trending, top by 24h volume, market cap or liquidity, biggest gainers or losers, newest, or search by name/symbol, with price, % changes, volume, liquidity and holders.",
    description:
      "Codex filterTokens on Robinhood Chain (network 4663). mode=trending | volume | market_cap | liquidity | gainers | losers | new | search (`query`). min_liquidity_usd (default 10,000; 0 to disable) drops illiquid and wash-traded tokens.",
    upstream: CX_UP,
    attribution: CX_ATTR,
    requiresEnv: "CODEX_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["trending", "volume", "market_cap", "liquidity", "gainers", "losers", "new", "search"], default: "trending" },
        query: { type: "string", description: "mode=search: name, symbol or address" },
        min_liquidity_usd: { type: "number", minimum: 0, default: 10000 },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    example: { mode: "volume", limit: 5 },
    cacheTtl: 300,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 25,
    limits: CX_LIMITS,
    async run(i) {
      const mode = String(i.mode);
      const rank: Record<string, [string, string]> = {
        trending: ["trendingScore24", "DESC"],
        volume: ["volume24", "DESC"],
        market_cap: ["marketCap", "DESC"],
        liquidity: ["liquidity", "DESC"],
        gainers: ["change24", "DESC"],
        losers: ["change24", "ASC"],
        new: ["createdAt", "DESC"],
        search: ["volume24", "DESC"],
      };
      if (mode === "search" && !i.query) throw new UpstreamError("mode=search needs query");
      const minLiq = Number(i.min_liquidity_usd);
      const filters: Params = { network: [CX_NET], ...(minLiq > 0 ? { liquidity: { gt: minLiq } } : {}) };
      const [attribute, direction] = rank[mode];
      const r = await cx<L>(
        `query($f:TokenFilters,$r:[TokenRanking],$l:Int,$p:String){ filterTokens(filters:$f, rankings:$r, limit:$l, phrase:$p){ count results{ ${CX_TOKEN_STATS} } } }`,
        { f: filters, r: [{ attribute, direction }], l: Number(i.limit), p: mode === "search" ? String(i.query).trim() : undefined },
      );
      return { chain: CHAIN, mode, min_liquidity_usd: minLiq, tokens: (r.filterTokens?.results ?? []).map(cxTokenRow) };
    },
  },
  {
    slug: "codex.token",
    name: "Robinhood Chain token market detail (Codex)",
    kind: "data",
    category: "finance",
    summary: "Deep market stats for one Robinhood Chain token: price, 1h/4h/12h/24h changes, 24h high/low, buy vs sell volume and counts, unique buyers/sellers, liquidity, market cap, holders, plus its DEX pairs ranked by liquidity.",
    description: "One Codex request combining filterTokens stats, token info (supply, description, socials) and listPairsWithMetadataForToken (up to `pairs` pairs with DEX, fee tier, liquidity and volume).",
    upstream: CX_UP,
    attribution: CX_ATTR,
    requiresEnv: "CODEX_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "Token contract address" },
        pairs: { type: "integer", minimum: 0, maximum: 20, default: 5 },
      },
      required: ["address"],
    },
    example: { address: "0x0bd7d308f8e1639fab988df18a8011f41eacad73" },
    cacheTtl: 120,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 25,
    limits: CX_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const np = Number(i.pairs);
      const r = await cx<L>(
        `query($id:String!,$a:String!,$n:Int!,$np:Int!){
          s: filterTokens(tokens:[$id]){ results{ ${CX_TOKEN_STATS} } }
          t: token(input:{address:$a, networkId:$n}){ totalSupply circulatingSupply info{ description imageThumbUrl } socialLinks{ website twitter telegram discord } }
          ${np ? "p: listPairsWithMetadataForToken(tokenAddress:$a, networkId:$n, limit:$np){ results{ pair{ address token0 token1 fee } exchange{ name } liquidity volume quoteToken token{ symbol } backingToken{ address symbol } } }" : ""}
        }`,
        { id: `${a}:${CX_NET}`, a, n: CX_NET, np: Math.max(np, 1) },
      );
      const s = r.s?.results?.[0];
      if (!s) throw new UpstreamError("Codex has no market data for this token on Robinhood Chain");
      const soc = r.t?.socialLinks ?? {};
      return {
        chain: CHAIN,
        ...cxTokenRow(s),
        decimals: s.token?.decimals ?? null,
        total_supply: r.t?.totalSupply ?? null,
        circulating_supply: r.t?.circulatingSupply ?? null,
        description: r.t?.info?.description ? clip(r.t.info.description, 500) : null,
        image: url(r.t?.info?.imageThumbUrl),
        links: Object.fromEntries(Object.entries(soc).filter(([, v]) => v)),
        pairs: (r.p?.results ?? []).map((p: L) => ({
          pair: p.pair?.address,
          dex: p.exchange?.name ?? null,
          fee_bps: p.pair?.fee != null ? p.pair.fee / 100 : null,
          paired_with: p.backingToken?.symbol ?? null,
          paired_token: p.backingToken?.address ?? null,
          liquidity_usd: round(num(p.liquidity), 0),
          volume_24h_usd: round(num(p.volume), 0),
        })),
      };
    },
  },
  {
    slug: "codex.prices",
    name: "Robinhood Chain token prices, live or historical (Codex)",
    kind: "data",
    category: "finance",
    summary: "USD prices for up to 25 Robinhood Chain tokens now or at any past moment (by ISO time or unix seconds), from on-chain DEX trades.",
    description: "Codex getTokenPrices on network 4663. With `at`, every token is priced at that time (historical); without it, the latest price.",
    upstream: CX_UP,
    attribution: CX_ATTR,
    requiresEnv: "CODEX_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        tokens: { type: "array", description: "Token contract addresses (max 25)" },
        at: { type: "string", description: "Optional ISO time or unix seconds for historical prices" },
      },
      required: ["tokens"],
    },
    example: { tokens: ["0x0bd7d308f8e1639fab988df18a8011f41eacad73", "0xcec185eb182c47d1ba1efc84e6959e18cd620be4"], at: "2026-12-01T00:00:00Z" },
    cacheTtl: 120,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 25,
    limits: CX_LIMITS,
    async run(i) {
      const toks = [...new Set(list(i.tokens).map((t) => addr(t, "tokens")))].slice(0, 25);
      if (!toks.length) throw new UpstreamError("tokens must not be empty");
      const at = i.at ? toUnix(i.at, "at") : undefined;
      const r = await cx<L>("query($in:[GetPriceInput]){ getTokenPrices(inputs:$in){ address priceUsd timestamp } }", {
        in: toks.map((address) => ({ address, networkId: CX_NET, ...(at ? { timestamp: at } : {}) })),
      });
      const rows = (r.getTokenPrices ?? []).map((p: L, k: number) => ({ token: p?.address ?? toks[k], price_usd: num(p?.priceUsd), time: unixIso(p?.timestamp), explorer: tokenLink(p?.address ?? toks[k]) }));
      if (rows.every((x: L) => x.price_usd === null)) throw new UpstreamError("Codex has no price for these tokens on Robinhood Chain");
      return { chain: CHAIN, at: at ? new Date(at * 1000).toISOString() : "latest", prices: rows };
    },
  },
  {
    slug: "codex.chart",
    name: "Robinhood Chain token or pair OHLCV (Codex)",
    kind: "data",
    category: "finance",
    summary: "OHLCV candles in USD for a Robinhood Chain token or DEX pair at 1m to 1W resolution over any time range.",
    description:
      "Codex getBars. `address` is a token (its main pair, priced in USD) or a pair address. resolution 1, 5, 15, 30, 60, 240, 720 (minutes), 1D or 7D. from/to as ISO or unix seconds (default: enough bars back from now for `count`). Empty periods are skipped.",
    upstream: CX_UP,
    attribution: CX_ATTR,
    requiresEnv: "CODEX_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "Token or pair address" },
        resolution: { type: "string", enum: ["1", "5", "15", "30", "60", "240", "720", "1D", "7D"], default: "1D" },
        from: { type: "string", description: "Start (ISO or unix seconds)" },
        to: { type: "string", description: "End (ISO or unix seconds); default now" },
        count: { type: "integer", minimum: 1, maximum: 1500, default: 30, description: "Bars back from `to` when `from` is omitted" },
      },
      required: ["address"],
    },
    example: { address: "0xcec185eb182c47d1ba1efc84e6959e18cd620be4", resolution: "1D", count: 7 },
    cacheTtl: 300,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 25,
    limits: CX_LIMITS,
    async run(i) {
      const a = poolOrAddr(i.address);
      const res = String(i.resolution);
      const secs = res === "1D" ? 86400 : res === "7D" ? 604800 : Number(res) * 60;
      const to = i.to ? toUnix(i.to, "to") : Math.floor(Date.now() / 1000);
      const from = i.from ? toUnix(i.from, "from") : to - secs * Number(i.count);
      if (from >= to) throw new UpstreamError("from must be before to");
      const r = await cx<L>(
        "query($s:String!,$f:Int!,$t:Int!,$r:String!){ getBars(symbol:$s, from:$f, to:$t, resolution:$r, removeLeadingNullValues:true, removeEmptyBars:true){ t o h l c volume } }",
        { s: `${a}:${CX_NET}`, f: from, t: to, r: res },
      );
      const b = r.getBars ?? {};
      const candles = (b.t ?? []).map((t: number, k: number) => ({ time: unixIso(t), open: num(b.o[k]), high: num(b.h[k]), low: num(b.l[k]), close: num(b.c[k]), volume_usd: round(num(b.volume?.[k]), 2) }));
      if (!candles.length) throw new UpstreamError("no trades for this token or pair in that window on Robinhood Chain");
      return { chain: CHAIN, address: a, resolution: res, candles: candles.slice(-1500), explorer: a.length === 42 ? addrLink(a) : null };
    },
  },
  {
    slug: "codex.trades",
    name: "Robinhood Chain DEX trades for a token (Codex)",
    kind: "data",
    category: "finance",
    summary: "Latest DEX swaps of a Robinhood Chain token or pair: buy/sell side, amount, USD price and value, counter-token, trader wallet and tx, newest first, pageable.",
    description:
      "Codex getTokenEvents. For a token address, swaps are framed from that token's side (Buy = trader bought it). `side` filters Buy or Sell. `min_usd` drops small trades. Pass next_cursor as `cursor` for older trades.",
    upstream: CX_UP,
    attribution: CX_ATTR,
    requiresEnv: "CODEX_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "Token or pair address" },
        side: { type: "string", enum: ["any", "Buy", "Sell"], default: "any" },
        min_usd: { type: "number", minimum: 0, default: 0 },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
        cursor: { type: "string" },
      },
      required: ["address"],
    },
    example: { address: "0x0bd7d308f8e1639fab988df18a8011f41eacad73", limit: 5 },
    cacheTtl: 30,
    probe: { everyMinutes: 1440, weight: 2 },
    globalDailyLimit: 25,
    limits: CX_LIMITS,
    async run(i) {
      const a = poolOrAddr(i.address);
      const query: Params = { address: a, networkId: CX_NET, eventType: "Swap" };
      if (i.min_usd && Number(i.min_usd) > 0) query.priceUsdTotal = { gte: Number(i.min_usd) };
      const r = await cx<L>(
        `query($q:EventsQueryInput!,$l:Int,$c:String){ getTokenEvents(query:$q, limit:$l, cursor:$c, direction:DESC){ cursor items{ ${CX_SWAP_FIELDS} } } }`,
        { q: query, l: i.side === "any" ? Number(i.limit) : Math.min(100, Number(i.limit) * 3), c: i.cursor ? String(i.cursor) : undefined },
      );
      const items: L[] = r.getTokenEvents?.items ?? [];
      const syms = await cxSymbols(items.flatMap((e) => [e.token0Address, e.token1Address]));
      let rows = items.map((e) => cxSwap(e, syms, a));
      if (i.side !== "any") rows = rows.filter((x: L) => x.side === i.side);
      rows = rows.slice(0, Number(i.limit));
      return {
        chain: CHAIN,
        address: a,
        trades: rows,
        next_cursor: r.getTokenEvents?.cursor ?? null,
      };
    },
  },
  {
    slug: "codex.wallet_trades",
    name: "Robinhood Chain wallet DEX trades (Codex)",
    kind: "data",
    category: "finance",
    summary: "A Robinhood Chain wallet's DEX trading history: every swap with token bought or sold, amount, USD price and value and tx, newest first, pageable.",
    description: "Codex getTokenEventsForMaker on network 4663, with token symbols resolved. Wallet PnL and balances are paid Codex features (use zerion.pnl / zerion.portfolio instead).",
    upstream: CX_UP,
    attribution: CX_ATTR,
    requiresEnv: "CODEX_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "Trader wallet address" },
        token: { type: "string", description: "Optional: only trades of this token" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
        cursor: { type: "string" },
      },
      required: ["address"],
    },
    example: { address: "0xe8289076a7f481b55f9ec2e58379858c0b005cc3", limit: 5 },
    cacheTtl: 60,
    probe: { everyMinutes: 1440, weight: 2 },
    globalDailyLimit: 25,
    limits: CX_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const token = i.token ? addr(i.token, "token") : undefined;
      const r = await cx<L>(
        `query($q:MakerEventsQueryInput!,$l:Int,$c:String){ getTokenEventsForMaker(query:$q, limit:$l, cursor:$c){ cursor items{ ${CX_SWAP_FIELDS} } } }`,
        { q: { maker: a, networkId: CX_NET, ...(token ? { tokenAddress: token } : {}) }, l: Number(i.limit), c: i.cursor ? String(i.cursor) : undefined },
      );
      const items: L[] = r.getTokenEventsForMaker?.items ?? [];
      const syms = await cxSymbols(items.flatMap((e) => [e.token0Address, e.token1Address]));
      const rows = items.map((e) => cxSwap(e, syms, token));
      return {
        chain: CHAIN,
        wallet: a,
        trades: rows.map((x) => ({ ...x, maker: undefined })),
        next_cursor: r.getTokenEventsForMaker?.cursor ?? null,
        explorer: addrLink(a),
      };
    },
  },
  {
    slug: "codex.pairs",
    name: "Robinhood Chain DEX pairs and network stats (Codex)",
    kind: "data",
    category: "finance",
    summary: "Robinhood Chain DEX overview (24h volume, liquidity, transactions) with top pairs by volume or liquidity, or one pair's price, liquidity, and hour/day/week volume, buys/sells and trader counts.",
    description:
      "Without `pair`: getNetworkStats for network 4663 plus filterPairs ranked by `sort` (pairs under min_liquidity_usd dropped, default 10,000). With `pair`: pairMetadata and getDetailedPairStats (1h, 24h and 7d windows).",
    upstream: CX_UP,
    attribution: CX_ATTR,
    requiresEnv: "CODEX_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        pair: { type: "string", description: "Pair address, or 32-byte pool id for v4-style pools, for one pair's stats" },
        sort: { type: "string", enum: ["volume", "liquidity", "transactions", "trending"], default: "volume" },
        min_liquidity_usd: { type: "number", minimum: 0, default: 10000 },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    example: { sort: "volume", limit: 5 },
    cacheTtl: 300,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 25,
    limits: CX_LIMITS,
    async run(i) {
      if (i.pair) {
        const p = String(i.pair).trim().toLowerCase();
        if (!/^0x([0-9a-f]{40}|[0-9a-f]{64})$/.test(p)) throw new UpstreamError("pair must be a 0x pool address (40 hex) or a 32-byte pool id (64 hex)");
        const win = "statsUsd{ volume{ currentValue change } buyVolume{ currentValue } sellVolume{ currentValue } open{ currentValue } close{ currentValue } highest{ currentValue } lowest{ currentValue } } statsNonCurrency{ transactions{ currentValue } buys{ currentValue } sells{ currentValue } traders{ currentValue } buyers{ currentValue } sellers{ currentValue } }";
        const r = await cx<L>(
          `query($id:String!,$p:String!,$n:Int!){
            m: pairMetadata(pairId:$id){ price priceChange1 priceChange24 liquidity volume24 fee exchangeId token0{ address symbol } token1{ address symbol } quoteToken }
            d: getDetailedPairStats(pairAddress:$p, networkId:$n, bucketCount:1){ stats_hour1{ ${win} } stats_day1{ ${win} } stats_week1{ ${win} } }
          }`,
          { id: `${p}:${CX_NET}`, p, n: CX_NET },
        );
        const m = r.m;
        if (!m) throw new UpstreamError("Codex has no data for this pair on Robinhood Chain");
        const w = (s: L) =>
          s
            ? {
                volume_usd: round(num(s.statsUsd?.volume?.currentValue), 0),
                volume_change_pct: pct(s.statsUsd?.volume?.change),
                buy_volume_usd: round(num(s.statsUsd?.buyVolume?.currentValue), 0),
                sell_volume_usd: round(num(s.statsUsd?.sellVolume?.currentValue), 0),
                open: num(s.statsUsd?.open?.currentValue),
                close: num(s.statsUsd?.close?.currentValue),
                high: num(s.statsUsd?.highest?.currentValue),
                low: num(s.statsUsd?.lowest?.currentValue),
                transactions: num(s.statsNonCurrency?.transactions?.currentValue),
                buys: num(s.statsNonCurrency?.buys?.currentValue),
                sells: num(s.statsNonCurrency?.sells?.currentValue),
                traders: num(s.statsNonCurrency?.traders?.currentValue),
                buyers: num(s.statsNonCurrency?.buyers?.currentValue),
                sellers: num(s.statsNonCurrency?.sellers?.currentValue),
              }
            : null;
        return {
          chain: CHAIN,
          pair: p,
          token0: m.token0,
          token1: m.token1,
          priced_token: m.quoteToken === "token0" ? m.token0?.symbol : m.token1?.symbol,
          price_usd: num(m.price),
          change_1h_pct: pct(m.priceChange1),
          change_24h_pct: pct(m.priceChange24),
          liquidity_usd: round(num(m.liquidity), 0),
          volume_24h_usd: round(num(m.volume24), 0),
          fee_bps: m.fee != null ? m.fee / 100 : null,
          dex_factory: m.exchangeId ?? null,
          last_hour: w(r.d?.stats_hour1),
          last_day: w(r.d?.stats_day1),
          last_week: w(r.d?.stats_week1),
          explorer: p.length === 42 ? addrLink(p) : null,
        };
      }
      const attr: Record<string, string> = { volume: "volumeUSD24", liquidity: "liquidity", transactions: "txnCount24", trending: "trendingScore24" };
      const minLiq = Number(i.min_liquidity_usd);
      const r = await cx<L>(
        `query($n:Int!,$f:PairFilters,$r:[PairRanking],$l:Int){
          s: getNetworkStats(networkId:$n){ volume24 liquidity transactions24 }
          p: filterPairs(filters:$f, rankings:$r, limit:$l){ results{ pair{ address fee } token0{ address symbol } token1{ address symbol } price priceChange24 volumeUSD24 liquidity txnCount24 buyCount24 sellCount24 uniqueTransactions24 exchange{ name } createdAt } } }`,
        { n: CX_NET, f: { network: [CX_NET], ...(minLiq > 0 ? { liquidity: { gt: minLiq } } : {}) }, r: [{ attribute: attr[String(i.sort)], direction: "DESC" }], l: Number(i.limit) },
      );
      return {
        chain: CHAIN,
        network: r.s
          ? {
              volume_24h_usd: round(num(r.s.volume24), 0),
              liquidity_usd: round(num(r.s.liquidity), 0),
              transactions_24h: num(r.s.transactions24),
            }
          : null,
        sort: i.sort,
        pairs: (r.p?.results ?? []).map((x: L) => ({
          pair: x.pair?.address,
          token0: x.token0,
          token1: x.token1,
          dex: x.exchange?.name ?? null,
          fee_bps: x.pair?.fee != null ? x.pair.fee / 100 : null,
          price_usd: num(x.price),
          change_24h_pct: pct(x.priceChange24),
          volume_24h_usd: round(num(x.volumeUSD24), 0),
          liquidity_usd: round(num(x.liquidity), 0),
          transactions_24h: x.txnCount24 ?? null,
          buys_24h: x.buyCount24 ?? null,
          sells_24h: x.sellCount24 ?? null,
          created: unixIso(x.createdAt),
          explorer: String(x.pair?.address ?? "").length === 42 ? addrLink(x.pair.address) : null,
        })),
      };
    },
  },

  // ---------------- Zerion ----------------
  {
    slug: "zerion.portfolio",
    name: "Robinhood Chain wallet positions (Zerion)",
    kind: "data",
    category: "finance",
    summary: "A wallet's Robinhood Chain positions from Zerion: tokens in the wallet plus DeFi deposits, staking, loans and LP positions with protocol names, USD values, 1-day changes and a total.",
    description:
      "Zerion wallet positions filtered to Robinhood Chain only. Includes protocol positions (deposited, borrowed, staked, locked, rewards) with the protocol name. Tokens Zerion classifies as trash are hidden unless include_trash=true. Totals are summed here from the Robinhood Chain positions.",
    upstream: ZR_UP,
    attribution: ZR_ATTR,
    requiresEnv: "ZERION_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "0x wallet address" },
        include_trash: { type: "boolean", default: false },
      },
      required: ["address"],
    },
    example: { address: "0x0cffe9e78d8d1ec6377d570efb2472919d70e411" },
    cacheTtl: 300,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 40,
    limits: ZR_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const { status, body } = await zr(`wallets/${a}/positions/`, {
        "filter[chain_ids]": "robinhood",
        "filter[positions]": "no_filter",
        "filter[trash]": i.include_trash ? "no_filter" : "only_non_trash",
        currency: "usd",
        sort: "-value",
      });
      const rows = (body?.data ?? [])
        .filter((p: L) => p.relationships?.chain?.data?.id === "robinhood")
        .map((p: L) => {
          const at = p.attributes ?? {};
          return {
            type: at.position_type,
            protocol: at.protocol ?? null,
            label: at.name && at.name !== "Asset" ? at.name : null,
            ...zrToken(at.fungible_info),
            ...zrQty(at.quantity),
            price_usd: num(at.price),
            value_usd: round(num(at.value), 2),
            change_1d_usd: round(num(at.changes?.absolute_1d), 2),
            change_1d_pct: round(num(at.changes?.percent_1d), 2),
          };
        })
        .sort((x: L, y: L) => (y.value_usd ?? -1) - (x.value_usd ?? -1));
      const byType: Record<string, number> = {};
      let total = 0;
      let change = 0;
      for (const r of rows) {
        const v = r.value_usd ?? 0;
        byType[r.type] = round((byType[r.type] ?? 0) + (r.type === "loan" ? -v : v), 2) ?? 0;
        total += r.type === "loan" ? -v : v;
        change += r.change_1d_usd ?? 0;
      }
      return {
        chain: CHAIN,
        address: a,
        indexing: status === 202 ? "Zerion is still indexing this wallet; retry in a minute" : undefined,
        total_value_usd: round(total, 2),
        change_1d_usd: round(change, 2),
        by_type_usd: byType,
        positions: rows,
        explorer: addrLink(a),
      };
    },
  },
  {
    slug: "zerion.transactions",
    name: "Robinhood Chain wallet activity, interpreted (Zerion)",
    kind: "data",
    category: "finance",
    summary: "A wallet's Robinhood Chain activity as Zerion interprets it: trade, send, receive, approve, mint, deposit, withdraw, with tokens moved, USD values at the time, fees and the app used.",
    description:
      "Zerion wallet transactions filtered to Robinhood Chain. `types` limits operation types (trade, send, receive, approve, execute, deploy, mint, burn, deposit, withdraw, claim, revoke). Trash (spam) transactions are hidden unless include_trash=true. Pass next_cursor as `cursor` for older activity.",
    upstream: ZR_UP,
    attribution: ZR_ATTR,
    requiresEnv: "ZERION_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "0x wallet address" },
        types: { type: "array", description: "Operation types to keep" },
        include_trash: { type: "boolean", default: false },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
        cursor: { type: "string" },
      },
      required: ["address"],
    },
    example: { address: "0x0cffe9e78d8d1ec6377d570efb2472919d70e411", limit: 5 },
    cacheTtl: 120,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 40,
    limits: ZR_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const types = list(i.types).map((t) => t.toLowerCase());
      const { status, body } = await zr(`wallets/${a}/transactions/`, {
        "filter[chain_ids]": "robinhood",
        "filter[trash]": i.include_trash ? "no_filter" : "only_non_trash",
        "filter[operation_types]": types.length ? types.join(",") : undefined,
        "page[size]": i.limit,
        "page[after]": i.cursor ? String(i.cursor) : undefined,
        currency: "usd",
      });
      const rows = (body?.data ?? [])
        .filter((t: L) => t.relationships?.chain?.data?.id === "robinhood")
        .map((t: L) => {
          const at = t.attributes ?? {};
          return {
            time: isoOrNull(at.mined_at),
            type: at.operation_type,
            status: at.status,
            hash: at.hash,
            block: at.mined_at_block ?? null,
            from: at.sent_from ?? null,
            to: at.sent_to ?? null,
            app: t.relationships?.dapp?.data?.id ?? at.application_metadata?.name ?? null,
            transfers: (at.transfers ?? []).slice(0, 20).map((x: L) => ({
              direction: x.direction,
              ...zrToken(x.fungible_info ?? x.nft_info),
              ...zrQty(x.quantity),
              price_usd: num(x.price),
              value_usd: round(num(x.value), 2),
              from: x.sender,
              to: x.recipient,
              ...(x.nft_info ? { nft: { contract: x.nft_info.contract_address, token_id: x.nft_info.token_id, name: x.nft_info.name ?? null } } : {}),
            })),
            approvals: (at.approvals ?? []).map((x: L) => ({ ...zrToken(x.fungible_info), ...zrQty(x.quantity), spender: x.sender ?? x.spender ?? null })),
            fee_eth: at.fee?.quantity?.numeric ?? null,
            fee_usd: round(num(at.fee?.value), 4),
            trash: !!at.flags?.is_trash,
            explorer: txLink(at.hash),
          };
        });
      return {
        chain: CHAIN,
        address: a,
        indexing: status === 202 ? "Zerion is still indexing this wallet; retry in a minute" : undefined,
        transactions: rows,
        next_cursor: zrCursor(body?.links?.next),
        explorer: addrLink(a),
      };
    },
  },
  {
    slug: "zerion.pnl",
    name: "Robinhood Chain wallet PnL (Zerion)",
    kind: "data",
    category: "finance",
    summary: "Profit and loss of a wallet's Robinhood Chain holdings: realized, unrealized and total gain in USD and %, amount invested, net invested, cost basis, fees, and value received/sent externally.",
    description: "Zerion wallet PnL (FIFO cost basis) filtered to Robinhood Chain only. The first request for a wallet may take ~10 s to compute; a retry then succeeds.",
    upstream: ZR_UP,
    attribution: ZR_ATTR,
    requiresEnv: "ZERION_API_KEY",
    inputSchema: { type: "object", properties: { address: { type: "string", description: "0x wallet address" } }, required: ["address"] },
    example: { address: "0x0cffe9e78d8d1ec6377d570efb2472919d70e411" },
    cacheTtl: 600,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 40,
    limits: ZR_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const { body } = await zr(`wallets/${a}/pnl/`, { "filter[chain_ids]": "robinhood", currency: "usd" });
      const p = body?.data?.attributes;
      if (!p) throw new UpstreamError("Zerion returned no PnL for this wallet on Robinhood Chain");
      return {
        chain: CHAIN,
        address: a,
        total_gain_usd: round(num(p.total_gain), 2),
        total_gain_pct: round(num(p.relative_total_gain_percentage), 4),
        realized_gain_usd: round(num(p.realized_gain), 2),
        realized_gain_pct: round(num(p.relative_realized_gain_percentage), 4),
        unrealized_gain_usd: round(num(p.unrealized_gain), 2),
        unrealized_gain_pct: round(num(p.relative_unrealized_gain_percentage), 4),
        total_invested_usd: round(num(p.total_invested), 2),
        net_invested_usd: round(num(p.net_invested), 2),
        realized_cost_basis_usd: round(num(p.realized_cost_basis), 2),
        fees_usd: round(num(p.total_fee), 4),
        received_external_usd: round(num(p.received_external), 2),
        sent_external_usd: round(num(p.sent_external), 2),
        sent_for_nfts_usd: round(num(p.sent_for_nfts), 2),
        received_for_nfts_usd: round(num(p.received_for_nfts), 2),
        explorer: addrLink(a),
      };
    },
  },
  {
    slug: "zerion.chart",
    name: "Robinhood Chain wallet value history (Zerion)",
    kind: "data",
    category: "finance",
    summary: "How a wallet's Robinhood Chain balance in USD moved over the last hour, day, week, month, 3 months, year or all time, as a time series with start, end, high, low and change.",
    description: "Zerion wallet chart filtered to Robinhood Chain. Up to `points` evenly spaced points (default 60).",
    upstream: ZR_UP,
    attribution: ZR_ATTR,
    requiresEnv: "ZERION_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "0x wallet address" },
        period: { type: "string", enum: ["hour", "day", "week", "month", "3months", "year", "max"], default: "month" },
        points: { type: "integer", minimum: 2, maximum: 500, default: 60 },
      },
      required: ["address"],
    },
    example: { address: "0x0cffe9e78d8d1ec6377d570efb2472919d70e411", period: "week", points: 10 },
    cacheTtl: 600,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 40,
    limits: ZR_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const { body } = await zr(`wallets/${a}/charts/${q(String(i.period))}`, { "filter[chain_ids]": "robinhood", currency: "usd" });
      const at = body?.data?.attributes;
      const pts: [number, number][] = at?.points ?? [];
      if (!pts.length) throw new UpstreamError("Zerion has no chart for this wallet on Robinhood Chain");
      const vals = pts.map((p) => p[1]);
      const first = vals[0];
      const last = vals[vals.length - 1];
      return {
        chain: CHAIN,
        address: a,
        period: i.period,
        begin: isoOrNull(at.begin_at),
        end: isoOrNull(at.end_at),
        start_usd: round(first, 2),
        end_usd: round(last, 2),
        high_usd: round(Math.max(...vals), 2),
        low_usd: round(Math.min(...vals), 2),
        change_usd: round(last - first, 2),
        change_pct: first ? round(((last - first) / first) * 100, 2) : null,
        points: thin(pts, Number(i.points)).map(([t, v]) => ({ time: unixIso(t), value_usd: round(v, 2) })),
      };
    },
  },
  {
    slug: "zerion.tokens",
    name: "Robinhood Chain tokens with market data (Zerion)",
    kind: "data",
    category: "finance",
    summary: "Tokens deployed on Robinhood Chain with market data from Zerion: price, market cap, FDV, 1d/30d/90d/365d change and Robinhood Chain 24h volume; rank, search, or look up by contract.",
    description:
      "Zerion fungibles that have a Robinhood Chain deployment. `query` searches name/symbol; `address` looks up one Robinhood Chain contract; `sort` market_cap | change_1d | change_1d_asc. Only the Robinhood Chain contract address is returned.",
    upstream: ZR_UP,
    attribution: ZR_ATTR,
    requiresEnv: "ZERION_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Name or symbol" },
        address: { type: "string", description: "Robinhood Chain token contract" },
        sort: { type: "string", enum: ["market_cap", "change_1d", "change_1d_asc"], default: "market_cap" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
        cursor: { type: "string" },
      },
    },
    example: { address: "0xcec185eb182c47d1ba1efc84e6959e18cd620be4" },
    cacheTtl: 900,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 40,
    limits: ZR_LIMITS,
    async run(i) {
      const sorts: Record<string, string> = { market_cap: "-market_data.market_cap", change_1d: "-market_data.price.percent_change_1d", change_1d_asc: "market_data.price.percent_change_1d" };
      const { body } = await zr("fungibles/", {
        "filter[implementation_chain_id]": "robinhood",
        "filter[implementation_address]": i.address ? addr(i.address) : undefined,
        "filter[search_query]": i.query ? String(i.query).trim() : undefined,
        sort: i.address || i.query ? undefined : sorts[String(i.sort)],
        "page[size]": i.limit,
        "page[after]": i.cursor ? String(i.cursor) : undefined,
        currency: "usd",
      });
      const rows = (body?.data ?? [])
        .map((f: L) => {
          const at = f.attributes ?? {};
          const impl = zrImpl(at.implementations ? at : null);
          if (!impl) return null;
          const md = at.market_data ?? {};
          return {
            symbol: at.symbol,
            name: f.id === "eth" ? "Ether" : at.name,
            address: impl.address || "native",
            decimals: impl.decimals ?? null,
            verified: !!at.flags?.verified,
            price_usd: num(md.price),
            market_cap_usd: round(num(md.market_cap), 0),
            fdv_usd: round(num(md.fully_diluted_valuation), 0),
            circulating_supply: num(md.circulating_supply),
            change_1d_pct: round(num(md.changes?.percent_1d), 2),
            change_30d_pct: round(num(md.changes?.percent_30d), 2),
            change_90d_pct: round(num(md.changes?.percent_90d), 2),
            change_365d_pct: round(num(md.changes?.percent_365d), 2),
            robinhood_chain_volume_1d_usd: round(num(impl.market_data?.trading_volumes?.volume_1d), 0),
            deployed: isoOrNull(impl.deployment_date),
            explorer: impl.address ? tokenLink(impl.address) : EXPLORER,
          };
        })
        .filter(Boolean);
      if (i.address && !rows.length) throw new UpstreamError("Zerion does not track this Robinhood Chain token");
      return { chain: CHAIN, tokens: rows, next_cursor: zrCursor(body?.links?.next) };
    },
  },
];

/** Long source files: keep the head and say how much was cut. */
function clipCode(s: unknown, max: number): string {
  const t = String(s ?? "");
  return t.length > max ? `${t.slice(0, max)}\n/* … ${t.length - max} more characters (raise max_chars) */` : t;
}
