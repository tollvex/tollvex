import "server-only";
import { createPublicClient, fallback, http, isAddress, namehash, parseAbi, type Address } from "viem";
import { base } from "viem/chains";
import { normalize } from "viem/ens";
import { getJson, q, UpstreamError, type BuiltinTool } from "./shared";

/*
 * Keyless Base tools: Basenames (read on-chain from the Basenames registry), gas and the L1 data fee (from Base's
 * GasPriceOracle predeploy), DEX pairs (DexScreener), verified contracts (Sourcify) and swap quotes (LI.FI).
 * Every request is pinned to Base (chain id 8453). Nothing here signs or sends a transaction.
 */

// Upstream JSON is loosely shaped and trimmed field by field below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type L = any;

const CHAIN = "Base";
const CHAIN_ID = 8453;
const EXPLORER = "https://basescan.org";
const ZERO = "0x0000000000000000000000000000000000000000";

const client = createPublicClient({
  chain: base,
  transport: fallback([http("https://base-rpc.publicnode.com", { timeout: 12_000 }), http("https://mainnet.base.org", { timeout: 12_000 })]),
});

const rpcError = (e: unknown) => new UpstreamError(`Base RPC: ${String(e instanceof Error ? e.message : e).split("\n")[0].slice(0, 200)}`);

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
  const r = await client.readContract({ address: BN_REGISTRY, abi: REGISTRY_ABI, functionName: "resolver", args: [node] });
  return r && r.toLowerCase() !== ZERO ? r : null;
}
async function bnProfile(name: string) {
  const node = namehash(name);
  const resolver = await bnResolver(node);
  if (!resolver) return null;
  const [address, ...texts] = await Promise.all([
    client.readContract({ address: resolver, abi: RESOLVER_ABI, functionName: "addr", args: [node] }).catch(() => null),
    ...BN_TEXT.map((k) => client.readContract({ address: resolver, abi: RESOLVER_ABI, functionName: "text", args: [node, k] }).catch(() => "")),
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

// ---------------- LI.FI ----------------

const NATIVE: Record<string, Address> = { ETH: ZERO };
function tokenArg(v: unknown, field: string): string {
  const s = String(v ?? "").trim();
  if (NATIVE[s.toUpperCase()]) return NATIVE[s.toUpperCase()];
  if (isAddress(s, { strict: false })) return s.toLowerCase();
  if (/^[A-Za-z0-9.+-]{2,12}$/.test(s)) return s.toUpperCase();
  throw new UpstreamError(`${field} must be a Base token address or a symbol such as ETH, USDC or WETH`);
}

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
        const name = resolver ? await client.readContract({ address: resolver, abi: RESOLVER_ABI, functionName: "name", args: [rnode] }).catch(() => "") : "";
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
    inputSchema: { type: "object", properties: { blocks: { type: "integer", minimum: 5, maximum: 100, default: 20, description: "Blocks of fee history (2 seconds each)" } } },
    example: { blocks: 20 },
    cacheTtl: 10,
    probe: { everyMinutes: 60, weight: 5 },
    limits: "Public Base RPCs, rate-limited on shared addresses. Cost estimates use typical gas amounts, not a simulation of your transaction.",
    async run(i) {
      const ORACLE: Address = "0x420000000000000000000000000000000000000F";
      const oracleAbi = parseAbi(["function l1BaseFee() view returns (uint256)", "function blobBaseFee() view returns (uint256)", "function getL1FeeUpperBound(uint256) view returns (uint256)"]);
      let fh: L, l1Base: bigint, blob: bigint, l1Transfer: bigint, l1Swap: bigint;
      try {
        [fh, l1Base, blob, l1Transfer, l1Swap] = await Promise.all([
          client.request({ method: "eth_feeHistory", params: [`0x${Number(i.blocks).toString(16)}`, "latest", [10, 50, 90]] }),
          client.readContract({ address: ORACLE, abi: oracleAbi, functionName: "l1BaseFee" }),
          client.readContract({ address: ORACLE, abi: oracleAbi, functionName: "blobBaseFee" }),
          client.readContract({ address: ORACLE, abi: oracleAbi, functionName: "getL1FeeUpperBound", args: [BigInt(120)] }),
          client.readContract({ address: ORACLE, abi: oracleAbi, functionName: "getL1FeeUpperBound", args: [BigInt(400)] }),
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
    name: "Base swap quote (LI.FI)",
    kind: "data",
    category: "base",
    summary: "Best swap route between two Base tokens right now: output amount, minimum after slippage, price impact, fees and gas, across Base DEXs.",
    description:
      "LI.FI's aggregator quote for a same-chain swap on Base. Give tokens as addresses or symbols (ETH, USDC, WETH, cbBTC...) and `amount` in whole tokens (for example 100 for 100 USDC). Quote only: Tollvex never signs or sends anything, and the route is not reserved. LI.FI's own fee is listed under fees.",
    upstream: "LI.FI API",
    attribution: "Quotes: LI.FI (li.fi).",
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
    limits: "LI.FI public API without a key: about 200 requests per 2 hours per address, so busy periods may fail. Quotes expire within a minute.",
    async run(i) {
      const from = tokenArg(i.from_token, "from_token");
      const to = tokenArg(i.to_token, "to_token");
      const tok = await getJson<L>(`https://li.quest/v1/token?chain=${CHAIN_ID}&token=${q(from)}`).catch(() => {
        throw new UpstreamError(`LI.FI does not know from_token ${String(i.from_token)} on Base`);
      });
      const amt = Number(i.amount);
      if (!(amt > 0)) throw new UpstreamError("amount must be more than 0");
      const dec = Number(tok.decimals);
      const [w, f = ""] = amt.toFixed(Math.min(dec, 18)).split(".");
      const raw = BigInt(w + f.padEnd(dec, "0").slice(0, dec)).toString();
      if (raw === "0") throw new UpstreamError("amount is too small");
      const params = new URLSearchParams({
        fromChain: String(CHAIN_ID),
        toChain: String(CHAIN_ID),
        fromToken: from,
        toToken: to,
        fromAmount: raw,
        // A quote needs a sender; this burn-style placeholder never signs anything.
        fromAddress: "0x000000000000000000000000000000000000dEaD",
        slippage: String(Number(i.slippage_pct) / 100),
      });
      let r: L;
      try {
        r = await getJson<L>(`https://li.quest/v1/quote?${params}`, { timeoutMs: 20_000 });
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e);
        throw new UpstreamError(/HTTP 404|^not found$|No available quotes/i.test(m) ? "no route found for that pair and amount" : `LI.FI: ${m.slice(0, 200)}`);
      }
      const est = r.estimate ?? {};
      const outTok = r.action?.toToken ?? {};
      const inUsd = num(est.fromAmountUSD);
      const outUsd = num(est.toAmountUSD);
      return {
        chain: CHAIN,
        sell: { symbol: tok.symbol, address: tok.address, amount: units(raw, dec), usd: inUsd },
        buy: {
          symbol: outTok.symbol ?? null,
          address: outTok.address ?? null,
          amount: est.toAmount ? units(est.toAmount, Number(outTok.decimals)) : null,
          minimum_after_slippage: est.toAmountMin ? units(est.toAmountMin, Number(outTok.decimals)) : null,
          usd: outUsd,
        },
        rate: est.toAmount ? Number(units(est.toAmount, Number(outTok.decimals))) / amt : null,
        value_lost_pct: inUsd && outUsd ? Number((((inUsd - outUsd) / inUsd) * 100).toFixed(3)) : null,
        route: r.toolDetails?.name ?? r.tool ?? null,
        steps: (r.includedSteps ?? []).map((s: L) => s.toolDetails?.name ?? s.tool).filter(Boolean),
        fees: (est.feeCosts ?? []).map((x: L) => ({ name: x.name, usd: num(x.amountUSD), included: !!x.included })),
        gas_usd: (est.gasCosts ?? []).reduce((s: number, g: L) => s + (num(g.amountUSD) ?? 0), 0) || null,
        approval_needed_for: from === ZERO ? null : (est.approvalAddress ?? null),
        execution_seconds: num(est.executionDuration),
        quoted_at: new Date().toISOString(),
      };
    },
  },
];
