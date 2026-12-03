import "server-only";
import type { InputSchema } from "./schema";
import { safeFetch, USER_AGENT } from "./net";

/**
 * First-party tools. Each one wraps a free public API that needs no key.
 * Prices are Tollvex's own per-call rates, not the upstream's (upstream is free).
 */
export type BuiltinTool = {
  slug: string;
  name: string;
  category: string;
  summary: string;
  description: string;
  priceMicros: number;
  upstream: string;
  inputSchema: InputSchema;
  example: Record<string, unknown>;
  run: (input: Record<string, unknown>) => Promise<unknown>;
};

async function getJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/json", ...headers },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`upstream returned HTTP ${res.status}`);
  return res.json();
}

const q = encodeURIComponent;

function htmlToText(html: string): { title: string; text: string } {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? "";
  const text = html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|h[1-6]|li|tr|br|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
  return { title, text };
}

export const BUILTIN_TOOLS: BuiltinTool[] = [
  {
    slug: "weather.current",
    name: "Current weather",
    category: "data",
    summary: "Current conditions and a 3-day forecast for any city.",
    description:
      "Geocodes a place name, then returns temperature, wind, precipitation and a short daily forecast. Units are metric.",
    priceMicros: 500,
    upstream: "Open-Meteo",
    inputSchema: {
      type: "object",
      properties: { city: { type: "string", description: "City or place name, e.g. \"Lisbon\"" } },
      required: ["city"],
    },
    example: { city: "Lisbon" },
    async run({ city }) {
      const geo = (await getJson(
        `https://geocoding-api.open-meteo.com/v1/search?name=${q(String(city))}&count=1&format=json`,
      )) as { results?: { name: string; country: string; latitude: number; longitude: number; timezone: string }[] };
      const place = geo.results?.[0];
      if (!place) throw new Error(`no place found for "${city}"`);
      const wx = (await getJson(
        `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
          `&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,precipitation,weather_code` +
          `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&forecast_days=3&timezone=auto`,
      )) as Record<string, unknown>;
      return {
        place: { name: place.name, country: place.country, latitude: place.latitude, longitude: place.longitude },
        current: wx.current,
        current_units: wx.current_units,
        daily: wx.daily,
      };
    },
  },
  {
    slug: "wikipedia.search",
    name: "Wikipedia search",
    category: "search",
    summary: "Search English Wikipedia and get the top article's summary.",
    description: "Returns up to `limit` matching titles with snippets, plus the plain-text summary of the best match.",
    priceMicros: 500,
    upstream: "Wikipedia",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search terms" },
        limit: { type: "integer", description: "Results to return (1-10)", default: 5, minimum: 1, maximum: 10 },
      },
      required: ["query"],
    },
    example: { query: "toll road", limit: 3 },
    async run({ query, limit }) {
      const s = (await getJson(
        `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${limit}&srsearch=${q(String(query))}`,
      )) as { query?: { search?: { title: string; snippet: string }[] } };
      const results = (s.query?.search ?? []).map((r) => ({
        title: r.title,
        snippet: r.snippet.replace(/<[^>]+>/g, ""),
        url: `https://en.wikipedia.org/wiki/${q(r.title.replace(/ /g, "_"))}`,
      }));
      let summary: string | null = null;
      if (results[0]) {
        const sum = (await getJson(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${q(results[0].title.replace(/ /g, "_"))}`,
        )) as { extract?: string };
        summary = sum.extract ?? null;
      }
      return { results, top_summary: summary };
    },
  },
  {
    slug: "hn.search",
    name: "Hacker News search",
    category: "search",
    summary: "Search Hacker News stories by relevance or date.",
    description: "Full-text search over Hacker News stories via the Algolia HN API.",
    priceMicros: 500,
    upstream: "HN Algolia",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search terms" },
        sort: { type: "string", enum: ["relevance", "date"], default: "relevance" },
        limit: { type: "integer", default: 10, minimum: 1, maximum: 30 },
      },
      required: ["query"],
    },
    example: { query: "MCP server", sort: "date", limit: 5 },
    async run({ query, sort, limit }) {
      const path = sort === "date" ? "search_by_date" : "search";
      const r = (await getJson(
        `https://hn.algolia.com/api/v1/${path}?tags=story&hitsPerPage=${limit}&query=${q(String(query))}`,
      )) as { hits: { title: string; url: string | null; points: number; num_comments: number; created_at: string; objectID: string }[] };
      return r.hits.map((h) => ({
        title: h.title,
        url: h.url,
        points: h.points,
        comments: h.num_comments,
        created_at: h.created_at,
        discussion: `https://news.ycombinator.com/item?id=${h.objectID}`,
      }));
    },
  },
  {
    slug: "crypto.price",
    name: "Crypto spot price",
    category: "finance",
    summary: "Spot price, market cap and 24h change for coins by CoinGecko id.",
    description: "Pass CoinGecko coin ids (e.g. bitcoin, ethereum, solana). Prices come from CoinGecko's public API.",
    priceMicros: 1000,
    upstream: "CoinGecko",
    inputSchema: {
      type: "object",
      properties: {
        ids: { type: "array", description: "CoinGecko ids, e.g. [\"bitcoin\",\"ethereum\"]" },
        vs: { type: "string", description: "Quote currency", default: "usd" },
      },
      required: ["ids"],
    },
    example: { ids: ["bitcoin", "ethereum"], vs: "usd" },
    async run({ ids, vs }) {
      const list = (ids as unknown[]).map(String).slice(0, 25);
      if (list.length === 0) throw new Error("ids must not be empty");
      return getJson(
        `https://api.coingecko.com/api/v3/simple/price?ids=${q(list.join(","))}&vs_currencies=${q(String(vs))}` +
          `&include_market_cap=true&include_24hr_change=true`,
      );
    },
  },
  {
    slug: "fx.rates",
    name: "Currency exchange rates",
    category: "finance",
    summary: "Latest reference exchange rates (ECB data).",
    description: "Reference rates published by the European Central Bank, updated on working days.",
    priceMicros: 300,
    upstream: "Frankfurter",
    inputSchema: {
      type: "object",
      properties: {
        base: { type: "string", description: "Base currency, ISO code", default: "USD" },
        symbols: { type: "array", description: "Target currencies, e.g. [\"EUR\",\"JPY\"]. Omit for all." },
      },
    },
    example: { base: "USD", symbols: ["EUR", "GBP", "JPY"] },
    async run({ base, symbols }) {
      const to = Array.isArray(symbols) && symbols.length ? `&symbols=${q(symbols.map(String).join(","))}` : "";
      return getJson(`https://api.frankfurter.dev/v1/latest?base=${q(String(base))}${to}`);
    },
  },
  {
    slug: "github.repos",
    name: "GitHub repository search",
    category: "search",
    summary: "Find GitHub repositories, sorted by stars or recent activity.",
    description: "Uses GitHub's search API. Supports GitHub search qualifiers such as `language:rust stars:>500`.",
    priceMicros: 1000,
    upstream: "GitHub",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "GitHub search query" },
        sort: { type: "string", enum: ["stars", "updated", "best-match"], default: "stars" },
        limit: { type: "integer", default: 10, minimum: 1, maximum: 30 },
      },
      required: ["query"],
    },
    example: { query: "mcp server language:typescript", limit: 5 },
    async run({ query, sort, limit }) {
      const sortParam = sort === "best-match" ? "" : `&sort=${sort}`;
      const headers: Record<string, string> = { accept: "application/vnd.github+json" };
      if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
      const r = (await getJson(
        `https://api.github.com/search/repositories?q=${q(String(query))}&per_page=${limit}${sortParam}`,
        headers,
      )) as { items: { full_name: string; html_url: string; description: string | null; stargazers_count: number; language: string | null; pushed_at: string; license: { spdx_id: string } | null }[] };
      return r.items.map((i) => ({
        repo: i.full_name,
        url: i.html_url,
        description: i.description,
        stars: i.stargazers_count,
        language: i.language,
        license: i.license?.spdx_id ?? null,
        pushed_at: i.pushed_at,
      }));
    },
  },
  {
    slug: "dictionary.define",
    name: "English dictionary",
    category: "data",
    summary: "Definitions, phonetics and examples for an English word.",
    description: "Backed by the Free Dictionary API (Wiktionary data).",
    priceMicros: 300,
    upstream: "Free Dictionary API",
    inputSchema: {
      type: "object",
      properties: { word: { type: "string", description: "A single English word" } },
      required: ["word"],
    },
    example: { word: "toll" },
    async run({ word }) {
      const r = (await getJson(`https://api.dictionaryapi.dev/api/v2/entries/en/${q(String(word))}`)) as {
        word: string;
        phonetic?: string;
        meanings: { partOfSpeech: string; definitions: { definition: string; example?: string }[] }[];
      }[];
      return r.map((e) => ({
        word: e.word,
        phonetic: e.phonetic ?? null,
        meanings: e.meanings.map((m) => ({
          part_of_speech: m.partOfSpeech,
          definitions: m.definitions.slice(0, 3).map((d) => ({ definition: d.definition, example: d.example ?? null })),
        })),
      }));
    },
  },
  {
    slug: "web.read",
    name: "Web page reader",
    category: "web",
    summary: "Fetch a public web page and return its readable text.",
    description:
      "Downloads a public http(s) page (max 2 MB), strips markup and returns title + text, truncated to `max_chars`. Private network addresses are refused.",
    priceMicros: 2000,
    upstream: "Direct fetch",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public http(s) URL" },
        max_chars: { type: "integer", default: 20000, minimum: 500, maximum: 100000 },
      },
      required: ["url"],
    },
    example: { url: "https://en.wikipedia.org/wiki/Toll_road", max_chars: 3000 },
    async run({ url, max_chars }) {
      const res = await safeFetch(String(url), {
        headers: { "user-agent": USER_AGENT, accept: "text/html,text/plain;q=0.9,*/*;q=0.5" },
        maxBytes: 2_000_000,
      });
      if (res.status >= 400) throw new Error(`page returned HTTP ${res.status}`);
      const type = res.headers.get("content-type") ?? "";
      const { title, text } = type.includes("html") ? htmlToText(res.body) : { title: "", text: res.body };
      const limit = Number(max_chars);
      return { url: res.url, title, content_type: type, truncated: text.length > limit, text: text.slice(0, limit) };
    },
  },
];
