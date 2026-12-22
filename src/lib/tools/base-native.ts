import "server-only";
import { createPublicClient, fallback, http, isAddress, namehash, parseAbi, type Address } from "viem";
import { base } from "viem/chains";
import { normalize } from "viem/ens";
import { getJson, q, UpstreamError, type BuiltinTool } from "./shared";

/*
 * Keyless Base tools: Basenames (read on-chain from the Basenames registry), gas and the L1 data fee (from Base's
 * GasPriceOracle predeploy), DEX pairs (DexScreener), verified contracts (Sourcify) and swap quotes (KyberSwap, LI.FI as fallback).
 * Every request is pinned to Base (chain id 8453). Nothing here signs or sends a transaction.
 */

// Upstream JSON is loosely shaped and trimmed field by field below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type L = any;

const CHAIN = "Base";
const CHAIN_ID = 8453;
const EXPLORER = "https://basescan.org";
const ZERO = "0x0000000000000000000000000000000000000000";

const makeClient = (key?: string) =>
  createPublicClient({
    chain: base,
    transport: fallback([
      ...(key ? [http(`https://base-mainnet.g.alchemy.com/v2/${key}`, { timeout: 12_000 })] : []),
      http("https://base-rpc.publicnode.com", { timeout: 12_000 }),
      http("https://mainnet.base.org", { timeout: 12_000 }),
    ]),
  });
let cached: ReturnType<typeof makeClient> | null = null;
/** Alchemy first when its key is set (public Base RPCs rate-limit Cloudflare's shared addresses), then public RPCs. */
function rpc() {
  cached ??= makeClient(process.env.ALCHEMY_API_KEY);
  return cached;
}

const scrubKey = (m: string) => {
  const key = process.env.ALCHEMY_API_KEY;
  return key ? m.split(key).join("***") : m;
};
const rpcError = (e: unknown) => new UpstreamError(`Base RPC: ${scrubKey(String(e instanceof Error ? e.message : e).split("\n")[0]).slice(0, 200)}`);

function addr(v: unknown, field = "address"): Address {
  const s = String(v ?? "").trim();
  if (!isAddress(s, { strict: false })) throw new UpstreamError(`${field} must be a 0x-prefixed 40-hex-character Base address`);
  return s.toLowerCase() as Address;
}
const num = (v: unknown) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
/** Integer base units -> decimal string, trailing zeros trimmed. */
function units(raw: bigint | string, decimals: number): string {
  let b = BigInt(raw);
  const neg = b < BigInt(0);
  if (neg) b = -b;
  const scale = BigInt(10) ** BigInt(decimals);
  const frac = decimals ? (b % scale).toString().padStart(decimals, "0").replace(/0+$/, "") : "";
  return `${neg ? "-" : ""}${(b / scale).toString()}${frac ? `.${frac}` : ""}`;
}
const gwei = (v: bigint | string) => Number(units(v, 9));

// ---------------- Basenames ----------------

const BN_REGISTRY: Address = "0xb94704422c2a1e396835a571837aa5ae53285a95";
const REGISTRY_ABI = parseAbi(["function resolver(bytes32 node) view returns (address)"]);
const RESOLVER_ABI = parseAbi([
  "function addr(bytes32 node) view returns (address)",
  "function name(bytes32 node) view returns (string)",
  "function text(bytes32 node, string key) view returns (string)",
]);
const BN_TEXT = ["avatar", "description", "url", "com.twitter", "com.github", "xyz.farcaster", "com.discord"] as const;
/** ENSIP-19 reverse namespace for Base: coin type 0x80000000 | 8453. */
const BASE_REVERSE = "80002105.reverse";

