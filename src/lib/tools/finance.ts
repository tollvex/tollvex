import "server-only";
import { findCountry, getJson, imfSeries, q, UpstreamError, type BuiltinTool } from "./shared";

/** On-chain and DeFi tools cover Robinhood Chain only (DefiLlama's chain name). */
const RH_CHAIN = "Robinhood Chain";

const IMF_ALIASES: Record<string, string> = {
  gdp_growth: "NGDP_RPCH",
  gdp_usd_bn: "NGDPD",
  gdp_per_capita_usd: "NGDPDPC",
  inflation: "PCPIPCH",
  unemployment: "LUR",
  gov_debt_pct_gdp: "GGXWDG_NGDP",
  current_account_pct_gdp: "BCA_NGDPD",
  population_mn: "LP",
};

export const FINANCE_TOOLS: BuiltinTool[] = [
  {
    slug: "fx.rates",
    name: "Currency exchange rates",
    kind: "data",
    category: "finance",
    summary: "Latest reference exchange rates (ECB data).",
    description: "Reference rates published by the European Central Bank, updated on working days.",
    upstream: "Frankfurter",
    inputSchema: {
      type: "object",
      properties: {
        base: { type: "string", description: "Base currency, ISO code", default: "USD" },
        symbols: { type: "array", description: 'Target currencies, e.g. ["EUR","JPY"]. Omit for all.' },
      },
    },
    example: { base: "USD", symbols: ["EUR", "GBP", "JPY"] },
    async run({ base, symbols }) {
      const to = Array.isArray(symbols) && symbols.length ? `&symbols=${q(symbols.map(String).join(","))}` : "";
      return getJson(`https://api.frankfurter.dev/v1/latest?base=${q(String(base))}${to}`);
    },
  },
  {
    slug: "fx.convert",
    name: "Currency converter",
    kind: "api",
    category: "finance",
    summary: "Convert an amount between currencies at the latest ECB rate.",
    description: "Frankfurter API (ECB reference rates).",
    upstream: "Frankfurter",
    inputSchema: {
      type: "object",
      properties: { amount: { type: "number", minimum: 0 }, from: { type: "string" }, to: { type: "string" } },
      required: ["amount", "from", "to"],
    },
    example: { amount: 250, from: "EUR", to: "USD" },
    async run({ amount, from, to }) {
      const r = await getJson<{ amount: number; base: string; date: string; rates: Record<string, number> }>(
        `https://api.frankfurter.dev/v1/latest?amount=${amount}&base=${q(String(from).toUpperCase())}&symbols=${q(String(to).toUpperCase())}`,
      );
      const target = String(to).toUpperCase();
      return { amount: r.amount, from: r.base, to: target, result: r.rates[target], rate_date: r.date };
    },
  },
  {
    slug: "fx.history",
    name: "Exchange rate history",
    kind: "data",
    category: "finance",
    summary: "Daily exchange rates between two dates.",
    description: "Frankfurter time series (ECB working days only).",
    upstream: "Frankfurter",
    inputSchema: {
      type: "object",
      properties: {
        base: { type: "string", default: "USD" },
        symbol: { type: "string", description: "Target currency" },
        start: { type: "string", description: "YYYY-MM-DD" },
        end: { type: "string", description: "YYYY-MM-DD, default today" },
      },
      required: ["symbol", "start"],
    },
    example: { base: "USD", symbol: "EUR", start: "2026-11-01" },
    async run({ base, symbol, start, end }) {
      const r = await getJson<{ rates: Record<string, Record<string, number>> }>(
        `https://api.frankfurter.dev/v1/${q(String(start))}..${end ? q(String(end)) : ""}?base=${q(String(base))}&symbols=${q(String(symbol).toUpperCase())}`,
      );
      const sym = String(symbol).toUpperCase();
      return { base, symbol: sym, series: Object.entries(r.rates).map(([date, v]) => ({ date, rate: v[sym] })) };
    },
  },
  {
    slug: "crypto.price",
    name: "Crypto spot price",
    kind: "api",
    category: "finance",
    summary: "Spot prices for crypto assets by ticker symbol (BTC, ETH, SOL…).",
    description: "Coinbase public spot price API.",
    upstream: "Coinbase",
    inputSchema: {
      type: "object",
      properties: {
        symbols: { type: "array", description: 'Tickers, e.g. ["BTC","ETH"]' },
        vs: { type: "string", description: "Quote currency", default: "USD" },
      },
      required: ["symbols"],
    },
    example: { symbols: ["ETH", "BTC"], vs: "USD" },
    async run({ symbols, vs }) {
      const list = (symbols as unknown[]).map((s) => String(s).toUpperCase()).slice(0, 20);
      if (list.length === 0) throw new UpstreamError("symbols must not be empty");
      const quote = String(vs).toUpperCase();
      const prices = await Promise.all(
        list.map(async (s) => {
          try {
            const r = await getJson<{ data: { amount: string } }>(`https://api.coinbase.com/v2/prices/${q(s)}-${q(quote)}/spot`);
            return { symbol: s, price: Number(r.data.amount) };
          } catch {
            return { symbol: s, price: null, error: "not listed" };
          }
        }),
      );
      if (prices.every((p) => p.price === null)) throw new UpstreamError("none of the symbols are listed");
      return { quote, at: new Date().toISOString(), prices };
    },
  },
  {
    slug: "crypto.ticker",
    name: "Crypto 24h market stats",
    kind: "data",
    category: "finance",
    summary: "Last price, 24h open/high/low, change, VWAP and volume for a crypto pair.",
    description: "Kraken public ticker. Pass a symbol (BTC, ETH, SOL…) and quote currency.",
    upstream: "Kraken",
    inputSchema: {
      type: "object",
      properties: { symbol: { type: "string", description: "e.g. BTC, ETH, SOL" }, vs: { type: "string", default: "USD" } },
      required: ["symbol"],
    },
    example: { symbol: "ETH", vs: "USD" },
    async run({ symbol, vs }) {
      const base = String(symbol).toUpperCase() === "BTC" ? "XBT" : String(symbol).toUpperCase();
      const r = await getJson<{ error: string[]; result?: Record<string, { c: string[]; o: string; h: string[]; l: string[]; v: string[]; p: string[]; t: number[] }> }>(
        `https://api.kraken.com/0/public/Ticker?pair=${q(base + String(vs).toUpperCase())}`,
      );
      if (r.error.length || !r.result) throw new UpstreamError(r.error.join("; ") || "unknown pair");
      const [pair, t] = Object.entries(r.result)[0];
      const last = Number(t.c[0]);
      const open = Number(t.o);
      return {
        pair,
        last,
        open_24h: open,
        high_24h: Number(t.h[1]),
        low_24h: Number(t.l[1]),
        change_24h_pct: Number((((last - open) / open) * 100).toFixed(2)),
        vwap_24h: Number(t.p[1]),
        volume_24h: Number(t.v[1]),
        trades_24h: t.t[1],
        at: new Date().toISOString(),
      };
    },
  },
  {
    slug: "defi.chains",
    name: "Robinhood Chain DeFi TVL",
    kind: "data",
    category: "finance",
    summary: "Total value locked on Robinhood Chain: today, 1/7/30-day change and daily history.",
    description: "DefiLlama data for Robinhood Chain (chain id 4663). Rank is its position by TVL among all chains DefiLlama tracks.",
    upstream: "DefiLlama",
    inputSchema: { type: "object", properties: { days: { type: "integer", default: 30, minimum: 1, maximum: 365, description: "Days of daily history to return" } } },
    example: { days: 7 },
    async run({ days }) {
      const [all, hist] = await Promise.all([
        getJson<{ name: string; tvl: number }[]>("https://api.llama.fi/v2/chains"),
        getJson<{ date: number; tvl: number }[]>(`https://api.llama.fi/v2/historicalChainTvl/${q(RH_CHAIN)}`),
      ]);
      const ranked = all.sort((a, b) => b.tvl - a.tvl);
      const i = ranked.findIndex((c) => c.name === RH_CHAIN);
      if (i < 0 || !hist.length) throw new UpstreamError("DefiLlama has no Robinhood Chain data right now");
      const now = ranked[i].tvl;
      const ago = (d: number) => hist[hist.length - 1 - d]?.tvl;
      const pct = (old: number | undefined) => (old ? Math.round(((now - old) / old) * 10_000) / 100 : null);
      return {
        chain: RH_CHAIN,
        chain_id: 4663,
        tvl_usd: Math.round(now),
        rank_among_chains: i + 1,
        change_pct: { "1d": pct(ago(1)), "7d": pct(ago(7)), "30d": pct(ago(30)) },
        history: hist.slice(-Number(days)).map((h) => ({ date: new Date(h.date * 1000).toISOString().slice(0, 10), tvl_usd: Math.round(h.tvl) })),
        url: "https://defillama.com/chain/robinhood-chain",
      };
    },
  },
  {
    slug: "defi.protocol",
    name: "Robinhood Chain DeFi protocols",
    kind: "api",
    category: "finance",
    summary: "DeFi protocols on Robinhood Chain ranked by TVL there, or one protocol's Robinhood Chain TVL.",
    description: "DefiLlama data, Robinhood Chain only. Leave `protocol` empty for the ranking (optionally by category), or pass a DefiLlama slug such as morpho-blue.",
    upstream: "DefiLlama",
    inputSchema: {
      type: "object",
      properties: {
        protocol: { type: "string", description: "DefiLlama slug, e.g. morpho-blue; empty lists the top protocols" },
        category: { type: "string", description: "Optional category filter for the ranking, e.g. Lending, Dexs, Derivatives" },
        limit: { type: "integer", default: 20, minimum: 1, maximum: 100 },
      },
    },
    example: { limit: 5 },
    async run({ protocol, category, limit }) {
      const all = await getJson<{ name: string; slug: string; category: string; chains?: string[]; chainTvls?: Record<string, number>; url?: string }[]>(
        "https://api.llama.fi/protocols",
        { timeoutMs: 20_000 },
      );
      const onRh = all
        .filter((p) => p.chains?.includes(RH_CHAIN))
        .map((p) => ({ name: p.name, slug: p.slug, category: p.category, tvl_usd: Math.round(p.chainTvls?.[RH_CHAIN] ?? 0), website: p.url ?? null, defillama_url: `https://defillama.com/protocol/${p.slug}` }))
        .sort((a, b) => b.tvl_usd - a.tvl_usd);
      if (protocol) {
        const s = String(protocol).toLowerCase();
        const i = onRh.findIndex((p) => p.slug === s || p.name.toLowerCase() === s);
        if (i < 0) throw new UpstreamError(`"${protocol}" is not listed on Robinhood Chain by DefiLlama`);
        return { chain: RH_CHAIN, rank_on_chain: i + 1, ...onRh[i] };
      }
      const cat = category ? String(category).toLowerCase() : "";
      const rows = onRh.filter((p) => !cat || p.category?.toLowerCase() === cat);
      return { chain: RH_CHAIN, protocols_on_chain: onRh.length, protocols: rows.slice(0, Number(limit)).map((p, i) => ({ rank: i + 1, ...p })) };
    },
  },
  {
    slug: "polymarket.markets",
    name: "Prediction markets",
    kind: "data",
    category: "finance",
    summary: "Active Polymarket markets with outcome prices and 24h volume.",
    description: "Polymarket Gamma API. Optional keyword filter over the top markets by 24h volume.",
    upstream: "Polymarket",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Optional keyword filter" }, limit: { type: "integer", default: 10, minimum: 1, maximum: 50 } },
    },
    example: { limit: 5 },
    async run({ query, limit }) {
      const r = await getJson<{ question: string; slug: string; outcomes: string; outcomePrices: string; volume24hr?: number; endDate?: string }[]>(
        "https://gamma-api.polymarket.com/markets?active=true&closed=false&limit=200&order=volume24hr&ascending=false",
      );
      const needle = query ? String(query).toLowerCase() : "";
      return r
        .filter((m) => !needle || m.question.toLowerCase().includes(needle))
        .slice(0, Number(limit))
        .map((m) => {
          const outcomes = JSON.parse(m.outcomes || "[]") as string[];
          const prices = (JSON.parse(m.outcomePrices || "[]") as string[]).map(Number);
          return {
            question: m.question,
            outcomes: outcomes.map((o, i) => ({ outcome: o, probability: prices[i] ?? null })),
            volume_24h_usd: Math.round(m.volume24hr ?? 0),
            ends: m.endDate ?? null,
            url: `https://polymarket.com/market/${m.slug}`,
          };
        });
    },
  },
  {
    slug: "macro.indicator",
    name: "Macroeconomic indicators (IMF)",
    kind: "data",
    category: "finance",
    summary: "GDP, growth, inflation, unemployment, debt and population by country, history plus IMF forecasts.",
    description: `IMF World Economic Outlook via DataMapper. Use an alias (${Object.keys(IMF_ALIASES).join(", ")}) or any DataMapper indicator code. Years after the current one are IMF projections.`,
    upstream: "IMF DataMapper",
    inputSchema: {
      type: "object",
      properties: {
        country: { type: "string", description: "Name or ISO code, e.g. Indonesia, DE, USA" },
        indicator: { type: "string", default: "gdp_growth" },
        years: { type: "integer", default: 10, minimum: 1, maximum: 50 },
      },
      required: ["country"],
    },
    example: { country: "Indonesia", indicator: "gdp_growth", years: 6 },
    async run({ country, indicator, years }) {
      const c = await findCountry(String(country));
      const code = IMF_ALIASES[String(indicator)] ?? String(indicator).toUpperCase();
      const s = await imfSeries(code, c.cca3);
      const now = new Date().getUTCFullYear();
      const series = Object.entries(s.values)
        .map(([year, value]) => ({ year: Number(year), value, projection: Number(year) > now - 1 }))
        .sort((a, b) => a.year - b.year)
        .filter((r) => r.year <= now + 2)
        .slice(-Number(years));
      return { country: c.name.common, iso3: c.cca3, indicator: s.label, code, unit: s.unit, series };
    },
  },
  {
    slug: "treasury.rates",
    name: "US Treasury average interest rates",
    kind: "data",
    category: "finance",
    summary: "Average interest rates on US Treasury securities, latest month.",
    description: "US Treasury Fiscal Data API.",
    upstream: "US Treasury Fiscal Data",
    inputSchema: { type: "object", properties: {} },
    example: {},
    async run() {
      const r = await getJson<{ data: { record_date: string; security_type_desc: string; security_desc: string; avg_interest_rate_amt: string }[] }>(
        "https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/avg_interest_rates?sort=-record_date&page%5Bsize%5D=30",
      );
      const latest = r.data[0]?.record_date;
      return {
        record_date: latest,
        rates: r.data.filter((d) => d.record_date === latest).map((d) => ({ type: d.security_type_desc, security: d.security_desc, avg_rate_pct: Number(d.avg_interest_rate_amt) })),
      };
    },
  },
];
