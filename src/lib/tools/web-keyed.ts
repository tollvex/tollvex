import "server-only";
import { assertPublicUrl, USER_AGENT } from "../net";
import { UpstreamError, type BuiltinTool } from "./shared";

/*
 * Web-wide search (Tavily, then Serper), news (Currents) and a reader that runs a page's
 * JavaScript (Jina Reader). Keys are read from process.env inside run() and are scrubbed from
 * every error message.
 */

async function call<T>(url: string, keyName: string, auth: (key: string) => Record<string, string>, body?: unknown, headers: Record<string, string> = {}, timeoutMs = 30_000): Promise<T> {
  const key = process.env[keyName];
  if (!key) throw new UpstreamError(`${keyName} is not configured on this server`);
  const res = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: { "user-agent": USER_AGENT, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...auth(key), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new UpstreamError(`upstream returned HTTP ${res.status}: ${text.replace(/\s+/g, " ").slice(0, 200).split(key).join("***")}`);
  return JSON.parse(text) as T;
}

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

// ---------------------------------------------------------------------------------------------
// Web search: Tavily first, Serper for the last calls of the day
// ---------------------------------------------------------------------------------------------

/** Tavily gives 1,000 searches a month; Serper gave 2,500 once, valid for six months. */
const TAVILY_DAILY = 32;
const SERPER_DAILY = 13;

type TavilyResult = { url: string; title?: string; score?: number; content?: string };
type SerperResult = { title?: string; link: string; snippet?: string };

const domains = { type: "array", items: { type: "string" }, maxItems: 10 } as const;
const list = (v: unknown) => (Array.isArray(v) ? v.map((d) => String(d).replace(/^https?:\/\/|^www\.|\/.*$|[\s()"]/gi, "").toLowerCase()).filter(Boolean) : []);
const site = (url: string) => new URL(url).hostname.replace(/^www\./, "");

async function tavily(i: Record<string, unknown>) {
  const only = list(i.only_domains);
  const skip = list(i.skip_domains);
  const r = await call<{ results?: TavilyResult[] }>("https://api.tavily.com/search", "TAVILY_API_KEY", bearer, {
    query: String(i.query).slice(0, 400),
    topic: "general",
    search_depth: "basic",
    max_results: Number(i.limit),
    ...(i.period !== "any" ? { time_range: i.period } : {}),
    ...(only.length ? { include_domains: only } : {}),
    ...(skip.length ? { exclude_domains: skip } : {}),
  });
  return (r.results ?? []).map((x) => ({
    title: x.title ?? null,
    url: x.url,
    site: site(x.url),
    excerpt: (x.content ?? "").replace(/\s+/g, " ").trim().slice(0, 1200) || null,
    score: typeof x.score === "number" ? Math.round(x.score * 1000) / 1000 : null,
  }));
}

async function serper(i: Record<string, unknown>) {
  const only = list(i.only_domains);
  const skip = list(i.skip_domains);
  const within = (host: string, all: string[]) => all.some((d) => host === d || host.endsWith(`.${d}`));
  const q = [String(i.query).slice(0, 400), only.map((d) => `site:${d}`).join(" OR "), ...skip.map((d) => `-site:${d}`)].filter(Boolean).join(" ");
  const r = await call<{ organic?: SerperResult[] }>("https://google.serper.dev/search", "SERPER_API_KEY", (k) => ({ "x-api-key": k }), {
    q,
    num: 10,
    ...(i.period !== "any" ? { tbs: `qdr:${String(i.period)[0]}` } : {}),
  });
  const rows = r.organic ?? [];
  const results = rows
    // Some rows carry a Google redirect instead of the page's own address; those are no use to an agent.
    .filter((x) => /^https?:/.test(x.link) && !/(^|\.)google\.[a-z.]+$/.test(new URL(x.link).hostname))
    // Google treats site: as a hint here, so hold it to the domains that were asked for.
    .filter((x) => (!only.length || within(site(x.link), only)) && !within(site(x.link), skip))
    .slice(0, Number(i.limit))
    .map((x) => ({ title: x.title ?? null, url: x.link, site: site(x.link), excerpt: x.snippet?.trim() || null, score: null }));
  const note = results.length < Number(i.limit) && results.length < rows.length ? "Some matches were left out: they had no direct link or were outside the domains you asked for. A wider period or fewer filters finds more." : undefined;
  return { results, ...(note ? { note } : {}) };
}

async function webSearch(i: Record<string, unknown>, usedToday: number): Promise<{ via: string; note?: string; results: unknown[] }> {
  if (usedToday < TAVILY_DAILY) {
    try {
      return { via: "Tavily", results: await tavily(i) };
    } catch (e) {
      // Tavily refused or is down. Serper may stand in, within its own daily share.
      if (!process.env.SERPER_API_KEY || usedToday >= SERPER_DAILY) throw e;
    }
  }
  return { via: "Google, through Serper", ...(await serper(i)) };
}

// ---------------------------------------------------------------------------------------------
// News: Currents. Its terms do not allow caching, so news.search declares no cacheTtl.
// ---------------------------------------------------------------------------------------------

type CurrentsArticle = { title?: string; description?: string; url: string; author?: string; category?: string[]; published?: string };

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");

async function currents(i: Record<string, unknown>) {
  const now = Date.now();
  let end = now;
  if (i.until) {
    const day = /^\d{4}-\d\d-\d\d$/.test(String(i.until)) ? Date.parse(`${i.until}T23:59:59Z`) : NaN;
    if (Number.isNaN(day)) throw new UpstreamError("until must be a date like 2026-12-01");
    if (day < now - 29 * DAY) throw new UpstreamError("the free plan reaches back 30 days");
    end = Math.min(day, now);
  }
  // A minute short of the span: the free plan searches at most seven days at a time.
  const start = end - (i.period === "day" ? DAY : 7 * DAY) + 60_000;
  const p = new URLSearchParams({ keywords: String(i.query).slice(0, 300), language: String(i.language), start_date: iso(start), end_date: iso(end), page_size: String(i.limit) });
  for (const [from, to] of [["country", "country"], ["category", "category"], ["domain", "domain"], ["skip_domain", "domain_not"]]) if (i[from]) p.set(to, String(i[from]));
  const r = await call<{ news?: CurrentsArticle[] }>(`https://api.currentsapi.services/v1/search?${p}`, "CURRENTS_API_KEY", bearer);
  const articles = (r.news ?? []).map((x) => ({
    title: x.title ?? null,
    url: x.url,
    site: site(x.url),
    author: x.author?.trim() || null,
    published: x.published ? iso(Date.parse(x.published.replace(/^(\S+) (\S+) ([+-]\d\d)(\d\d)$/, "$1T$2$3:$4"))) : null,
    preview: x.description?.trim() || null,
    categories: x.category ?? [],
  }));
  return { from: iso(start), to: iso(end), articles };
}

// ---------------------------------------------------------------------------------------------
// Jina Reader
// ---------------------------------------------------------------------------------------------

type JinaPage = { data?: { title?: string; url?: string; finalUrl?: string; content?: string; warning?: string; httpStatus?: number } };

export const WEB_KEYED_TOOLS: BuiltinTool[] = [
  {
    slug: "web.search",
    name: "Web search",
    kind: "api",
    category: "research",
    summary: "Search the whole web and get pages with the passages that answer the query.",
    description: "Returns ranked pages with title, URL and an excerpt picked for the query. Narrow it to a period, or to certain domains. Read a result in full with web.read, or with web.render when the page needs JavaScript.",
    upstream: "Tavily, then Google through Serper",
    attribution: "Search by Tavily (tavily.com) or by Google through Serper (serper.dev); the result says which. Titles and excerpts belong to the pages they come from; link to the page when you quote it.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for, up to 400 characters" },
        limit: { type: "integer", default: 5, minimum: 1, maximum: 15 },
        period: { type: "string", enum: ["any", "day", "week", "month", "year"], default: "any", description: "Only pages published or updated in this period" },
        only_domains: { ...domains, description: "Search only these domains" },
        skip_domains: { ...domains, description: "Leave these domains out" },
      },
      required: ["query"],
    },
    example: { query: "how does quantum error correction work", limit: 3 },
    requiresEnv: "TAVILY_API_KEY",
    cacheTtl: 3600,
    probe: false,
    globalDailyLimit: TAVILY_DAILY + SERPER_DAILY,
    userDailyLimit: 5,
    limits: "Runs on free search plans shared by everyone, so the daily caps are small. The first searches of the day go to Tavily; after that Google results come with shorter excerpts and no score. Repeating a recent search is answered from the cache and does not count toward the caps.",
    async run(i, ctx) {
      const { via, note, results } = await webSearch(i, ctx?.usedToday ?? 0);
      return { query: i.query, via, count: results.length, ...(note ? { note } : {}), results };
    },
  },
  {
    slug: "news.search",
    name: "News search",
    kind: "api",
    category: "research",
    summary: "Recent news on any topic in 34 languages, with publication times.",
    description: "Returns the newest articles that match, with title, link, author, publication time and a short preview. Every word must appear; use quotes for a phrase, OR for either word and a minus sign to leave a word out. Covers a day or a week at a time, up to 30 days back. Read an article in full with web.read.",
    upstream: "Currents News API",
    attribution: "Powered by Currents News API (https://currentsapi.services/). Titles and previews belong to the publishers; link to the article when you show them.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to find, for example: \"interest rates\" OR inflation" },
        limit: { type: "integer", default: 5, minimum: 1, maximum: 20 },
        period: { type: "string", enum: ["day", "week"], default: "week", description: "How long a window to search" },
        until: { type: "string", description: "Last day of the window, YYYY-MM-DD, up to 29 days ago. Default: now" },
        language: { type: "string", default: "en", description: "Language code, for example en, es, fr, de, ja" },
        country: { type: "string", description: "Country code, for example US, GB, JP" },
        category: { type: "string", enum: ["technology", "business", "finance", "economy", "science", "health", "politics", "world", "sports", "entertainment", "environment", "energy", "security"] },
        domain: { type: "string", description: "Only this site, for example techspot.com" },
        skip_domain: { type: "string", description: "Leave this site out" },
      },
      required: ["query"],
    },
    example: { query: "quantum computing", limit: 3 },
    requiresEnv: "CURRENTS_API_KEY",
    probe: false,
    globalDailyLimit: 240,
    userDailyLimit: 25,
    limits: "Runs on a free plan of 250 requests a day, shared by everyone. Previews are at most 300 characters. Results are never cached, because the provider does not allow it.",
    async run(i) {
      const { from, to, articles } = await currents(i);
      return { query: i.query, from, to, count: articles.length, articles };
    },
  },
  {
    slug: "web.render",
    name: "Page and PDF reader",
    kind: "api",
    category: "research",
    summary: "Read a page that needs JavaScript, or a PDF, as clean Markdown.",
    description: "Opens the page in a real browser, waits for its content and returns the main text as Markdown. Also reads public PDF files. For ordinary pages web.read is faster and has no small daily cap.",
    upstream: "Jina Reader",
    attribution: "Converted by Jina Reader (jina.ai). The text belongs to the page it comes from; link to it when you quote it.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public http(s) URL of a page or PDF" },
        max_chars: { type: "integer", default: 20000, minimum: 500, maximum: 60000 },
      },
      required: ["url"],
    },
    example: { url: "https://react.dev/learn", max_chars: 3000 },
    requiresEnv: "JINA_API_KEY",
    cacheTtl: 3600,
    probe: false,
    globalDailyLimit: 40,
    userDailyLimit: 8,
    limits: "Runs on a free token allowance shared by everyone, so the daily caps are small. Pages behind a login or a bot check cannot be read.",
    async run({ url, max_chars }) {
      const target = (await assertPublicUrl(String(url))).toString();
      const pdf = /\.pdf($|[?#])|arxiv\.org\/pdf\//i.test(target);
      const { data } = await call<JinaPage>("https://r.jina.ai/", "JINA_API_KEY", bearer, { url: target }, { "x-no-cache": "true", "x-retain-images": "none", "x-timeout": "25", ...(pdf ? {} : { "x-engine": "browser" }) }, 40_000);
      const text = data?.content?.trim() ?? "";
      if (!text) throw new UpstreamError("the page has no readable text");
      const max = Number(max_chars);
      return { url: data?.finalUrl ?? data?.url ?? target, title: data?.title || null, ...(data?.warning ? { warning: data.warning } : {}), chars: text.length, truncated: text.length > max, markdown: text.slice(0, max) };
    },
  },
];