async function bnResolver(node: `0x${string}`): Promise<Address | null> {
  const r = await rpc().readContract({ address: BN_REGISTRY, abi: REGISTRY_ABI, functionName: "resolver", args: [node] });
  return r && r.toLowerCase() !== ZERO ? r : null;
}
async function bnProfile(name: string) {
  const node = namehash(name);
  const resolver = await bnResolver(node);
  if (!resolver) return null;
  const [address, ...texts] = await Promise.all([
    rpc().readContract({ address: resolver, abi: RESOLVER_ABI, functionName: "addr", args: [node] }).catch(() => null),
    ...BN_TEXT.map((k) => rpc().readContract({ address: resolver, abi: RESOLVER_ABI, functionName: "text", args: [node, k] }).catch(() => "")),
  ]);
  const records = Object.fromEntries(BN_TEXT.map((k, i) => [k, texts[i] || null]).filter(([, v]) => v));
  return { name, address: address && address.toLowerCase() !== ZERO ? address : null, records };
}

// ---------------- DexScreener ----------------

const DS_ATTR = "Data: DEX Screener (dexscreener.com).";
function dsPair(p: L) {
  return {
    dex: p.dexId ?? null,
    pair: p.pairAddress ?? null,
    labels: p.labels ?? [],
    base: { address: p.baseToken?.address ?? null, symbol: p.baseToken?.symbol ?? null, name: p.baseToken?.name ?? null },
    quote: { address: p.quoteToken?.address ?? null, symbol: p.quoteToken?.symbol ?? null },
    price_usd: num(p.priceUsd),
    price_native: num(p.priceNative),
    change_pct: { m5: num(p.priceChange?.m5), h1: num(p.priceChange?.h1), h6: num(p.priceChange?.h6), h24: num(p.priceChange?.h24) },
    volume_usd: { h1: num(p.volume?.h1), h24: num(p.volume?.h24) },
    txns_24h: { buys: p.txns?.h24?.buys ?? null, sells: p.txns?.h24?.sells ?? null },
    liquidity_usd: num(p.liquidity?.usd),
    fdv_usd: num(p.fdv),
    market_cap_usd: num(p.marketCap),
    created_at: p.pairCreatedAt ? new Date(p.pairCreatedAt).toISOString() : null,
    url: p.url ?? null,
  };
}

// ---------------- Swap quotes (KyberSwap, LI.FI) ----------------

const NATIVE_EEE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
/** Common Base tokens by symbol, so agents can say USDC instead of an address. */
const KNOWN: Record<string, { address: string; decimals: number }> = {
  ETH: { address: NATIVE_EEE, decimals: 18 },
  WETH: { address: "0x4200000000000000000000000000000000000006", decimals: 18 },
  USDC: { address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 },
  USDBC: { address: "0xd9aaec86b65d86f6a7b5b1b0c42ffa531710b6ca", decimals: 6 },
  EURC: { address: "0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42", decimals: 6 },
  DAI: { address: "0x50c5725949a6f0c72e6c4a641f24049a917db0cb", decimals: 18 },
  CBBTC: { address: "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf", decimals: 8 },
  CBETH: { address: "0x2ae3f1ec7f1f5012cfeab0185bfc7aa3cf0dec22", decimals: 18 },
  WSTETH: { address: "0xc1cba3fcea344f92d9239c08c0568f6f2f0ee452", decimals: 18 },
  AERO: { address: "0x940181a94a35a4569e4529a3cdfb74e38fd98631", decimals: 18 },
};
const ERC20_META = parseAbi(["function decimals() view returns (uint8)", "function symbol() view returns (string)"]);

async function swapToken(v: unknown, field: string): Promise<{ address: string; decimals: number; symbol: string }> {
  const s = String(v ?? "").trim();
  const known = KNOWN[s.toUpperCase()];
  if (known) return { ...known, symbol: s.toUpperCase() === "USDBC" ? "USDbC" : s.toUpperCase() };
  if (!isAddress(s, { strict: false })) throw new UpstreamError(`${field} must be a Base token address or one of ${Object.keys(KNOWN).join(", ")}`);
  const a = s.toLowerCase();
  if (a === NATIVE_EEE || a === ZERO) return { address: NATIVE_EEE, decimals: 18, symbol: "ETH" };
  const hit = Object.entries(KNOWN).find(([, k]) => k.address === a);
  if (hit) return { ...hit[1], symbol: hit[0] };
  try {
    const [decimals, symbol] = await Promise.all([
      rpc().readContract({ address: a as Address, abi: ERC20_META, functionName: "decimals" }),
      rpc().readContract({ address: a as Address, abi: ERC20_META, functionName: "symbol" }).catch(() => "?"),
    ]);
    return { address: a, decimals: Number(decimals), symbol };
  } catch {
    throw new UpstreamError(`${field} is not an ERC-20 token on Base`);
  }
}
const toRaw = (amt: number, dec: number) => {
  const [w, f = ""] = amt.toFixed(Math.min(dec, 18)).split(".");
  return BigInt(w + f.padEnd(dec, "0").slice(0, dec)).toString();
};

