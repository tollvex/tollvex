import "server-only";
import { getJson, getText, PRICE, q, stripTags, UpstreamError, xmlTag, type BuiltinTool } from "./shared";

const limit = (max: number, def = 10) => ({ type: "integer" as const, default: def, minimum: 1, maximum: max });

function githubHeaders(): Record<string, string> {
  const h: Record<string, string> = { accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) h.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return h;
}

export const SEARCH_TOOLS: BuiltinTool[] = [
  {
    slug: "wikipedia.search",
    name: "Wikipedia search",
    kind: "api",
    category: "search",
    summary: "Search English Wikipedia and get the top article's summary.",
    description: "Returns up to `limit` matching titles with snippets, plus the plain-text summary of the best match.",
    priceMicros: PRICE.basic,
    upstream: "Wikipedia",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Search terms" }, limit: limit(10, 5) },
      required: ["query"],
    },
    example: { query: "toll road", limit: 3 },
    async run({ query, limit }) {
      const s = await getJson<{ query?: { search?: { title: string; snippet: string }[] } }>(
        `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${limit}&srsearch=${q(String(query))}`,
      );
      const results = (s.query?.search ?? []).map((r) => ({
        title: r.title,
        snippet: stripTags(r.snippet),
        url: `https://en.wikipedia.org/wiki/${q(r.title.replace(/ /g, "_"))}`,
      }));
      let top_summary: string | null = null;
      if (results[0]) {
        const sum = await getJson<{ extract?: string }>(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${q(results[0].title.replace(/ /g, "_"))}`,
        );
        top_summary = sum.extract ?? null;
      }
      return { results, top_summary };
    },
  },
  {
    slug: "wikipedia.trending",
    name: "Wikipedia trending articles",
    kind: "data",
    category: "search",
    summary: "Most-read English Wikipedia articles for a given day.",
    description: "Daily top articles by pageviews from the Wikimedia REST API. Defaults to yesterday (UTC). Main page and special pages are filtered out.",
    priceMicros: PRICE.basic,
    upstream: "Wikimedia",
    inputSchema: {
      type: "object",
      properties: { date: { type: "string", description: "YYYY-MM-DD, default yesterday" }, limit: limit(50, 20) },
    },
    example: { limit: 10 },
    async run({ date, limit }) {
      const d = date ? new Date(`${date}T00:00:00Z`) : new Date(Date.now() - 86_400_000);
      if (Number.isNaN(d.getTime())) throw new UpstreamError("date must be YYYY-MM-DD");
      const [y, m, day] = d.toISOString().slice(0, 10).split("-");
      const r = await getJson<{ items: { articles: { article: string; views: number; rank: number }[] }[] }>(
        `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/${y}/${m}/${day}`,
      );
      return {
        date: `${y}-${m}-${day}`,
        articles: r.items[0].articles
          .filter((a) => a.article !== "Main_Page" && !a.article.includes(":"))
          .slice(0, Number(limit))
          .map((a) => ({ title: a.article.replace(/_/g, " "), views: a.views, url: `https://en.wikipedia.org/wiki/${a.article}` })),
      };
    },
  },
  {
    slug: "wikidata.search",
    name: "Wikidata entity search",
    kind: "api",
    category: "search",
    summary: "Find Wikidata entities (people, places, companies) and their IDs.",
    description: "Entity search over Wikidata. Returns Q-ids, labels and descriptions, useful for disambiguation.",
    priceMicros: PRICE.basic,
    upstream: "Wikidata",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, limit: limit(20, 5) },
      required: ["query"],
    },
    example: { query: "Ada Lovelace", limit: 3 },
    async run({ query, limit }) {
      const r = await getJson<{ search: { id: string; label: string; description?: string; concepturi: string }[] }>(
        `https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&language=en&limit=${limit}&search=${q(String(query))}`,
      );
      return r.search.map((e) => ({ id: e.id, label: e.label, description: e.description ?? null, url: e.concepturi }));
    },
  },
  {
    slug: "hn.search",
    name: "Hacker News search",
    kind: "api",
    category: "search",
    summary: "Search Hacker News stories by relevance or date.",
    description: "Full-text search over Hacker News stories via the Algolia HN API.",
    priceMicros: PRICE.basic,
    upstream: "HN Algolia",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search terms" },
        sort: { type: "string", enum: ["relevance", "date"], default: "relevance" },
        limit: limit(30),
      },
      required: ["query"],
    },
    example: { query: "MCP server", sort: "date", limit: 5 },
    async run({ query, sort, limit }) {
      const path = sort === "date" ? "search_by_date" : "search";
      const r = await getJson<{ hits: { title: string; url: string | null; points: number; num_comments: number; created_at: string; objectID: string }[] }>(
        `https://hn.algolia.com/api/v1/${path}?tags=story&hitsPerPage=${limit}&query=${q(String(query))}`,
      );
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
    slug: "hn.top",
    name: "Hacker News front page",
    kind: "data",
    category: "search",
    summary: "Current top, new, best, Ask or Show HN stories.",
    description: "Live story lists from the official Hacker News Firebase API.",
    priceMicros: PRICE.multi,
    upstream: "Hacker News API",
    inputSchema: {
      type: "object",
      properties: { list: { type: "string", enum: ["top", "new", "best", "ask", "show"], default: "top" }, limit: limit(20) },
    },
    example: { list: "top", limit: 5 },
    async run({ list, limit }) {
      const ids = await getJson<number[]>(`https://hacker-news.firebaseio.com/v0/${list}stories.json`);
      const items = await Promise.all(
        ids.slice(0, Number(limit)).map((id) =>
          getJson<{ id: number; title: string; url?: string; score: number; by: string; descendants?: number; time: number }>(
            `https://hacker-news.firebaseio.com/v0/item/${id}.json`,
          ),
        ),
      );
      return items.map((i) => ({
        title: i.title,
        url: i.url ?? null,
        score: i.score,
        by: i.by,
        comments: i.descendants ?? 0,
        posted_at: new Date(i.time * 1000).toISOString(),
        discussion: `https://news.ycombinator.com/item?id=${i.id}`,
      }));
    },
  },
  {
    slug: "github.repos",
    name: "GitHub repository search",
    kind: "api",
    category: "search",
    summary: "Find GitHub repositories, sorted by stars or recent activity.",
    description: "Uses GitHub's search API. Supports GitHub search qualifiers such as `language:rust stars:>500`.",
    priceMicros: PRICE.multi,
    upstream: "GitHub",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "GitHub search query" },
        sort: { type: "string", enum: ["stars", "updated", "best-match"], default: "stars" },
        limit: limit(30),
      },
      required: ["query"],
    },
    example: { query: "mcp server language:typescript", limit: 5 },
    async run({ query, sort, limit }) {
      const sortParam = sort === "best-match" ? "" : `&sort=${sort}`;
      const r = await getJson<{ items: { full_name: string; html_url: string; description: string | null; stargazers_count: number; language: string | null; pushed_at: string; license: { spdx_id: string } | null }[] }>(
        `https://api.github.com/search/repositories?q=${q(String(query))}&per_page=${limit}${sortParam}`,
        { headers: githubHeaders() },
      );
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
    slug: "github.repo",
    name: "GitHub repository details",
    kind: "api",
    category: "dev",
    summary: "Stars, forks, issues, license, topics and latest release of a repo.",
    description: "Pass `owner/name`. Combines the repository and latest-release endpoints of the GitHub API.",
    priceMicros: PRICE.multi,
    upstream: "GitHub",
    // The unauthenticated core API allows 60 requests/hour per IP, which shared cloud IPs exhaust.
    requiresEnv: "GITHUB_TOKEN",
    inputSchema: {
      type: "object",
      properties: { repo: { type: "string", description: "owner/name, e.g. vercel/next.js" } },
      required: ["repo"],
    },
    example: { repo: "modelcontextprotocol/servers" },
    async run({ repo }) {
      const name = String(repo).trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "");
      if (!/^[\w.-]+\/[\w.-]+$/.test(name)) throw new UpstreamError("repo must look like owner/name");
      const r = await getJson<Record<string, unknown> & { license: { spdx_id: string } | null }>(`https://api.github.com/repos/${name}`, { headers: githubHeaders() });
      let latest_release: { tag: string; published_at: string } | null = null;
      try {
        const rel = await getJson<{ tag_name: string; published_at: string }>(`https://api.github.com/repos/${name}/releases/latest`, { headers: githubHeaders() });
        latest_release = { tag: rel.tag_name, published_at: rel.published_at };
      } catch {
        /* no releases */
      }
      return {
        repo: r.full_name,
        description: r.description,
        url: r.html_url,
        homepage: r.homepage || null,
        stars: r.stargazers_count,
        forks: r.forks_count,
        open_issues: r.open_issues_count,
        language: r.language,
        license: r.license?.spdx_id ?? null,
        topics: r.topics,
        archived: r.archived,
        created_at: r.created_at,
        pushed_at: r.pushed_at,
        latest_release,
      };
    },
  },
  {
    slug: "hf.models",
    name: "Hugging Face model search",
    kind: "api",
    category: "ai",
    summary: "Search Hugging Face models by name, sorted by downloads or likes.",
    description: "Public Hugging Face Hub API. Returns model ids, pipeline task, downloads, likes and last update.",
    priceMicros: PRICE.basic,
    upstream: "Hugging Face",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        sort: { type: "string", enum: ["downloads", "likes", "lastModified"], default: "downloads" },
        limit: limit(50, 10),
      },
      required: ["query"],
    },
    example: { query: "embedding", limit: 5 },
    async run({ query, sort, limit }) {
      const r = await getJson<{ id: string; pipeline_tag?: string; downloads?: number; likes?: number; lastModified?: string }[]>(
        `https://huggingface.co/api/models?search=${q(String(query))}&sort=${sort}&direction=-1&limit=${limit}`,
      );
      return r.map((m) => ({
        id: m.id,
        task: m.pipeline_tag ?? null,
        downloads: m.downloads ?? null,
        likes: m.likes ?? null,
        last_modified: m.lastModified ?? null,
        url: `https://huggingface.co/${m.id}`,
      }));
    },
  },
  {
    slug: "openalex.works",
    name: "OpenAlex scholarly search",
    kind: "api",
    category: "science",
    summary: "Search 250M+ scholarly works with citations, venues and open-access links.",
    description: "OpenAlex works search. Returns title, year, authors, venue, citation count, DOI and an open-access URL when one exists.",
    priceMicros: PRICE.basic,
    upstream: "OpenAlex",
    requiresEnv: "OPENALEX_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        sort: { type: "string", enum: ["relevance", "cited", "recent"], default: "relevance" },
        limit: limit(25, 10),
      },
      required: ["query"],
    },
    example: { query: "retrieval augmented generation", sort: "cited", limit: 5 },
    async run({ query, sort, limit }) {
      const sortParam = sort === "cited" ? "&sort=cited_by_count:desc" : sort === "recent" ? "&sort=publication_date:desc" : "";
      const r = await getJson<{ results: { display_name: string; publication_year: number; doi: string | null; cited_by_count: number; authorships: { author: { display_name: string } }[]; primary_location?: { source?: { display_name?: string } }; open_access?: { oa_url?: string | null } }[] }>(
        `https://api.openalex.org/works?search=${q(String(query))}&per-page=${limit}${sortParam}&api_key=${q(process.env.OPENALEX_API_KEY ?? "")}`,
      );
      return r.results.map((w) => ({
        title: w.display_name,
        year: w.publication_year,
        authors: w.authorships.slice(0, 5).map((a) => a.author.display_name),
        venue: w.primary_location?.source?.display_name ?? null,
        cited_by: w.cited_by_count,
        doi: w.doi,
        open_access_url: w.open_access?.oa_url ?? null,
      }));
    },
  },
  {
    slug: "arxiv.search",
    name: "arXiv paper search",
    kind: "api",
    category: "science",
    summary: "Search arXiv preprints: titles, authors, abstracts, PDF links.",
    description: "Queries the arXiv API (all fields). Newest submissions first by default.",
    priceMicros: PRICE.basic,
    upstream: "arXiv",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        sort: { type: "string", enum: ["submittedDate", "relevance"], default: "submittedDate" },
        limit: limit(25, 5),
      },
      required: ["query"],
    },
    example: { query: "tool use language model agents", limit: 3 },
    async run({ query, sort, limit }) {
      const xml = await getText(
        `https://export.arxiv.org/api/query?search_query=all:${q(String(query))}&sortBy=${sort}&sortOrder=descending&max_results=${limit}`,
      );
      return xml
        .split("<entry>")
        .slice(1)
        .map((e) => ({
          title: xmlTag(e, "title").replace(/\s+/g, " "),
          authors: [...e.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => m[1].trim()).slice(0, 6),
          published: xmlTag(e, "published"),
          summary: xmlTag(e, "summary").replace(/\s+/g, " ").slice(0, 800),
          url: xmlTag(e, "id"),
          pdf: e.match(/<link[^>]*title="pdf"[^>]*href="([^"]+)"/)?.[1] ?? null,
        }));
    },
  },
  {
    slug: "crossref.works",
    name: "Crossref DOI search",
    kind: "api",
    category: "science",
    summary: "Look up published works and DOIs by bibliographic query.",
    description: "Crossref REST API. Good for resolving a citation string to a DOI.",
    priceMicros: PRICE.basic,
    upstream: "Crossref",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Title, author, or full citation" }, limit: limit(20, 5) },
      required: ["query"],
    },
    example: { query: "Attention is all you need Vaswani", limit: 3 },
    async run({ query, limit }) {
      const r = await getJson<{ message: { items: { DOI: string; title?: string[]; author?: { given?: string; family?: string }[]; "container-title"?: string[]; issued?: { "date-parts"?: number[][] }; "is-referenced-by-count"?: number; type: string }[] } }>(
        `https://api.crossref.org/works?query.bibliographic=${q(String(query))}&rows=${limit}`,
      );
      return r.message.items.map((i) => ({
        doi: i.DOI,
        title: i.title?.[0] ?? null,
        authors: (i.author ?? []).slice(0, 5).map((a) => [a.given, a.family].filter(Boolean).join(" ")),
        container: i["container-title"]?.[0] ?? null,
        year: i.issued?.["date-parts"]?.[0]?.[0] ?? null,
        cited_by: i["is-referenced-by-count"] ?? null,
        type: i.type,
        url: `https://doi.org/${i.DOI}`,
      }));
    },
  },
  {
    slug: "pubmed.search",
    name: "PubMed search",
    kind: "api",
    category: "science",
    summary: "Search biomedical literature in PubMed.",
    description: "NCBI E-utilities: esearch + esummary. Returns PMIDs, titles, journals, dates and authors.",
    priceMicros: PRICE.multi,
    upstream: "NCBI PubMed",
    requiresEnv: "NCBI_API_KEY",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, limit: limit(20, 5) },
      required: ["query"],
    },
    example: { query: "GLP-1 obesity trial", limit: 3 },
    async run({ query, limit }) {
      const base = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils";
      const s = await getJson<{ esearchresult: { idlist: string[] } }>(
        `${base}/esearch.fcgi?db=pubmed&retmode=json&sort=relevance&retmax=${limit}&term=${q(String(query))}&api_key=${q(process.env.NCBI_API_KEY ?? "")}`,
      );
      const ids = s.esearchresult.idlist;
      if (ids.length === 0) return [];
      const sum = await getJson<{ result: Record<string, { title: string; fulljournalname: string; pubdate: string; authors: { name: string }[] }> }>(
        `${base}/esummary.fcgi?db=pubmed&retmode=json&id=${ids.join(",")}&api_key=${q(process.env.NCBI_API_KEY ?? "")}`,
      );
      return ids.map((id) => {
        const d = sum.result[id];
        return {
          pmid: id,
          title: d?.title ?? null,
          journal: d?.fulljournalname ?? null,
          date: d?.pubdate ?? null,
          authors: (d?.authors ?? []).slice(0, 5).map((a) => a.name),
          url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
        };
      });
    },
  },
  {
    slug: "openlibrary.search",
    name: "Open Library book search",
    kind: "api",
    category: "search",
    summary: "Find books by title, author or subject with editions and ISBNs.",
    description: "Open Library search API from the Internet Archive.",
    priceMicros: PRICE.basic,
    upstream: "Open Library",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, limit: limit(20, 5) },
      required: ["query"],
    },
    example: { query: "the pragmatic programmer", limit: 3 },
    async run({ query, limit }) {
      const r = await getJson<{ docs: { title: string; author_name?: string[]; first_publish_year?: number; edition_count?: number; isbn?: string[]; key: string }[] }>(
        `https://openlibrary.org/search.json?q=${q(String(query))}&limit=${limit}&fields=title,author_name,first_publish_year,edition_count,isbn,key`,
      );
      return r.docs.map((d) => ({
        title: d.title,
        authors: d.author_name ?? [],
        first_published: d.first_publish_year ?? null,
        editions: d.edition_count ?? null,
        isbn: d.isbn?.[0] ?? null,
        url: `https://openlibrary.org${d.key}`,
      }));
    },
  },
  {
    slug: "stackoverflow.search",
    name: "Stack Overflow search",
    kind: "api",
    category: "dev",
    summary: "Find Stack Overflow questions with scores and accepted-answer status.",
    description: "Stack Exchange API advanced search on stackoverflow.com.",
    priceMicros: PRICE.basic,
    upstream: "Stack Exchange",
    requiresEnv: "STACKEXCHANGE_KEY",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, tagged: { type: "string", description: "Optional tags, semicolon-separated" }, limit: limit(30, 5) },
      required: ["query"],
    },
    example: { query: "next.js server actions", limit: 3 },
    async run({ query, tagged, limit }) {
      const tags = tagged ? `&tagged=${q(String(tagged))}` : "";
      const r = await getJson<{ items: { title: string; link: string; score: number; answer_count: number; is_answered: boolean; tags: string[]; creation_date: number }[] }>(
        `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&site=stackoverflow&pagesize=${limit}&q=${q(String(query))}${tags}&key=${q(process.env.STACKEXCHANGE_KEY ?? "")}`,
      );
      return r.items.map((i) => ({
        title: stripTags(i.title),
        url: i.link,
        score: i.score,
        answers: i.answer_count,
        answered: i.is_answered,
        tags: i.tags,
        asked_at: new Date(i.creation_date * 1000).toISOString(),
      }));
    },
  },
];
