import "server-only";
import { assertPublicUrl, USER_AGENT } from "../net";
import { UpstreamError, type BuiltinTool } from "./shared";

/*
 * Web-wide search, news and a reader that runs a page's JavaScript: Tavily and Jina Reader.
 * Keys are read from process.env inside run() and are scrubbed from every error message.
 */

async function post<T>(url: string, keyName: string, body: unknown, headers: Record<string, string> = {}, timeoutMs = 30_000): Promise<T> {
  const key = process.env[keyName];
  if (!key) throw new UpstreamError(`${keyName} is not configured on this server`);
  const res = await fetch(url, {
    method: "POST",
    headers: { "user-agent": USER_AGENT, accept: "application/json", "content-type": "application/json", authorization: `Bearer ${key}`, ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new UpstreamError(`upstream returned HTTP ${res.status}: ${text.replace(/\s+/g, " ").slice(0, 200).split(key).join("***")}`);
  return JSON.parse(text) as T;
}

// ---------------------------------------------------------------------------------------------
// Tavily
// ---------------------------------------------------------------------------------------------

const TAVILY_ATTR = "Search by Tavily (tavily.com). Titles and excerpts belong to the pages they come from; link to the page when you quote it.";
const TAVILY_LIMITS = "Runs on a free plan of 1,000 searches a month, shared by everyone and by both search tools, so the daily caps are small. Repeating a recent search is answered from the cache and does not count toward them.";

type TavilyResult = { url: string; title?: string; score?: number; published_date?: string; content?: string };

const domains = { type: "array", items: { type: "string" }, maxItems: 10 } as const;
const isoDate = (s?: string) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null);

async function tavily(topic: "general" | "news", i: Record<string, unknown>) {
  const r = await post<{ results?: TavilyResult[] }>("https://api.tavily.com/search", "TAVILY_API_KEY", {
    query: String(i.query).slice(0, 400),
    topic,
    search_depth: "basic",
    max_results: Number(i.limit),
    ...(i.period && i.period !== "any" ? { time_range: i.period } : {}),
    ...(Array.isArray(i.only_domains) && i.only_domains.length ? { include_domains: i.only_domains } : {}),
    ...(Array.isArray(i.skip_domains) && i.skip_domains.length ? { exclude_domains: i.skip_domains } : {}),
  });
  return (r.results ?? []).map((x) => ({
    title: x.title ?? null,
    url: x.url,
    site: new URL(x.url).hostname.replace(/^www\./, ""),
    ...(topic === "news" ? { published: isoDate(x.published_date) } : {}),
    excerpt: (x.content ?? "").replace(/\s+/g, " ").trim().slice(0, 1200) || null,
    score: typeof x.score === "number" ? Math.round(x.score * 1000) / 1000 : null,
  }));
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
    upstream: "Tavily",
    attribution: TAVILY_ATTR,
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
    globalDailyLimit: 22,
    userDailyLimit: 5,
    limits: TAVILY_LIMITS,
    async run(i) {
      const results = await tavily("general", i);
      return { query: i.query, count: results.length, results };
    },
  },
  {
    slug: "news.search",
    name: "News search",
    kind: "api",
    category: "research",
    summary: "Recent news on any topic from outlets across the web, with publication dates.",
    description: "Returns news articles with title, URL, publication time and an excerpt picked for the query. Covers the past week unless you choose another period.",
    upstream: "Tavily",
    attribution: TAVILY_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Topic, name or event, up to 400 characters" },
        limit: { type: "integer", default: 5, minimum: 1, maximum: 15 },
        period: { type: "string", enum: ["day", "week", "month", "year"], default: "week" },
        only_domains: { ...domains, description: "Search only these domains" },
        skip_domains: { ...domains, description: "Leave these domains out" },
      },
      required: ["query"],
    },
    example: { query: "quantum computing", limit: 3 },
    requiresEnv: "TAVILY_API_KEY",
    cacheTtl: 1800,
    probe: false,
    globalDailyLimit: 10,
    userDailyLimit: 3,
    limits: TAVILY_LIMITS,
    async run(i) {
      const articles = await tavily("news", i);
      return { query: i.query, period: i.period, count: articles.length, articles };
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
      const { data } = await post<JinaPage>("https://r.jina.ai/", "JINA_API_KEY", { url: target }, { "x-no-cache": "true", "x-retain-images": "none", "x-timeout": "25", ...(pdf ? {} : { "x-engine": "browser" }) }, 40_000);
      const text = data?.content?.trim() ?? "";
      if (!text) throw new UpstreamError("the page has no readable text");
      const max = Number(max_chars);
      return { url: data?.finalUrl ?? data?.url ?? target, title: data?.title || null, ...(data?.warning ? { warning: data.warning } : {}), chars: text.length, truncated: text.length > max, markdown: text.slice(0, max) };
    },
  },
];
