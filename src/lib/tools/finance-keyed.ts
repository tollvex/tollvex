import "server-only";
import { getJson, getText, q, UpstreamError, type BuiltinTool } from "./shared";

/*
 * Keyed finance and economy upstreams: FRED (beyond fred.series), Alpha Vantage, Finnhub,
 * Financial Modeling Prep, CoinGecko (demo), BLS, EIA and the US Census Bureau, plus keyless
 * Robinhood Chain tools on its public JSON-RPC (the only chain covered on-chain).
 * Keys are read only inside run() via process.env and never returned: headers are used where the
 * upstream accepts them, and every keyed call strips the key from error messages.
 */

// Upstream JSON is loosely shaped and trimmed field by field below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type L = any;
type Params = Record<string, unknown>;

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
    const msg = errText(e).split(secret).join("***").split(q(secret)).join("***");
    throw new UpstreamError(map?.(msg) ?? msg);
  }
}

/** Query string from an object, skipping empty values. */
function qs(params: Params): string {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${q(String(v))}`)
    .join("&");
}

/** Number from upstream strings; ".", "NA", "None", "" and Census sentinels become null. */
function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "" || v === "." || v === "NA" || v === "None" || v === "-") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n <= -99999999) return null;
  return n;
}

const round = (n: number | null, d = 2) => (n === null ? null : Number(n.toFixed(d)));
const unixIso = (s: unknown) => (num(s) ? new Date(Number(s) * 1000).toISOString() : null);
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const clip = (s: unknown, n: number) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const list = (v: unknown): string[] =>
  (Array.isArray(v) ? v : String(v ?? "").split(","))
    .map((s) => String(s).trim())
    .filter(Boolean);

/** Evenly thins a series to at most `max` points, always keeping the last one. */
function thin<T>(arr: T[], max: number): T[] {
  if (arr.length <= max) return arr;
  const step = arr.length / max;
  const out: T[] = [];
  for (let i = 0; i < max - 1; i++) out.push(arr[Math.floor(i * step)]);
  out.push(arr[arr.length - 1]);
  return out;
}

/** Integer string in base units -> decimal number (e.g. wei -> ether). */
function fromUnits(raw: unknown, decimals: number): number | null {
  try {
    const s = String(raw ?? "");
    const b = s.startsWith("0x") ? BigInt(s) : BigInt(s.split(".")[0] || "0");
    const neg = b < BigInt(0);
    const abs = neg ? -b : b;
    const base = BigInt(10) ** BigInt(decimals);
    const whole = abs / base;
    const frac = (abs % base).toString().padStart(decimals, "0").slice(0, 18);
    return Number(`${neg ? "-" : ""}${whole}.${frac || "0"}`);
  } catch {
    return null;
  }
}

// ---------- FRED ----------

const FRED_UP = "FRED, Federal Reserve Bank of St. Louis";
const FRED_ATTR =
  "Source: FRED, Federal Reserve Bank of St. Louis. This product uses the FRED API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.";
const FRED_LIMITS = "Free key: 120 requests/minute, full history, ALFRED vintages and GeoFRED maps all included; nothing in the API is paywalled.";

async function fred<T = L>(path: string, params: Params = {}): Promise<T> {
  const key = need("FRED_API_KEY");
  return keyed(key, () => getJson<T>(`https://api.stlouisfed.org/${path}?${qs({ ...params, api_key: key, file_type: "json" })}`), (m) => {
    const em = m.match(/"error_message":"([^"]+)/)?.[1];
    return em ? `FRED: ${em.replace(/\s+/g, " ")}` : undefined;
  });
}

/** "2026-11-25 07:57:22-06" -> ISO. */
const fredTime = (s: unknown) => {
  const t = String(s ?? "");
  const d = new Date(t.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"));
  return Number.isNaN(d.getTime()) ? t || null : d.toISOString();
};

const FRED_UNITS: Record<string, string> = {
  lin: "levels",
  chg: "change",
  ch1: "change from a year ago",
  pch: "percent change",
  pc1: "percent change from a year ago",
  pca: "compounded annual rate of change",
  cch: "continuously compounded rate of change",
  cca: "continuously compounded annual rate of change",
  log: "natural log",
};
const FRED_FREQ: Record<string, string> = { d: "Daily", w: "Weekly", bw: "Biweekly", m: "Monthly", q: "Quarterly", sa: "Semiannual", a: "Annual" };

type FredSeries = {
  id: string;
  title: string;
  frequency: string;
  units: string;
  seasonal_adjustment_short?: string;
  seasonal_adjustment?: string;
  observation_start?: string;
  observation_end: string;
  last_updated: string;
  popularity?: number;
  notes?: string;
};
const fredSeriesRow = (s: FredSeries) => ({
  id: s.id,
  title: s.title,
  frequency: s.frequency,
  units: s.units,
  seasonal_adjustment: s.seasonal_adjustment_short ?? null,
  first_observation: s.observation_start ?? null,
  last_observation: s.observation_end,
  last_updated: fredTime(s.last_updated),
  popularity: s.popularity ?? null,
});

// ---------- Alpha Vantage ----------

const AV_UP = "Alpha Vantage";
const AV_ATTR = "Data provided by Alpha Vantage (alphavantage.co), subject to its terms of service.";
const AV_LIMITS =
  "Free key: 25 requests/day and 1 request/second for the whole catalog, so results are cached for hours. Premium-only (verified): news & sentiment, adjusted daily prices. Premium per docs: intraday prices, realtime bulk quotes, options.";

/** Alpha Vantage allows 1 request/second per key: space calls from this isolate and retry one burst refusal. */
let avNextSlot = 0;
async function av(params: Params): Promise<L> {
  const key = need("ALPHAVANTAGE_API_KEY");
  let r: L;
  for (let attempt = 0; ; attempt++) {
    const now = Date.now();
    const wait = Math.max(0, avNextSlot - now);
    avNextSlot = Math.max(now, avNextSlot) + 1100;
    if (wait) await new Promise((res) => setTimeout(res, wait));
    r = await keyed(key, () => getJson<L>(`https://www.alphavantage.co/query?${qs({ ...params, apikey: key })}`));
    if (attempt === 0 && /sparingly|per second/i.test(String(r?.Information ?? ""))) {
      await new Promise((res) => setTimeout(res, 1500));
      continue;
    }
    break;
  }
  const info = r?.Information ?? r?.Note ?? r?.["Error Message"];
  if (info) {
    const s = String(info);
    // The burst/quota notices also mention "premium endpoints", so check them first.
    if (/requests per day|sparingly|per second|rate limit/i.test(s)) throw new UpstreamError("Alpha Vantage free quota reached (25 requests/day, 1/second); try again later");
    if (/premium endpoint/i.test(s)) throw new UpstreamError("Alpha Vantage: this request needs a premium plan");
    throw new UpstreamError(`Alpha Vantage: ${clip(s.split(key).join("***"), 200)}`);
  }
  return r;
}

const AV_COMMODITIES = ["WTI", "BRENT", "NATURAL_GAS", "COPPER", "ALUMINUM", "WHEAT", "CORN", "COTTON", "SUGAR", "COFFEE", "ALL_COMMODITIES"];
const AV_INDICATORS = [
  "SMA", "EMA", "WMA", "DEMA", "TEMA", "TRIMA", "KAMA", "T3", "RSI", "STOCH", "STOCHRSI", "WILLR", "ADX", "ADXR", "APO", "PPO", "MOM", "BOP",
  "CCI", "CMO", "ROC", "AROON", "AROONOSC", "MFI", "TRIX", "ULTOSC", "DX", "MINUS_DI", "PLUS_DI", "BBANDS", "MIDPOINT", "SAR", "TRANGE", "ATR",
  "NATR", "AD", "ADOSC", "OBV",
];

// ---------- Finnhub ----------

const FH_UP = "Finnhub";
const FH_ATTR = "Data provided by Finnhub (finnhub.io), subject to its terms of service.";
const FH_LIMITS =
  "Free plan: 60 calls/minute, US-listed stocks only (non-US symbols such as VOD.L or SAP.DE get 403). Paid-only (verified 403): price candles, price targets, upgrades/downgrades, EPS/revenue estimates, dividends, splits, ownership, ETF/fund/bond data, ESG, transcripts, press releases, economic calendar, technical indicators, forex rates, social and news sentiment, congressional trading, supply chain.";

async function fh<T = L>(path: string, params: Params = {}): Promise<T> {
  const key = need("FINNHUB_API_KEY");
  return keyed(key, () => getJson<T>(`https://finnhub.io/api/v1/${path}${Object.keys(params).length ? `?${qs(params)}` : ""}`, { headers: { "X-Finnhub-Token": key } }), (m) =>
    /HTTP 403/.test(m) ? "Finnhub free plan does not cover this (it is US-listed stocks only, and this data or symbol needs a paid plan)" : undefined,
  );
}

const INSIDER_CODES: Record<string, string> = {
  P: "purchase",
  S: "sale",
  A: "grant/award",
  D: "disposition to issuer",
  F: "tax withholding",
  M: "option exercise",
  X: "option exercise",
  C: "conversion",
  G: "gift",
  J: "other",
};

// ---------- Financial Modeling Prep ----------

const FMP_UP = "Financial Modeling Prep";
const FMP_ATTR = "Data provided by Financial Modeling Prep (financialmodelingprep.com), subject to its terms of service.";
const FMP_LIMITS =
  "Free plan: 250 calls/day. Per-symbol market and fundamental data covers only a sample of large US stocks (AAPL, MSFT, NVDA, TSLA, JPM, KO…; others get 402) plus major indexes, crypto, forex and gold; company profile and peers work for any symbol. Statements max 5 periods; quarterly ratios and estimates are paid. Paid-only (verified): intraday charts, batch quotes, ETF holdings/info, index constituents, news, transcripts, IPO & economic calendars, screener, institutional ownership, insider search/stats, congress trades by symbol, CUSIP/ISIN search, technical indicators, COT reports.";

async function fmp<T = L>(path: string, params: Params = {}): Promise<T> {
  const key = need("FMP_API_KEY");
  return keyed(key, () => getJson<T>(`https://financialmodelingprep.com/stable/${path}?${qs({ ...params, apikey: key })}`), (m) => {
    if (!/HTTP 402/.test(m)) return undefined;
    if (/'symbol'/.test(m)) return `FMP free plan does not cover symbol ${String(params.symbol ?? "")} (only a sample of large US stocks, indexes, crypto and forex); use finnhub.* or fmp.profile instead`;
    if (/'limit'/.test(m)) return "FMP free plan allows at most 5 periods";
    if (/'period'/.test(m)) return "FMP free plan has annual data only for this endpoint";
    return "FMP: this endpoint needs a paid plan";
  });
}

/** Drops FMP bookkeeping fields and keeps the rest. */
function fmpClean(row: L, drop: string[] = []): L {
  const out: L = {};
  for (const [k, v] of Object.entries(row ?? {})) {
    if (["cik", "link", "finalLink", "acceptedDate", "image", ...drop].includes(k)) continue;
    out[k.replace(/TTM$/, "")] = v;
  }
  return out;
}

// ---------- CoinGecko ----------

const CG_UP = "CoinGecko";
const CG_ATTR = "Powered by CoinGecko API (coingecko.com). Robinhood Chain DEX data from GeckoTerminal by CoinGecko.";
const CG_LIMITS =
  "Demo key: 30 calls/minute, 10,000 calls/month. History is limited to the past 365 days (verified 401 beyond). Pro-only (verified): top gainers/losers, newly listed coins, global market-cap chart, supply charts, crypto news, DEX megafilter and token top holders.";

async function cg<T = L>(path: string, params: Params = {}): Promise<T> {
  const key = need("COINGECKO_API_KEY");
  const query = qs(params);
  return keyed(key, () => getJson<T>(`https://api.coingecko.com/api/v3/${path}${query ? `?${query}` : ""}`, { headers: { "x-cg-demo-api-key": key } }), (m) => {
    if (/10012|allowed time range/.test(m)) return "CoinGecko demo plan: historical data is limited to the past 365 days";
    if (/HTTP 401/.test(m)) return "CoinGecko: this endpoint needs a paid plan";
    return undefined;
  });
}

/** Resolves a coin id from an id, symbol or name via /search. */
async function cgCoinId(input: string): Promise<string> {
  const s = input.trim().toLowerCase();
  const r = await cg<{ coins: { id: string; symbol: string; name: string; market_cap_rank: number | null }[] }>("search", { query: s });
  const hit = r.coins.find((c) => c.id === s) ?? r.coins.find((c) => c.symbol.toLowerCase() === s) ?? r.coins.find((c) => c.name.toLowerCase() === s) ?? r.coins[0];
  if (!hit) throw new UpstreamError(`no coin found for "${input}"`);
  return hit.id;
}

/** GeckoTerminal pool resource -> compact row. */
function cgPool(p: L) {
  const a = p.attributes ?? {};
  const rel = p.relationships ?? {};
  return {
    name: a.name,
    address: a.address,
    dex: rel.dex?.data?.id ?? null,
    base_token_price_usd: num(a.base_token_price_usd),
    fdv_usd: num(a.fdv_usd),
    market_cap_usd: num(a.market_cap_usd),
    liquidity_usd: num(a.reserve_in_usd),
    volume_24h_usd: num(a.volume_usd?.h24),
    price_change_1h_pct: num(a.price_change_percentage?.h1),
    price_change_24h_pct: num(a.price_change_percentage?.h24),
    buys_24h: a.transactions?.h24?.buys ?? null,
    sells_24h: a.transactions?.h24?.sells ?? null,
    created_at: a.pool_created_at ?? null,
  };
}

// ---------- Robinhood Chain ----------

const RH_UP = "Robinhood Chain RPC (Alchemy)";
const RH_RPC = "https://rpc.mainnet.chain.robinhood.com";
const RH_EXPLORER = "https://robinhoodchain.blockscout.com";
const RH_ATTR = "On-chain data read from Robinhood Chain over JSON-RPC (Alchemy, with the public Robinhood Chain RPC as fallback). Explorer links: Blockscout.";
const RH_LIMITS =
  "Raw chain reads via Alchemy free tier; log queries (transfers, logs) use the public RPC, and fall back to Blockscout (max 1,000 logs, oldest first) when that is rate-limited. eth_getLogs returns at most 10,000 logs per query (verified), so ranges are capped. Use the blockscout.*, alchemy.* and codex.* tools for indexed history, holders and prices. Etherscan v2 lists Robinhood Chain (4663) but its free key refuses it (verified).";
type RpcCall = [method: string, params: unknown[]];

/** Alchemy first (the public RPC rate-limits shared Cloudflare IPs), public RPC when Alchemy is missing or failing. */
async function rhPost(body: string, publicOnly = false): Promise<L> {
  const init = { method: "POST", headers: { "content-type": "application/json" }, body };
  const key = process.env.ALCHEMY_API_KEY;
  if (key && !publicOnly) {
    try {
      return await getJson<L>(`https://robinhood-mainnet.g.alchemy.com/v2/${key}`, init);
    } catch {
      /* fall through to the public RPC */
    }
  }
  return getJson<L>(RH_RPC, init);
}

/** One JSON-RPC batch to Robinhood Chain in a single HTTP request; results in call order. */
async function rhBatch(calls: RpcCall[], allowErrors = false): Promise<L[]> {
  const body = calls.map(([method, params], id) => ({ jsonrpc: "2.0", id, method, params }));
  // Alchemy's free tier caps eth_getLogs at a 10-block range, so log queries go to the public RPC.
  const r = await rhPost(JSON.stringify(body), calls.some(([m]) => m === "eth_getLogs"));
  const arr: L[] = Array.isArray(r) ? r : [r];
  const byId = new Map(arr.map((x) => [x.id, x]));
  return calls.map((c, id) => {
    const x = byId.get(id);
    if (x?.error) {
      if (allowErrors) return null;
      throw new UpstreamError(`Robinhood Chain RPC (${c[0]}): ${clip(x.error.message, 200)}`);
    }
    return x?.result ?? null;
  });
}
const rh = async (method: string, params: unknown[]) => (await rhBatch([[method, params]]))[0];
/** Head block as the public RPC sees it, so log ranges never run past the node that serves eth_getLogs. */
const rhLogHead = async () => {
  try {
    const h = hexNum((await rhPost(JSON.stringify({ jsonrpc: "2.0", id: 0, method: "eth_blockNumber", params: [] }), true)).result);
    if (h) return h;
  } catch {
    /* public RPC rate-limited: use the keyed head, minus a small margin for indexer lag */
  }
  return Math.max(0, hexNum(await rh("eth_blockNumber", [])) - 5);
};

type LogFilter = { fromBlock: string; toBlock: string; address?: string; topics?: (string | null)[] };
/**
 * eth_getLogs on the public RPC; when that is rate-limited, the same filter through Blockscout's
 * logs API (PRO key), which returns at most 1,000 logs, oldest first.
 */
async function rhLogs(filters: LogFilter[]): Promise<{ logs: L[]; source: string; truncated: boolean }> {
  try {
    const res = await rhBatch(filters.map((f) => ["eth_getLogs", [f]] as RpcCall));
    return { logs: res.flat() as L[], source: "Robinhood Chain RPC", truncated: false };
  } catch (e) {
    const msg = errText(e);
    if (/exceeds limit|10,?000/.test(msg)) throw new UpstreamError("too many matching logs (over 10,000); use a smaller blocks window");
    const key = process.env.BLOCKSCOUT_API_KEY;
    if (!key) throw e;
    let truncated = false;
    const all: L[] = [];
    for (const f of filters) {
      const q = new URLSearchParams({ module: "logs", action: "getLogs", fromBlock: String(hexNum(f.fromBlock)), toBlock: String(hexNum(f.toBlock)) });
      if (f.address) q.set("address", f.address);
      (f.topics ?? []).forEach((t, n) => {
        if (!t) return;
        q.set(`topic${n}`, t);
        if (n > 0) q.set(`topic0_${n}_opr`, "and");
      });
      q.set("apikey", key);
      let j: L;
      try {
        j = await getJson<L>(`https://api.blockscout.com/4663/api?${q}`);
      } catch (e2) {
        throw new UpstreamError(`Robinhood Chain logs unavailable (public RPC and Blockscout): ${clip(errText(e2).split(key).join("***"), 160)}`);
      }
      const rows: L[] = Array.isArray(j?.result) ? j.result : [];
      if (rows.length >= 1000) truncated = true;
      for (const r of rows) all.push({ ...r, topics: (r.topics ?? []).filter((t: unknown) => t) });
    }
    return { logs: all, source: "Blockscout (public RPC rate-limited)", truncated };
  }
}
const blockTag = (v: unknown) => (v === undefined || v === null || v === "" || v === "latest" ? "latest" : `0x${Number(v).toString(16)}`);
/** 32-byte ABI word for an address argument. */
const addrWord = (a: string) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");

/** symbol + decimals for up to 10 token contracts in one batch. */
async function rhTokenMeta(tokens: string[]): Promise<Map<string, { symbol: string | null; decimals: number | null }>> {
  const uniq = [...new Set(tokens.map((t) => t.toLowerCase()))].slice(0, 10);
  const out = new Map<string, { symbol: string | null; decimals: number | null }>();
  if (!uniq.length) return out;
  const res = await rhBatch(
    uniq.flatMap((t): RpcCall[] => [
      ["eth_call", [{ to: t, data: "0x95d89b41" }, "latest"]],
      ["eth_call", [{ to: t, data: "0x313ce567" }, "latest"]],
    ]),
    true,
  );
  uniq.forEach((t, k) => {
    const dec = res[k * 2 + 1];
    out.set(t, { symbol: abiString(res[k * 2]), decimals: typeof dec === "string" && /^0x[0-9a-f]+$/i.test(dec) ? Number(BigInt(dec)) : null });
  });
  return out;
}

/** Transfer logs -> readable rows (ERC-20 amounts scaled by decimals; ERC-721 token ids). */
async function rhTransfers(logs: L[]) {
  const meta = await rhTokenMeta(logs.map((l) => l.address));
  return logs.map((l) => {
    const m = meta.get(String(l.address).toLowerCase());
    const nft = l.topics.length === 4;
    const raw = nft ? null : l.data && l.data !== "0x" ? BigInt(l.data).toString() : "0";
    return {
      token: l.address,
      symbol: m?.symbol ?? null,
      from: topicAddr(l.topics[1]),
      to: topicAddr(l.topics[2]),
      amount: !nft && m?.decimals != null ? fromUnits(raw, m.decimals) : null,
      raw_amount: raw,
      token_id: nft ? BigInt(l.topics[3]).toString() : null,
      block: hexNum(l.blockNumber),
      tx: l.transactionHash,
      log_index: hexNum(l.logIndex),
    };
  });
}

const ADDR = /^0x[0-9a-fA-F]{40}$/;
function addr(v: unknown, field = "address"): string {
  const s = String(v ?? "").trim();
  if (!ADDR.test(s)) throw new UpstreamError(`${field} must be a 0x-prefixed 40-hex-character address`);
  return s;
}

/** Decodes an ABI-encoded string (or bytes32) return value. */
function abiString(hex: unknown): string | null {
  const h = String(hex ?? "").replace(/^0x/, "");
  if (!h) return null;
  const bytes = (x: string) => {
    const out: number[] = [];
    for (let i = 0; i + 1 < x.length; i += 2) out.push(parseInt(x.slice(i, i + 2), 16));
    return new TextDecoder().decode(new Uint8Array(out.filter((b) => b !== 0)));
  };
  if (h.length === 64) return bytes(h) || null;
  const len = parseInt(h.slice(64, 128), 16);
  if (!Number.isFinite(len)) return null;
  return bytes(h.slice(128, 128 + len * 2)) || null;
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/** Hex quantity ("0x1a", or "0x" for zero) -> number. */
const hexNum = (h: unknown) => (typeof h === "string" && /^0x[0-9a-fA-F]+$/.test(h) ? Number(BigInt(h)) : 0);
const topicAddr = (t: unknown) => (typeof t === "string" && t.length === 66 ? `0x${t.slice(26)}` : null);

// ---------- BLS ----------

const BLS_UP = "US Bureau of Labor Statistics";
const BLS_ATTR = "Source: U.S. Bureau of Labor Statistics (bls.gov), public domain. BLS.gov cannot vouch for the data or analyses derived from these data after the data have been retrieved from BLS.gov.";
const BLS_LIMITS = "Registered key: 500 queries/day, up to 50 series and 20 years per query, with catalog titles, percent-change calculations and annual averages. Nothing is paywalled.";

/** BLS limits requests per second by IP, and Workers share theirs, so space a few retries at random. */
async function blsRetry<T>(go: () => Promise<T>): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      return await go();
    } catch (e) {
      if (n >= 3 || !/Per Second/i.test(errText(e))) throw e;
      await new Promise((r) => setTimeout(r, 700 + Math.random() * 1_800));
    }
  }
}

async function bls(body: Params): Promise<L> {
  const key = need("BLS_API_KEY");
  const go = () =>
    keyed(key, () =>
      getJson<L>("https://api.bls.gov/publicAPI/v2/timeseries/data/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, registrationkey: key }),
      }),
    );
  const r = await blsRetry(go);
  if (r.status !== "REQUEST_SUCCEEDED") throw new UpstreamError(`BLS: ${clip((r.message ?? []).join("; ") || r.status, 240)}`);
  return r;
}

/** BLS year + period -> readable date key. */
function blsDate(year: string, period: string): string {
  if (/^M(0[1-9]|1[0-2])$/.test(period)) return `${year}-${period.slice(1)}`;
  if (period === "M13") return `${year} (annual average)`;
  if (/^Q0[1-4]$/.test(period)) return `${year}-Q${period.slice(2)}`;
  if (period === "Q05") return `${year} (annual average)`;
  if (/^S0[12]$/.test(period)) return `${year}-H${period.slice(2)}`;
  if (period === "S03" || period === "A01") return year;
  return `${year}-${period}`;
}

type BlsObs = { year: string; period: string; value: string; footnotes?: { code?: string; text?: string }[]; calculations?: { net_changes?: Record<string, string>; pct_changes?: Record<string, string> } };
function blsRow(d: BlsObs) {
  const pct = d.calculations?.pct_changes ?? {};
  const net = d.calculations?.net_changes ?? {};
  const notes = (d.footnotes ?? []).map((f) => f.text).filter(Boolean);
  return {
    date: blsDate(d.year, d.period),
    value: num(d.value),
    ...(Object.keys(net).length ? { change_1m: num(net["1"]), change_12m: num(net["12"]) } : {}),
    ...(Object.keys(pct).length ? { pct_change_1m: num(pct["1"]), pct_change_12m: num(pct["12"]) } : {}),
    ...(notes.length ? { notes } : {}),
  };
}