export const BASE_NATIVE_TOOLS: BuiltinTool[] = [
  {
    slug: "basename.resolve",
    name: "Basenames lookup",
    kind: "data",
    category: "base",
    summary: "Resolve a Basename (jesse.base.eth) to its address and profile records, or an address to its primary Basename.",
    description:
      "Reads the Basenames registry and resolver on Base directly (no indexer). Pass `name` (a .base.eth name; a bare label like jesse gets .base.eth added) for its address and text records (avatar, description, url, X, GitHub, Farcaster, Discord), or `address` for its primary name, which is only returned when that name resolves back to the same address.",
    upstream: "Base RPC (publicnode, mainnet.base.org)",
    attribution: "On-chain data read from the Basenames contracts on Base.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "A Basename such as jesse.base.eth" },
        address: { type: "string", description: "A Base address, for its primary Basename" },
      },
    },
    example: { name: "jesse.base.eth" },
    cacheTtl: 600,
    probe: { everyMinutes: 360, weight: 9 },
    limits: "Public Base RPCs, rate-limited on shared addresses. Only .base.eth names; ENS names on Ethereum mainnet are not covered.",
    async run(i) {
      if (!i.name && !i.address) throw new UpstreamError("give name or address");
      try {
        if (i.name) {
          let raw = String(i.name).trim().toLowerCase();
          if (!raw.includes(".")) raw = `${raw}.base.eth`;
          if (!raw.endsWith(".base.eth")) throw new UpstreamError("only .base.eth names are covered");
          let name: string;
          try {
            name = normalize(raw);
          } catch {
            throw new UpstreamError("that is not a valid name");
          }
          const p = await bnProfile(name);
          if (!p || !p.address) return { chain: CHAIN, name, registered: !!p, address: null, records: p?.records ?? {} };
          return { chain: CHAIN, ...p, registered: true, explorer: `${EXPLORER}/address/${p.address}`, profile: `https://www.base.org/name/${name.replace(/\.base\.eth$/, "")}` };
        }
        const a = addr(i.address);
        const rnode = namehash(`${a.slice(2)}.${BASE_REVERSE}`);
        const resolver = await bnResolver(rnode);
        const name = resolver ? await rpc().readContract({ address: resolver, abi: RESOLVER_ABI, functionName: "name", args: [rnode] }).catch(() => "") : "";
        if (!name) return { chain: CHAIN, address: a, primary_name: null };
        const p = await bnProfile(name);
        const verified = !!p?.address && p.address.toLowerCase() === a;
        return { chain: CHAIN, address: a, primary_name: verified ? name : null, ...(verified ? { records: p.records } : { note: `reverse record says ${name}, but that name does not resolve back to this address` }) };
      } catch (e) {
        throw e instanceof UpstreamError ? e : rpcError(e);
      }
    },
  },
  {
    slug: "base.gas",
    name: "Base gas and fees",
    kind: "data",
    category: "base",
    summary: "Base gas right now: base fee, priority-fee percentiles, recent trend, the L1 data fee and the cost in ETH and USD of a transfer or swap.",
    description:
      "eth_feeHistory over the last `blocks` blocks (base fee trend, 10th/50th/90th percentile priority fees) plus Base's GasPriceOracle predeploy for the L1 data fee, which on an OP Stack chain is often most of a transaction's cost. Estimates cover an ETH transfer (21k gas), an ERC-20 transfer (65k) and a DEX swap (180k), priced with Coinbase's ETH-USD spot.",
    upstream: "Base RPC (publicnode, mainnet.base.org), Coinbase",
    attribution: "On-chain data read from Base over JSON-RPC. ETH price: Coinbase.",
    inputSchema: { type: "object", properties: { blocks: { type: "integer", minimum: 5, maximum: 300, default: 50, description: "Blocks of fee history (200 ms each; 50 is 10 seconds)" } } },
    example: { blocks: 50 },
    cacheTtl: 10,
    probe: { everyMinutes: 60, weight: 5 },
    limits: "Public Base RPCs, rate-limited on shared addresses. Cost estimates use typical gas amounts, not a simulation of your transaction.",
    async run(i) {
      const ORACLE: Address = "0x420000000000000000000000000000000000000F";
      const oracleAbi = parseAbi(["function l1BaseFee() view returns (uint256)", "function blobBaseFee() view returns (uint256)", "function getL1FeeUpperBound(uint256) view returns (uint256)"]);
      let fh: L, l1Base: bigint, blob: bigint, l1Transfer: bigint, l1Swap: bigint;
      try {
        [fh, l1Base, blob, l1Transfer, l1Swap] = await Promise.all([
          rpc().request({ method: "eth_feeHistory", params: [`0x${Number(i.blocks).toString(16)}`, "latest", [10, 50, 90]] }),
          rpc().readContract({ address: ORACLE, abi: oracleAbi, functionName: "l1BaseFee" }),
          rpc().readContract({ address: ORACLE, abi: oracleAbi, functionName: "blobBaseFee" }),
          rpc().readContract({ address: ORACLE, abi: oracleAbi, functionName: "getL1FeeUpperBound", args: [BigInt(120)] }),
          rpc().readContract({ address: ORACLE, abi: oracleAbi, functionName: "getL1FeeUpperBound", args: [BigInt(400)] }),
        ]);
      } catch (e) {
        throw rpcError(e);
      }
      const eth = await getJson<{ data?: { amount?: string } }>("https://api.coinbase.com/v2/prices/ETH-USD/spot")
        .then((r) => num(r.data?.amount))
        .catch(() => null);
      const baseFees: bigint[] = (fh.baseFeePerGas as string[]).map((x) => BigInt(x));
      const next = baseFees[baseFees.length - 1];
      const rewards: bigint[][] = (fh.reward as string[][]).map((r) => r.map((x) => BigInt(x)));
      const median = (xs: bigint[]) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[Math.floor(xs.length / 2)] ?? BigInt(0);
      const tip = [0, 1, 2].map((k) => median(rewards.map((r) => r[k] ?? BigInt(0))));
      const cost = (gas: number, l1: bigint) => {
        const wei = BigInt(gas) * (next + tip[1]) + l1;
        const ethAmt = Number(units(wei, 18));
        return { gas, l2_fee_eth: Number(units(BigInt(gas) * (next + tip[1]), 18)), l1_data_fee_eth: Number(units(l1, 18)), total_eth: ethAmt, total_usd: eth === null ? null : Number((ethAmt * eth).toFixed(4)) };
      };
      const first = baseFees[0];
      return {
        chain: CHAIN,
        oldest_block: Number(BigInt(fh.oldestBlock)),
        blocks: baseFees.length - 1,
        base_fee_gwei: { next_block: gwei(next), oldest_in_window: gwei(first), change_pct: first ? Number(((Number(next - first) / Number(first)) * 100).toFixed(1)) : null },
        priority_fee_gwei: { p10: gwei(tip[0]), p50: gwei(tip[1]), p90: gwei(tip[2]) },
        gas_used_ratio_avg: Number(((fh.gasUsedRatio as number[]).reduce((s, x) => s + x, 0) / Math.max(1, fh.gasUsedRatio.length)).toFixed(3)),
        l1: { base_fee_gwei: gwei(l1Base), blob_base_fee_gwei: gwei(blob) },
        eth_usd: eth,
        estimates: { eth_transfer: cost(21_000, l1Transfer), erc20_transfer: cost(65_000, l1Transfer), dex_swap: cost(180_000, l1Swap) },
        note: "l1_data_fee uses the oracle's upper bound for a typical transaction size, so real costs are usually a little lower.",
      };
    },
  },
  {
    slug: "dexscreener.base",
    name: "Base DEX pairs (DEX Screener)",
    kind: "data",
    category: "base",
    summary: "Live Base DEX pairs from DEX Screener: every pool for a token, one pair, or a search, with price, liquidity, volume, buys/sells and FDV.",
    description:
      "mode=token: pools trading `address` on Base, deepest liquidity first. mode=pair: one pair by `address`. mode=search: pairs matching `query` (symbol, name or address), Base only. Pairs under min_liquidity_usd are dropped (default 10,000; 0 keeps all).",
    upstream: "DEX Screener API",
    attribution: DS_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["token", "pair", "search"], default: "token" },
        address: { type: "string", description: "Token address (mode=token) or pair address (mode=pair)" },
        query: { type: "string", description: "mode=search: symbol, name or address" },
        min_liquidity_usd: { type: "number", minimum: 0, default: 10000 },
        limit: { type: "integer", minimum: 1, maximum: 30, default: 10 },
      },
    },
    example: { mode: "token", address: "0x940181a94a35a4569e4529a3cdfb74e38fd98631", limit: 3 },
    cacheTtl: 30,
    probe: { everyMinutes: 120 },
    limits: "DEX Screener free API: 300 requests a minute for pair endpoints. Prices are indexed DEX data, not an exchange quote.",
    async run(i) {
      const minLiq = Number(i.min_liquidity_usd);
      let pairs: L[];
      if (i.mode === "search") {
        if (!i.query) throw new UpstreamError("mode=search needs query");
        pairs = (await getJson<{ pairs?: L[] }>(`https://api.dexscreener.com/latest/dex/search?q=${q(String(i.query))}`)).pairs ?? [];
      } else {
        const a = addr(i.address);
        pairs =
          i.mode === "pair"
            ? ((await getJson<{ pairs?: L[] }>(`https://api.dexscreener.com/latest/dex/pairs/base/${a}`)).pairs ?? [])
            : await getJson<L[]>(`https://api.dexscreener.com/token-pairs/v1/base/${a}`);
      }
      const rows = (Array.isArray(pairs) ? pairs : [])
        .filter((p) => p.chainId === "base" && (i.mode === "pair" || (num(p.liquidity?.usd) ?? 0) >= minLiq))
        .sort((x, y) => (num(y.liquidity?.usd) ?? 0) - (num(x.liquidity?.usd) ?? 0))
        .slice(0, Number(i.limit))
        .map(dsPair);
      if (!rows.length) throw new UpstreamError(i.mode === "pair" ? "no Base pair at that address" : `no Base pairs found${minLiq ? ` with at least $${minLiq} liquidity (lower min_liquidity_usd to see more)` : ""}`);
      return { chain: CHAIN, mode: i.mode, pairs: rows };
    },
  },
  {
    slug: "sourcify.contract",
    name: "Base verified contract (Sourcify)",
    kind: "data",
    category: "base",
    summary: "Is a Base contract verified? Its name, compiler, match level, deployer, proxy implementation and every function and event in its ABI.",
    description:
      "Sourcify's verified-contract repository for Base (chain 8453). Returns the contract name, compiler and settings, exact or partial match, deployment transaction and deployer, proxy resolution (with implementation addresses) and the ABI as readable signatures. include_abi=true adds the raw ABI JSON. Unverified contracts return verified=false.",
    upstream: "Sourcify",
    attribution: "Data: Sourcify (sourcify.dev), verified sources under their own licenses.",
    inputSchema: {
      type: "object",
      properties: {
        address: { type: "string", description: "Contract address on Base" },
        include_abi: { type: "boolean", default: false },
      },
      required: ["address"],
    },
    example: { address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913" },
    cacheTtl: 3600,
    probe: { everyMinutes: 720 },
    limits: "Only contracts verified on Sourcify; some contracts are verified only on Basescan, which needs a paid key for Base.",
    async run(i) {
      const a = addr(i.address);
      let c: L;
      try {
        c = await getJson<L>(`https://sourcify.dev/server/v2/contract/${CHAIN_ID}/${a}?fields=abi,compilation,proxyResolution,deployment`);
      } catch (e) {
        if (e instanceof UpstreamError && e.message === "not found") return { chain: CHAIN, address: a, verified: false, explorer: `${EXPLORER}/address/${a}` };
        throw e;
      }
      const abi: L[] = Array.isArray(c.abi) ? c.abi : [];
      const sig = (x: L) => `${x.name}(${(x.inputs ?? []).map((p: L) => `${p.type}${p.name ? ` ${p.name}` : ""}`).join(", ")})`;
      const fns = abi.filter((x) => x.type === "function");
      return {
        chain: CHAIN,
        address: a,
        verified: true,
        match: c.match ?? null,
        name: c.compilation?.name ?? null,
        compiler: c.compilation?.compilerVersion ?? null,
        language: c.compilation?.language ?? null,
        optimizer: c.compilation?.compilerSettings?.optimizer ?? null,
        verified_at: c.verifiedAt ?? null,
        deployment: c.deployment ? { tx: c.deployment.transactionHash ?? null, block: num(c.deployment.blockNumber), deployer: c.deployment.deployer ?? null } : null,
        proxy: c.proxyResolution?.isProxy ? { type: c.proxyResolution.proxyType ?? null, implementations: (c.proxyResolution.implementations ?? []).map((m: L) => ({ address: m.address, name: m.name ?? null })) } : null,
        read_functions: fns.filter((x) => x.stateMutability === "view" || x.stateMutability === "pure").map(sig),
        write_functions: fns.filter((x) => x.stateMutability !== "view" && x.stateMutability !== "pure").map(sig),
        events: abi.filter((x) => x.type === "event").map(sig),
        ...(i.include_abi ? { abi } : {}),
        source: `https://repo.sourcify.dev/${CHAIN_ID}/${a}`,
        explorer: `${EXPLORER}/address/${a}`,
      };
    },
  },
  {
    slug: "base.swap_quote",
    name: "Base swap quote",
    kind: "data",
    category: "base",
    summary: "Best swap route between two Base tokens right now: output amount, minimum after slippage, price impact, gas in USD and the DEXs used.",
    description:
      "Aggregator quote for a swap on Base from KyberSwap, with LI.FI as a fallback. Give tokens as addresses or symbols (ETH, WETH, USDC, USDbC, EURC, DAI, cbBTC, cbETH, wstETH, AERO) and `amount` in whole tokens (100 means 100 USDC). Quote only: Tollvex never signs or sends anything, and the route is not reserved.",
    upstream: "KyberSwap Aggregator API, LI.FI API",
    attribution: "Quotes: KyberSwap (kyberswap.com) or LI.FI (li.fi), named in each result.",
    inputSchema: {
      type: "object",
      properties: {
        from_token: { type: "string", description: "Token to sell: Base address or symbol" },
        to_token: { type: "string", description: "Token to buy: Base address or symbol" },
        amount: { type: "number", minimum: 0, description: "Amount of from_token to sell, in whole tokens" },
        slippage_pct: { type: "number", minimum: 0.05, maximum: 5, default: 0.5 },
      },
      required: ["from_token", "to_token", "amount"],
    },
    example: { from_token: "USDC", to_token: "ETH", amount: 100 },
    cacheTtl: 15,
    probe: { everyMinutes: 240 },
    globalDailyLimit: 2000,
    limits: "Free public aggregator APIs without keys; busy periods may fail. Quotes expire within a minute.",
    async run(i) {
      const amt = Number(i.amount);
      if (!(amt > 0)) throw new UpstreamError("amount must be more than 0");
      const [from, to] = await Promise.all([swapToken(i.from_token, "from_token"), swapToken(i.to_token, "to_token")]);
      if (from.address === to.address) throw new UpstreamError("from_token and to_token are the same");
      const raw = toRaw(amt, from.decimals);
      if (raw === "0") throw new UpstreamError("amount is too small");
      const slip = Number(i.slippage_pct);
      const minOut = (out: string) => (BigInt(out) * BigInt(Math.round((100 - slip) * 100))) / BigInt(10_000);
      const sell = { symbol: from.symbol, address: from.address, amount: units(raw, from.decimals) };
      const errors: string[] = [];

      try {
        const r = await getJson<L>(
          `https://aggregator-api.kyberswap.com/base/api/v1/routes?tokenIn=${from.address}&tokenOut=${to.address}&amountIn=${raw}`,
          { headers: { "x-client-id": "tollvex" }, timeoutMs: 12_000 },
        );
        const rs = r?.data?.routeSummary;
        if (!rs?.amountOut || rs.amountOut === "0") throw new UpstreamError(r?.message ?? "no route");
        const inUsd = num(rs.amountInUsd);
        const outUsd = num(rs.amountOutUsd);
        const dexes = [...new Set((rs.route ?? []).flat().map((h: L) => h.exchange).filter(Boolean))];
        return {
          chain: CHAIN,
          source: "KyberSwap",
          sell: { ...sell, usd: inUsd },
          buy: { symbol: to.symbol, address: to.address, amount: units(rs.amountOut, to.decimals), minimum_after_slippage: units(minOut(rs.amountOut), to.decimals), usd: outUsd },
          rate: Number(units(rs.amountOut, to.decimals)) / amt,
          value_lost_pct: inUsd && outUsd ? Number((((inUsd - outUsd) / inUsd) * 100).toFixed(3)) : null,
          dexes,
          gas_usd: num(rs.gasUsd),
          approval_needed_for: from.address === NATIVE_EEE ? null : (r.data.routerAddress ?? null),
          quoted_at: new Date().toISOString(),
        };
      } catch (e) {
        errors.push(`KyberSwap: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`);
      }

      try {
        const params = new URLSearchParams({
          fromChain: String(CHAIN_ID),
          toChain: String(CHAIN_ID),
          fromToken: from.address === NATIVE_EEE ? ZERO : from.address,
          toToken: to.address === NATIVE_EEE ? ZERO : to.address,
          fromAmount: raw,
          // A quote needs a sender; this placeholder never signs anything.
          fromAddress: "0x000000000000000000000000000000000000dEaD",
          slippage: String(slip / 100),
        });
        const r = await getJson<L>(`https://li.quest/v1/quote?${params}`, { timeoutMs: 20_000 });
        const est = r.estimate ?? {};
        const inUsd = num(est.fromAmountUSD);
        const outUsd = num(est.toAmountUSD);
        return {
          chain: CHAIN,
          source: "LI.FI",
          sell: { ...sell, usd: inUsd },
          buy: {
            symbol: to.symbol,
            address: to.address,
            amount: est.toAmount ? units(est.toAmount, to.decimals) : null,
            minimum_after_slippage: est.toAmountMin ? units(est.toAmountMin, to.decimals) : null,
            usd: outUsd,
          },
          rate: est.toAmount ? Number(units(est.toAmount, to.decimals)) / amt : null,
          value_lost_pct: inUsd && outUsd ? Number((((inUsd - outUsd) / inUsd) * 100).toFixed(3)) : null,
          dexes: (r.includedSteps ?? []).map((x: L) => x.toolDetails?.name ?? x.tool).filter(Boolean),
          fees: (est.feeCosts ?? []).map((x: L) => ({ name: x.name, usd: num(x.amountUSD), included: !!x.included })),
          gas_usd: (est.gasCosts ?? []).reduce((t: number, g: L) => t + (num(g.amountUSD) ?? 0), 0) || null,
          approval_needed_for: from.address === NATIVE_EEE ? null : (est.approvalAddress ?? null),
          quoted_at: new Date().toISOString(),
        };
      } catch (e) {
        errors.push(`LI.FI: ${(e instanceof Error ? e.message : String(e)).slice(0, 120)}`);
      }
      throw new UpstreamError(`no swap quote right now (${errors.join("; ")})`);
    },
  },
];