const BLS_HEADLINE: { id: string; key: string; label: string; unit: string }[] = [
  { id: "CUSR0000SA0", key: "cpi", label: "CPI-U, all items (SA)", unit: "index 1982-84=100" },
  { id: "CUSR0000SA0L1E", key: "core_cpi", label: "CPI-U less food and energy (SA)", unit: "index 1982-84=100" },
  { id: "WPSFD4", key: "ppi_final_demand", label: "PPI final demand (SA)", unit: "index Nov 2009=100" },
  { id: "EIUIR", key: "import_prices", label: "Import price index, all commodities (NSA)", unit: "index 2000=100" },
  { id: "LNS14000000", key: "unemployment_rate", label: "Unemployment rate (SA)", unit: "percent" },
  { id: "LNS11300000", key: "participation_rate", label: "Labor force participation rate (SA)", unit: "percent" },
  { id: "CES0000000001", key: "nonfarm_payrolls", label: "Total nonfarm employment (SA)", unit: "thousands of jobs" },
  { id: "CES0500000003", key: "avg_hourly_earnings", label: "Average hourly earnings, private (SA)", unit: "USD" },
  { id: "JTS000000000000000JOL", key: "job_openings", label: "JOLTS job openings, total nonfarm (SA)", unit: "thousands" },
  { id: "CIU1010000000000A", key: "employment_cost_index_yoy", label: "Employment Cost Index, total compensation, 12-month change", unit: "percent" },
  { id: "PRS85006092", key: "productivity_qoq", label: "Nonfarm business labor productivity, % change from previous quarter (annual rate)", unit: "percent" },
];

// ---------- EIA ----------

const EIA_UP = "US Energy Information Administration";
const EIA_ATTR = "Source: U.S. Energy Information Administration (eia.gov), public domain.";
const EIA_LIMITS = "Free key: no daily quota published (EIA throttles very heavy use); at most 5,000 rows per request. All datasets are free.";

type EiaQuery = { frequency?: string; data?: string[]; facets?: Record<string, string[]>; start?: string; end?: string; sortDesc?: boolean; length?: number; offset?: number };
async function eia<T = L>(route: string, opts: EiaQuery | null = null, suffix = "data/"): Promise<T> {
  const key = need("EIA_API_KEY");
  const r = route.replace(/^\/+|\/+$/g, "");
  const parts = [`api_key=${q(key)}`];
  if (opts) {
    if (opts.frequency) parts.push(`frequency=${q(opts.frequency)}`);
    (opts.data ?? ["value"]).forEach((d, i) => parts.push(`data[${i}]=${q(d)}`));
    for (const [f, vals] of Object.entries(opts.facets ?? {})) for (const v of vals) parts.push(`facets[${q(f)}][]=${q(v)}`);
    if (opts.start) parts.push(`start=${q(opts.start)}`);
    if (opts.end) parts.push(`end=${q(opts.end)}`);
    parts.push(`sort[0][column]=period&sort[0][direction]=${opts.sortDesc === false ? "asc" : "desc"}`);
    parts.push(`length=${opts.length ?? 100}`);
    if (opts.offset) parts.push(`offset=${opts.offset}`);
  }
  const url = `https://api.eia.gov/v2/${r ? `${r}/` : ""}${opts ? suffix : suffix === "data/" ? "" : suffix}?${parts.join("&")}`;
  return keyed(key, () => getJson<T>(url), (m) => {
    const em = m.match(/"error":"([^"]+)"/)?.[1];
    return em ? `EIA: ${em}` : /not found/.test(m) ? `EIA: no route "${r}" (use eia.explore to browse routes)` : undefined;
  });
}

/** "2026-12-11T08" (EIA hourly, UTC) -> ISO; other periods unchanged. */
const eiaPeriod = (p: string) => (/^\d{4}-\d\d-\d\dT\d\d$/.test(p) ? `${p}:00:00Z` : p);

const EIA_PRICES: Record<string, { route: string; series: string; frequency: string; label: string }> = {
  wti: { route: "petroleum/pri/spt", series: "RWTC", frequency: "daily", label: "WTI crude oil spot, Cushing OK" },
  brent: { route: "petroleum/pri/spt", series: "RBRTE", frequency: "daily", label: "Brent crude oil spot, Europe" },
  heating_oil_ny: { route: "petroleum/pri/spt", series: "EER_EPD2F_PF4_Y35NY_DPG", frequency: "daily", label: "No. 2 heating oil spot, New York Harbor" },
  diesel_ny: { route: "petroleum/pri/spt", series: "EER_EPD2DXL0_PF4_Y35NY_DPG", frequency: "daily", label: "ULSD spot, New York Harbor" },
  gasoline_ny: { route: "petroleum/pri/spt", series: "EER_EPMRU_PF4_Y35NY_DPG", frequency: "daily", label: "Conventional gasoline spot, New York Harbor" },
  jet_fuel_gulf: { route: "petroleum/pri/spt", series: "EER_EPJK_PF4_RGC_DPG", frequency: "daily", label: "Kerosene-type jet fuel spot, US Gulf Coast" },
  propane_mont_belvieu: { route: "petroleum/pri/spt", series: "EER_EPLLPA_PF4_Y44MB_DPG", frequency: "daily", label: "Propane spot, Mont Belvieu TX" },
  henry_hub: { route: "natural-gas/pri/fut", series: "RNGWHHD", frequency: "daily", label: "Henry Hub natural gas spot" },
  gasoline_retail_us: { route: "petroleum/pri/gnd", series: "EMM_EPMR_PTE_NUS_DPG", frequency: "weekly", label: "US regular gasoline retail" },
  diesel_retail_us: { route: "petroleum/pri/gnd", series: "EMD_EPD2D_PTE_NUS_DPG", frequency: "weekly", label: "US No. 2 diesel retail" },
};

const EIA_INTL: Record<string, { product: string; activity: string; label: string }> = {
  crude_oil_production: { product: "57", activity: "1", label: "Crude oil including lease condensate, production" },
  liquids_production: { product: "55", activity: "1", label: "Crude oil, NGPL and other liquids, production" },
  petroleum_consumption: { product: "5", activity: "2", label: "Petroleum and other liquids, consumption" },
  refined_products_consumption: { product: "54", activity: "2", label: "Refined petroleum products, consumption" },
};

// ---------- Census ----------

const CENSUS_UP = "US Census Bureau";
const CENSUS_ATTR = "Source: U.S. Census Bureau. This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.";
const CENSUS_LIMITS = "Free key: no fixed quota (500 queries/day without a key). All datasets are free; ACS 5-year profiles are published about a year after the survey period.";

async function census(path: string, params: Params): Promise<string[][]> {
  const key = need("CENSUS_API_KEY");
  const text = await keyed(key, () => getText(`https://api.census.gov/data/${path}?${qs({ ...params, key })}`, { timeoutMs: 25_000 }), (m) => {
    const t = m.replace(/^upstream returned HTTP \d+: /, "");
    return t.startsWith("error") ? `Census: ${t.replace(/^error:\s*/, "")}` : undefined;
  });
  if (!text.trim()) return [];
  try {
    return JSON.parse(text) as string[][];
  } catch {
    throw new UpstreamError("Census returned a non-JSON response (check the variables and geography)");
  }
}

const censusRows = (rows: string[][]) => {
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries((head ?? []).map((h, i) => [h, r[i]])) as Record<string, string>);
};

const STATES: Record<string, [string, string]> = {
  AL: ["01", "Alabama"], AK: ["02", "Alaska"], AZ: ["04", "Arizona"], AR: ["05", "Arkansas"], CA: ["06", "California"], CO: ["08", "Colorado"],
  CT: ["09", "Connecticut"], DE: ["10", "Delaware"], DC: ["11", "District of Columbia"], FL: ["12", "Florida"], GA: ["13", "Georgia"], HI: ["15", "Hawaii"],
  ID: ["16", "Idaho"], IL: ["17", "Illinois"], IN: ["18", "Indiana"], IA: ["19", "Iowa"], KS: ["20", "Kansas"], KY: ["21", "Kentucky"], LA: ["22", "Louisiana"],
  ME: ["23", "Maine"], MD: ["24", "Maryland"], MA: ["25", "Massachusetts"], MI: ["26", "Michigan"], MN: ["27", "Minnesota"], MS: ["28", "Mississippi"],
  MO: ["29", "Missouri"], MT: ["30", "Montana"], NE: ["31", "Nebraska"], NV: ["32", "Nevada"], NH: ["33", "New Hampshire"], NJ: ["34", "New Jersey"],
  NM: ["35", "New Mexico"], NY: ["36", "New York"], NC: ["37", "North Carolina"], ND: ["38", "North Dakota"], OH: ["39", "Ohio"], OK: ["40", "Oklahoma"],
  OR: ["41", "Oregon"], PA: ["42", "Pennsylvania"], RI: ["44", "Rhode Island"], SC: ["45", "South Carolina"], SD: ["46", "South Dakota"],
  TN: ["47", "Tennessee"], TX: ["48", "Texas"], UT: ["49", "Utah"], VT: ["50", "Vermont"], VA: ["51", "Virginia"], WA: ["53", "Washington"],
  WV: ["54", "West Virginia"], WI: ["55", "Wisconsin"], WY: ["56", "Wyoming"], PR: ["72", "Puerto Rico"],
};

function stateFips(v: unknown): string {
  const s = String(v ?? "").trim();
  const up = s.toUpperCase();
  if (STATES[up]) return STATES[up][0];
  if (/^\d{1,2}$/.test(s)) return s.padStart(2, "0");
  const hit = Object.values(STATES).find(([, name]) => name.toLowerCase() === s.toLowerCase());
  if (!hit) throw new UpstreamError(`unknown US state "${s}" (use a name, 2-letter code or FIPS code)`);
  return hit[0];
}

/** Curated ACS 5-year profile variables. */
const ACS_VARS: Record<string, { code: string; label: string }> = {
  population: { code: "DP05_0001E", label: "Total population" },
  median_age: { code: "DP05_0018E", label: "Median age (years)" },
  households: { code: "DP02_0001E", label: "Total households" },
  median_household_income: { code: "DP03_0062E", label: "Median household income (USD)" },
  mean_household_income: { code: "DP03_0063E", label: "Mean household income (USD)" },
  per_capita_income: { code: "DP03_0088E", label: "Per capita income (USD)" },
  poverty_rate_pct: { code: "DP03_0128PE", label: "People below the poverty level (%)" },
  unemployment_rate_pct: { code: "DP03_0009PE", label: "Unemployment rate (%)" },
  labor_force_participation_pct: { code: "DP03_0002PE", label: "Population 16+ in labor force (%)" },
  no_health_insurance_pct: { code: "DP03_0099PE", label: "No health insurance coverage (%)" },
  mean_commute_minutes: { code: "DP03_0025E", label: "Mean travel time to work (minutes)" },
  bachelors_or_higher_pct: { code: "DP02_0068PE", label: "Age 25+ with a bachelor's degree or higher (%)" },
  housing_units: { code: "DP04_0001E", label: "Total housing units" },
  vacancy_rate_pct: { code: "DP04_0003PE", label: "Vacant housing units (%)" },
  homeownership_rate_pct: { code: "DP04_0046PE", label: "Owner-occupied housing units (%)" },
  median_home_value: { code: "DP04_0089E", label: "Median value of owner-occupied units (USD)" },
  median_gross_rent: { code: "DP04_0134E", label: "Median gross rent (USD)" },
};
const ACS_YEAR = 2024;

const EITS: Record<string, { prog: string; cat: string; type: string; sa?: string; geo?: boolean; label: string; unit: string }> = {
  retail_sales: { prog: "marts", cat: "44X72", type: "SM", sa: "yes", label: "Advance retail and food services sales (SA)", unit: "millions of USD" },
  retail_sales_ex_autos: { prog: "marts", cat: "44Y72", type: "SM", sa: "yes", label: "Retail and food services sales excl. motor vehicles & parts (SA)", unit: "millions of USD" },
  housing_starts: { prog: "resconst", cat: "ASTARTS", type: "TOTAL", geo: true, label: "Housing starts, total (SAAR)", unit: "thousands of units, annual rate" },
  building_permits: { prog: "resconst", cat: "APERMITS", type: "TOTAL", geo: true, label: "Building permits, total (SAAR)", unit: "thousands of units, annual rate" },
  new_home_sales: { prog: "ressales", cat: "ASOLD", type: "TOTAL", geo: true, label: "New single-family home sales (SAAR)", unit: "thousands, annual rate" },
  new_home_median_price: { prog: "ressales", cat: "SOLD", type: "MEDIAN", geo: true, label: "Median sales price of new homes sold (NSA)", unit: "USD" },
  construction_spending: { prog: "vip", cat: "A00XX", type: "T", label: "Total construction spending (SAAR)", unit: "millions of USD, annual rate" },
  trade_balance: { prog: "ftd", cat: "BOPGS", type: "BAL", sa: "yes", label: "Goods and services trade balance, BOP basis (SA)", unit: "millions of USD" },
  durable_goods_orders: { prog: "advm3", cat: "MDM", type: "NO", sa: "yes", geo: true, label: "Durable goods new orders, advance (SA)", unit: "millions of USD" },
  business_applications: { prog: "bfs", cat: "TOTAL", type: "BA_BA", sa: "yes", geo: true, label: "Business applications, total (SA)", unit: "applications" },
  inventory_sales_ratio: { prog: "mtis", cat: "TOTBUS", type: "IR", sa: "yes", label: "Total business inventories/sales ratio (SA)", unit: "ratio" },
};

// =====================================================================================

export const FINANCE_KEYED_TOOLS: BuiltinTool[] = [
  // ---------------- FRED ----------------
  {
    slug: "fred.observations",
    name: "FRED observations with transformations",
    kind: "data",
    category: "finance",
    summary: "Any FRED series over a date range, transformed (% change, YoY, log), aggregated to a lower frequency, or as published on a past date.",
    description:
      "Pulls observations for one of 800k+ FRED series with server-side transformations: units (lin levels, chg, ch1 change from a year ago, pch % change, pc1 % change from a year ago, pca compounded annual rate, cch/cca continuously compounded, log), frequency aggregation (to weekly, monthly, quarterly, annual… by avg/sum/end of period) and `as_of` for the ALFRED vintage (values exactly as known on that date). Missing values are null.",
    upstream: FRED_UP,
    attribution: FRED_ATTR,
    requiresEnv: "FRED_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        series_id: { type: "string", description: "FRED series id, e.g. CPIAUCSL, GDPC1, DGS10, UNRATE, SP500" },
        units: { type: "string", enum: Object.keys(FRED_UNITS), default: "lin", description: "Transformation (see description)" },
        frequency: { type: "string", enum: ["native", "d", "w", "bw", "m", "q", "sa", "a"], default: "native", description: "Aggregate to this lower frequency" },
        aggregation: { type: "string", enum: ["avg", "sum", "eop"], default: "avg", description: "How to aggregate when frequency is set" },
        start: { type: "string", description: "First observation date, YYYY-MM-DD" },
        end: { type: "string", description: "Last observation date, YYYY-MM-DD" },
        as_of: { type: "string", description: "Vintage date YYYY-MM-DD: values as published on that day" },
        limit: { type: "integer", minimum: 1, maximum: 5000, default: 60 },
        order: { type: "string", enum: ["newest", "oldest"], default: "newest" },
      },
      required: ["series_id"],
    },
    example: { series_id: "CPIAUCSL", units: "pc1", limit: 6 },
    cacheTtl: 3600,
    probe: { everyMinutes: 60, weight: 2 },
    limits: FRED_LIMITS,
    async run(i) {
      const id = String(i.series_id).trim().toUpperCase();
      const rt = i.as_of ? { realtime_start: i.as_of, realtime_end: i.as_of } : {};
      const agg = i.frequency !== "native";
      const [info, obs] = await Promise.all([
        fred<{ seriess: FredSeries[] }>("fred/series", { series_id: id, ...rt }),
        fred<{ count: number; observations: { date: string; value: string }[] }>("fred/series/observations", {
          series_id: id,
          ...rt,
          observation_start: i.start,
          observation_end: i.end,
          units: i.units,
          frequency: agg ? i.frequency : undefined,
          aggregation_method: agg ? i.aggregation : undefined,
          sort_order: i.order === "oldest" ? "asc" : "desc",
          limit: i.limit,
        }),
      ]);
      const s = info.seriess[0];
      return {
        id: s.id,
        title: s.title,
        units: s.units,
        transformation: FRED_UNITS[String(i.units)],
        frequency: agg ? FRED_FREQ[String(i.frequency)] : s.frequency,
        seasonal_adjustment: s.seasonal_adjustment ?? null,
        last_updated: fredTime(s.last_updated),
        as_of: i.as_of ?? null,
        total_observations: obs.count,
        observations: obs.observations.map((o) => ({ date: o.date, value: num(o.value) })),
      };
    },
  },
  {
    slug: "fred.revisions",
    name: "FRED data revisions (ALFRED)",
    kind: "data",
    category: "finance",
    summary: "How one observation of a FRED series was revised over time: first print, every revision, latest value.",
    description:
      "Uses ALFRED real-time periods to list every published value of a single observation (e.g. GDP for 2025-Q3) with the date each value was published, plus the total revision from first release to now. Omit `date` to use the latest observation.",
    upstream: FRED_UP,
    attribution: FRED_ATTR,
    requiresEnv: "FRED_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        series_id: { type: "string", description: "e.g. GDP, PAYEMS, CPIAUCSL" },
        date: { type: "string", description: "Observation date YYYY-MM-DD (first day of the period); default latest" },
      },
      required: ["series_id"],
    },
    example: { series_id: "GDP", date: "2025-07-01" },
    cacheTtl: 21600,
    probe: { everyMinutes: 360, weight: 2 },
    limits: FRED_LIMITS,
    async run(i) {
      const id = String(i.series_id).trim().toUpperCase();
      let date = i.date ? String(i.date) : "";
      if (!date) {
        const last = await fred<{ observations: { date: string }[] }>("fred/series/observations", { series_id: id, sort_order: "desc", limit: 1 });
        date = last.observations[0]?.date ?? "";
        if (!date) throw new UpstreamError(`no observations for ${id}`);
      }
      const [info, all] = await Promise.all([
        fred<{ seriess: FredSeries[] }>("fred/series", { series_id: id }),
        fred<{ observations: { realtime_start: string; value: string }[] }>("fred/series/observations", {
          series_id: id,
          realtime_start: "1776-07-04",
          realtime_end: "9999-12-31",
          observation_start: date,
          observation_end: date,
        }),
      ]);
      const vintages = all.observations.map((o) => ({ published: o.realtime_start, value: num(o.value) })).filter((v) => v.value !== null);
      if (!vintages.length) throw new UpstreamError(`no published values for ${id} on ${date}`);
      const first = vintages[0];
      const latest = vintages[vintages.length - 1];
      const diff = (latest.value as number) - (first.value as number);
      return {
        id,
        title: info.seriess[0]?.title,
        units: info.seriess[0]?.units,
        observation_date: date,
        first_release: first,
        latest_release: latest,
        total_revision: round(diff, 6),
        total_revision_pct: first.value ? round((diff / Math.abs(first.value)) * 100, 3) : null,
        revision_count: vintages.length - 1,
        vintages,
      };
    },
  },
  {
    slug: "fred.calendar",
    name: "Economic release calendar (FRED)",
    kind: "data",
    category: "finance",
    summary: "Upcoming and past US/global economic data release dates (CPI, jobs report, GDP, Fed data…) from FRED.",
    description:
      "Release dates for all ~300 sources FRED tracks within a date window (default: today to 14 days ahead), including scheduled future releases. Filter by `query` (release name) or `release_id`.",
    upstream: FRED_UP,
    attribution: FRED_ATTR,
    requiresEnv: "FRED_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        start: { type: "string", description: "YYYY-MM-DD, default today" },
        end: { type: "string", description: "YYYY-MM-DD, default start + 14 days" },
        query: { type: "string", description: "Keep releases whose name contains this, e.g. Consumer Price, Employment" },
        release_id: { type: "integer", description: "Only this release (see fred.release)" },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
      },
    },
    example: { query: "employment" },
    cacheTtl: 21600,
    probe: { everyMinutes: 360 },
    limits: FRED_LIMITS,
    async run(i) {
      const start = i.start ? String(i.start) : today();
      const end = i.end ? String(i.end) : addDays(start, 14);
      const base = { realtime_start: start, realtime_end: end, include_release_dates_with_no_data: true, sort_order: "asc", limit: 1000 };
      type D = { release_id: number; release_name?: string; date: string };
      let dates: D[];
      if (i.release_id) {
        const [rel, r] = await Promise.all([
          fred<{ releases: { name: string }[] }>("fred/release", { release_id: i.release_id }),
          fred<{ release_dates: D[] }>("fred/release/dates", { release_id: i.release_id, ...base }),
        ]);
        dates = r.release_dates.map((d) => ({ ...d, release_name: rel.releases[0]?.name }));
      } else {
        dates = (await fred<{ release_dates: D[] }>("fred/releases/dates", { ...base, order_by: "release_date" })).release_dates;
      }
      const needle = i.query ? String(i.query).toLowerCase() : "";
      const rows = dates
        .filter((d) => !needle || String(d.release_name ?? "").toLowerCase().includes(needle))
        .slice(0, Number(i.limit))
        .map((d) => ({ date: d.date, release_id: d.release_id, release: d.release_name ?? null }));
      return { start, end, count: rows.length, releases: rows };
    },
  },
  {
    slug: "fred.release",
    name: "FRED release details",
    kind: "data",
    category: "finance",
    summary: "A data release (e.g. Employment Situation, CPI, GDP): source link, last and next release dates, and its most popular series.",
    description: "Pass a `release_id`, or a `series_id` to find the release that publishes it. Returns release metadata, the last and upcoming publication dates, and the most popular series in the release.",
    upstream: FRED_UP,
    attribution: FRED_ATTR,
    requiresEnv: "FRED_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        release_id: { type: "integer", description: "FRED release id, e.g. 10 (CPI), 50 (Employment Situation), 53 (GDP)" },
        series_id: { type: "string", description: "Alternatively a series id, e.g. UNRATE" },
        series_limit: { type: "integer", minimum: 0, maximum: 100, default: 10 },
      },
    },
    example: { series_id: "UNRATE", series_limit: 5 },
    cacheTtl: 21600,
    probe: { everyMinutes: 360, weight: 4 },
    limits: FRED_LIMITS,
    async run(i) {
      let rid = num(i.release_id);
      if (!rid) {
        if (!i.series_id) throw new UpstreamError("give release_id or series_id");
        const r = await fred<{ releases: { id: number }[] }>("fred/series/release", { series_id: String(i.series_id).toUpperCase() });
        rid = r.releases[0]?.id ?? null;
        if (!rid) throw new UpstreamError("no release found for that series");
      }
      const now = today();
      const [rel, series, dates] = await Promise.all([
        fred<{ releases: { id: number; name: string; press_release: boolean; link?: string; notes?: string }[] }>("fred/release", { release_id: rid }),
        Number(i.series_limit) > 0
          ? fred<{ count: number; seriess: FredSeries[] }>("fred/release/series", { release_id: rid, order_by: "popularity", sort_order: "desc", limit: i.series_limit })
          : Promise.resolve({ count: 0, seriess: [] as FredSeries[] }),
        fred<{ release_dates: { date: string }[] }>("fred/release/dates", {
          release_id: rid,
          include_release_dates_with_no_data: true,
          realtime_start: addDays(now, -400),
          realtime_end: "9999-12-31",
          sort_order: "asc",
          limit: 1000,
        }),
      ]);
      const r = rel.releases[0];
      const past = dates.release_dates.filter((d) => d.date < now);
      const future = dates.release_dates.filter((d) => d.date >= now);
      return {
        id: r.id,
        name: r.name,
        press_release: r.press_release,
        link: r.link ?? null,
        notes: r.notes ? clip(r.notes, 600) : null,
        last_release: past[past.length - 1]?.date ?? null,
        next_release: future[0]?.date ?? null,
        upcoming: future.slice(0, 6).map((d) => d.date),
        series_count: series.count,
        popular_series: series.seriess.map(fredSeriesRow),
      };
    },
  },
  {
    slug: "fred.categories",
    name: "FRED category browser",
    kind: "data",
    category: "finance",
    summary: "Browse FRED's category tree (Money & Banking, Prices, International…): subcategories and the most popular series in each.",
    description: "Start at category 0 (the root) and drill down by id. Returns the category, its children and its most popular series.",
    upstream: FRED_UP,
    attribution: FRED_ATTR,
    requiresEnv: "FRED_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        category_id: { type: "integer", minimum: 0, default: 0, description: "0 = root" },
        series_limit: { type: "integer", minimum: 0, maximum: 100, default: 10 },
      },
    },
    example: { category_id: 22, series_limit: 5 },
    cacheTtl: 86400,
    probe: { everyMinutes: 720, weight: 3 },
    limits: FRED_LIMITS,
    async run(i) {
      const id = Number(i.category_id);
      const [cat, kids, series] = await Promise.all([
        fred<{ categories: { id: number; name: string; parent_id: number }[] }>("fred/category", { category_id: id }),
        fred<{ categories: { id: number; name: string }[] }>("fred/category/children", { category_id: id }),
        Number(i.series_limit) > 0
          ? fred<{ count: number; seriess: FredSeries[] }>("fred/category/series", { category_id: id, order_by: "popularity", sort_order: "desc", limit: i.series_limit })
          : Promise.resolve({ count: 0, seriess: [] as FredSeries[] }),
      ]);
      const c = cat.categories[0];
      return {
        id: c.id,
        name: c.name,
        parent_id: c.parent_id,
        children: kids.categories.map((k) => ({ id: k.id, name: k.name })),
        series_count: series.count,
        popular_series: series.seriess.map(fredSeriesRow),
      };
    },
  },
  {
    slug: "fred.tags",
    name: "FRED tag search",
    kind: "data",
    category: "finance",
    summary: "Find FRED series by combining tags (e.g. usa;gdp;quarterly), search tag names, or list tags related to a set.",
    description:
      "Tags describe geography, frequency, source, concept and seasonal adjustment. mode=series: series carrying ALL given tags; mode=search: tags matching keywords (to learn valid names); mode=related: tags that co-occur with the given tags (to narrow a search).",
    upstream: FRED_UP,
    attribution: FRED_ATTR,
    requiresEnv: "FRED_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["series", "search", "related"], default: "series" },
        tags: { type: "string", description: 'Semicolon-separated tag names, e.g. "japan;inflation;annual"' },
        exclude_tags: { type: "string", description: "Semicolon-separated tags to exclude" },
        query: { type: "string", description: "Keywords for mode=search" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 20 },
      },
    },
    example: { mode: "series", tags: "japan;inflation", limit: 5 },
    cacheTtl: 86400,
    probe: { everyMinutes: 720 },
    limits: FRED_LIMITS,
    async run(i) {
      const tags = String(i.tags ?? "").replace(/,/g, ";").replace(/\s*;\s*/g, ";").trim();
      const ex = String(i.exclude_tags ?? "").replace(/,/g, ";").trim() || undefined;
      type Tag = { name: string; group_id: string; notes?: string; popularity: number; series_count: number };
      const tagRow = (t: Tag) => ({ name: t.name, group: t.group_id, notes: t.notes ? clip(t.notes, 160) : null, popularity: t.popularity, series_count: t.series_count });
      if (i.mode === "search") {
        if (!i.query) throw new UpstreamError("mode=search needs query");
        const r = await fred<{ tags: Tag[] }>("fred/tags", { search_text: i.query, order_by: "popularity", sort_order: "desc", limit: i.limit });
        return { tags: r.tags.map(tagRow) };
      }
      if (!tags) throw new UpstreamError(`mode=${String(i.mode)} needs tags`);
      if (i.mode === "related") {
        const r = await fred<{ tags: Tag[] }>("fred/related_tags", { tag_names: tags, exclude_tag_names: ex, order_by: "series_count", sort_order: "desc", limit: i.limit });
        return { tags: tags.split(";"), related: r.tags.map(tagRow) };
      }
      const r = await fred<{ count: number; seriess: FredSeries[] }>("fred/tags/series", { tag_names: tags, exclude_tag_names: ex, order_by: "popularity", sort_order: "desc", limit: i.limit });
      return { tags: tags.split(";"), count: r.count, series: r.seriess.map(fredSeriesRow) };
    },
  },
  {
    slug: "fred.regional",
    name: "FRED regional map data (GeoFRED)",
    kind: "data",
    category: "finance",
    summary: "One regional indicator across every US state (or county/MSA): income, unemployment, house prices…, ranked.",
    description:
      "GeoFRED cross-section for a regional series id (e.g. WIPCPI per-capita income, CAUR state unemployment, a county series). Returns every region's value for one date (default latest), sorted high to low, with each region's own series id.",
    upstream: FRED_UP,
    attribution: FRED_ATTR,
    requiresEnv: "FRED_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        series_id: { type: "string", description: "Any series in a regional group, e.g. WIPCPI, CAUR, TXUR, NYPOP" },
        date: { type: "string", description: "YYYY-MM-DD, default latest" },
        limit: { type: "integer", minimum: 1, maximum: 3500, default: 60 },
        order: { type: "string", enum: ["highest", "lowest"], default: "highest" },
      },
      required: ["series_id"],
    },
    example: { series_id: "CAUR", limit: 10 },
    cacheTtl: 21600,
    probe: { everyMinutes: 720 },
    limits: FRED_LIMITS,
    async run(i) {
      const r = await fred<{ meta?: { title: string; region: string; seasonality: string; units: string; frequency: string; data: Record<string, { region: string; code: string; value: number | string; series_id: string }[]> } }>(
        "geofred/series/data",
        { series_id: String(i.series_id).toUpperCase(), date: i.date },
      );
      const m = r.meta;
      if (!m?.data) throw new UpstreamError("not a regional (GeoFRED) series");
      const [date, rows] = Object.entries(m.data)[0] ?? ["", []];
      const sorted = rows
        .map((x) => ({ region: x.region, code: x.code, value: num(x.value), series_id: x.series_id }))
        .filter((x) => x.value !== null)
        .sort((a, b) => (i.order === "lowest" ? (a.value as number) - (b.value as number) : (b.value as number) - (a.value as number)));
      return {
        title: m.title,
        region_type: m.region,
        units: m.units,
        frequency: m.frequency,
        seasonality: m.seasonality,
        date,
        region_count: sorted.length,
        regions: sorted.slice(0, Number(i.limit)).map((x, k) => ({ rank: k + 1, ...x })),
      };
    },
  },
  {
    slug: "fred.updates",
    name: "Recently updated FRED series",
    kind: "data",
    category: "finance",
    summary: "FRED series that just received new data, newest first (to spot fresh releases).",
    description: "Series updated most recently across FRED, optionally restricted to national (macro) or regional series.",
    upstream: FRED_UP,
    attribution: FRED_ATTR,
    requiresEnv: "FRED_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["all", "macro", "regional"], default: "macro" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 20 },
      },
    },
    example: { scope: "macro", limit: 5 },
    cacheTtl: 900,
    probe: { everyMinutes: 360 },
    limits: FRED_LIMITS,
    async run(i) {
      const r = await fred<{ seriess: FredSeries[] }>("fred/series/updates", { filter_value: i.scope, limit: i.limit });
      return { series: r.seriess.map(fredSeriesRow) };
    },
  },

  // ---------------- Alpha Vantage ----------------
  {
    slug: "alphavantage.commodity",
    name: "Commodity prices (Alpha Vantage)",
    kind: "data",
    category: "finance",
    summary: "Global prices for crude oil (WTI, Brent), natural gas, copper, aluminum, wheat, corn, cotton, sugar, coffee, or the all-commodities index.",
    description:
      "Alpha Vantage commodity series (sourced from FRED/IMF data). Daily and weekly intervals exist only for WTI, Brent and natural gas; the metals and agricultural series are monthly, quarterly or annual.",
    upstream: AV_UP,
    attribution: AV_ATTR,
    requiresEnv: "ALPHAVANTAGE_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        commodity: { type: "string", enum: AV_COMMODITIES, default: "COPPER" },
        interval: { type: "string", enum: ["daily", "weekly", "monthly", "quarterly", "annual"], default: "monthly" },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 24 },
      },
    },
    example: { commodity: "COPPER", interval: "monthly", limit: 6 },
    cacheTtl: 43200,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 7,
    limits: AV_LIMITS,
    async run(i) {
      const r = await av({ function: i.commodity, interval: i.interval });
      const data = (r.data ?? []) as { date: string; value: string }[];
      if (!data.length) throw new UpstreamError("no data for that commodity/interval (daily and weekly exist only for WTI, BRENT, NATURAL_GAS)");
      return {
        name: r.name,
        unit: r.unit,
        interval: r.interval,
        data: data.slice(0, Number(i.limit)).map((d) => ({ date: d.date, value: num(d.value) })),
      };
    },
  },
  {
    slug: "alphavantage.indicator",
    name: "Technical indicators (Alpha Vantage)",
    kind: "data",
    category: "finance",
    summary: "Technical indicators for a stock: RSI, SMA/EMA, Bollinger Bands, ADX, Stochastic, ATR, OBV and 30 more (daily/weekly/monthly).",
    description:
      "Server-computed indicator values for a US (or other Alpha Vantage-covered) ticker, newest first. `time_period` and `series_type` apply to indicators that use them. Free keys share 25 calls/day across the whole catalog.",
    upstream: AV_UP,
    attribution: AV_ATTR,
    requiresEnv: "ALPHAVANTAGE_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Ticker, e.g. MSFT" },
        indicator: { type: "string", enum: AV_INDICATORS, default: "RSI" },
        interval: { type: "string", enum: ["daily", "weekly", "monthly"], default: "daily" },
        time_period: { type: "integer", minimum: 2, maximum: 500, default: 14 },
        series_type: { type: "string", enum: ["close", "open", "high", "low"], default: "close" },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 30 },
      },
      required: ["symbol"],
    },
    example: { symbol: "MSFT", indicator: "RSI", limit: 5 },
    cacheTtl: 21600,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 7,
    limits: AV_LIMITS,
    async run(i) {
      const r = await av({ function: i.indicator, symbol: String(i.symbol).toUpperCase(), interval: i.interval, time_period: i.time_period, series_type: i.series_type });
      const k = Object.keys(r).find((x) => x.startsWith("Technical Analysis"));
      if (!k) throw new UpstreamError("Alpha Vantage returned no indicator data (unknown symbol?)");
      const meta = r["Meta Data"] ?? {};
      const rows = Object.entries(r[k] as Record<string, Record<string, string>>)
        .slice(0, Number(i.limit))
        .map(([date, v]) => ({ date, ...Object.fromEntries(Object.entries(v).map(([a, b]) => [a.toLowerCase().replace(/\s+/g, "_"), num(b)])) }));
      return {
        symbol: meta["1: Symbol"] ?? String(i.symbol).toUpperCase(),
        indicator: meta["2: Indicator"] ?? i.indicator,
        interval: i.interval,
        last_refreshed: meta["3: Last Refreshed"] ?? null,
        values: rows,
      };
    },
  },
  {
    slug: "alphavantage.transcript",
    name: "Earnings call transcript (Alpha Vantage)",
    kind: "data",
    category: "finance",
    summary: "Full earnings call transcript for a company and quarter, by speaker, with a sentiment score per remark.",
    description: "Speaker-by-speaker transcript (name, title, text, sentiment -1..1) for quarters from 2010 on. Long calls are cut at `max_chars` (the result says so).",
    upstream: AV_UP,
    attribution: AV_ATTR,
    requiresEnv: "ALPHAVANTAGE_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Ticker, e.g. IBM" },
        quarter: { type: "string", description: "Fiscal quarter as YYYYQn, e.g. 2025Q3" },
        max_chars: { type: "integer", minimum: 1000, maximum: 300000, default: 30000 },
      },
      required: ["symbol", "quarter"],
    },
    example: { symbol: "IBM", quarter: "2025Q3", max_chars: 3000 },
    cacheTtl: 604800,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 6,
    limits: AV_LIMITS,
    async run(i) {
      const quarter = String(i.quarter).toUpperCase().replace(/\s|-/g, "");
      if (!/^\d{4}Q[1-4]$/.test(quarter)) throw new UpstreamError("quarter must look like 2025Q3");
      const r = await av({ function: "EARNINGS_CALL_TRANSCRIPT", symbol: String(i.symbol).toUpperCase(), quarter });
      const parts = (r.transcript ?? []) as { speaker: string; title?: string; content: string; sentiment?: string }[];
      if (!parts.length) throw new UpstreamError("no transcript for that symbol and quarter");
      let budget = Number(i.max_chars);
      const segments: { speaker: string; title: string | null; sentiment: number | null; text: string }[] = [];
      for (const p of parts) {
        if (budget <= 0) break;
        const text = p.content.length > budget ? `${p.content.slice(0, budget)}…` : p.content;
        budget -= text.length;
        segments.push({ speaker: p.speaker, title: p.title ?? null, sentiment: num(p.sentiment), text });
      }
      const total = parts.reduce((n, p) => n + p.content.length, 0);
      return { symbol: r.symbol, quarter: r.quarter, segments_total: parts.length, chars_total: total, truncated: segments.length < parts.length || budget < 0, segments };
    },
  },

  // ---------------- Finnhub ----------------
  {
    slug: "finnhub.quote",
    name: "Stock quote (Finnhub)",
    kind: "data",
    category: "finance",
    summary: "Real-time price, change and day range for up to 10 US stocks/ETFs (or exchange crypto pairs like BINANCE:BTCUSDT).",
    description: "Finnhub real-time quote for US-listed stocks and ETFs; crypto works with exchange-prefixed symbols (e.g. COINBASE:BTC-USD, BINANCE:ETHUSDT). Non-US listings need a paid plan.",
    upstream: FH_UP,
    attribution: FH_ATTR,
    requiresEnv: "FINNHUB_API_KEY",
    inputSchema: {
      type: "object",
      properties: { symbols: { type: "array", description: 'Tickers, e.g. ["AAPL","SPY","BINANCE:BTCUSDT"] (max 10)' } },
      required: ["symbols"],
    },
    example: { symbols: ["AAPL", "SPY"] },
    cacheTtl: 60,
    probe: { everyMinutes: 30, weight: 2 },
    limits: FH_LIMITS,
    async run(i) {
      const syms = list(i.symbols).map((s) => s.toUpperCase()).slice(0, 10);
      if (!syms.length) throw new UpstreamError("symbols must not be empty");
      const quotes = await Promise.all(
        syms.map(async (s) => {
          try {
            const r = await fh<{ c: number; d: number | null; dp: number | null; h: number; l: number; o: number; pc: number; t: number }>("quote", { symbol: s });
            if (!r.t && !r.c) return { symbol: s, error: "unknown symbol" };
            return { symbol: s, price: r.c, change: r.d, change_pct: round(r.dp, 3), open: r.o, high: r.h, low: r.l, previous_close: r.pc, time: unixIso(r.t) };
          } catch (e) {
            return { symbol: s, error: errText(e) };
          }
        }),
      );
      if (quotes.every((x) => "error" in x)) throw new UpstreamError(`no quotes: ${(quotes[0] as { error: string }).error}`);
      return { quotes };
    },
  },
  {
    slug: "finnhub.company",
    name: "Company profile and peers (Finnhub)",
    kind: "data",
    category: "finance",
    summary: "US company profile: name, exchange, industry, IPO date, market cap, shares outstanding, website, logo, plus peer tickers.",
    description: "Finnhub profile2 plus same-industry peers for a US-listed ticker.",
    upstream: FH_UP,
    attribution: FH_ATTR,
    requiresEnv: "FINNHUB_API_KEY",
    inputSchema: { type: "object", properties: { symbol: { type: "string", description: "US ticker, e.g. NVDA" } }, required: ["symbol"] },
    example: { symbol: "NVDA" },
    cacheTtl: 86400,
    probe: { everyMinutes: 360, weight: 2 },
    limits: FH_LIMITS,
    async run(i) {
      const symbol = String(i.symbol).toUpperCase();
      const [p, peers] = await Promise.all([fh<L>("stock/profile2", { symbol }), fh<string[]>("stock/peers", { symbol }).catch(() => [] as string[])]);
      if (!p?.name) throw new UpstreamError(`no profile for ${symbol}`);
      return {
        symbol: p.ticker,
        name: p.name,
        exchange: p.exchange,
        country: p.country,
        currency: p.currency,
        industry: p.finnhubIndustry,
        ipo_date: p.ipo || null,
        market_cap: p.marketCapitalization ? Math.round(p.marketCapitalization * 1e6) : null,
        shares_outstanding: p.shareOutstanding ? Math.round(p.shareOutstanding * 1e6) : null,
        website: p.weburl || null,
        phone: p.phone || null,
        logo: p.logo || null,
        peers: peers.filter((x) => x !== symbol),
      };
    },
  },
  {
    slug: "finnhub.metrics",
    name: "Key financial metrics (Finnhub)",
    kind: "data",
    category: "finance",
    summary: "Valuation, profitability, growth, balance-sheet, dividend and price-return metrics for a US stock, with optional annual history.",
    description:
      "Curated Finnhub basic financials: P/E, P/B, P/S, EV/EBITDA, margins, ROE/ROA, growth rates, debt ratios, dividend yield, beta, 52-week range and returns. Set `full` for all ~130 raw metrics, or `history` to a metric name (eps, pe, roe, netMargin, grossMargin, fcfMargin, totalDebtToEquity…) for its annual and quarterly series.",
    upstream: FH_UP,
    attribution: FH_ATTR,
    requiresEnv: "FINNHUB_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "US ticker" },
        full: { type: "boolean", default: false, description: "Return every raw metric" },
        history: { type: "string", description: "Metric name for annual/quarterly history, e.g. eps, pe, roe, netMargin" },
      },
      required: ["symbol"],
    },
    example: { symbol: "AAPL", history: "eps" },
    cacheTtl: 21600,
    probe: { everyMinutes: 360 },
    limits: FH_LIMITS,
    async run(i) {
      const symbol = String(i.symbol).toUpperCase();
      const r = await fh<{ metric: Record<string, number | string>; series?: { annual?: Record<string, { period: string; v: number }[]>; quarterly?: Record<string, { period: string; v: number }[]> } }>(
        "stock/metric",
        { symbol, metric: "all" },
      );
      const m = r.metric ?? {};
      if (!Object.keys(m).length) throw new UpstreamError(`no metrics for ${symbol}`);
      const g = (k: string) => (typeof m[k] === "number" ? round(m[k] as number, 4) : (m[k] ?? null));
      const out: L = {
        symbol,
        valuation: { pe_ttm: g("peTTM"), forward_pe: g("forwardPE"), peg_ttm: g("pegTTM"), pb: g("pb"), ps_ttm: g("psTTM"), ev_ebitda_ttm: g("evEbitdaTTM"), ev_revenue_ttm: g("evRevenueTTM"), market_cap_millions: g("marketCapitalization"), enterprise_value_millions: g("enterpriseValue") },
        profitability_pct: { gross_margin_ttm: g("grossMarginTTM"), operating_margin_ttm: g("operatingMarginTTM"), net_margin_ttm: g("netProfitMarginTTM"), roe_ttm: g("roeTTM"), roa_ttm: g("roaTTM"), roi_ttm: g("roiTTM") },
        growth_pct: { revenue_ttm_yoy: g("revenueGrowthTTMYoy"), revenue_quarterly_yoy: g("revenueGrowthQuarterlyYoy"), revenue_5y: g("revenueGrowth5Y"), eps_ttm_yoy: g("epsGrowthTTMYoy"), eps_quarterly_yoy: g("epsGrowthQuarterlyYoy"), eps_5y: g("epsGrowth5Y") },
        per_share: { eps_ttm: g("epsTTM"), book_value_quarterly: g("bookValuePerShareQuarterly"), revenue_ttm: g("revenuePerShareTTM"), cash_flow_ttm: g("cashFlowPerShareTTM") },
        balance_sheet: { current_ratio: g("currentRatioQuarterly"), quick_ratio: g("quickRatioQuarterly"), total_debt_to_equity: g("totalDebt/totalEquityQuarterly"), long_term_debt_to_equity: g("longTermDebt/equityQuarterly"), interest_coverage_ttm: g("netInterestCoverageTTM") },
        dividends: { yield_indicated_pct: g("dividendYieldIndicatedAnnual"), per_share_annual: g("dividendPerShareAnnual"), payout_ratio_ttm_pct: g("payoutRatioTTM"), growth_5y_pct: g("dividendGrowthRate5Y") },
        price: { beta: g("beta"), high_52w: g("52WeekHigh"), high_52w_date: g("52WeekHighDate"), low_52w: g("52WeekLow"), low_52w_date: g("52WeekLowDate"), return_5d_pct: g("5DayPriceReturnDaily"), return_13w_pct: g("13WeekPriceReturnDaily"), return_26w_pct: g("26WeekPriceReturnDaily"), return_52w_pct: g("52WeekPriceReturnDaily"), return_ytd_pct: g("yearToDatePriceReturnDaily"), vs_sp500_52w_pct: g("priceRelativeToS&P50052Week"), avg_volume_10d_millions: g("10DayAverageTradingVolume") },
      };
      if (i.full) out.all_metrics = m;
      if (i.history) {
        const h = String(i.history);
        const annual = r.series?.annual?.[h];
        if (!annual) throw new UpstreamError(`no history for "${h}"; available: ${Object.keys(r.series?.annual ?? {}).join(", ")}`);
        out.history = { metric: h, annual: annual.slice(0, 15).map((x) => ({ period: x.period, value: round(x.v, 4) })), quarterly: (r.series?.quarterly?.[h] ?? []).slice(0, 12).map((x) => ({ period: x.period, value: round(x.v, 4) })) };
      }
      return out;
    },
  },
  {
    slug: "finnhub.analyst",
    name: "Analyst recommendations and earnings surprises (Finnhub)",
    kind: "data",
    category: "finance",
    summary: "Monthly buy/hold/sell analyst counts, the last four EPS surprises, and the next earnings date with consensus estimates.",
    description: "Combines Finnhub recommendation trends, earnings surprises (actual vs estimate) and the upcoming earnings calendar entry for one US ticker.",
    upstream: FH_UP,
    attribution: FH_ATTR,
    requiresEnv: "FINNHUB_API_KEY",
    inputSchema: {
      type: "object",
      properties: { symbol: { type: "string" }, months: { type: "integer", minimum: 1, maximum: 24, default: 4 } },
      required: ["symbol"],
    },
    example: { symbol: "AAPL", months: 3 },
    cacheTtl: 21600,
    probe: { everyMinutes: 360, weight: 3 },
    limits: FH_LIMITS,
    async run(i) {
      const symbol = String(i.symbol).toUpperCase();
      const from = today();
      const [rec, eps, cal] = await Promise.all([
        fh<{ period: string; strongBuy: number; buy: number; hold: number; sell: number; strongSell: number }[]>("stock/recommendation", { symbol }),
        fh<{ period: string; quarter: number; year: number; actual: number | null; estimate: number | null; surprise: number | null; surprisePercent: number | null }[]>("stock/earnings", { symbol }),
        fh<{ earningsCalendar: { date: string; hour: string; quarter: number; year: number; epsEstimate: number | null; revenueEstimate: number | null }[] }>("calendar/earnings", { symbol, from, to: addDays(from, 120) }).catch(() => ({ earningsCalendar: [] })),
      ]);
      if (!rec.length && !eps.length) throw new UpstreamError(`no analyst data for ${symbol}`);
      const next = cal.earningsCalendar.sort((a, b) => a.date.localeCompare(b.date))[0];
      return {
        symbol,
        recommendations: rec.slice(0, Number(i.months)).map((x) => {
          const total = x.strongBuy + x.buy + x.hold + x.sell + x.strongSell;
          return { month: x.period.slice(0, 7), strong_buy: x.strongBuy, buy: x.buy, hold: x.hold, sell: x.sell, strong_sell: x.strongSell, bullish_pct: total ? round(((x.strongBuy + x.buy) / total) * 100, 1) : null };
        }),
        earnings_surprises: eps.map((x) => ({ period: x.period, fiscal: `${x.year}Q${x.quarter}`, eps_actual: x.actual, eps_estimate: round(x.estimate, 4), surprise: round(x.surprise, 4), surprise_pct: round(x.surprisePercent, 2) })),
        next_earnings: next
          ? { date: next.date, time: ({ bmo: "before market open", amc: "after market close", dmh: "during market hours" } as Record<string, string>)[next.hour] ?? null, fiscal: `${next.year}Q${next.quarter}`, eps_estimate: round(next.epsEstimate, 4), revenue_estimate: next.revenueEstimate }
          : null,
      };
    },
  },
  {
    slug: "finnhub.calendar",
    name: "Earnings, IPO and FDA calendars (Finnhub)",
    kind: "data",
    category: "finance",
    summary: "Upcoming or recent US earnings reports (with EPS/revenue estimates and actuals), IPOs, or FDA advisory committee meetings.",
    description: "type=earnings: reports between from/to (optionally one symbol); type=ipo: IPO filings and pricings; type=fda: FDA advisory committee meeting calendar (dates ignored).",
    upstream: FH_UP,
    attribution: FH_ATTR,
    requiresEnv: "FINNHUB_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["earnings", "ipo", "fda"], default: "earnings" },
        from: { type: "string", description: "YYYY-MM-DD, default today" },
        to: { type: "string", description: "YYYY-MM-DD, default from + 7 days" },
        symbol: { type: "string", description: "earnings only: one ticker" },
        limit: { type: "integer", minimum: 1, maximum: 1000, default: 100 },
      },
    },
    example: { type: "earnings", limit: 5 },
    cacheTtl: 3600,
    probe: { everyMinutes: 240 },
    limits: FH_LIMITS,
    async run(i) {
      const from = i.from ? String(i.from) : today();
      const to = i.to ? String(i.to) : addDays(from, 7);
      const lim = Number(i.limit);
      if (i.type === "fda") {
        const r = await fh<{ fromDate: string; toDate: string; eventDescription: string; url: string }[]>("fda-advisory-committee-calendar");
        return { events: r.slice(0, lim).map((e) => ({ start: e.fromDate, end: e.toDate, description: e.eventDescription, url: e.url })) };
      }
      if (i.type === "ipo") {
        const r = await fh<{ ipoCalendar: L[] }>("calendar/ipo", { from, to });
        return {
          from,
          to,
          ipos: r.ipoCalendar.slice(0, lim).map((x) => ({ date: x.date, symbol: x.symbol || null, name: x.name, exchange: x.exchange, status: x.status, price: x.price, shares: x.numberOfShares, total_value: x.totalSharesValue })),
        };
      }
      const r = await fh<{ earningsCalendar: L[] }>("calendar/earnings", { from, to, symbol: i.symbol ? String(i.symbol).toUpperCase() : undefined });
      const hour: Record<string, string> = { bmo: "before open", amc: "after close", dmh: "during hours" };
      return {
        from,
        to,
        count: r.earningsCalendar.length,
        earnings: r.earningsCalendar
          .sort((a, b) => String(a.date).localeCompare(String(b.date)) || (b.revenueEstimate ?? 0) - (a.revenueEstimate ?? 0))
          .slice(0, lim)
          .map((x) => ({ date: x.date, symbol: x.symbol, time: hour[x.hour] ?? null, fiscal: `${x.year}Q${x.quarter}`, eps_estimate: round(x.epsEstimate, 4), eps_actual: x.epsActual, revenue_estimate: x.revenueEstimate, revenue_actual: x.revenueActual })),
      };
    },
  },
  {
    slug: "finnhub.insiders",
    name: "Insider trading (Finnhub)",
    kind: "data",
    category: "finance",
    summary: "Recent insider transactions (Form 4: who, buy/sell/grant, shares, price) and monthly insider sentiment (MSPR) for a US stock.",
    description: "Finnhub insider transactions with SEC transaction codes decoded, plus the monthly share purchase ratio (MSPR, -100 all selling to +100 all buying) for the past year.",
    upstream: FH_UP,
    attribution: FH_ATTR,
    requiresEnv: "FINNHUB_API_KEY",
    inputSchema: {
      type: "object",
      properties: { symbol: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 200, default: 20 } },
      required: ["symbol"],
    },
    example: { symbol: "AAPL", limit: 5 },
    cacheTtl: 21600,
    probe: { everyMinutes: 360, weight: 2 },
    limits: FH_LIMITS,
    async run(i) {
      const symbol = String(i.symbol).toUpperCase();
      const [tx, sent] = await Promise.all([
        fh<{ data: L[] }>("stock/insider-transactions", { symbol }),
        fh<{ data: { year: number; month: number; change: number; mspr: number }[] }>("stock/insider-sentiment", { symbol, from: addDays(today(), -400), to: today() }),
      ]);
      return {
        symbol,
        transactions: (tx.data ?? []).slice(0, Number(i.limit)).map((t) => ({
          name: t.name,
          transaction_date: t.transactionDate,
          filing_date: t.filingDate,
          type: INSIDER_CODES[t.transactionCode] ?? t.transactionCode,
          code: t.transactionCode,
          shares_change: t.change,
          price: t.transactionPrice || null,
          value: t.transactionPrice ? Math.round(Math.abs(t.change) * t.transactionPrice) : null,
          shares_held_after: t.share,
          derivative: t.isDerivative ?? null,
        })),
        monthly_sentiment: (sent.data ?? []).map((s) => ({ month: `${s.year}-${String(s.month).padStart(2, "0")}`, net_shares: s.change, mspr: round(s.mspr, 2) })),
      };
    },
  },
  {
    slug: "finnhub.news",
    name: "Market and company news (Finnhub)",
    kind: "data",
    category: "finance",
    summary: "Latest financial headlines: news for one US company over a date range, or market news (general, forex, crypto, merger).",
    description: "Pass `symbol` for company news (default last 7 days) or `category` for market-wide news. Returns headline, source, summary, URL and time.",
    upstream: FH_UP,
    attribution: FH_ATTR,
    requiresEnv: "FINNHUB_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "US ticker for company news" },
        category: { type: "string", enum: ["general", "forex", "crypto", "merger"], default: "general" },
        from: { type: "string", description: "Company news start YYYY-MM-DD (default 7 days ago)" },
        to: { type: "string", description: "Company news end YYYY-MM-DD (default today)" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 15 },
      },
    },
    example: { category: "general", limit: 5 },
    cacheTtl: 600,
    probe: { everyMinutes: 120 },
    limits: FH_LIMITS,
    async run(i) {
      const r = i.symbol
        ? await fh<L[]>("company-news", { symbol: String(i.symbol).toUpperCase(), from: i.from ?? addDays(today(), -7), to: i.to ?? today() })
        : await fh<L[]>("news", { category: i.category });
      return {
        scope: i.symbol ? String(i.symbol).toUpperCase() : i.category,
        articles: r.slice(0, Number(i.limit)).map((a) => ({ time: unixIso(a.datetime), headline: a.headline, source: a.source, summary: a.summary ? clip(a.summary, 400) : null, url: a.url, related: a.related || null })),
      };
    },
  },
  {
    slug: "finnhub.market_status",
    name: "Exchange status and holidays (Finnhub)",
    kind: "data",
    category: "finance",
    summary: "Whether a stock exchange is open now (pre-market, regular, post-market, closed) and its upcoming holidays and early closes.",
    description: "Finnhub market status and holiday calendar; US exchanges on the free plan.",
    upstream: FH_UP,
    attribution: FH_ATTR,
    requiresEnv: "FINNHUB_API_KEY",
    inputSchema: { type: "object", properties: { exchange: { type: "string", default: "US", description: "Exchange code, e.g. US" } } },
    example: { exchange: "US" },
    cacheTtl: 300,
    probe: { everyMinutes: 240, weight: 2 },
    limits: FH_LIMITS,
    async run(i) {
      const exchange = String(i.exchange).toUpperCase();
      const [st, hol] = await Promise.all([
        fh<{ isOpen: boolean; session: string | null; holiday: string | null; t: number; timezone: string }>("stock/market-status", { exchange }),
        fh<{ data: { eventName: string; atDate: string; tradingHour: string }[] }>("stock/market-holiday", { exchange }),
      ]);
      const now = today();
      return {
        exchange,
        is_open: st.isOpen,
        session: st.session,
        holiday_today: st.holiday,
        timezone: st.timezone,
        checked_at: unixIso(st.t),
        upcoming_holidays: (hol.data ?? [])
          .filter((h) => h.atDate >= now)
          .sort((a, b) => a.atDate.localeCompare(b.atDate))
          .slice(0, 12)
          .map((h) => ({ date: h.atDate, name: h.eventName, early_close_hours: h.tradingHour || null })),
      };
    },
  },
  {
    slug: "finnhub.search",
    name: "Symbol search (Finnhub)",
    kind: "data",
    category: "finance",
    summary: "Find stock tickers by company name, ticker fragment, ISIN or CUSIP.",
    description: "Finnhub symbol lookup across global listings (quotes and fundamentals for non-US results need a paid plan).",
    upstream: FH_UP,
    attribution: FH_ATTR,
    requiresEnv: "FINNHUB_API_KEY",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Name, ticker, ISIN or CUSIP" }, limit: { type: "integer", minimum: 1, maximum: 50, default: 10 } },
      required: ["query"],
    },
    example: { query: "palantir" },
    cacheTtl: 86400,
    probe: { everyMinutes: 720 },
    limits: FH_LIMITS,
    async run(i) {
      const r = await fh<{ count: number; result: { description: string; displaySymbol: string; symbol: string; type: string }[] }>("search", { q: i.query });
      return { count: r.count, results: r.result.slice(0, Number(i.limit)).map((x) => ({ symbol: x.symbol, display_symbol: x.displaySymbol, name: x.description, type: x.type || null })) };
    },
  },
  {
    slug: "finnhub.alt_data",
    name: "Alternative company data (Finnhub)",
    kind: "data",
    category: "finance",
    summary: "US lobbying spend, government contract awards, USPTO patent filings or H-1B visa applications for a public company.",
    description:
      "type=lobbying: Senate LDA disclosures (income/expenses, issues); government_spending: USAspending contract awards; patents: USPTO applications and grants; visa_applications: H-1B/PERM filings with job title and wage. Date range defaults to the past year.",
    upstream: FH_UP,
    attribution: FH_ATTR,
    requiresEnv: "FINNHUB_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "US ticker" },
        type: { type: "string", enum: ["lobbying", "government_spending", "patents", "visa_applications"], default: "lobbying" },
        from: { type: "string", description: "YYYY-MM-DD, default one year ago" },
        to: { type: "string", description: "YYYY-MM-DD, default today" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 20 },
      },
      required: ["symbol"],
    },
    example: { symbol: "LMT", type: "government_spending", limit: 3 },
    cacheTtl: 86400,
    probe: { everyMinutes: 720 },
    limits: FH_LIMITS,
    async run(i) {
      const symbol = String(i.symbol).toUpperCase();
      const from = i.from ? String(i.from) : addDays(today(), -365);
      const to = i.to ? String(i.to) : today();
      const path = { lobbying: "stock/lobbying", government_spending: "stock/usa-spending", patents: "stock/uspto-patent", visa_applications: "stock/visa-application" }[String(i.type)] as string;
      const r = await fh<{ data: L[] }>(path, { symbol, from, to });
      const rows = (r.data ?? []).slice(0, Number(i.limit));
      const map: Record<string, (x: L) => L> = {
        lobbying: (x) => ({ year: x.year, period: x.period, registrant: x.name, client: x.clientId ?? null, income: x.income, expenses: x.expenses, description: x.description, document: x.documentUrl, posted: x.postedName ?? null }),
        government_spending: (x) => ({ action_date: x.actionDate, recipient: x.recipientName, agency: x.awardingAgencyName, sub_agency: x.awardingSubAgencyName, description: clip(x.awardDescription, 300), total_value: x.totalValue, obligated: x.obligatedAmount, potential: x.potentialAmount, start: x.performanceStartDate, end: x.performanceEndDate, place: x.performanceCity ?? x.performanceCountyName ?? null, permalink: x.permalink ?? null }),
        patents: (x) => ({ application_number: x.applicationNumber, title: x.description, filing_date: String(x.filingDate ?? "").slice(0, 10), publication_date: String(x.publicationDate ?? "").slice(0, 10), status: x.filingStatus, type: x.patentType, patent_number: x.patentNumber || null, url: x.url ?? null }),
        visa_applications: (x) => ({ case_status: x.caseStatus, received: x.receivedDate, visa_class: x.visaClass, job_title: x.jobTitle, soc_code: x.socCode, employer: x.employerName, wage_from: x.wageRangeFrom, wage_to: x.wageRangeTo, wage_unit: x.wageUnitOfPay, city: x.worksiteCity, state: x.worksiteState }),
      };
      return { symbol, type: i.type, from, to, count: (r.data ?? []).length, records: rows.map(map[String(i.type)]) };
    },
  },

  // ---------------- Financial Modeling Prep ----------------
  {
    slug: "fmp.quote",
    name: "Market quote: stocks, indexes, crypto, forex, gold (FMP)",
    kind: "data",
    category: "finance",
    summary: "Price, change, day/year range, moving averages and market cap for major US stocks, world indexes (^GSPC, ^N225, ^VIX), crypto, forex and gold.",
    description:
      "FMP quotes. Free plan symbols: a sample of large US stocks (AAPL, MSFT, NVDA, TSLA, AMZN, GOOGL, META, JPM, V, KO…), indexes like ^GSPC ^DJI ^IXIC ^VIX ^FTSE ^N225, crypto pairs (BTCUSD, ETHUSD), forex pairs (EURUSD) and gold (GCUSD). Up to 5 symbols per call.",
    upstream: FMP_UP,
    attribution: FMP_ATTR,
    requiresEnv: "FMP_API_KEY",
    inputSchema: { type: "object", properties: { symbols: { type: "array", description: 'e.g. ["^GSPC","^VIX","GCUSD"] (max 5)' } }, required: ["symbols"] },
    example: { symbols: ["^GSPC", "^VIX"] },
    cacheTtl: 60,
    probe: { everyMinutes: 720, weight: 2 },
    globalDailyLimit: 20,
    limits: FMP_LIMITS,
    async run(i) {
      const syms = list(i.symbols).map((s) => s.toUpperCase()).slice(0, 5);
      if (!syms.length) throw new UpstreamError("symbols must not be empty");
      const quotes = await Promise.all(
        syms.map(async (s) => {
          try {
            const [x] = await fmp<L[]>("quote", { symbol: s });
            if (!x) return { symbol: s, error: "unknown symbol" };
            return { symbol: x.symbol, name: x.name, price: x.price, change: x.change, change_pct: round(x.changePercentage, 3), open: x.open, day_low: x.dayLow, day_high: x.dayHigh, previous_close: x.previousClose, year_low: x.yearLow, year_high: x.yearHigh, avg_50d: round(x.priceAvg50, 4), avg_200d: round(x.priceAvg200, 4), volume: x.volume, market_cap: x.marketCap ?? null, exchange: x.exchange, time: unixIso(x.timestamp) };
          } catch (e) {
            return { symbol: s, error: errText(e) };
          }
        }),
      );
      if (quotes.every((x) => "error" in x)) throw new UpstreamError((quotes[0] as { error: string }).error);
      return { quotes };
    },
  },
  {
    slug: "fmp.profile",
    name: "Company profile, executives and peers (FMP)",
    kind: "data",
    category: "finance",
    summary: "Global company profile (sector, industry, CEO, employees, description, ISIN/CUSIP, IPO date, market cap, beta) plus peers and key executives.",
    description: "Profile and peers work for any listed symbol worldwide on the free plan (e.g. SAP, TM, CAT); key executives with pay are included when the symbol is in the free sample.",
    upstream: FMP_UP,
    attribution: FMP_ATTR,
    requiresEnv: "FMP_API_KEY",
    inputSchema: { type: "object", properties: { symbol: { type: "string", description: "Ticker, e.g. SAP, CAT, AAPL" } }, required: ["symbol"] },
    example: { symbol: "SAP" },
    cacheTtl: 86400,
    probe: { everyMinutes: 720, weight: 3 },
    globalDailyLimit: 15,
    limits: FMP_LIMITS,
    async run(i) {
      const symbol = String(i.symbol).toUpperCase();
      const [prof, peers, execs] = await Promise.all([
        fmp<L[]>("profile", { symbol }),
        fmp<L[]>("stock-peers", { symbol }).catch(() => [] as L[]),
        fmp<L[]>("key-executives", { symbol }).catch(() => null),
      ]);
      const p = prof[0];
      if (!p) throw new UpstreamError(`no profile for ${symbol}`);
      return {
        symbol: p.symbol,
        name: p.companyName,
        exchange: p.exchangeFullName,
        country: p.country,
        currency: p.currency,
        sector: p.sector,
        industry: p.industry,
        ceo: p.ceo,
        employees: num(p.fullTimeEmployees),
        ipo_date: p.ipoDate || null,
        price: p.price,
        market_cap: p.marketCap,
        beta: p.beta,
        last_dividend: p.lastDividend,
        range_52w: p.range,
        average_volume: p.averageVolume,
        isin: p.isin || null,
        cusip: p.cusip || null,
        cik: p.cik || null,
        website: p.website || null,
        address: [p.address, p.city, p.state, p.zip, p.country].filter(Boolean).join(", ") || null,
        is_etf: p.isEtf,
        is_actively_trading: p.isActivelyTrading,
        description: p.description ? clip(p.description, 1200) : null,
        peers: peers.slice(0, 12).map((x) => ({ symbol: x.symbol, name: x.companyName, price: x.price, market_cap: x.mktCap })),
        executives: execs ? execs.slice(0, 12).map((e) => ({ name: e.name, title: e.title, pay: e.pay, currency: e.currencyPay, born: e.yearBorn ?? null })) : "not on the free plan for this symbol",
      };
    },
  },
  {
    slug: "fmp.statements",
    name: "Financial statements (FMP)",
    kind: "data",
    category: "finance",
    summary: "Income statement, balance sheet, cash flow, or their growth rates, annual or quarterly, last 1-5 periods, normalised fields.",
    description: "FMP standardised statements (all line items, numbers in reporting currency). Free plan: sample of large US stocks, at most 5 periods.",
    upstream: FMP_UP,
    attribution: FMP_ATTR,
    requiresEnv: "FMP_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string" },
        statement: { type: "string", enum: ["income", "balance", "cash_flow", "income_growth", "balance_growth", "cash_flow_growth"], default: "income" },
        period: { type: "string", enum: ["annual", "quarter"], default: "annual" },
        limit: { type: "integer", minimum: 1, maximum: 5, default: 3 },
      },
      required: ["symbol"],
    },
    example: { symbol: "MSFT", statement: "income", limit: 2 },
    cacheTtl: 21600,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 15,
    limits: FMP_LIMITS,
    async run(i) {
      const path = {
        income: "income-statement",
        balance: "balance-sheet-statement",
        cash_flow: "cash-flow-statement",
        income_growth: "income-statement-growth",
        balance_growth: "balance-sheet-statement-growth",
        cash_flow_growth: "cash-flow-statement-growth",
      }[String(i.statement)] as string;
      const symbol = String(i.symbol).toUpperCase();
      const r = await fmp<L[]>(path, { symbol, period: i.period, limit: i.limit });
      if (!r.length) throw new UpstreamError(`no ${String(i.statement)} data for ${symbol}`);
      return { symbol, statement: i.statement, period: i.period, periods: r.map((x) => fmpClean(x, ["symbol"])) };
    },
  },
  {
    slug: "fmp.metrics",
    name: "Valuation metrics, ratios, scores and DCF (FMP)",
    kind: "data",
    category: "finance",
    summary: "Trailing-twelve-month key metrics and ratios, Altman Z and Piotroski F scores, and FMP's discounted-cash-flow value for a stock.",
    description: "One call combines FMP key-metrics-ttm, ratios-ttm, financial-scores and discounted-cash-flow. Field names drop the TTM suffix. Free plan: sample of large US stocks.",
    upstream: FMP_UP,
    attribution: FMP_ATTR,
    requiresEnv: "FMP_API_KEY",
    inputSchema: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] },
    example: { symbol: "NVDA" },
    cacheTtl: 21600,
    probe: { everyMinutes: 1440, weight: 4 },
    globalDailyLimit: 8,
    limits: FMP_LIMITS,
    async run(i) {
      const symbol = String(i.symbol).toUpperCase();
      const [km, ra, sc, dcf] = await Promise.all([
        fmp<L[]>("key-metrics-ttm", { symbol }),
        fmp<L[]>("ratios-ttm", { symbol }),
        fmp<L[]>("financial-scores", { symbol }).catch(() => [] as L[]),
        fmp<L[]>("discounted-cash-flow", { symbol }).catch(() => [] as L[]),
      ]);
      if (!km.length && !ra.length) throw new UpstreamError(`no metrics for ${symbol}`);
      const s = sc[0];
      const d = dcf[0];
      return {
        symbol,
        key_metrics_ttm: fmpClean(km[0], ["symbol"]),
        ratios_ttm: fmpClean(ra[0], ["symbol"]),
        scores: s ? { altman_z: round(s.altmanZScore, 3), piotroski_f: s.piotroskiScore, working_capital: s.workingCapital, total_assets: s.totalAssets, retained_earnings: s.retainedEarnings, ebit: s.ebit, market_cap: s.marketCap, total_liabilities: s.totalLiabilities, revenue: s.revenue } : null,
        dcf: d ? { date: d.date, dcf_value: round(d.dcf, 2), stock_price: d["Stock Price"], upside_pct: d["Stock Price"] ? round((d.dcf / d["Stock Price"] - 1) * 100, 1) : null } : null,
      };
    },
  },
  {
    slug: "fmp.analyst",
    name: "Analyst price targets, ratings and estimates (FMP)",
    kind: "data",
    category: "finance",
    summary: "Price-target consensus (high/low/median), target trend, buy/hold/sell consensus, latest rating changes and annual revenue/EPS estimates.",
    description: "Combines FMP price-target-consensus, price-target-summary, grades-consensus, grades (recent upgrades/downgrades) and annual analyst estimates. Free plan: sample of large US stocks, annual estimates only.",
    upstream: FMP_UP,
    attribution: FMP_ATTR,
    requiresEnv: "FMP_API_KEY",
    inputSchema: {
      type: "object",
      properties: { symbol: { type: "string" }, grades_limit: { type: "integer", minimum: 0, maximum: 50, default: 8 } },
      required: ["symbol"],
    },
    example: { symbol: "AAPL", grades_limit: 3 },
    cacheTtl: 21600,
    probe: { everyMinutes: 1440, weight: 5 },
    globalDailyLimit: 8,
    limits: FMP_LIMITS,
    async run(i) {
      const symbol = String(i.symbol).toUpperCase();
      const [pt, pts, gc, gr, est] = await Promise.all([
        fmp<L[]>("price-target-consensus", { symbol }),
        fmp<L[]>("price-target-summary", { symbol }).catch(() => [] as L[]),
        fmp<L[]>("grades-consensus", { symbol }).catch(() => [] as L[]),
        Number(i.grades_limit) > 0 ? fmp<L[]>("grades", { symbol }).catch(() => [] as L[]) : Promise.resolve([] as L[]),
        fmp<L[]>("analyst-estimates", { symbol, period: "annual", limit: 5 }).catch(() => [] as L[]),
      ]);
      const s = pts[0];
      return {
        symbol,
        price_target: pt[0] ? { consensus: pt[0].targetConsensus, median: pt[0].targetMedian, high: pt[0].targetHigh, low: pt[0].targetLow } : null,
        price_target_trend: s
          ? { last_month: { count: s.lastMonthCount, avg: s.lastMonthAvgPriceTarget }, last_quarter: { count: s.lastQuarterCount, avg: s.lastQuarterAvgPriceTarget }, last_year: { count: s.lastYearCount, avg: s.lastYearAvgPriceTarget }, all_time: { count: s.allTimeCount, avg: s.allTimeAvgPriceTarget } }
          : null,
        rating_consensus: gc[0] ? { consensus: gc[0].consensus, strong_buy: gc[0].strongBuy, buy: gc[0].buy, hold: gc[0].hold, sell: gc[0].sell, strong_sell: gc[0].strongSell } : null,
        recent_rating_changes: gr.slice(0, Number(i.grades_limit)).map((g) => ({ date: g.date, firm: g.gradingCompany, from: g.previousGrade || null, to: g.newGrade, action: g.action })),
        annual_estimates: est
          .sort((a, b) => String(a.date).localeCompare(String(b.date)))
          .map((e) => ({ fiscal_year_end: e.date, revenue_avg: e.revenueAvg, revenue_low: e.revenueLow, revenue_high: e.revenueHigh, eps_avg: e.epsAvg, eps_low: e.epsLow, eps_high: e.epsHigh, net_income_avg: e.netIncomeAvg, ebitda_avg: e.ebitdaAvg, analysts_revenue: e.numAnalystsRevenue, analysts_eps: e.numAnalystsEps })),
      };
    },
  },
  {
    slug: "fmp.prices",
    name: "Historical daily prices (FMP)",
    kind: "data",
    category: "finance",
    summary: "Daily OHLC, volume, change and VWAP for major US stocks, indexes (^GSPC, ^VIX), crypto (BTCUSD), forex (EURUSD) and gold, back decades.",
    description:
      "End-of-day bars between `from` and `to` (default last 30 days), newest first, thinned to `max_points`. For stocks, the period returns (1D…5Y, YTD, max) are included. Free plan: sample of large US stocks plus indexes, crypto, forex and gold (no intraday).",
    upstream: FMP_UP,
    attribution: FMP_ATTR,
    requiresEnv: "FMP_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "e.g. AAPL, ^GSPC, BTCUSD, EURUSD, GCUSD" },
        from: { type: "string", description: "YYYY-MM-DD, default 30 days ago" },
        to: { type: "string", description: "YYYY-MM-DD, default today" },
        max_points: { type: "integer", minimum: 2, maximum: 1000, default: 120 },
      },
      required: ["symbol"],
    },
    example: { symbol: "^GSPC", from: "2026-11-01", max_points: 10 },
    cacheTtl: 3600,
    probe: { everyMinutes: 1440, weight: 2 },
    globalDailyLimit: 15,
    limits: FMP_LIMITS,
    async run(i) {
      const symbol = String(i.symbol).toUpperCase();
      const from = i.from ? String(i.from) : addDays(today(), -30);
      const [bars, chg] = await Promise.all([
        fmp<L[]>("historical-price-eod/full", { symbol, from, to: i.to }),
        /^[A-Z.]+$/.test(symbol) && !/USD$/.test(symbol) ? fmp<L[]>("stock-price-change", { symbol }).catch(() => [] as L[]) : Promise.resolve([] as L[]),
      ]);
      if (!bars.length) throw new UpstreamError(`no prices for ${symbol} in that range`);
      const rows = bars.map((b) => ({ date: b.date, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, change_pct: round(b.changePercent, 3), vwap: round(b.vwap, 4) }));
      const c = chg[0];
      return {
        symbol,
        from,
        to: i.to ?? rows[0].date,
        bars_total: rows.length,
        returns_pct: c ? Object.fromEntries(Object.entries(c).filter(([k]) => k !== "symbol").map(([k, v]) => [k.toLowerCase(), round(num(v), 2)])) : null,
        bars: thin(rows, Number(i.max_points)),
      };
    },
  },
  {
    slug: "fmp.dividends",
    name: "Dividend and split history (FMP)",
    kind: "data",
    category: "finance",
    summary: "Every dividend (declaration, record, payment dates, amount, yield, frequency) and stock split for a stock.",
    description: "FMP dividend and split history. Free plan: sample of large US stocks.",
    upstream: FMP_UP,
    attribution: FMP_ATTR,
    requiresEnv: "FMP_API_KEY",
    inputSchema: {
      type: "object",
      properties: { symbol: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 200, default: 12 } },
      required: ["symbol"],
    },
    example: { symbol: "KO", limit: 4 },
    cacheTtl: 86400,
    probe: { everyMinutes: 1440, weight: 2 },
    globalDailyLimit: 8,
    limits: FMP_LIMITS,
    async run(i) {
      const symbol = String(i.symbol).toUpperCase();
      const [div, spl] = await Promise.all([fmp<L[]>("dividends", { symbol }), fmp<L[]>("splits", { symbol }).catch(() => [] as L[])]);
      return {
        symbol,
        dividends_total: div.length,
        dividends: div.slice(0, Number(i.limit)).map((d) => ({ ex_date: d.date, record_date: d.recordDate || null, payment_date: d.paymentDate || null, declaration_date: d.declarationDate || null, amount: d.dividend, adjusted_amount: d.adjDividend, yield_pct: round(d.yield, 3), frequency: d.frequency ?? null })),
        splits: spl.map((s) => ({ date: s.date, ratio: `${s.numerator}:${s.denominator}`, type: s.splitType ?? null })),
      };
    },
  },
  {
    slug: "fmp.calendar",
    name: "Dividend, earnings and split calendars (FMP)",
    kind: "data",
    category: "finance",
    summary: "Market-wide calendars between two dates: upcoming ex-dividend dates, earnings (estimates vs actuals) or stock splits, global listings included.",
    description: "FMP calendars (max ~90-day window). Optional `symbol` filters the window.",
    upstream: FMP_UP,
    attribution: FMP_ATTR,
    requiresEnv: "FMP_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["dividends", "earnings", "splits"], default: "dividends" },
        from: { type: "string", description: "YYYY-MM-DD, default today" },
        to: { type: "string", description: "YYYY-MM-DD, default from + 7 days" },
        symbol: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 1000, default: 50 },
      },
    },
    example: { type: "dividends", limit: 5 },
    cacheTtl: 3600,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 10,
    limits: FMP_LIMITS,
    async run(i) {
      const from = i.from ? String(i.from) : today();
      const to = i.to ? String(i.to) : addDays(from, 7);
      const path = { dividends: "dividends-calendar", earnings: "earnings-calendar", splits: "splits-calendar" }[String(i.type)] as string;
      const r = await fmp<L[]>(path, { from, to });
      const sym = i.symbol ? String(i.symbol).toUpperCase() : "";
      const rows = r.filter((x) => !sym || x.symbol === sym).sort((a, b) => String(a.date).localeCompare(String(b.date)));
      const shape: Record<string, (x: L) => L> = {
        dividends: (x) => ({ ex_date: x.date, symbol: x.symbol, amount: x.dividend, adjusted_amount: x.adjDividend, yield_pct: round(x.yield, 3), frequency: x.frequency ?? null, record_date: x.recordDate || null, payment_date: x.paymentDate || null, declaration_date: x.declarationDate || null }),
        earnings: (x) => ({ date: x.date, symbol: x.symbol, eps_estimate: x.epsEstimated, eps_actual: x.epsActual, revenue_estimate: x.revenueEstimated, revenue_actual: x.revenueActual, updated: x.lastUpdated ?? null }),
        splits: (x) => ({ date: x.date, symbol: x.symbol, ratio: `${x.numerator}:${x.denominator}`, type: x.splitType ?? null }),
      };
      return { type: i.type, from, to, count: rows.length, events: rows.slice(0, Number(i.limit)).map(shape[String(i.type)]) };
    },
  },
  {
    slug: "fmp.market",
    name: "Market movers, sectors, yields and hours (FMP)",
    kind: "data",
    category: "finance",
    summary: "Top US gainers/losers/most active, sector and industry performance or P/E, Treasury yield curve, country risk premiums, exchange hours and holidays.",
    description:
      "view: gainers | losers | actives (US stocks), sectors | industries (average daily % change), sector_pe | industry_pe, treasury_yields (daily curve 1M-30Y), country_risk_premium (Damodaran-style equity risk premium by country), exchange_hours (all exchanges), holidays (one `exchange`).",
    upstream: FMP_UP,
    attribution: FMP_ATTR,
    requiresEnv: "FMP_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        view: { type: "string", enum: ["gainers", "losers", "actives", "sectors", "industries", "sector_pe", "industry_pe", "treasury_yields", "country_risk_premium", "exchange_hours", "holidays"], default: "gainers" },
        exchange: { type: "string", description: "For sectors/industries (NASDAQ, NYSE) and holidays", default: "NASDAQ" },
        date: { type: "string", description: "For sector/industry views: YYYY-MM-DD (default latest)" },
        limit: { type: "integer", minimum: 1, maximum: 300, default: 20 },
      },
    },
    example: { view: "sectors", limit: 5 },
    cacheTtl: 900,
    probe: { everyMinutes: 1440, weight: 2 },
    globalDailyLimit: 15,
    limits: FMP_LIMITS,
    async run(i) {
      const v = String(i.view);
      const lim = Number(i.limit);
      const exchange = String(i.exchange).toUpperCase();
      if (["gainers", "losers", "actives"].includes(v)) {
        const r = await fmp<L[]>({ gainers: "biggest-gainers", losers: "biggest-losers", actives: "most-actives" }[v] as string);
        return { view: v, stocks: r.slice(0, lim).map((x) => ({ symbol: x.symbol, name: x.name, price: x.price, change: round(x.change, 4), change_pct: round(x.changesPercentage, 2), exchange: x.exchange })) };
      }
      if (["sectors", "industries", "sector_pe", "industry_pe"].includes(v)) {
        const path = { sectors: "sector-performance-snapshot", industries: "industry-performance-snapshot", sector_pe: "sector-pe-snapshot", industry_pe: "industry-pe-snapshot" }[v] as string;
        let date = i.date ? String(i.date) : today();
        let rows: L[] = [];
        for (let k = 0; k < (i.date ? 1 : 4) && !rows.length; k++) {
          rows = await fmp<L[]>(path, { date, exchange });
          if (!rows.length) date = addDays(date, -1);
        }
        if (!rows.length) throw new UpstreamError("no snapshot for that date");
        const isPe = v.endsWith("_pe");
        const key = isPe ? "pe" : "averageChange";
        return {
          view: v,
          date,
          exchange,
          rows: rows
            .map((x) => ({ name: x.sector ?? x.industry, [isPe ? "pe" : "avg_change_pct"]: round(num(x[key]), isPe ? 2 : 3) }))
            .sort((a, b) => (Number(b[isPe ? "pe" : "avg_change_pct"]) || 0) - (Number(a[isPe ? "pe" : "avg_change_pct"]) || 0))
            .slice(0, lim),
        };
      }
      if (v === "treasury_yields") {
        const r = await fmp<L[]>("treasury-rates", { from: addDays(today(), -14) });
        return { view: v, unit: "percent", curve: r.slice(0, lim) };
      }
      if (v === "country_risk_premium") {
        const r = await fmp<L[]>("market-risk-premium");
        return {
          view: v,
          countries: r
            .map((x) => ({ country: x.country, continent: x.continent, country_risk_premium_pct: x.countryRiskPremium, total_equity_risk_premium_pct: x.totalEquityRiskPremium }))
            .sort((a, b) => (b.total_equity_risk_premium_pct ?? 0) - (a.total_equity_risk_premium_pct ?? 0))
            .slice(0, lim),
        };
      }
      if (v === "exchange_hours") {
        const r = await fmp<L[]>("all-exchange-market-hours");
        return { view: v, exchanges: r.slice(0, lim).map((x) => ({ exchange: x.exchange, name: x.name, opens: x.openingHour, closes: x.closingHour, timezone: x.timezone, is_open: x.isMarketOpen })) };
      }
      const r = await fmp<L[]>("holidays-by-exchange", { exchange });
      const now = today();
      return {
        view: v,
        exchange,
        holidays: r
          .filter((x) => x.date >= now)
          .sort((a, b) => String(a.date).localeCompare(String(b.date)))
          .slice(0, lim)
          .map((x) => ({ date: x.date, name: x.name, closed: x.isClosed, adjusted_open: x.adjOpenTime, adjusted_close: x.adjCloseTime })),
      };
    },
  },
  {
    slug: "fmp.disclosures",
    name: "Congress trades, insider filings, M&A and crowdfunding (FMP)",
    kind: "data",
    category: "finance",
    summary: "Latest US Senate and House member stock trades, insider Form 4 filings, merger & acquisition filings, or Reg CF crowdfunding offerings.",
    description: "Newest disclosures first (market-wide; filter by `symbol` within the fetched page). Per-symbol congress or insider search is paid on FMP.",
    upstream: FMP_UP,
    attribution: FMP_ATTR,
    requiresEnv: "FMP_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["senate", "house", "insider", "mergers", "crowdfunding"], default: "senate" },
        symbol: { type: "string", description: "Keep only this ticker (within the latest 100)" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      },
    },
    example: { type: "house", limit: 3 },
    cacheTtl: 1800,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 10,
    limits: FMP_LIMITS,
    async run(i) {
      const t = String(i.type);
      const path = { senate: "senate-latest", house: "house-latest", insider: "insider-trading/latest", mergers: "mergers-acquisitions-latest", crowdfunding: "crowdfunding-offerings-latest" }[t] as string;
      const sym = i.symbol ? String(i.symbol).toUpperCase() : "";
      const r = await fmp<L[]>(path, { page: 0, limit: sym ? 100 : i.limit });
      const rows = r.filter((x) => !sym || x.symbol === sym).slice(0, Number(i.limit));
      const shape: Record<string, (x: L) => L> = {
        senate: (x) => ({ member: `${x.firstName} ${x.lastName}`, state: x.district || null, owner: x.owner || null, symbol: x.symbol || null, asset: x.assetDescription, asset_type: x.assetType, type: x.type, amount_range: x.amount, transaction_date: x.transactionDate, disclosed: x.disclosureDate, link: x.link }),
        insider: (x) => ({ symbol: x.symbol, insider: x.reportingName, role: x.typeOfOwner, transaction_date: x.transactionDate, filing_date: x.filingDate, type: x.transactionType, acquired_or_disposed: x.acquisitionOrDisposition, shares: x.securitiesTransacted, price: x.price, owned_after: x.securitiesOwned, security: x.securityName, link: x.url ?? null }),
        mergers: (x) => ({ symbol: x.symbol, acquirer: x.companyName, target: x.targetedCompanyName, target_symbol: x.targetedSymbol || null, transaction_date: x.transactionDate, accepted: x.acceptedDate, link: x.link }),
        crowdfunding: (x) => ({ company: x.companyName, filing_date: x.filingDate, form: x.formType ?? null, offering_amount: x.offeringAmount ?? null, max_offering: x.maximumOfferingAmount ?? null, security: x.securityOfferedType ?? null, price: x.offeringPrice ?? null, deadline: x.offeringDeadlineDate ?? null, intermediary: x.nameOfIntermediary ?? null, state: x.issuerStateOrCountry ?? null }),
      };
      shape.house = shape.senate;
      return { type: t, count: rows.length, records: rows.map(shape[t]) };
    },
  },
  {
    slug: "fmp.segments",
    name: "Revenue by product and region (FMP)",
    kind: "data",
    category: "finance",
    summary: "How a company's revenue splits by product line or by geography, per fiscal year.",
    description: "FMP revenue segmentation from filings, newest year first. Free plan: sample of large US stocks.",
    upstream: FMP_UP,
    attribution: FMP_ATTR,
    requiresEnv: "FMP_API_KEY",
    inputSchema: {
      type: "object",
      properties: { symbol: { type: "string" }, by: { type: "string", enum: ["product", "geography"], default: "product" }, limit: { type: "integer", minimum: 1, maximum: 10, default: 3 } },
      required: ["symbol"],
    },
    example: { symbol: "AAPL", by: "product", limit: 2 },
    cacheTtl: 86400,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 8,
    limits: FMP_LIMITS,
    async run(i) {
      const symbol = String(i.symbol).toUpperCase();
      const r = await fmp<L[]>(i.by === "geography" ? "revenue-geographic-segmentation" : "revenue-product-segmentation", { symbol });
      if (!r.length) throw new UpstreamError(`no segment data for ${symbol}`);
      return {
        symbol,
        by: i.by,
        years: r.slice(0, Number(i.limit)).map((y) => {
          const entries = Object.entries((y.data ?? {}) as Record<string, number>).sort((a, b) => b[1] - a[1]);
          const total = entries.reduce((n, [, v]) => n + (v ?? 0), 0);
          return { fiscal_year: y.fiscalYear, period_end: y.date, currency: y.reportedCurrency, segments: entries.map(([name, v]) => ({ name, revenue: v, share_pct: total ? round((v / total) * 100, 1) : null })) };
        }),
      };
    },
  },
  {
    slug: "fmp.search",
    name: "Company and ticker search (FMP)",
    kind: "data",
    category: "finance",
    summary: "Find tickers worldwide by company name, ticker or SEC CIK, with exchange and currency.",
    description: "by=name searches company names across global exchanges; by=symbol matches tickers; by=cik looks up an SEC CIK.",
    upstream: FMP_UP,
    attribution: FMP_ATTR,
    requiresEnv: "FMP_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        by: { type: "string", enum: ["name", "symbol", "cik"], default: "name" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
      required: ["query"],
    },
    example: { query: "toyota", limit: 5 },
    cacheTtl: 86400,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 15,
    limits: FMP_LIMITS,
    async run(i) {
      const r = i.by === "cik" ? await fmp<L[]>("search-cik", { cik: i.query }) : await fmp<L[]>(i.by === "symbol" ? "search-symbol" : "search-name", { query: i.query, limit: i.limit });
      return { results: r.slice(0, Number(i.limit)).map((x) => ({ symbol: x.symbol, name: x.name ?? x.companyName, exchange: x.exchange, exchange_name: x.exchangeFullName, currency: x.currency ?? null, cik: x.cik ?? null })) };
    },
  },

  // ---------------- CoinGecko ----------------
  {
    slug: "coingecko.markets",
    name: "Crypto market rankings (CoinGecko)",
    kind: "data",
    category: "finance",
    summary: "Top cryptocurrencies by market cap (or volume) with price, 1h/24h/7d/30d/1y change, ATH distance, supply and FDV; filter by category or ids.",
    description: "CoinGecko /coins/markets for 15k+ coins. Use `category` (e.g. robinhood-ecosystem, robinhood-chain-stocks-ecosystem, robinhood-chain-meme, stablecoins, meme-token; see coingecko.categories) or `ids`.",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        vs: { type: "string", default: "usd", description: "Quote currency (usd, eur, btc…)" },
        category: { type: "string", description: "CoinGecko category id" },
        ids: { type: "array", description: 'CoinGecko coin ids, e.g. ["bitcoin","usd-coin"]' },
        order: { type: "string", enum: ["market_cap_desc", "market_cap_asc", "volume_desc", "volume_asc"], default: "market_cap_desc" },
        limit: { type: "integer", minimum: 1, maximum: 250, default: 20 },
        page: { type: "integer", minimum: 1, maximum: 100, default: 1 },
      },
    },
    example: { limit: 5 },
    cacheTtl: 120,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 30,
    limits: CG_LIMITS,
    async run(i) {
      const ids = list(i.ids).join(",");
      const r = await cg<L[]>("coins/markets", { vs_currency: String(i.vs).toLowerCase(), category: i.category, ids: ids || undefined, order: i.order, per_page: i.limit, page: i.page, price_change_percentage: "1h,24h,7d,30d,1y" });
      return {
        vs: String(i.vs).toLowerCase(),
        coins: r.map((c) => ({
          rank: c.market_cap_rank,
          id: c.id,
          symbol: String(c.symbol).toUpperCase(),
          name: c.name,
          price: c.current_price,
          market_cap: c.market_cap,
          fdv: c.fully_diluted_valuation,
          volume_24h: c.total_volume,
          change_1h_pct: round(c.price_change_percentage_1h_in_currency, 2),
          change_24h_pct: round(c.price_change_percentage_24h_in_currency, 2),
          change_7d_pct: round(c.price_change_percentage_7d_in_currency, 2),
          change_30d_pct: round(c.price_change_percentage_30d_in_currency, 2),
          change_1y_pct: round(c.price_change_percentage_1y_in_currency, 2),
          high_24h: c.high_24h,
          low_24h: c.low_24h,
          ath: c.ath,
          ath_change_pct: round(c.ath_change_percentage, 2),
          ath_date: c.ath_date,
          circulating_supply: c.circulating_supply,
          total_supply: c.total_supply,
          max_supply: c.max_supply,
          updated: c.last_updated,
        })),
      };
    },
  },
  {
    slug: "coingecko.coin",
    name: "Crypto asset profile (CoinGecko)",
    kind: "data",
    category: "finance",
    summary: "Everything about one coin or Robinhood Chain token: description, categories, links, market data, ATH/ATL, supply, community sentiment.",
    description: "Pass a CoinGecko id, ticker or name (`coin`, e.g. bitcoin, BTC), or a Robinhood Chain token `contract` address.",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        coin: { type: "string", description: "Id, ticker or name, e.g. bitcoin, BTC" },
        contract: { type: "string", description: "Robinhood Chain token contract address" },
      },
    },
    example: { coin: "bitcoin" },
    cacheTtl: 300,
    probe: { everyMinutes: 720, weight: 2 },
    globalDailyLimit: 30,
    limits: CG_LIMITS,
    async run(i) {
      const flags = { localization: false, tickers: false, community_data: false, developer_data: false };
      let c: L;
      if (i.contract) c = await cg<L>(`coins/robinhood/contract/${q(addr(i.contract, "contract").toLowerCase())}`);
      else if (i.coin) c = await cg<L>(`coins/${q(await cgCoinId(String(i.coin)))}`, flags);
      else throw new UpstreamError("give coin or contract");
      const m = c.market_data ?? {};
      const usd = (o: L) => o?.usd ?? null;
      return {
        id: c.id,
        symbol: String(c.symbol).toUpperCase(),
        name: c.name,
        // Chain "ecosystem" tags other than Robinhood are dropped (Tollvex covers Robinhood Chain only).
        categories: (c.categories ?? []).filter((x: string) => x && (!/ecosystem/i.test(x) || /robinhood/i.test(x))),
        genesis_date: c.genesis_date ?? null,
        hashing_algorithm: c.hashing_algorithm ?? null,
        description: c.description?.en ? clip(c.description.en.replace(/<[^>]+>/g, ""), 1000) : null,
        links: {
          homepage: c.links?.homepage?.find(Boolean) ?? null,
          whitepaper: c.links?.whitepaper || null,
          twitter: c.links?.twitter_screen_name ? `https://x.com/${c.links.twitter_screen_name}` : null,
          github: c.links?.repos_url?.github?.[0] ?? null,
          subreddit: c.links?.subreddit_url || null,
        },
        robinhood_chain_contract: c.platforms?.robinhood || null,
        market: {
          rank: c.market_cap_rank ?? m.market_cap_rank ?? null,
          price_usd: usd(m.current_price),
          market_cap_usd: usd(m.market_cap),
          fdv_usd: usd(m.fully_diluted_valuation),
          volume_24h_usd: usd(m.total_volume),
          change_24h_pct: round(m.price_change_percentage_24h ?? null, 2),
          change_7d_pct: round(m.price_change_percentage_7d ?? null, 2),
          change_30d_pct: round(m.price_change_percentage_30d ?? null, 2),
          change_1y_pct: round(m.price_change_percentage_1y ?? null, 2),
          ath_usd: usd(m.ath),
          ath_date: m.ath_date?.usd ?? null,
          ath_change_pct: round(m.ath_change_percentage?.usd ?? null, 2),
          atl_usd: usd(m.atl),
          atl_date: m.atl_date?.usd ?? null,
          circulating_supply: m.circulating_supply ?? null,
          total_supply: m.total_supply ?? null,
          max_supply: m.max_supply ?? null,
          tvl_usd: usd(m.total_value_locked),
        },
        sentiment_up_pct: c.sentiment_votes_up_percentage ?? null,
        watchlist_users: c.watchlist_portfolio_users ?? null,
        updated: c.last_updated ?? null,
      };
    },
  },
  {
    slug: "coingecko.history",
    name: "Crypto price history (CoinGecko)",
    kind: "data",
    category: "finance",
    summary: "Price, market cap and volume history or OHLC candles for any coin over the past 1-365 days.",
    description:
      "type=prices: market chart (5-minute points for 1 day, hourly up to 90 days, daily beyond), thinned to `max_points`; type=ohlc: candles (days 1, 7, 14, 30, 90, 180, 365). The demo plan cannot go back further than 365 days.",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        coin: { type: "string", description: "Id, ticker or name" },
        days: { type: "integer", minimum: 1, maximum: 365, default: 30 },
        type: { type: "string", enum: ["prices", "ohlc"], default: "prices" },
        vs: { type: "string", default: "usd" },
        max_points: { type: "integer", minimum: 2, maximum: 1000, default: 60 },
      },
      required: ["coin"],
    },
    example: { coin: "bitcoin", days: 7, max_points: 8 },
    cacheTtl: 600,
    probe: { everyMinutes: 720, weight: 2 },
    globalDailyLimit: 30,
    limits: CG_LIMITS,
    async run(i) {
      const id = await cgCoinId(String(i.coin));
      const vs = String(i.vs).toLowerCase();
      const max = Number(i.max_points);
      if (i.type === "ohlc") {
        const allowed = [1, 7, 14, 30, 90, 180, 365];
        const days = allowed.find((d) => d >= Number(i.days)) ?? 365;
        const r = await cg<number[][]>(`coins/${q(id)}/ohlc`, { vs_currency: vs, days });
        return { id, vs, days, candles: thin(r.map(([t, o, h, l, c]) => ({ time: new Date(t).toISOString(), open: o, high: h, low: l, close: c })), max) };
      }
      const r = await cg<{ prices: number[][]; market_caps: number[][]; total_volumes: number[][] }>(`coins/${q(id)}/market_chart`, { vs_currency: vs, days: i.days });
      const rows = r.prices.map(([t, p], k) => ({ time: new Date(t).toISOString(), price: p, market_cap: r.market_caps[k]?.[1] ?? null, volume: r.total_volumes[k]?.[1] ?? null }));
      const first = rows[0]?.price;
      const last = rows[rows.length - 1]?.price;
      return { id, vs, days: i.days, change_pct: first ? round(((last - first) / first) * 100, 2) : null, high: Math.max(...rows.map((x) => x.price)), low: Math.min(...rows.map((x) => x.price)), points: thin(rows, max) };
    },
  },
  {
    slug: "coingecko.trending",
    name: "Trending crypto (CoinGecko)",
    kind: "data",
    category: "finance",
    summary: "The coins, NFT collections and categories most searched on CoinGecko in the last 24 hours.",
    description: "CoinGecko search trends with price and 24h change for each trending coin.",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: { type: "object", properties: {} },
    example: {},
    cacheTtl: 600,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 30,
    limits: CG_LIMITS,
    async run() {
      const r = await cg<L>("search/trending");
      return {
        coins: (r.coins ?? []).map((x: L, k: number) => ({ rank: k + 1, id: x.item.id, symbol: x.item.symbol, name: x.item.name, market_cap_rank: x.item.market_cap_rank, price_usd: x.item.data?.price ?? null, change_24h_pct: round(x.item.data?.price_change_percentage_24h?.usd ?? null, 2), market_cap: x.item.data?.market_cap ?? null })),
        nfts: (r.nfts ?? []).map((x: L) => ({ id: x.id, name: x.name, symbol: x.symbol, floor_price: x.data?.floor_price ?? null, floor_change_24h_pct: round(x.floor_price_24h_percentage_change ?? null, 2) })),
        categories: (r.categories ?? []).map((x: L) => ({ id: x.slug ?? x.id, name: x.name, market_cap_change_24h_pct: round(x.market_cap_1h_change ?? x.data?.market_cap_change_percentage_24h?.usd ?? null, 2), coins: x.coins_count ?? null })),
      };
    },
  },
  {
    slug: "coingecko.global",
    name: "Global crypto market (CoinGecko)",
    kind: "data",
    category: "finance",
    summary: "Total crypto market cap and volume, BTC/ETH dominance, number of coins and markets, and DeFi market cap and dominance.",
    description: "CoinGecko /global and /global/decentralized_finance_defi.",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: { type: "object", properties: {} },
    example: {},
    cacheTtl: 300,
    probe: { everyMinutes: 720, weight: 2 },
    globalDailyLimit: 30,
    limits: CG_LIMITS,
    async run() {
      const [g, d] = await Promise.all([cg<{ data: L }>("global"), cg<{ data: L }>("global/decentralized_finance_defi").catch(() => ({ data: null }))]);
      const x = g.data;
      const dom = Object.entries((x.market_cap_percentage ?? {}) as Record<string, number>)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([k, v]) => ({ symbol: k.toUpperCase(), dominance_pct: round(v, 2) }));
      return {
        total_market_cap_usd: x.total_market_cap?.usd,
        total_volume_24h_usd: x.total_volume?.usd,
        market_cap_change_24h_pct: round(x.market_cap_change_percentage_24h_usd, 2),
        dominance: dom,
        active_cryptocurrencies: x.active_cryptocurrencies,
        markets: x.markets,
        updated: unixIso(x.updated_at),
        defi: d.data
          ? { market_cap_usd: num(d.data.defi_market_cap), dominance_pct: round(num(d.data.defi_dominance), 3), defi_to_eth_ratio: round(num(d.data.defi_to_eth_ratio), 2), volume_24h_usd: num(d.data.trading_volume_24h), top_coin: d.data.top_coin_name, top_coin_dominance_pct: round(num(d.data.top_coin_defi_dominance), 2) }
          : null,
      };
    },
  },
  {
    slug: "coingecko.categories",
    name: "Crypto sectors (CoinGecko)",
    kind: "data",
    category: "finance",
    summary: "Crypto categories/sectors (AI, memes, RWA, DeFi, stablecoins, Robinhood Chain…) ranked by market cap or 24h change, with volume and top coins.",
    description: "CoinGecko categories with market data. The `id` values work as `category` in coingecko.markets.",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        order: { type: "string", enum: ["market_cap_desc", "market_cap_change_24h_desc", "market_cap_change_24h_asc", "name_asc"], default: "market_cap_desc" },
        query: { type: "string", description: "Keep categories whose name contains this" },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 20 },
      },
    },
    example: { limit: 5 },
    cacheTtl: 1800,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 25,
    limits: CG_LIMITS,
    async run(i) {
      const r = await cg<L[]>("coins/categories", { order: i.order === "name_asc" ? "name_asc" : i.order === "market_cap_change_24h_asc" ? "market_cap_change_24h_asc" : i.order });
      const needle = i.query ? String(i.query).toLowerCase() : "";
      return {
        categories: r
          .filter((c) => (!/ecosystem/i.test(String(c.name)) || /robinhood/i.test(String(c.name))) && (!needle || String(c.name).toLowerCase().includes(needle)))
          .slice(0, Number(i.limit))
          .map((c) => ({ id: c.id, name: c.name, market_cap_usd: c.market_cap, market_cap_change_24h_pct: round(c.market_cap_change_24h, 2), volume_24h_usd: c.volume_24h, top_coins: c.top_3_coins_id ?? null, updated: c.updated_at })),
      };
    },
  },
  {
    slug: "coingecko.exchanges",
    name: "Crypto exchanges (CoinGecko)",
    kind: "data",
    category: "finance",
    summary: "Spot exchanges ranked by trust score and BTC volume, one exchange's details and top pairs, or derivatives exchanges by open interest.",
    description: "mode=list: spot exchanges; mode=detail: one exchange (`id`, e.g. binance, gdax, kraken) with its top tickers; mode=derivatives: derivatives exchanges with open interest and 24h volume.",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["list", "detail", "derivatives"], default: "list" },
        id: { type: "string", description: "Exchange id for mode=detail" },
        limit: { type: "integer", minimum: 1, maximum: 250, default: 20 },
      },
    },
    example: { mode: "list", limit: 5 },
    cacheTtl: 1800,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 25,
    limits: CG_LIMITS,
    async run(i) {
      const lim = Number(i.limit);
      if (i.mode === "detail") {
        if (!i.id) throw new UpstreamError("mode=detail needs id");
        const x = await cg<L>(`exchanges/${q(String(i.id))}`);
        return {
          id: i.id,
          name: x.name,
          country: x.country,
          year_established: x.year_established,
          centralized: x.centralized,
          trust_score: x.trust_score,
          trust_score_rank: x.trust_score_rank,
          volume_24h_btc: x.trade_volume_24h_btc,
          coins: x.coins,
          pairs: x.pairs,
          url: x.url,
          top_tickers: (x.tickers ?? [])
            .sort((a: L, b: L) => (b.converted_volume?.usd ?? 0) - (a.converted_volume?.usd ?? 0))
            .slice(0, lim)
            .map((t: L) => ({ pair: `${t.base}/${t.target}`, last: t.last, volume_usd: t.converted_volume?.usd ?? null, spread_pct: round(t.bid_ask_spread_percentage ?? null, 4), trust: t.trust_score })),
        };
      }
      if (i.mode === "derivatives") {
        const r = await cg<L[]>("derivatives/exchanges", { order: "open_interest_btc_desc", per_page: lim });
        return { exchanges: r.map((x) => ({ id: x.id, name: x.name, open_interest_btc: x.open_interest_btc, volume_24h_btc: num(x.trade_volume_24h_btc), perpetual_pairs: x.number_of_perpetual_pairs, futures_pairs: x.number_of_futures_pairs, country: x.country, url: x.url })) };
      }
      const r = await cg<L[]>("exchanges", { per_page: lim });
      return { exchanges: r.map((x) => ({ rank: x.trust_score_rank, id: x.id, name: x.name, country: x.country, year_established: x.year_established, trust_score: x.trust_score, volume_24h_btc: round(x.trade_volume_24h_btc, 2), url: x.url })) };
    },
  },
  {
    slug: "coingecko.derivatives",
    name: "Crypto perpetuals and futures (CoinGecko)",
    kind: "data",
    category: "finance",
    summary: "Funding rates, open interest, basis, spread and 24h volume for perpetual and futures contracts on a coin, across derivatives exchanges.",
    description: "CoinGecko derivatives tickers filtered by base asset (`symbol`, e.g. BTC, ETH), sorted by open interest.",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Base asset, e.g. BTC" },
        contract_type: { type: "string", enum: ["all", "perpetual", "futures"], default: "perpetual" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 15 },
      },
      required: ["symbol"],
    },
    example: { symbol: "BTC", limit: 5 },
    cacheTtl: 300,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 25,
    limits: CG_LIMITS,
    async run(i) {
      const sym = String(i.symbol).toUpperCase();
      const r = await cg<L[]>("derivatives");
      const rows = r
        .filter((t) => String(t.index_id).toUpperCase() === sym && (i.contract_type === "all" || t.contract_type === i.contract_type))
        .sort((a, b) => (b.open_interest ?? 0) - (a.open_interest ?? 0));
      if (!rows.length) throw new UpstreamError(`no derivatives tickers for ${sym}`);
      const oi = rows.reduce((n, t) => n + (t.open_interest ?? 0), 0);
      const fr = rows.filter((t) => typeof t.funding_rate === "number");
      return {
        symbol: sym,
        contracts: rows.length,
        total_open_interest_usd: Math.round(oi),
        avg_funding_rate_pct: fr.length ? round(fr.reduce((n, t) => n + t.funding_rate, 0) / fr.length, 5) : null,
        tickers: rows.slice(0, Number(i.limit)).map((t) => ({ market: t.market, symbol: t.symbol, type: t.contract_type, price: num(t.price), index: t.index, basis_pct: round(t.basis ?? null, 4), spread_pct: t.spread, funding_rate_pct: t.funding_rate, open_interest_usd: t.open_interest, volume_24h_usd: t.volume_24h, change_24h_pct: round(t.price_percentage_change_24h ?? null, 2), last_traded: unixIso(t.last_traded_at) })),
      };
    },
  },
  {
    slug: "coingecko.tickers",
    name: "Where a coin trades (CoinGecko)",
    kind: "data",
    category: "finance",
    summary: "A coin's trading pairs across exchanges (CEX and DEX) with last price, USD volume, bid-ask spread and trust score.",
    description: "CoinGecko coin tickers ordered by volume.",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: {
      type: "object",
      properties: { coin: { type: "string", description: "Id, ticker or name" }, limit: { type: "integer", minimum: 1, maximum: 100, default: 15 } },
      required: ["coin"],
    },
    example: { coin: "bitcoin", limit: 5 },
    cacheTtl: 600,
    probe: { everyMinutes: 720, weight: 2 },
    globalDailyLimit: 25,
    limits: CG_LIMITS,
    async run(i) {
      const id = await cgCoinId(String(i.coin));
      const r = await cg<{ name: string; tickers: L[] }>(`coins/${q(id)}/tickers`, { order: "volume_desc" });
      return {
        id,
        name: r.name,
        tickers: r.tickers.filter((t) => !String(t.market?.name ?? "").includes("(")).slice(0, Number(i.limit)).map((t) => ({ exchange: t.market?.name, pair: `${t.base}/${t.target}`, last: t.last, last_usd: t.converted_last?.usd ?? null, volume_usd: t.converted_volume?.usd ?? null, spread_pct: round(t.bid_ask_spread_percentage ?? null, 4), trust: t.trust_score, stale: t.is_stale, url: t.trade_url ?? null })),
      };
    },
  },
  {
    slug: "coingecko.treasuries",
    name: "Public company crypto treasuries (CoinGecko)",
    kind: "data",
    category: "finance",
    summary: "Public companies holding bitcoin or ether: holdings, USD value, entry cost and share of supply.",
    description: "CoinGecko public treasury data for BTC or ETH.",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: {
      type: "object",
      properties: { coin: { type: "string", enum: ["BTC", "ETH"], default: "BTC" }, limit: { type: "integer", minimum: 1, maximum: 200, default: 20 } },
    },
    example: { coin: "BTC", limit: 5 },
    cacheTtl: 21600,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 20,
    limits: CG_LIMITS,
    async run(i) {
      const r = await cg<L>(`companies/public_treasury/${i.coin === "ETH" ? "ethereum" : "bitcoin"}`);
      return {
        coin: i.coin,
        total_holdings: r.total_holdings,
        total_value_usd: Math.round(r.total_value_usd),
        share_of_supply_pct: r.market_cap_dominance,
        companies: (r.companies ?? []).slice(0, Number(i.limit)).map((c: L) => ({ name: c.name, symbol: c.symbol, country: c.country, holdings: c.total_holdings, entry_value_usd: c.total_entry_value_usd, current_value_usd: c.total_current_value_usd, share_of_supply_pct: c.percentage_of_total_supply })),
      };
    },
  },
  {
    slug: "coingecko.token_price",
    name: "Robinhood Chain token prices (CoinGecko)",
    kind: "data",
    category: "finance",
    summary: "USD price, market cap, 24h volume and 24h change for up to 30 Robinhood Chain token contracts (stock tokens, stablecoins, memes) in one call.",
    description: "CoinGecko token prices by contract address on Robinhood Chain. Tokens CoinGecko does not track come back with price null.",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        contracts: { type: "array", description: "Robinhood Chain token contract addresses (max 30)" },
        vs: { type: "string", default: "usd" },
      },
      required: ["contracts"],
    },
    example: { contracts: ["0x5fc5360d0400a0fd4f2af552add042d716f1d168", "0x117cc2133c37b721f49de2a7a74833232b3b4c0c"] },
    cacheTtl: 120,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 30,
    limits: CG_LIMITS,
    async run(i) {
      const list_ = list(i.contracts).map((c) => addr(c, "contract").toLowerCase()).slice(0, 30);
      if (!list_.length) throw new UpstreamError("contracts must not be empty");
      const vs = String(i.vs).toLowerCase();
      const r = await cg<Record<string, Record<string, number>>>("simple/token_price/robinhood", {
        contract_addresses: list_.join(","),
        vs_currencies: vs,
        include_market_cap: true,
        include_24hr_vol: true,
        include_24hr_change: true,
        include_last_updated_at: true,
      });
      const rows = list_.map((c) => {
        const x = r[c];
        return x
          ? { contract: c, price: x[vs] ?? null, market_cap: x[`${vs}_market_cap`] ?? null, volume_24h: x[`${vs}_24h_vol`] ?? null, change_24h_pct: round(x[`${vs}_24h_change`] ?? null, 2), updated: unixIso(x.last_updated_at), explorer: `${RH_EXPLORER}/token/${c}` }
          : { contract: c, price: null, note: "not tracked by CoinGecko" };
      });
      if (rows.every((x) => x.price === null)) throw new UpstreamError("none of these contracts are tracked by CoinGecko on Robinhood Chain");
      return { chain: "Robinhood Chain", vs, tokens: rows };
    },
  },
  {
    slug: "coingecko.nft",
    name: "Robinhood Chain NFT collections (CoinGecko)",
    kind: "data",
    category: "finance",
    summary: "NFT collections on Robinhood Chain: list them, or one collection's floor price, market cap, 24h volume, owners, supply and 7d/30d changes.",
    description: "Without `collection`: Robinhood Chain collections tracked by CoinGecko. With `collection` (CoinGecko NFT id or name): its market stats. Collections on other networks are rejected.",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        collection: { type: "string", description: "NFT id or name; omit to list collections" },
        limit: { type: "integer", minimum: 1, maximum: 250, default: 25 },
      },
    },
    example: { limit: 5 },
    cacheTtl: 900,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 20,
    limits: CG_LIMITS,
    async run(i) {
      if (!i.collection) {
        const r = await cg<{ id: string; name: string; symbol: string; contract_address: string }[]>("nfts/list", { asset_platform_id: "robinhood", per_page: i.limit, order: "market_cap_usd_desc" });
        return { chain: "Robinhood Chain", collections: r.map((n) => ({ id: n.id, name: n.name, symbol: n.symbol, contract: n.contract_address, explorer: `${RH_EXPLORER}/token/${n.contract_address}` })) };
      }
      const s = String(i.collection).trim().toLowerCase();
      let id = s;
      if (!/^[a-z0-9-]+$/.test(s)) {
        const r = await cg<{ nfts: { id: string; name: string }[] }>("search", { query: s });
        id = r.nfts.find((n) => n.name.toLowerCase() === s)?.id ?? r.nfts[0]?.id ?? "";
        if (!id) throw new UpstreamError(`no NFT collection found for "${i.collection}"`);
      }
      const n = await cg<L>(`nfts/${q(id)}`);
      if (n.asset_platform_id !== "robinhood") throw new UpstreamError("that collection is not on Robinhood Chain (only Robinhood Chain is covered)");
      return {
        chain: "Robinhood Chain",
        id: n.id,
        name: n.name,
        symbol: n.symbol,
        contract: n.contract_address,
        native_currency: n.native_currency_symbol,
        floor_price: { native: n.floor_price?.native_currency ?? null, usd: n.floor_price?.usd ?? null },
        market_cap_usd: n.market_cap?.usd ?? null,
        volume_24h_usd: n.volume_24h?.usd ?? null,
        floor_change_24h_pct: round(n.floor_price_in_usd_24h_percentage_change ?? null, 2),
        floor_change_7d_pct: round(n.floor_price_7d_percentage_change?.usd ?? null, 2),
        floor_change_30d_pct: round(n.floor_price_30d_percentage_change?.usd ?? null, 2),
        owners: n.number_of_unique_addresses ?? null,
        total_supply: n.total_supply ?? null,
        sales_24h: n.one_day_sales ?? null,
        website: n.links?.homepage ?? null,
        explorer: `${RH_EXPLORER}/token/${n.contract_address}`,
      };
    },
  },
  {
    slug: "coingecko.dex",
    name: "Robinhood Chain DEX pools (GeckoTerminal)",
    kind: "data",
    category: "finance",
    summary: "Robinhood Chain DEX data: trending pools, newest pools, pool search, a token's price/liquidity/top pools, or pool OHLCV candles.",
    description:
      "GeckoTerminal on-chain data for Robinhood Chain only. mode=trending | new: pools; search: pools matching `query` (name, symbol or address); token: token `address` with its top pools; ohlcv: candles for pool `address` (timeframe day/hour/minute).",
    upstream: CG_UP,
    attribution: CG_ATTR,
    requiresEnv: "COINGECKO_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["trending", "new", "search", "token", "ohlcv"], default: "trending" },
        query: { type: "string", description: "mode=search: token name, symbol or address" },
        address: { type: "string", description: "Token address (mode=token) or pool address (mode=ohlcv)" },
        timeframe: { type: "string", enum: ["day", "hour", "minute"], default: "day" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 10 },
      },
    },
    example: { mode: "trending", limit: 3 },
    cacheTtl: 300,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 30,
    limits: CG_LIMITS,
    async run(i) {
      const lim = Number(i.limit);
      const net = "robinhood";
      if (i.mode === "search") {
        if (!i.query) throw new UpstreamError("mode=search needs query");
        const r = await cg<{ data: L[] }>("onchain/search/pools", { query: i.query, network: net, include: "dex" });
        return { chain: "Robinhood Chain", pools: r.data.slice(0, lim).map(cgPool) };
      }
      if (i.mode === "token" || i.mode === "ohlcv") {
        if (!i.address) throw new UpstreamError(`mode=${String(i.mode)} needs address`);
        const a = q(String(i.address).trim());
        if (i.mode === "ohlcv") {
          const r = await cg<{ data: { attributes: { ohlcv_list: number[][] } }; meta?: L }>(`onchain/networks/${net}/pools/${a}/ohlcv/${i.timeframe}`, { limit: lim });
          return {
            chain: "Robinhood Chain",
            pool: i.address,
            timeframe: i.timeframe,
            base: r.meta?.base?.symbol ?? null,
            quote: r.meta?.quote?.symbol ?? null,
            candles: r.data.attributes.ohlcv_list.map(([t, o, h, l, c, v]) => ({ time: new Date(t * 1000).toISOString(), open: o, high: h, low: l, close: c, volume_usd: v })),
          };
        }
        const r = await cg<{ data: L; included?: L[] }>(`onchain/networks/${net}/tokens/${a}`, { include: "top_pools" });
        const t = r.data.attributes;
        return {
          chain: "Robinhood Chain",
          address: t.address,
          name: t.name,
          symbol: t.symbol,
          decimals: t.decimals,
          price_usd: num(t.price_usd),
          fdv_usd: num(t.fdv_usd),
          market_cap_usd: num(t.market_cap_usd),
          total_liquidity_usd: num(t.total_reserve_in_usd),
          volume_24h_usd: num(t.volume_usd?.h24),
          coingecko_id: t.coingecko_coin_id ?? null,
          top_pools: (r.included ?? []).filter((x) => x.type === "pool").slice(0, lim).map(cgPool),
          explorer: `${RH_EXPLORER}/token/${t.address}`,
        };
      }
      const r = await cg<{ data: L[] }>(`onchain/networks/${net}/${i.mode === "new" ? "new_pools" : "trending_pools"}`, { include: "dex" });
      return { chain: "Robinhood Chain", mode: i.mode, pools: r.data.slice(0, lim).map(cgPool) };
    },
  },

  // ---------------- Robinhood Chain ----------------
  {
    slug: "robinhood.status",
    name: "Robinhood Chain status",
    kind: "data",
    category: "finance",
    summary: "Robinhood Chain (chain id 4663) live status: latest block, block time, gas price and base fee, L1 block, node client.",
    description: "Reads the public Robinhood Chain RPC (a Nitro-based layer 2): chain id, latest block number and timestamp, seconds since that block, transactions in it, gas price and base fee in gwei, and the settlement-layer (L1) block it references.",
    upstream: RH_UP,
    attribution: RH_ATTR,
    inputSchema: { type: "object", properties: {} },
    example: {},
    cacheTtl: 15,
    probe: { everyMinutes: 60 },
    limits: RH_LIMITS,
    async run() {
      const [cid, gas, blk, client] = await rhBatch([
        ["eth_chainId", []],
        ["eth_gasPrice", []],
        ["eth_getBlockByNumber", ["latest", false]],
        ["web3_clientVersion", []],
      ]);
      const ts = hexNum(blk.timestamp);
      return {
        chain: "Robinhood Chain",
        chain_id: hexNum(cid),
        latest_block: hexNum(blk.number),
        block_time: new Date(ts * 1000).toISOString(),
        seconds_since_block: Math.max(0, Math.round(Date.now() / 1000 - ts)),
        transactions_in_block: blk.transactions?.length ?? null,
        gas_price_gwei: fromUnits(BigInt(gas).toString(), 9),
        base_fee_gwei: blk.baseFeePerGas ? fromUnits(BigInt(blk.baseFeePerGas).toString(), 9) : null,
        l1_block: blk.l1BlockNumber ? hexNum(blk.l1BlockNumber) : null,
        client: client ?? null,
        explorer: `${RH_EXPLORER}/block/${hexNum(blk.number)}`,
      };
    },
  },
  {
    slug: "robinhood.address",
    name: "Robinhood Chain address",
    kind: "data",
    category: "finance",
    summary: "ETH balance, transaction count and contract-or-wallet status of a Robinhood Chain address, plus balances of up to 10 ERC-20 tokens.",
    description: "Uses eth_getBalance, eth_getTransactionCount and eth_getCode, and balanceOf/symbol/decimals for each `tokens` contract, in one batched RPC request. Full history is not available from RPC (open the explorer link).",
    upstream: RH_UP,
    attribution: RH_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "0x address" },
        tokens: { type: "array", description: "ERC-20 contract addresses to check balances for (max 10)" },
      },
      required: ["address"],
    },
    example: { address: "0x8366a39cc670b4001a1121b8f6a443a643e40951", tokens: ["0x5fc5360d0400a0fd4f2af552add042d716f1d168", "0x0bd7d308f8e1639fab988df18a8011f41eacad73"] },
    cacheTtl: 30,
    probe: { everyMinutes: 120 },
    limits: RH_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const tokens = list(i.tokens).map((t) => addr(t, "token")).slice(0, 10);
      const res = await rhBatch(
        [
          ["eth_getBalance", [a, "latest"]],
          ["eth_getTransactionCount", [a, "latest"]],
          ["eth_getCode", [a, "latest"]],
          ...tokens.flatMap((t): RpcCall[] => [
            ["eth_call", [{ to: t, data: `0x70a08231${addrWord(a)}` }, "latest"]],
            ["eth_call", [{ to: t, data: "0x95d89b41" }, "latest"]],
            ["eth_call", [{ to: t, data: "0x313ce567" }, "latest"]],
          ]),
        ],
        true,
      );
      if (res[0] === null) throw new UpstreamError("Robinhood Chain RPC did not return a balance");
      const code = String(res[2] ?? "0x");
      return {
        chain: "Robinhood Chain",
        address: a,
        eth_balance: fromUnits(res[0], 18),
        wei: BigInt(res[0]).toString(),
        transaction_count: hexNum(res[1]),
        is_contract: code.length > 2,
        code_bytes: code.length > 2 ? (code.length - 2) / 2 : 0,
        tokens: tokens.map((t, k) => {
          const [bal, sym, dec] = res.slice(3 + k * 3, 6 + k * 3);
          const decimals = typeof dec === "string" && /^0x[0-9a-f]+$/i.test(dec) ? Number(BigInt(dec)) : null;
          const raw = typeof bal === "string" && /^0x[0-9a-f]+$/i.test(bal) ? BigInt(bal).toString() : null;
          return { token: t, symbol: abiString(sym), balance: raw !== null && decimals !== null ? fromUnits(raw, decimals) : null, raw_balance: raw, ...(raw === null ? { error: "not an ERC-20 contract" } : {}) };
        }),
        explorer: `${RH_EXPLORER}/address/${a}`,
      };
    },
  },
  {
    slug: "robinhood.tx",
    name: "Robinhood Chain transaction",
    kind: "data",
    category: "finance",
    summary: "A Robinhood Chain transaction by hash: status, block time, from/to, ETH value, fee, gas, method selector and decoded token transfers.",
    description: "Combines eth_getTransactionByHash, the receipt and the block timestamp; ERC-20 Transfer logs are decoded with token symbols and decimals (ERC-721 transfers show the token id).",
    upstream: RH_UP,
    attribution: RH_ATTR,
    inputSchema: { type: "object", properties: { hash: { type: "string", description: "0x transaction hash" } }, required: ["hash"] },
    example: { hash: "0x8ed1279e798b7d5e25ddd56cce7c5b6c229649a7385a1771a2cda9607f9d77b9" },
    cacheTtl: 3600,
    probe: { everyMinutes: 240 },
    limits: RH_LIMITS,
    async run(i) {
      const hash = String(i.hash).trim();
      if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new UpstreamError("hash must be a 0x-prefixed 64-hex-character transaction hash");
      const [tx, rc] = await rhBatch([
        ["eth_getTransactionByHash", [hash]],
        ["eth_getTransactionReceipt", [hash]],
      ]);
      if (!tx) throw new UpstreamError("transaction not found on Robinhood Chain");
      const transferLogs = (rc?.logs ?? []).filter((l: L) => l.topics?.[0] === TRANSFER_TOPIC && l.topics.length >= 3).slice(0, 50);
      const [blk, transfers] = await Promise.all([
        tx.blockNumber ? rh("eth_getBlockByNumber", [tx.blockNumber, false]).catch(() => null) : Promise.resolve(null),
        rhTransfers(transferLogs),
      ]);
      const gasUsed = rc?.gasUsed ? BigInt(rc.gasUsed) : null;
      const price = BigInt(rc?.effectiveGasPrice ?? tx.gasPrice ?? "0x0");
      return {
        chain: "Robinhood Chain",
        hash,
        status: rc ? (rc.status === "0x1" ? "success" : "failed") : "pending",
        block: tx.blockNumber ? hexNum(tx.blockNumber) : null,
        time: blk?.timestamp ? new Date(hexNum(blk.timestamp) * 1000).toISOString() : null,
        from: tx.from,
        to: tx.to,
        contract_created: rc?.contractAddress ?? null,
        value_eth: fromUnits(tx.value, 18),
        fee_eth: gasUsed !== null ? fromUnits((gasUsed * price).toString(), 18) : null,
        gas_used: gasUsed !== null ? Number(gasUsed) : null,
        gas_price_gwei: fromUnits(price.toString(), 9),
        nonce: hexNum(tx.nonce),
        type: hexNum(tx.type),
        method_selector: tx.input && tx.input.length >= 10 ? tx.input.slice(0, 10) : null,
        log_count: rc?.logs?.length ?? 0,
        token_transfers: transfers.map((t) => ({ token: t.token, symbol: t.symbol, from: t.from, to: t.to, amount: t.amount, raw_amount: t.raw_amount, token_id: t.token_id, log_index: t.log_index })),
        explorer: `${RH_EXPLORER}/tx/${hash}`,
      };
    },
  },
  {
    slug: "robinhood.block",
    name: "Robinhood Chain block",
    kind: "data",
    category: "finance",
    summary: "A Robinhood Chain block (latest or by number): time, transaction count, gas used, base fee, L1 block, and optionally its transactions.",
    description: "eth_getBlockByNumber with optional transaction list (hash, from, to, ETH value, method selector).",
    upstream: RH_UP,
    attribution: RH_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        number: { type: "integer", minimum: 0, description: "Block number; omit for latest" },
        include_transactions: { type: "boolean", default: false },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 25, description: "Max transactions listed" },
      },
    },
    example: { include_transactions: true, limit: 3 },
    cacheTtl: 15,
    probe: { everyMinutes: 120 },
    limits: RH_LIMITS,
    async run(i) {
      const full = !!i.include_transactions;
      const b = await rh("eth_getBlockByNumber", [blockTag(i.number), full]);
      if (!b) throw new UpstreamError("block not found (not produced yet?)");
      const n = hexNum(b.number);
      return {
        chain: "Robinhood Chain",
        number: n,
        hash: b.hash,
        time: new Date(hexNum(b.timestamp) * 1000).toISOString(),
        transaction_count: b.transactions?.length ?? 0,
        gas_used: hexNum(b.gasUsed),
        base_fee_gwei: b.baseFeePerGas ? fromUnits(BigInt(b.baseFeePerGas).toString(), 9) : null,
        l1_block: b.l1BlockNumber ? hexNum(b.l1BlockNumber) : null,
        size_bytes: hexNum(b.size),
        transactions: full
          ? (b.transactions as L[]).slice(0, Number(i.limit)).map((t) => ({ hash: t.hash, from: t.from, to: t.to, value_eth: fromUnits(t.value, 18), type: hexNum(t.type), method_selector: t.input && t.input.length >= 10 ? t.input.slice(0, 10) : null }))
          : undefined,
        explorer: `${RH_EXPLORER}/block/${n}`,
      };
    },
  },
  {
    slug: "robinhood.token",
    name: "Robinhood Chain ERC-20 token",
    kind: "data",
    category: "finance",
    summary: "Name, symbol, decimals and total supply of a Robinhood Chain token (stablecoins, WETH, stock tokens like SPY), and optionally one holder's balance.",
    description: "Reads name(), symbol(), decimals(), totalSupply() and balanceOf(holder) on-chain in one batched RPC request.",
    upstream: RH_UP,
    attribution: RH_ATTR,
    inputSchema: {
      type: "object",
      properties: { contract: { type: "string", description: "Token contract address" }, holder: { type: "string", description: "Optional address to get a balance for" } },
      required: ["contract"],
    },
    example: { contract: "0x5fc5360d0400a0fd4f2af552add042d716f1d168" },
    cacheTtl: 600,
    probe: { everyMinutes: 240 },
    limits: RH_LIMITS,
    async run(i) {
      const t = addr(i.contract, "contract");
      const holder = i.holder ? addr(i.holder, "holder") : null;
      const [name, symbol, dec, supply, bal] = await rhBatch(
        [
          ["eth_call", [{ to: t, data: "0x06fdde03" }, "latest"]],
          ["eth_call", [{ to: t, data: "0x95d89b41" }, "latest"]],
          ["eth_call", [{ to: t, data: "0x313ce567" }, "latest"]],
          ["eth_call", [{ to: t, data: "0x18160ddd" }, "latest"]],
          ...(holder ? ([["eth_call", [{ to: t, data: `0x70a08231${addrWord(holder)}` }, "latest"]]] as RpcCall[]) : []),
        ],
        true,
      );
      const ok = (h: unknown) => typeof h === "string" && /^0x[0-9a-f]+$/i.test(h);
      if (!ok(supply)) throw new UpstreamError("not an ERC-20 token contract on Robinhood Chain");
      const decimals = ok(dec) ? Number(BigInt(dec)) : null;
      return {
        chain: "Robinhood Chain",
        contract: t,
        name: abiString(name),
        symbol: abiString(symbol),
        decimals,
        total_supply: decimals !== null ? fromUnits(supply, decimals) : null,
        total_supply_raw: BigInt(supply).toString(),
        ...(holder ? { holder, holder_balance: ok(bal) && decimals !== null ? fromUnits(bal, decimals) : null } : {}),
        explorer: `${RH_EXPLORER}/token/${t}`,
      };
    },
  },
  {
    slug: "robinhood.transfers",
    name: "Robinhood Chain token transfers",
    kind: "data",
    category: "finance",
    summary: "Recent ERC-20/721 Transfer events on Robinhood Chain over the last N blocks, for one token and/or one address (sent or received), newest first.",
    description: "eth_getLogs for the Transfer event over a recent block window (default 500, max 5,000 blocks; the RPC refuses queries matching over 10,000 logs, so narrow the window for busy tokens). Amounts are decoded with each token's decimals.",
    upstream: RH_UP,
    attribution: RH_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        token: { type: "string", description: "Token contract to filter on" },
        address: { type: "string", description: "Wallet to filter on (as sender or recipient)" },
        blocks: { type: "integer", minimum: 1, maximum: 5000, default: 500, description: "How many recent blocks to scan" },
        to_block: { type: "integer", minimum: 0, description: "End of the window; default latest" },
        limit: { type: "integer", minimum: 1, maximum: 200, default: 25 },
      },
    },
    example: { token: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", blocks: 200, limit: 3 },
    cacheTtl: 30,
    probe: { everyMinutes: 120, weight: 2 },
    limits: RH_LIMITS,
    async run(i) {
      const token = i.token ? addr(i.token, "token") : undefined;
      const who = i.address ? addr(i.address) : null;
      if (!token && !who) throw new UpstreamError("give token and/or address");
      const end = i.to_block !== undefined ? Number(i.to_block) : await rhLogHead();
      const start = Math.max(0, end - Number(i.blocks) + 1);
      const range = { fromBlock: `0x${start.toString(16)}`, toBlock: `0x${end.toString(16)}`, ...(token ? { address: token } : {}) };
      const queries: LogFilter[] = who
        ? [
            { ...range, topics: [TRANSFER_TOPIC, `0x${addrWord(who)}`] },
            { ...range, topics: [TRANSFER_TOPIC, null, `0x${addrWord(who)}`] },
          ]
        : [{ ...range, topics: [TRANSFER_TOPIC] }];
      const got = await rhLogs(queries);
      const logs = got.logs
        .filter((l) => l.topics?.length >= 3)
        .sort((a, b) => hexNum(b.blockNumber) - hexNum(a.blockNumber) || hexNum(b.logIndex) - hexNum(a.logIndex));
      const rows = await rhTransfers(logs.slice(0, Number(i.limit)));
      return {
        chain: "Robinhood Chain",
        from_block: start,
        to_block: end,
        matched: logs.length,
        source: got.source,
        ...(got.truncated ? { note: "Blockscout fallback returns at most 1,000 logs (oldest first); narrow the blocks window for the newest ones" } : {}),
        transfers: rows.map((r) => ({ ...r, direction: who ? (r.from?.toLowerCase() === who.toLowerCase() ? "out" : "in") : undefined, explorer: `${RH_EXPLORER}/tx/${r.tx}` })),
      };
    },
  },
  {
    slug: "robinhood.logs",
    name: "Robinhood Chain event logs",
    kind: "data",
    category: "finance",
    summary: "Raw event logs emitted by a Robinhood Chain contract (optionally one event topic) over a recent block window, newest first.",
    description: "eth_getLogs for any contract/event (topic0 = keccak hash of the event signature). Window defaults to the last 500 blocks, max 5,000.",
    upstream: RH_UP,
    attribution: RH_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "Contract address" },
        topic0: { type: "string", description: "Event signature hash" },
        blocks: { type: "integer", minimum: 1, maximum: 5000, default: 500 },
        to_block: { type: "integer", minimum: 0 },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 25 },
      },
      required: ["address"],
    },
    example: { address: "0x0bd7d308f8e1639fab988df18a8011f41eacad73", blocks: 100, limit: 3 },
    cacheTtl: 30,
    probe: { everyMinutes: 240, weight: 2 },
    limits: RH_LIMITS,
    async run(i) {
      const a = addr(i.address);
      const end = i.to_block !== undefined ? Number(i.to_block) : await rhLogHead();
      const start = Math.max(0, end - Number(i.blocks) + 1);
      const got = await rhLogs([{ address: a, fromBlock: `0x${start.toString(16)}`, toBlock: `0x${end.toString(16)}`, ...(i.topic0 ? { topics: [String(i.topic0)] } : {}) }]);
      const sorted = got.logs.sort((x, y) => hexNum(y.blockNumber) - hexNum(x.blockNumber) || hexNum(y.logIndex) - hexNum(x.logIndex));
      return {
        chain: "Robinhood Chain",
        address: a,
        from_block: start,
        to_block: end,
        matched: sorted.length,
        source: got.source,
        ...(got.truncated ? { note: "Blockscout fallback returns at most 1,000 logs (oldest first); narrow the blocks window for the newest ones" } : {}),
        logs: sorted.slice(0, Number(i.limit)).map((l) => ({ block: hexNum(l.blockNumber), tx: l.transactionHash, log_index: hexNum(l.logIndex), topics: l.topics, data: l.data, explorer: `${RH_EXPLORER}/tx/${l.transactionHash}` })),
      };
    },
  },

  // ---------------- BLS ----------------
  {
    slug: "bls.series",
    name: "BLS time series",
    kind: "data",
    category: "finance",
    summary: "Any US Bureau of Labor Statistics series (CPI, jobs, wages, PPI, productivity…) by id, up to 25 at once and 20 years, with titles and % changes.",
    description:
      "BLS Public Data API v2. Pass series ids (e.g. CUUR0000SA0 CPI-U, LNS14000000 unemployment rate, CES0000000001 payrolls, WPSFD4 PPI). Monthly dates are YYYY-MM, quarterly YYYY-Qn. Each value carries 1- and 12-month changes when BLS publishes them; annual averages optional. Use bls.surveys to discover ids.",
    upstream: BLS_UP,
    attribution: BLS_ATTR,
    requiresEnv: "BLS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        series_ids: { type: "array", description: 'BLS series ids, e.g. ["CUUR0000SA0","LNS14000000"] (max 25)' },
        start_year: { type: "integer", minimum: 1913, maximum: 2100, description: "Default: last year" },
        end_year: { type: "integer", minimum: 1913, maximum: 2100, description: "Default: this year" },
        annual_average: { type: "boolean", default: false },
        limit: { type: "integer", minimum: 1, maximum: 300, default: 24, description: "Max observations per series (newest first)" },
      },
      required: ["series_ids"],
    },
    example: { series_ids: ["CUUR0000SA0", "LNS14000000"], limit: 3 },
    cacheTtl: 21600,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 200,
    limits: BLS_LIMITS,
    async run(i) {
      const ids = list(i.series_ids).map((s) => s.toUpperCase()).slice(0, 25);
      if (!ids.length) throw new UpstreamError("series_ids must not be empty");
      const year = new Date().getUTCFullYear();
      const end = Number(i.end_year ?? year);
      const start = Number(i.start_year ?? end - 1);
      if (end - start > 19) throw new UpstreamError("BLS allows at most 20 years per request");
      const r = await bls({ seriesid: ids, startyear: String(start), endyear: String(end), catalog: true, calculations: true, annualaverage: !!i.annual_average });
      const notes = ((r.message ?? []) as string[]).filter((m) => !/does not produce (net change )?calculations|Unable to get Catalog/i.test(m));
      return {
        series: (r.Results?.series ?? []).map((s: L) => ({
          id: s.seriesID,
          title: s.catalog?.series_title ?? null,
          survey: s.catalog?.survey_name ?? null,
          seasonality: s.catalog?.seasonality ?? null,
          area: s.catalog?.area ?? null,
          observations: (s.data ?? []).slice(0, Number(i.limit)).map(blsRow),
        })),
        ...(notes.length ? { messages: notes } : {}),
      };
    },
  },
  {
    slug: "bls.headline",
    name: "US labor and price headline numbers (BLS)",
    kind: "data",
    category: "finance",
    summary: "Latest CPI, core CPI, PPI, import prices, unemployment, participation, payrolls, hourly earnings, job openings, ECI and productivity in one call.",
    description: "Eleven headline BLS series with the latest value, its date, the 1-month and 12-month changes (as published by BLS, or computed for payroll and job-openings levels) and preliminary flags.",
    upstream: BLS_UP,
    attribution: BLS_ATTR,
    requiresEnv: "BLS_API_KEY",
    inputSchema: { type: "object", properties: {} },
    example: {},
    cacheTtl: 21600,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 150,
    limits: BLS_LIMITS,
    async run() {
      const year = new Date().getUTCFullYear();
      const r = await bls({ seriesid: BLS_HEADLINE.map((h) => h.id), startyear: String(year - 1), endyear: String(year), calculations: true });
      const byId = new Map<string, L>((r.Results?.series ?? []).map((s: L) => [s.seriesID, s]));
      return {
        indicators: BLS_HEADLINE.map((h) => {
          const d: BlsObs[] = byId.get(h.id)?.data ?? [];
          if (!d.length) return { key: h.key, series_id: h.id, label: h.label, value: null };
          const row = blsRow(d[0]);
          const prev = num(d[1]?.value);
          return {
            key: h.key,
            series_id: h.id,
            label: h.label,
            unit: h.unit,
            date: row.date,
            value: row.value,
            previous: prev,
            pct_change_1m: "pct_change_1m" in row ? row.pct_change_1m : null,
            pct_change_12m: "pct_change_12m" in row ? row.pct_change_12m : null,
            change_1m: "change_1m" in row ? row.change_1m : prev !== null && row.value !== null ? round(row.value - prev, 3) : null,
            preliminary: (d[0].footnotes ?? []).some((f) => f.code === "P"),
          };
        }),
      };
    },
  },
  {
    slug: "bls.surveys",
    name: "BLS survey and series finder",
    kind: "data",
    category: "finance",
    summary: "List all BLS surveys, or the most popular series in one survey with their titles and latest values (to find series ids).",
    description: "Without `survey`: every BLS survey code and name. With `survey` (e.g. CU consumer prices, CE employment, LN labor force, JT JOLTS, WP producer prices, CI employment cost): its popular series, titled and with the latest value.",
    upstream: BLS_UP,
    attribution: BLS_ATTR,
    requiresEnv: "BLS_API_KEY",
    inputSchema: { type: "object", properties: { survey: { type: "string", description: "Two-letter survey code, e.g. CU" } } },
    example: { survey: "CU" },
    cacheTtl: 86400,
    probe: { everyMinutes: 1440, weight: 2 },
    globalDailyLimit: 100,
    limits: BLS_LIMITS,
    async run(i) {
      const key = need("BLS_API_KEY");
      const get = (path: string) => blsRetry(() => keyed(key, () => getJson<L>(`https://api.bls.gov/publicAPI/v2/${path}${path.includes("?") ? "&" : "?"}registrationkey=${q(key)}`)));
      if (!i.survey) {
        const r = await get("surveys");
        return { surveys: (r.Results?.survey ?? []).map((s: L) => ({ code: s.survey_abbreviation, name: s.survey_name })) };
      }
      const code = String(i.survey).toUpperCase();
      const pop = await get(`timeseries/popular?survey=${q(code)}`);
      const ids: string[] = (pop.Results?.series ?? []).map((s: L) => s.seriesID).slice(0, 25);
      if (!ids.length) throw new UpstreamError(`no popular series for survey ${code}`);
      const year = new Date().getUTCFullYear();
      const r = await bls({ seriesid: ids, startyear: String(year - 1), endyear: String(year), catalog: true });
      return {
        survey: code,
        series: (r.Results?.series ?? []).map((s: L) => ({ id: s.seriesID, title: s.catalog?.series_title ?? null, seasonality: s.catalog?.seasonality ?? null, latest: s.data?.[0] ? blsRow(s.data[0]) : null })),
      };
    },
  },

  // ---------------- EIA ----------------
  {
    slug: "eia.prices",
    name: "Energy prices (EIA)",
    kind: "data",
    category: "finance",
    summary: "Latest crude oil (WTI, Brent), natural gas (Henry Hub), heating oil, diesel, gasoline, jet fuel and propane spot prices, plus US retail gasoline and diesel.",
    description: `Daily spot and weekly retail prices from EIA. Series: ${Object.keys(EIA_PRICES).join(", ")}.`,
    upstream: EIA_UP,
    attribution: EIA_ATTR,
    requiresEnv: "EIA_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        series: { type: "array", description: `Any of ${Object.keys(EIA_PRICES).join(", ")}; default: wti, brent, henry_hub, gasoline_retail_us, diesel_retail_us` },
        points: { type: "integer", minimum: 1, maximum: 365, default: 5, description: "Most recent observations per series" },
      },
    },
    example: { points: 2 },
    cacheTtl: 3600,
    probe: { everyMinutes: 120, weight: 3 },
    limits: EIA_LIMITS,
    async run(i) {
      const keys = list(i.series).length ? list(i.series) : ["wti", "brent", "henry_hub", "gasoline_retail_us", "diesel_retail_us"];
      const bad = keys.filter((k) => !EIA_PRICES[k]);
      if (bad.length) throw new UpstreamError(`unknown series: ${bad.join(", ")}`);
      const pts = Number(i.points);
      const groups = new Map<string, string[]>();
      for (const k of keys) {
        const g = `${EIA_PRICES[k].route}|${EIA_PRICES[k].frequency}`;
        groups.set(g, [...(groups.get(g) ?? []), k]);
      }
      const results = await Promise.all(
        [...groups.entries()].map(async ([g, ks]) => {
          const [route, frequency] = g.split("|");
          const r = await eia<{ response: { data: L[] } }>(route, { frequency, facets: { series: ks.map((k) => EIA_PRICES[k].series) }, start: addDays(today(), -Math.max(pts * (frequency === "weekly" ? 8 : 2) + 14, 30)), length: 5000 });
          return ks.map((k) => {
            const rows = r.response.data.filter((d) => d.series === EIA_PRICES[k].series).slice(0, pts);
            return { key: k, label: EIA_PRICES[k].label, units: rows[0]?.units ?? null, frequency, latest: rows[0] ? { date: rows[0].period, value: num(rows[0].value) } : null, history: rows.map((d) => ({ date: d.period, value: num(d.value) })) };
          });
        }),
      );
      const flat = results.flat();
      return { prices: keys.map((k) => flat.find((x) => x.key === k)) };
    },
  },
  {
    slug: "eia.electricity_price",
    name: "Electricity retail prices by state (EIA)",
    kind: "data",
    category: "finance",
    summary: "Average retail electricity price (cents/kWh) for a US state or the US by sector (residential, commercial, industrial), monthly, with sales and revenue.",
    description: "EIA electricity retail-sales dataset, monthly, newest first.",
    upstream: EIA_UP,
    attribution: EIA_ATTR,
    requiresEnv: "EIA_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", default: "US", description: "2-letter state code or US" },
        sector: { type: "string", enum: ["residential", "commercial", "industrial", "transportation", "all"], default: "residential" },
        months: { type: "integer", minimum: 1, maximum: 120, default: 12 },
      },
    },
    example: { state: "TX", months: 3 },
    cacheTtl: 86400,
    probe: { everyMinutes: 720 },
    limits: EIA_LIMITS,
    async run(i) {
      const sector = { residential: "RES", commercial: "COM", industrial: "IND", transportation: "TRA", all: "ALL" }[String(i.sector)] as string;
      const st = String(i.state).toUpperCase();
      const r = await eia<{ response: { data: L[] } }>("electricity/retail-sales", { frequency: "monthly", data: ["price", "sales", "revenue", "customers"], facets: { stateid: [st], sectorid: [sector] }, length: Number(i.months) });
      if (!r.response.data.length) throw new UpstreamError(`no data for ${st}`);
      return {
        state: r.response.data[0].stateDescription,
        sector: i.sector,
        unit: "cents per kWh",
        months: r.response.data.map((d) => ({ month: d.period, price_cents_kwh: num(d.price), sales_million_kwh: num(d.sales), revenue_million_usd: num(d.revenue), customers: num(d.customers) })),
      };
    },
  },
  {
    slug: "eia.grid",
    name: "US power grid demand and fuel mix (EIA)",
    kind: "data",
    category: "finance",
    summary: "Hourly electricity demand, day-ahead forecast, generation and interchange for a US grid operator, or its generation mix by fuel (gas, coal, nuclear, wind, solar…).",
    description:
      "EIA hourly electric grid monitor (UTC hours). respondent: balancing authority or region code, e.g. US48, CISO (California), ERCO (Texas), PJM, MISO, NYIS, ISNE, SWPP, BPAT, FPL. view=demand: hourly series; view=fuel_mix: latest hour's generation by fuel and share.",
    upstream: EIA_UP,
    attribution: EIA_ATTR,
    requiresEnv: "EIA_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        respondent: { type: "string", default: "US48" },
        view: { type: "string", enum: ["demand", "fuel_mix"], default: "demand" },
        hours: { type: "integer", minimum: 1, maximum: 168, default: 24 },
      },
    },
    example: { respondent: "ERCO", view: "fuel_mix" },
    cacheTtl: 900,
    probe: { everyMinutes: 120 },
    limits: EIA_LIMITS,
    async run(i) {
      const resp = String(i.respondent).toUpperCase();
      const hours = Number(i.hours);
      if (i.view === "fuel_mix") {
        const r = await eia<{ response: { data: L[] } }>("electricity/rto/fuel-type-data", { frequency: "hourly", facets: { respondent: [resp] }, length: 15 * 6 });
        const rows = r.response.data;
        if (!rows.length) throw new UpstreamError(`no fuel-mix data for ${resp}`);
        const counts = new Map<string, number>();
        for (const d of rows) counts.set(d.period, (counts.get(d.period) ?? 0) + 1);
        const maxCount = Math.max(...counts.values());
        const latest = [...counts.entries()].filter(([, n]) => n >= maxCount - 1).map(([p]) => p).sort().pop() as string;
        const mix = rows.filter((d) => d.period === latest).map((d) => ({ fuel: d["type-name"], code: d.fueltype, mwh: num(d.value) }));
        const total = mix.reduce((n, m) => n + Math.max(0, m.mwh ?? 0), 0);
        return {
          respondent: resp,
          name: rows[0]["respondent-name"],
          hour_utc: eiaPeriod(latest),
          total_generation_mwh: total,
          mix: mix.sort((a, b) => (b.mwh ?? 0) - (a.mwh ?? 0)).map((m) => ({ ...m, share_pct: total && m.mwh !== null && m.mwh > 0 ? round((m.mwh / total) * 100, 1) : 0 })),
        };
      }
      const r = await eia<{ response: { data: L[] } }>("electricity/rto/region-data", { frequency: "hourly", facets: { respondent: [resp] }, length: hours * 4 + 8 });
      const rows = r.response.data;
      if (!rows.length) throw new UpstreamError(`no grid data for ${resp}`);
      const by = new Map<string, Record<string, number | null>>();
      const key: Record<string, string> = { D: "demand_mwh", DF: "forecast_mwh", NG: "net_generation_mwh", TI: "net_interchange_mwh" };
      for (const d of rows) {
        const o = by.get(d.period) ?? {};
        o[key[d.type] ?? d.type] = num(d.value);
        by.set(d.period, o);
      }
      return {
        respondent: resp,
        name: rows[0]["respondent-name"],
        hours: [...by.entries()]
          .sort((a, b) => b[0].localeCompare(a[0]))
          .slice(0, hours)
          .map(([p, v]) => ({ hour_utc: eiaPeriod(p), ...v })),
      };
    },
  },
  {
    slug: "eia.steo",
    name: "Short-Term Energy Outlook forecasts (EIA)",
    kind: "data",
    category: "finance",
    summary: "EIA's monthly 18-month forecasts: oil and gas prices, production, consumption, inventories, electricity and macro drivers (1,400+ series).",
    description: "Pass a STEO `series` id (e.g. BREPUUS Brent price, WTIPUUS WTI, NGHHUUS Henry Hub, COPRPUS US crude output, PATCPUSX world liquids consumption) or `query` to search series names. Months from the current one on are flagged as forecasts.",
    upstream: EIA_UP,
    attribution: EIA_ATTR,
    requiresEnv: "EIA_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        series: { type: "string", description: "STEO series id" },
        query: { type: "string", description: "Search series names, e.g. brent, gasoline price, henry hub" },
        months_back: { type: "integer", minimum: 0, maximum: 120, default: 6 },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 20, description: "Search results" },
      },
    },
    example: { series: "BREPUUS", months_back: 2 },
    cacheTtl: 86400,
    probe: { everyMinutes: 720 },
    limits: EIA_LIMITS,
    async run(i) {
      if (!i.series) {
        if (!i.query) throw new UpstreamError("give series or query");
        const r = await eia<{ response: { facets: { id: string; name: string }[] } }>("steo", null, "facet/seriesId/");
        const words = String(i.query).toLowerCase().split(/\s+/).filter(Boolean);
        return {
          matches: r.response.facets
            .filter((f) => words.every((w) => `${f.id} ${f.name}`.toLowerCase().includes(w)))
            .slice(0, Number(i.limit))
            .map((f) => ({ series: f.id, name: f.name })),
        };
      }
      const now = new Date();
      const cur = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
      const startD = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - Number(i.months_back), 1));
      const start = `${startD.getUTCFullYear()}-${String(startD.getUTCMonth() + 1).padStart(2, "0")}`;
      const r = await eia<{ response: { data: L[] } }>("steo", { frequency: "monthly", facets: { seriesId: [String(i.series).toUpperCase()] }, start, sortDesc: false, length: 200 });
      const rows = r.response.data;
      if (!rows.length) throw new UpstreamError(`no STEO data for ${String(i.series)} (use query to search ids)`);
      return {
        series: rows[0].seriesId,
        name: rows[0].seriesDescription,
        unit: rows[0].unit,
        months: rows.map((d) => ({ month: d.period, value: num(d.value), forecast: d.period >= cur })),
      };
    },
  },
  {
    slug: "eia.international",
    name: "World oil production and consumption (EIA)",
    kind: "data",
    category: "finance",
    summary: "Annual crude oil and liquids production or petroleum consumption for any country (thousand barrels/day), or a ranking of countries for one year.",
    description: `EIA international energy statistics. metric: ${Object.keys(EIA_INTL).join(", ")}. Give \`country\` (ISO3, e.g. SAU, NOR, BRA) for its history, or omit it for a ranking.`,
    upstream: EIA_UP,
    attribution: EIA_ATTR,
    requiresEnv: "EIA_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        metric: { type: "string", enum: Object.keys(EIA_INTL), default: "crude_oil_production" },
        country: { type: "string", description: "ISO3 country code; omit for a ranking" },
        year: { type: "integer", minimum: 1980, maximum: 2100, description: "Ranking year (default: latest complete)" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 15 },
      },
    },
    example: { metric: "crude_oil_production", limit: 5 },
    cacheTtl: 86400,
    probe: { everyMinutes: 720, weight: 2 },
    limits: EIA_LIMITS,
    async run(i) {
      const m = EIA_INTL[String(i.metric)];
      const facets = { productId: [m.product], activityId: [m.activity], unit: ["TBPD"] };
      if (i.country) {
        const iso = String(i.country).toUpperCase();
        const r = await eia<{ response: { data: L[] } }>("international", { frequency: "annual", facets: { ...facets, countryRegionId: [iso] }, length: Number(i.limit) });
        if (!r.response.data.length) throw new UpstreamError(`no data for ${iso}`);
        return { metric: m.label, unit: "thousand barrels per day", country: r.response.data[0].countryRegionName, years: r.response.data.map((d) => ({ year: Number(d.period), value: round(num(d.value), 1) })) };
      }
      const pick = async (year: number) =>
        (await eia<{ response: { data: L[] } }>("international", { frequency: "annual", facets: { ...facets, countryRegionTypeId: ["c"] }, start: String(year), end: String(year), length: 400 })).response.data.filter((d) => num(d.value) !== null);
      let year = Number(i.year ?? new Date().getUTCFullYear() - 1);
      let rows = await pick(year);
      if (!i.year && rows.length < 50) {
        year -= 1;
        rows = await pick(year);
      }
      if (!rows.length) throw new UpstreamError(`no data for ${year}`);
      const sorted = rows.sort((a, b) => (num(b.value) ?? 0) - (num(a.value) ?? 0));
      const world = sorted.reduce((n, d) => n + (num(d.value) ?? 0), 0);
      return {
        metric: m.label,
        unit: "thousand barrels per day",
        year,
        countries_reporting: sorted.length,
        ranking: sorted.slice(0, Number(i.limit)).map((d, k) => ({ rank: k + 1, country: d.countryRegionName, iso3: d.countryRegionId, value: round(num(d.value), 1), share_pct: world ? round(((num(d.value) ?? 0) / world) * 100, 2) : null })),
      };
    },
  },
  {
    slug: "eia.explore",
    name: "EIA dataset browser",
    kind: "data",
    category: "finance",
    summary: "Browse EIA's API tree (petroleum, natural gas, electricity, coal, nuclear, SEDS, STEO, international…): child routes, or a dataset's frequencies, facets and columns.",
    description: "Pass a `route` like petroleum/pri/spt (empty = top level). For a leaf dataset, add `facet` to list that facet's valid values. Feed what you learn to eia.data.",
    upstream: EIA_UP,
    attribution: EIA_ATTR,
    requiresEnv: "EIA_API_KEY",
    inputSchema: {
      type: "object",
      properties: { route: { type: "string", default: "", description: "e.g. electricity/retail-sales" }, facet: { type: "string", description: "Facet id to list values for" }, limit: { type: "integer", minimum: 1, maximum: 2000, default: 100 } },
    },
    example: { route: "natural-gas" },
    cacheTtl: 86400,
    probe: { everyMinutes: 1440 },
    limits: EIA_LIMITS,
    async run(i) {
      const route = String(i.route ?? "").replace(/^\/+|\/+$/g, "");
      if (i.facet) {
        const r = await eia<{ response: { totalFacets: number; facets: { id: string; name?: string; alias?: string }[] } }>(route, null, `facet/${q(String(i.facet))}/`);
        return { route, facet: i.facet, total: r.response.totalFacets, values: r.response.facets.slice(0, Number(i.limit)).map((f) => ({ id: f.id, name: f.name ?? f.alias ?? null })) };
      }
      const r = await eia<{ response: L }>(route, null, "");
      const x = r.response;
      if (x.routes) return { route: route || "(root)", name: x.name || null, description: clip(x.description, 300) || null, children: x.routes.map((c: L) => ({ route: route ? `${route}/${c.id}` : c.id, name: c.name, description: clip(c.description, 200) })) };
      return {
        route,
        name: x.name,
        description: clip(x.description, 400),
        frequencies: (x.frequency ?? []).map((f: L) => ({ id: f.id, format: f.format })),
        facets: (x.facets ?? []).map((f: L) => ({ id: f.id, description: f.description })),
        data_columns: Object.entries(x.data ?? {}).map(([k, v]) => ({ id: k, units: (v as L)?.units ?? null, alias: (v as L)?.alias ?? null })),
        start: x.startPeriod,
        end: x.endPeriod,
        default_frequency: x.defaultFrequency,
      };
    },
  },
  {
    slug: "eia.data",
    name: "EIA data query",
    kind: "data",
    category: "finance",
    summary: "Query any EIA v2 dataset with facets, frequency and date range: coal, nuclear outages, state energy (SEDS), crude imports, electricity generation and more.",
    description: 'Generic EIA v2 /data query. Example: route "electricity/electric-power-operational-data", frequency "monthly", data ["generation"], facets {"location":["CA"],"fueltypeid":["SUN"],"sectorid":["99"]}. Use eia.explore first to learn routes, facets and columns.',
    upstream: EIA_UP,
    attribution: EIA_ATTR,
    requiresEnv: "EIA_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        route: { type: "string" },
        frequency: { type: "string", description: "e.g. annual, monthly, weekly, daily, hourly, quarterly" },
        data: { type: "array", description: 'Columns, default ["value"]' },
        facets: { type: "object", description: 'Facet filters, e.g. {"stateid":["NY"]}' },
        start: { type: "string" },
        end: { type: "string" },
        order: { type: "string", enum: ["newest", "oldest"], default: "newest" },
        limit: { type: "integer", minimum: 1, maximum: 5000, default: 50 },
        offset: { type: "integer", minimum: 0, default: 0 },
      },
      required: ["route"],
    },
    example: { route: "petroleum/pri/spt", frequency: "weekly", facets: { series: ["RBRTE"] }, limit: 3 },
    cacheTtl: 3600,
    probe: { everyMinutes: 720 },
    limits: EIA_LIMITS,
    async run(i) {
      const facets: Record<string, string[]> = {};
      for (const [k, v] of Object.entries((i.facets ?? {}) as Record<string, unknown>)) facets[k] = list(v);
      const r = await eia<{ response: { total: string | number; frequency?: string; description?: string; data: L[] } }>(String(i.route), {
        frequency: i.frequency ? String(i.frequency) : undefined,
        data: list(i.data).length ? list(i.data) : ["value"],
        facets,
        start: i.start ? String(i.start) : undefined,
        end: i.end ? String(i.end) : undefined,
        sortDesc: i.order !== "oldest",
        length: Number(i.limit),
        offset: Number(i.offset),
      });
      const cols = list(i.data).length ? list(i.data) : ["value"];
      return {
        route: i.route,
        frequency: r.response.frequency ?? i.frequency ?? null,
        total: Number(r.response.total),
        rows: r.response.data.map((d) => {
          const o: L = { ...d, period: eiaPeriod(String(d.period)) };
          for (const c of cols) if (c in o) o[c] = num(o[c]);
          return o;
        }),
      };
    },
  },

  // ---------------- Census ----------------
  {
    slug: "census.profile",
    name: "US community economic profile (Census ACS)",
    kind: "data",
    category: "finance",
    summary: "Income, poverty, unemployment, home values, rent, education, insurance and population for the US, a state, county, city or ZIP code (ACS 5-year).",
    description: `American Community Survey ${ACS_YEAR} 5-year Data Profile. Give \`state\` alone, \`state\` + \`county\` or \`place\` (city/town name), or a \`zip\`; nothing = whole US. Add raw profile variable codes in \`variables\` (e.g. DP03_0119PE). Margins of error are not included.`,
    upstream: CENSUS_UP,
    attribution: CENSUS_ATTR,
    requiresEnv: "CENSUS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", description: "Name, 2-letter code or FIPS" },
        county: { type: "string", description: "County name, needs state" },
        place: { type: "string", description: "City/town name, needs state" },
        zip: { type: "string", description: "5-digit ZIP code (ZCTA)" },
        variables: { type: "array", description: "Extra ACS profile variable codes" },
      },
    },
    example: { state: "CA", county: "San Mateo" },
    cacheTtl: 604800,
    probe: { everyMinutes: 1440 },
    limits: CENSUS_LIMITS,
    async run(i) {
      const extra = list(i.variables).map((v) => v.toUpperCase()).slice(0, 20);
      const codes = [...Object.values(ACS_VARS).map((v) => v.code), ...extra];
      const get = ["NAME", ...codes].join(",");
      const path = `${ACS_YEAR}/acs/acs5/profile`;
      let row: Record<string, string> | undefined;
      if (i.zip) {
        row = censusRows(await census(path, { get, for: `zip code tabulation area:${String(i.zip).trim()}` }))[0];
      } else if (i.state) {
        const st = stateFips(i.state);
        const sub = i.county ? "county" : i.place ? "place" : "";
        if (sub) {
          const want = String(i.county ?? i.place).toLowerCase().replace(/\s+(county|parish|city|town|village|borough|cdp)$/i, "").trim();
          const rows = censusRows(await census(path, { get, for: `${sub}:*`, in: `state:${st}` }));
          const nm = (r: Record<string, string>) => r.NAME.split(",")[0].toLowerCase();
          row =
            rows.find((r) => nm(r).replace(/\s+(county|parish|city|town|village|borough|cdp|municipality)$/i, "") === want) ??
            rows.filter((r) => nm(r).startsWith(want)).sort((a, b) => (num(b.DP05_0001E) ?? 0) - (num(a.DP05_0001E) ?? 0))[0];
        } else row = censusRows(await census(path, { get, for: `state:${st}` }))[0];
      } else row = censusRows(await census(path, { get, for: "us:1" }))[0];
      if (!row) throw new UpstreamError("no matching geography found");
      return {
        name: row.NAME,
        survey: `ACS ${ACS_YEAR} 5-year (${ACS_YEAR - 4}-${ACS_YEAR})`,
        ...Object.fromEntries(Object.entries(ACS_VARS).map(([k, v]) => [k, num(row[v.code])])),
        ...(extra.length ? { extra: Object.fromEntries(extra.map((c) => [c, num(row[c])])) } : {}),
      };
    },
  },
  {
    slug: "census.rank",
    name: "Rank US states or counties (Census ACS)",
    kind: "data",
    category: "finance",
    summary: "Rank all US states, or all counties in a state, by income, poverty, unemployment, home value, rent, education or population.",
    description: `ACS ${ACS_YEAR} 5-year profile values for every state (or every county of one state), sorted. Metrics: ${Object.keys(ACS_VARS).join(", ")}.`,
    upstream: CENSUS_UP,
    attribution: CENSUS_ATTR,
    requiresEnv: "CENSUS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        metric: { type: "string", enum: Object.keys(ACS_VARS), default: "median_household_income" },
        level: { type: "string", enum: ["state", "county"], default: "state" },
        state: { type: "string", description: "Required for level=county" },
        order: { type: "string", enum: ["highest", "lowest"], default: "highest" },
        limit: { type: "integer", minimum: 1, maximum: 300, default: 10 },
      },
    },
    example: { metric: "median_home_value", limit: 5 },
    cacheTtl: 604800,
    probe: { everyMinutes: 1440 },
    limits: CENSUS_LIMITS,
    async run(i) {
      const v = ACS_VARS[String(i.metric)];
      const params: Params = { get: `NAME,${v.code}`, for: i.level === "county" ? "county:*" : "state:*" };
      if (i.level === "county") {
        if (!i.state) throw new UpstreamError("level=county needs state");
        params.in = `state:${stateFips(i.state)}`;
      }
      const rows = censusRows(await census(`${ACS_YEAR}/acs/acs5/profile`, params))
        .map((r) => ({ name: r.NAME, value: num(r[v.code]) }))
        .filter((r) => r.value !== null && (i.level === "county" || r.name !== "Puerto Rico"))
        .sort((a, b) => (i.order === "lowest" ? (a.value as number) - (b.value as number) : (b.value as number) - (a.value as number)));
      return { metric: v.label, survey: `ACS ${ACS_YEAR} 5-year`, level: i.level, count: rows.length, ranking: rows.slice(0, Number(i.limit)).map((r, k) => ({ rank: k + 1, ...r })) };
    },
  },
  {
    slug: "census.indicators",
    name: "US economic indicators (Census)",
    kind: "data",
    category: "finance",
    summary: "Monthly US retail sales, housing starts, building permits, new home sales and prices, construction spending, trade balance, durable goods orders, business applications.",
    description: `Census Economic Indicators time series. Indicators: ${Object.keys(EITS).join(", ")}. Returns the monthly series with month-over-month change.`,
    upstream: CENSUS_UP,
    attribution: CENSUS_ATTR,
    requiresEnv: "CENSUS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        indicator: { type: "string", enum: Object.keys(EITS), default: "retail_sales" },
        months: { type: "integer", minimum: 1, maximum: 120, default: 12 },
      },
    },
    example: { indicator: "housing_starts", months: 4 },
    cacheTtl: 21600,
    probe: { everyMinutes: 720 },
    limits: CENSUS_LIMITS,
    async run(i) {
      const e = EITS[String(i.indicator)];
      const now = new Date();
      const startD = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - Number(i.months) - 3, 1));
      const from = `${startD.getUTCFullYear()}-${String(startD.getUTCMonth() + 1).padStart(2, "0")}`;
      const rows = censusRows(
        await census(`timeseries/eits/${e.prog}`, {
          get: "cell_value,data_type_code,category_code,seasonally_adj,time_slot_id",
          time: `from ${from}`,
          category_code: e.cat,
          data_type_code: e.type,
          ...(e.geo ? { for: "us:*" } : {}),
        }),
      )
        .filter((r) => (!e.sa || r.seasonally_adj === e.sa) && (r.time_slot_id ?? "0") === "0")
        .map((r) => ({ month: r.time, value: num(r.cell_value) }))
        .sort((a, b) => a.month.localeCompare(b.month));
      const uniq = rows.filter((r, k) => k === 0 || r.month !== rows[k - 1].month).slice(-Number(i.months));
      if (!uniq.length) throw new UpstreamError("no data returned");
      return {
        indicator: i.indicator,
        label: e.label,
        unit: e.unit,
        latest: uniq[uniq.length - 1],
        series: uniq.map((r, k) => {
          const prev = uniq[k - 1]?.value ?? null;
          return { ...r, change_pct: prev && r.value !== null ? round(((r.value - prev) / Math.abs(prev)) * 100, 2) : null };
        }),
      };
    },
  },
  {
    slug: "census.trade",
    name: "US international trade by partner or product (Census)",
    kind: "data",
    category: "finance",
    summary: "US monthly exports or imports by trading partner country, or by HS-2 product chapter (overall or with one country), with year-to-date totals.",
    description:
      "Census international trade API (goods, USD). by=partners ranks countries; by=products ranks HS chapters, optionally for one `country` (name, e.g. Germany, Mexico, Japan). Month defaults to the latest published (about 2 months back).",
    upstream: CENSUS_UP,
    attribution: CENSUS_ATTR,
    requiresEnv: "CENSUS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        flow: { type: "string", enum: ["exports", "imports"], default: "exports" },
        by: { type: "string", enum: ["partners", "products"], default: "partners" },
        country: { type: "string", description: "Partner country name for by=products" },
        month: { type: "string", description: "YYYY-MM, default latest available" },
        limit: { type: "integer", minimum: 1, maximum: 250, default: 15 },
      },
    },
    example: { flow: "exports", by: "partners", limit: 5 },
    cacheTtl: 86400,
    probe: { everyMinutes: 1440, weight: 2 },
    limits: CENSUS_LIMITS,
    async run(i) {
      const exp = i.flow !== "imports";
      const path = `timeseries/intltrade/${exp ? "exports" : "imports"}/hs`;
      const val = exp ? "ALL_VAL_MO" : "GEN_VAL_MO";
      const ytd = exp ? "ALL_VAL_YR" : "GEN_VAL_YR";
      const comm = exp ? "E_COMMODITY" : "I_COMMODITY";
      const commDesc = exp ? "E_COMMODITY_SDESC" : "I_COMMODITY_SDESC";
      const candidates: string[] = [];
      if (i.month) candidates.push(String(i.month));
      else {
        const d = new Date();
        // Monthly trade data is published about five weeks after the month ends.
        for (let k = 2; k <= 4; k++) {
          const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - k, 1));
          candidates.push(`${m.getUTCFullYear()}-${String(m.getUTCMonth() + 1).padStart(2, "0")}`);
        }
      }
      let month = "";
      let partners: Record<string, string>[] = [];
      for (const m of candidates) {
        partners = censusRows(await census(path, { get: `CTY_CODE,CTY_NAME,${val},${ytd}`, time: m }));
        if (partners.length) {
          month = m;
          break;
        }
      }
      if (!month) throw new UpstreamError("no trade data for that month yet");
      const isCountry = (c: string) => /^[1-9]\d{3}$/.test(c);
      const total = partners.find((p) => p.CTY_CODE === "-");
      if (i.by === "partners") {
        const rows = partners.filter((p) => isCountry(p.CTY_CODE)).sort((a, b) => (num(b[val]) ?? 0) - (num(a[val]) ?? 0));
        const t = num(total?.[val]);
        return {
          flow: i.flow,
          month,
          unit: "USD",
          total_month: t,
          total_ytd: num(total?.[ytd]),
          partners: rows.slice(0, Number(i.limit)).map((p, k) => ({ rank: k + 1, country: p.CTY_NAME, code: p.CTY_CODE, value_month: num(p[val]), share_pct: t ? round(((num(p[val]) ?? 0) / t) * 100, 2) : null, value_ytd: num(p[ytd]) })),
        };
      }
      let cty = "-";
      let ctyName = "ALL COUNTRIES";
      if (i.country) {
        const want = String(i.country).toUpperCase().trim();
        const hit = partners.find((p) => isCountry(p.CTY_CODE) && p.CTY_NAME === want) ?? partners.find((p) => isCountry(p.CTY_CODE) && p.CTY_NAME.includes(want));
        if (!hit) throw new UpstreamError(`no trade partner matching "${i.country}"`);
        cty = hit.CTY_CODE;
        ctyName = hit.CTY_NAME;
      }
      const rows = censusRows(await census(path, { get: `${comm},${commDesc},${val},${ytd}`, time: month, COMM_LVL: "HS2", CTY_CODE: cty })).sort((a, b) => (num(b[val]) ?? 0) - (num(a[val]) ?? 0));
      const t = rows.reduce((n, r) => n + (num(r[val]) ?? 0), 0);
      return {
        flow: i.flow,
        month,
        country: ctyName,
        unit: "USD",
        total_month: t,
        products: rows.slice(0, Number(i.limit)).map((r, k) => ({ rank: k + 1, hs2: r[comm], product: r[commDesc], value_month: num(r[val]), share_pct: t ? round(((num(r[val]) ?? 0) / t) * 100, 2) : null, value_ytd: num(r[ytd]) })),
      };
    },
  },
  {
    slug: "census.business",
    name: "Business establishments and payroll by industry (Census CBP)",
    kind: "data",
    category: "finance",
    summary: "Number of business establishments, employees and annual payroll by industry sector for the US, a state or a county (County Business Patterns).",
    description: "Census County Business Patterns (latest: 2023). Without `naics`, returns every 2-digit NAICS sector ranked by employment; with `naics` (e.g. 72 accommodation & food, 5415 computer systems design), just that industry.",
    upstream: CENSUS_UP,
    attribution: CENSUS_ATTR,
    requiresEnv: "CENSUS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", description: "Omit for the whole US" },
        county: { type: "string", description: "County name, needs state" },
        naics: { type: "string", description: "NAICS 2017 code (2-6 digits)" },
        year: { type: "integer", minimum: 2017, maximum: 2030, default: 2023 },
      },
    },
    example: { state: "WA" },
    cacheTtl: 604800,
    probe: { everyMinutes: 1440 },
    limits: CENSUS_LIMITS,
    async run(i) {
      const path = `${Number(i.year)}/cbp`;
      const geo: Params = { for: "us:1" };
      if (i.state) {
        const st = stateFips(i.state);
        if (i.county) {
          const want = String(i.county).toLowerCase().replace(/\s+(county|parish|borough)$/, "").trim();
          const all = censusRows(await census(path, { get: "NAME", for: "county:*", in: `state:${st}`, NAICS2017: "00" }));
          const hit = all.find((r) => r.NAME.split(",")[0].toLowerCase().replace(/\s+(county|parish|borough)$/, "") === want) ?? all.find((r) => r.NAME.toLowerCase().startsWith(want));
          if (!hit) throw new UpstreamError(`no county "${i.county}" in that state`);
          Object.assign(geo, { for: `county:${hit.county}`, in: `state:${st}` });
        } else geo.for = `state:${st}`;
      }
      const get = "NAME,NAICS2017,NAICS2017_LABEL,ESTAB,EMP,PAYANN";
      const rows = censusRows(await census(path, { get, ...geo, ...(i.naics ? { NAICS2017: String(i.naics) } : { INDLEVEL: "2" }) }));
      if (!rows.length) throw new UpstreamError("no data for that geography/industry");
      const shaped = rows
        .map((r) => ({ naics: r.NAICS2017, industry: r.NAICS2017_LABEL, establishments: num(r.ESTAB), employees: num(r.EMP), annual_payroll_usd: num(r.PAYANN) !== null ? (num(r.PAYANN) as number) * 1000 : null }))
        .map((r) => ({ ...r, avg_annual_pay_usd: r.employees && r.annual_payroll_usd ? Math.round(r.annual_payroll_usd / r.employees) : null }))
        .sort((a, b) => (b.employees ?? 0) - (a.employees ?? 0));
      return { geography: rows[0].NAME, year: Number(i.year), industries: shaped };
    },
  },
];
