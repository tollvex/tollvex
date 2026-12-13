import "server-only";
import { safeFetch, USER_AGENT } from "../net";
import { decodeEntities, getJson, getText, q, stripTags, UpstreamError, type BuiltinTool } from "./shared";

/*
 * Keyed research, reference, archive and podcast tools: CORE, Springer Nature (Meta, Open Access,
 * LifeScience), Merriam-Webster, DPLA, Europeana and Podcast Index.
 * Keys are read from process.env inside run() and are scrubbed from every output and error message.
 */

// ---------------------------------------------------------------------------------------------
// shared helpers
// ---------------------------------------------------------------------------------------------

function key(name: string): string {
  const v = process.env[name];
  if (!v) throw new UpstreamError(`${name} is not configured on this server`);
  return v;
}

const scrub = (msg: string, secrets: string[]) => secrets.reduce((m, s) => (s ? m.split(s).join("***") : m), msg);

/** Runs an upstream call and rethrows any failure with the keys removed from its message. */
async function guarded<T>(secrets: string[], fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new UpstreamError(scrub(msg, secrets));
  }
}

const clean = (s: unknown) => (typeof s === "string" ? decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() : "");
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).trimEnd()}…` : s);
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const uniq = <T>(a: T[]) => [...new Set(a)];
const isoDay = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const unixIso = (v: unknown) => (typeof v === "number" && v > 0 ? new Date(v * 1000).toISOString() : null);
const asArray = <T>(v: T | T[] | null | undefined): T[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);
const quote = (s: string) => (/[\s:"]/.test(s) ? `"${s.replace(/"/g, "")}"` : s);

/** Flattens nested string content (Springer OA abstracts arrive as {h1, p} objects). */
function flatText(v: unknown, skip = new Set(["h1", "title"])): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((x) => flatText(x, skip)).join(" ");
  if (v && typeof v === "object")
    return Object.entries(v)
      .filter(([k]) => !skip.has(k))
      .map(([, x]) => flatText(x, skip))
      .join(" ");
  return "";
}

// ---------------------------------------------------------------------------------------------
// CORE (core.ac.uk) — open-access research aggregator
// ---------------------------------------------------------------------------------------------

const CORE = "https://api.core.ac.uk/v3";
const CORE_ATTR = "Data: CORE (core.ac.uk), aggregating open-access research from repositories and journals. Each paper is under its own license; cite the original authors.";
const CORE_LIMITS = "Free CORE key: about 10 requests per minute (x-ratelimit headers); search returns at most 100 per page. No field-existence filters (`_exists_:`), no sort on search, PDF download endpoint not exposed here.";

type CoreWork = {
  id: number;
  title?: string;
  authors?: { name: string }[];
  abstract?: string | null;
  yearPublished?: number | string | null;
  publishedDate?: string | null;
  doi?: string | null;
  arxivId?: string | null;
  pubmedId?: string | null;
  documentType?: string | string[] | null;
  language?: { code: string; name: string } | null;
  publisher?: string | null;
  journals?: { title?: string; identifiers?: string[] }[];
  dataProviders?: { id: number; name: string }[];
  dataProvider?: { id: number; name: string };
  downloadUrl?: string | null;
  fullText?: string | null;
  links?: { type: string; url: string }[];
  citationCount?: number | null;
  fieldOfStudy?: string | null;
  outputs?: string[];
  references?: { title?: string; doi?: string | null; date?: string | null; raw?: string }[];
  sourceFulltextUrls?: string[];
};

function coreGet<T>(path: string, init: RequestInit = {}): Promise<T> {
  const k = key("CORE_API_KEY");
  return guarded([k], () =>
    getJson<T>(`${CORE}/${path}`, {
      ...init,
      timeoutMs: 25_000,
      headers: { authorization: `Bearer ${k}`, ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers as Record<string, string>) },
    }),
  );
}

function shapeCore(w: CoreWork, entity: "works" | "outputs", abstractChars = 600) {
  const doc = asArray(w.documentType).filter(Boolean);
  const link = (t: string) => w.links?.find((l) => l.type === t)?.url ?? null;
  return {
    core_id: w.id,
    entity: entity === "works" ? "work" : "output",
    title: clean(w.title),
    authors: uniq((w.authors ?? []).map((a) => a.name.trim()).filter(Boolean)).slice(0, 25),
    year: num(w.yearPublished),
    published: isoDay(w.publishedDate),
    document_type: doc.length ? doc.join(", ") : null,
    language: w.language?.name ?? null,
    publisher: w.publisher || null,
    journal: w.journals?.[0]?.title ?? null,
    doi: w.doi ? w.doi.replace(/\.$/, "") : null,
    arxiv_id: w.arxivId ?? null,
    pubmed_id: w.pubmedId ?? null,
    citation_count: w.citationCount ?? null,
    abstract: w.abstract ? cut(clean(w.abstract), abstractChars) : null,
    has_full_text: !!(w.fullText && w.fullText.length > 0) || !!w.downloadUrl,
    download_url: w.downloadUrl || null,
    reader_url: link("reader"),
    source_urls: (w.sourceFulltextUrls ?? []).slice(0, 3),
    data_providers: w.dataProviders ? w.dataProviders.map((d) => d.name) : w.dataProvider ? [w.dataProvider.name] : [],
    output_ids: (w.outputs ?? []).map((u) => Number(u.split("/").pop())).filter(Number.isFinite),
    url: `https://core.ac.uk/${entity === "works" ? "works" : "outputs"}/${w.id}`,
  };
}

function coreQuery(i: Record<string, unknown>): string {
  const parts: string[] = [];
  if (i.query) parts.push(`(${String(i.query)})`);
  if (i.author) parts.push(`authors:${quote(String(i.author))}`);
  if (i.title) parts.push(`title:${quote(String(i.title))}`);
  if (i.doi) parts.push(`doi:"${String(i.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")}"`);
  if (i.document_type) {
    // On outputs documentType is a list and CORE's index rejects an equality filter on it.
    if (i.entity === "outputs") throw new UpstreamError("document_type can only filter works, not outputs");
    parts.push(`documentType:${quote(String(i.document_type))}`);
  }
  if (i.year_from) parts.push(`yearPublished>=${Number(i.year_from)}`);
  if (i.year_to) parts.push(`yearPublished<=${Number(i.year_to)}`);
  if (!parts.length) throw new UpstreamError("give at least one of query, author, title, doi, document_type, year_from, year_to");
  return parts.join(" AND ");
}

const CORE_TOOLS: BuiltinTool[] = [
  {
    slug: "core.search",
    name: "CORE open-access paper search",
    kind: "data",
    category: "research",
    summary: "Search 300M+ open-access papers in CORE by keywords, author, title, year and document type.",
    description:
      "Searches CORE works (deduplicated papers) or outputs (individual repository copies). `query` accepts CORE's query language: field:value (title, authors, abstract, doi, documentType, publisher, yearPublished), AND/OR/NOT, quotes and ranges like yearPublished>=2020. Returns titles, authors, abstract excerpts, DOIs and full-text/PDF links. Use core.paper for full text.",
    upstream: "CORE",
    attribution: CORE_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: 'Free text or CORE syntax, e.g. "stabilizer codes" or title:"error correction" AND yearPublished>2015' },
        author: { type: "string" },
        title: { type: "string" },
        doi: { type: "string" },
        document_type: { type: "string", description: 'e.g. "research article", thesis, "conference paper", review, book, dataset, report' },
        year_from: { type: "integer", minimum: 1500, maximum: 2100 },
        year_to: { type: "integer", minimum: 1500, maximum: 2100 },
        entity: { type: "string", enum: ["works", "outputs"], default: "works", description: "works = deduplicated papers; outputs = each repository copy" },
        limit: { type: "integer", minimum: 1, maximum: 25, default: 5 },
        offset: { type: "integer", minimum: 0, maximum: 9900, default: 0 },
      },
    },
    example: { query: "quantum error correction", year_from: 2020, limit: 3 },
    requiresEnv: "CORE_API_KEY",
    cacheTtl: 3600,
    probe: { everyMinutes: 60 },
    limits: CORE_LIMITS,
    async run(i) {
      const entity = i.entity === "outputs" ? "outputs" : "works";
      const r = await coreGet<{ totalHits: number; results: CoreWork[] }>(
        `search/${entity}?q=${q(coreQuery(i))}&limit=${Number(i.limit)}&offset=${Number(i.offset)}&exclude=fullText,references`,
      );
      return { total: r.totalHits, offset: Number(i.offset), results: r.results.map((w) => shapeCore(w, entity, 500)) };
    },
  },
  {
    slug: "core.paper",
    name: "CORE paper with full text",
    kind: "data",
    category: "research",
    summary: "One CORE paper by CORE id or DOI: metadata, references and the extracted full text.",
    description:
      "Fetches a CORE work or output by id (or looks up a DOI) and returns metadata, the parsed reference list and the full text CORE extracted from the PDF. Full text is paged with `text_offset`/`max_chars` so long papers can be read in chunks.",
    upstream: "CORE",
    attribution: CORE_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer", description: "CORE id (from core.search)" },
        doi: { type: "string", description: "Used when id is not given" },
        entity: { type: "string", enum: ["works", "outputs"], default: "works" },
        include_full_text: { type: "boolean", default: true },
        text_offset: { type: "integer", minimum: 0, default: 0 },
        max_chars: { type: "integer", minimum: 500, maximum: 60000, default: 12000 },
        max_references: { type: "integer", minimum: 0, maximum: 200, default: 30 },
      },
    },
    example: { id: 5064997, max_chars: 2000, max_references: 5 },
    requiresEnv: "CORE_API_KEY",
    cacheTtl: 86400,
    probe: { everyMinutes: 120 },
    limits: CORE_LIMITS,
    async run(i) {
      const entity = i.entity === "outputs" ? "outputs" : "works";
      let w: CoreWork | undefined;
      if (i.id) w = await coreGet<CoreWork>(`${entity}/${Number(i.id)}`);
      else if (i.doi) {
        const doi = String(i.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
        const r = await coreGet<{ results: CoreWork[] }>(`search/${entity}?q=${q(`doi:"${doi}"`)}&limit=5`);
        // Several CORE records can carry the same DOI (mis-harvested citations); prefer the best-attested one.
        const same = r.results.filter((x) => x.doi?.replace(/\.$/, "").toLowerCase() === doi.toLowerCase());
        w = same.sort((a, b) => (b.outputs?.length ?? 0) - (a.outputs?.length ?? 0) || (b.dataProviders?.length ?? 0) - (a.dataProviders?.length ?? 0))[0];
      } else throw new UpstreamError("give id or doi");
      if (!w) throw new UpstreamError("no CORE record for that DOI");
      const full = w.fullText ?? "";
      const off = Number(i.text_offset);
      const max = Number(i.max_chars);
      return {
        ...shapeCore(w, entity, 4000),
        field_of_study: w.fieldOfStudy ?? null,
        references: (w.references ?? []).slice(0, Number(i.max_references)).map((r) => ({
          title: clean(r.title).replace(/[,”"]+$/, "") || null,
          doi: r.doi ?? null,
          year: num(r.date?.slice(0, 4)),
          raw: r.raw ? cut(clean(r.raw), 300) : null,
        })),
        reference_count: w.references?.length ?? 0,
        full_text_chars: full.length,
        ...(i.include_full_text
          ? { text_offset: off, full_text: full.slice(off, off + max) || null, next_text_offset: off + max < full.length ? off + max : null }
          : {}),
      };
    },
  },
  {
    slug: "core.discover",
    name: "CORE open-access link finder",
    kind: "data",
    category: "research",
    summary: "Give a DOI, get a free legal full-text link from CORE's open-access discovery service if one exists.",
    description: "Uses CORE Discovery to find an open-access copy (repository PDF or reader page) of a paper identified by DOI.",
    upstream: "CORE",
    attribution: CORE_ATTR,
    inputSchema: { type: "object", properties: { doi: { type: "string" } }, required: ["doi"] },
    example: { doi: "10.1038/nature14539" },
    requiresEnv: "CORE_API_KEY",
    cacheTtl: 86400,
    probe: { everyMinutes: 180 },
    limits: CORE_LIMITS,
    async run({ doi }) {
      const d = String(doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").trim();
      const r = await coreGet<{ fullTextLink?: string | null; source?: string | null }>("discover", { method: "POST", body: JSON.stringify({ doi: d }) });
      let link = r.fullTextLink ?? null;
      // CORE wraps the link in a tracking redirect; hand back the real target.
      if (link) {
        try {
          const target = new URL(link).searchParams.get("url");
          if (target) link = target;
        } catch {
          /* keep as is */
        }
      }
      return { doi: d, found: !!link, full_text_url: link, source: r.source ?? null };
    },
  },
  {
    slug: "core.recommend",
    name: "CORE similar papers",
    kind: "data",
    category: "research",
    summary: "Find open-access papers similar to a piece of text (an abstract, title or paragraph).",
    description: "CORE's recommender: pass text (ideally an abstract) and optionally a DOI to exclude itself; returns similar open-access papers.",
    upstream: "CORE",
    attribution: CORE_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Abstract, title or any passage" },
        limit: { type: "integer", minimum: 1, maximum: 20, default: 5 },
      },
      required: ["text"],
    },
    example: { text: "stabilizer codes for quantum error correction", limit: 3 },
    requiresEnv: "CORE_API_KEY",
    cacheTtl: 3600,
    probe: { everyMinutes: 180 },
    limits: CORE_LIMITS,
    async run({ text, limit }) {
      const r = await coreGet<CoreWork[]>("recommend", { method: "POST", body: JSON.stringify({ text: String(text).slice(0, 5000), limit: Number(limit) }) });
      return { results: asArray(r).map((w) => shapeCore(w, "outputs", 400)) };
    },
  },
  {
    slug: "core.stats",
    name: "CORE research counts",
    kind: "data",
    category: "research",
    summary: "Count open-access papers matching a query, broken down by year, document type, publisher or field.",
    description: "Aggregates CORE works for a query: a year-by-year publication curve, the mix of document types, top publishers or fields of study.",
    upstream: "CORE",
    attribution: CORE_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "CORE query syntax allowed" },
        group_by: { type: "string", enum: ["year", "document_type", "publisher", "field_of_study"], default: "year" },
        top: { type: "integer", minimum: 1, maximum: 200, default: 30 },
      },
      required: ["query"],
    },
    example: { query: "microplastics", group_by: "year", top: 10 },
    requiresEnv: "CORE_API_KEY",
    cacheTtl: 86400,
    probe: { everyMinutes: 180 },
    limits: `${CORE_LIMITS} Grouping by language or data provider is not supported upstream.`,
    async run({ query, group_by, top }) {
      const field = { year: "yearPublished", document_type: "documentType", publisher: "publisher", field_of_study: "fieldOfStudy" }[String(group_by)] ?? "yearPublished";
      const r = await coreGet<{ aggregations: Record<string, Record<string, number> | []> }>("search/works/aggregate", {
        method: "POST",
        body: JSON.stringify({ q: String(query), aggregations: [field] }),
      });
      const agg = r.aggregations?.[field];
      let rows = Object.entries(Array.isArray(agg) ? {} : (agg ?? {})).map(([k, v]) => ({ value: k, count: Number(v) }));
      if (field === "yearPublished") {
        const thisYear = new Date().getUTCFullYear();
        rows = rows.filter((x) => Number(x.value) <= thisYear).sort((a, b) => Number(b.value) - Number(a.value));
      } else rows.sort((a, b) => b.count - a.count);
      return { query, group_by, buckets: rows.slice(0, Number(top)) };
    },
  },
  {
    slug: "core.sources",
    name: "CORE repositories and journals",
    kind: "data",
    category: "research",
    summary: "Look up the repositories (data providers) CORE harvests by name or id, or a journal by ISSN.",
    description: "type=data-provider: institutional/subject repositories with OAI-PMH endpoint, software, location and ROR id (search by name or get by id). type=journal: a journal by ISSN with title, publisher and subjects.",
    upstream: "CORE",
    attribution: CORE_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["data-provider", "journal"], default: "data-provider" },
        query: { type: "string", description: "Repository name to search for (data-provider only)" },
        id: { type: "string", description: "Data provider id, or journal ISSN (required for journal)" },
        limit: { type: "integer", minimum: 1, maximum: 25, default: 5 },
      },
    },
    example: { type: "data-provider", query: "caltech", limit: 3 },
    requiresEnv: "CORE_API_KEY",
    cacheTtl: 86400,
    probe: { everyMinutes: 240 },
    limits: `${CORE_LIMITS} Journal search by name is not offered (upstream takes ~2 minutes and returns ISSNs as titles); look journals up by ISSN.`,
    async run({ type, query, id, limit }) {
      type Prov = {
        id: number; name: string; openDoarId?: number; type?: string; software?: string | null; oaiPmhUrl?: string | null; homepageUrl?: string | null;
        location?: { countryCode?: string; latitude?: number; longitude?: number }; institutionName?: string | null; rorId?: string | null; createdDate?: string;
      };
      type Jour = { title?: string; identifiers?: string[]; publisher?: string | null; subjects?: string[] };
      const prov = (p: Prov) => ({
        id: p.id,
        name: p.name,
        type: p.type ?? null,
        institution: p.institutionName ?? null,
        country_code: p.location?.countryCode ? p.location.countryCode.toUpperCase() : null,
        latitude: p.location?.latitude || null,
        longitude: p.location?.longitude || null,
        software: p.software ?? null,
        oai_pmh_url: p.oaiPmhUrl ?? null,
        homepage: p.homepageUrl ?? null,
        opendoar_id: p.openDoarId || null,
        ror_id: p.rorId ?? null,
        harvested_since: isoDay(p.createdDate),
        url: `https://core.ac.uk/data-providers/${p.id}`,
      });
      const jour = (j: Jour) => ({ title: j.title ?? null, issns: j.identifiers ?? [], publisher: j.publisher ?? null, subjects: j.subjects ?? [] });
      if (type === "journal") {
        if (id) return { results: [jour(await coreGet<Jour>(`journals/issn:${q(String(id))}`))] };
        // CORE's journal search takes ~2 minutes and returns ISSNs as titles, so only ISSN lookup is offered.
        throw new UpstreamError("for journals give id = an ISSN (journal name search is not usable upstream)");
      }
      if (id) return { results: [prov(await coreGet<Prov>(`data-providers/${q(String(id))}`))] };
      if (!query) throw new UpstreamError("give query or id");
      const r = await coreGet<{ totalHits: number; results: Prov[] }>(`search/data-providers?q=${q(String(query))}&limit=${Number(limit)}`);
      return { total: r.totalHits, results: r.results.map(prov) };
    },
  },
];

// ---------------------------------------------------------------------------------------------
// Springer Nature — Meta API, Open Access API, LifeScience
// ---------------------------------------------------------------------------------------------

const SN = "https://api.springernature.com";
const SN_ATTR =
  "Metadata provided by Springer Nature via the Springer Nature API (dev.springernature.com). Abstracts and open-access full text are under each article's own license (mostly CC BY); link back to the article.";
const SN_PREMIUM = /\b(subject|year|journal|title|name|orgname|country|language|openaccess|volume|issue|number|pub|book|sort|excludeElements|topicalcollection|conference)\s*:/i;
const SN_LIMITS =
  "Free (basic) key: up to 25 records per call; premium-only constraints refused with 403 (subject:, year:, journal:, title:, name:, orgname:, country:, language:, openaccess:, volume:, issue:, pub:, book:, sort:). Year filtering is emulated with datefrom/dateto. Daily call cap per Springer's basic plan.";

type SnRecord = {
  contentType?: string;
  identifier?: string;
  language?: string;
  url?: { format: string; value: string }[];
  title?: string;
  creators?: { creator: string; ORCID?: string }[];
  publicationName?: string;
  doi?: string;
  publisherName?: string;
  publicationDate?: string;
  onlineDate?: string;
  coverDate?: string;
  publicationType?: string;
  issn?: string;
  eIssn?: string;
  isbn?: string;
  printIsbn?: string;
  electronicIsbn?: string;
  volume?: string;
  number?: string;
  startingPage?: string;
  endingPage?: string;
  "article-number"?: string;
  journalId?: string;
  openaccess?: string;
  openAccess?: string;
  abstract?: unknown;
  keyword?: string[];
  subjects?: string[];
  disciplines?: { term: string }[];
  genre?: string | string[];
  copyright?: string;
};
type SnFacet = { name: string; values: { value: string; count: string }[] };

/** Springer inlines formulas as $$TeX$$ followed by the MathML text split over lines; keep only the TeX. */
const snMath = (s: unknown) =>
  typeof s === "string"
    ? s.replace(/\$\$([^$]+)\$\$(?:\s*\n\s*\S{1,6}(?=\s*\n))*\s*/g, (_m, tex: string, off: number, all: string) => {
        const rest = all.slice(off + _m.length);
        return `${tex.trim()}${/^[-,.;:)]/.test(rest) || !rest ? "" : " "}`;
      })
    : s;

function shapeSn(r: SnRecord, abstractChars: number) {
  const doi = r.doi || r.identifier?.replace(/^doi:/, "") || null;
  const pages = r.startingPage ? `${r.startingPage}${r.endingPage && r.endingPage !== r.startingPage ? `-${r.endingPage}` : ""}` : null;
  const abs = clean(snMath(flatText(r.abstract)));
  return {
    doi,
    title: clean(snMath(r.title)),
    authors: (r.creators ?? []).map((c) => (c.ORCID ? { name: c.creator, orcid: c.ORCID } : { name: c.creator })),
    content_type: r.contentType ?? null,
    publication: r.publicationName ?? null,
    publication_type: r.publicationType ?? null,
    publisher: r.publisherName ?? null,
    published: isoDay(r.publicationDate),
    online: isoDay(r.onlineDate),
    volume: r.volume || null,
    issue: r.number || null,
    pages,
    article_number: r["article-number"] || null,
    issn: r.issn || null,
    eissn: r.eIssn || null,
    isbn: r.printIsbn || r.isbn || null,
    eisbn: r.electronicIsbn || null,
    journal_id: r.journalId || null,
    open_access: (r.openaccess ?? r.openAccess) === "true",
    language: r.language || null,
    genre: asArray(r.genre),
    keywords: uniq((r.keyword ?? []).map((k) => k.replace(/\s+/g, " ").trim()).filter((k) => k && !k.startsWith("-"))),
    subjects: uniq(r.subjects ?? []),
    disciplines: uniq((r.disciplines ?? []).map((d) => d.term)),
    abstract: abs ? cut(abs, abstractChars) : null,
    copyright: r.copyright ?? null,
    pdf_url: r.url?.find((u) => u.format === "pdf")?.value?.replace(/^http:/, "https:") ?? null,
    url: doi ? `https://doi.org/${doi}` : null,
  };
}

const SN_TOOLS: BuiltinTool[] = [
  {
    slug: "springer.search",
    name: "Springer Nature literature search",
    kind: "data",
    category: "research",
    summary: "Search Springer Nature journals and books (or only open-access content) with keyword, DOI, ISSN, ISBN, type and date filters plus facet counts.",
    description:
      "Queries the Springer Nature Meta API (all 16M+ articles and chapters) or, with open_access_only, the Open Access API. Supports free text with quotes and AND/OR/NOT, and the constraints allowed on the free plan: keyword:, doi:, issn:, isbn:, journalid:, type:Journal|Book, datefrom/dateto, onlinedatefrom/onlinedateto. `year` is turned into a date range. Facets give top subjects, keywords, journals, years, countries and types.",
    upstream: "Springer Nature",
    attribution: SN_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: 'Free text, e.g. "deep learning" AND graphene' },
        keyword: { type: "string", description: "Author keyword" },
        doi: { type: "string" },
        issn: { type: "string" },
        isbn: { type: "string" },
        journal_id: { type: "string", description: "Springer journal id, e.g. 453 for Algorithmica" },
        type: { type: "string", enum: ["any", "Journal", "Book"], default: "any" },
        year: { type: "integer", minimum: 1800, maximum: 2100 },
        date_from: { type: "string", description: "Publication date YYYY-MM-DD" },
        date_to: { type: "string", description: "Publication date YYYY-MM-DD" },
        online_from: { type: "string", description: "Online-first date YYYY-MM-DD" },
        online_to: { type: "string" },
        open_access_only: { type: "boolean", default: false },
        include_facets: { type: "boolean", default: false },
        start: { type: "integer", minimum: 1, default: 1 },
        limit: { type: "integer", minimum: 1, maximum: 25, default: 10 },
      },
    },
    example: { keyword: "graphene", year: 2025, limit: 3, include_facets: true },
    requiresEnv: "SPRINGER_META_API_KEY",
    requiresEnvAll: ["SPRINGER_OPENACCESS_API_KEY"],
    cacheTtl: 3600,
    probe: { everyMinutes: 60 },
    limits: SN_LIMITS,
    async run(i) {
      const parts: string[] = [];
      if (i.query) {
        if (SN_PREMIUM.test(String(i.query)))
          throw new UpstreamError("that query uses a constraint that is a premium Springer feature (subject/year/journal/title/name/country/language/openaccess/volume/issue/sort); use keyword, doi, issn, isbn, journal_id, type, year or date filters instead");
        parts.push(String(i.query));
      }
      if (i.keyword) parts.push(`keyword:${quote(String(i.keyword))}`);
      if (i.doi) parts.push(`doi:${String(i.doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")}`);
      if (i.issn) parts.push(`issn:${String(i.issn)}`);
      if (i.isbn) parts.push(`isbn:${String(i.isbn)}`);
      if (i.journal_id) parts.push(`journalid:${String(i.journal_id)}`);
      if (i.type && i.type !== "any") parts.push(`type:${String(i.type)}`);
      const from = i.date_from ? String(i.date_from) : i.year ? `${Number(i.year)}-01-01` : null;
      const to = i.date_to ? String(i.date_to) : i.year ? `${Number(i.year)}-12-31` : null;
      if (from) parts.push(`datefrom:${from}`);
      if (to) parts.push(`dateto:${to}`);
      if (i.online_from) parts.push(`onlinedatefrom:${String(i.online_from)}`);
      if (i.online_to) parts.push(`onlinedateto:${String(i.online_to)}`);
      if (!parts.length) throw new UpstreamError("give a query or at least one filter");
      const oa = !!i.open_access_only;
      const k = key(oa ? "SPRINGER_OPENACCESS_API_KEY" : "SPRINGER_META_API_KEY");
      const url = `${SN}/${oa ? "openaccess/json" : "meta/v2/json"}?q=${q(parts.join(" AND "))}&s=${Number(i.start)}&p=${Number(i.limit)}&api_key=${k}`;
      let r: { result?: { total: string; start: string }[]; records?: SnRecord[]; facets?: SnFacet[] };
      try {
        r = await guarded([k], () => getJson(url));
      } catch (e) {
        if (e instanceof Error && e.message === "not found") return { total: 0, start: Number(i.start), query: parts.join(" AND "), records: [] };
        if (e instanceof Error && /HTTP 403/.test(e.message)) throw new UpstreamError("Springer refused this as a premium feature on the free key");
        throw e;
      }
      const out: Record<string, unknown> = {
        total: Number(r.result?.[0]?.total ?? 0),
        start: Number(r.result?.[0]?.start ?? i.start),
        query: parts.join(" AND "),
        source: oa ? "open-access" : "meta",
        records: (r.records ?? []).map((x) => shapeSn(x, 700)),
      };
      if (i.include_facets)
        out.facets = Object.fromEntries((r.facets ?? []).map((f) => [f.name, f.values.slice(0, 10).map((v) => ({ value: v.value, count: Number(v.count) }))]));
      return out;
    },
  },
  {
    slug: "springer.fulltext",
    name: "Springer Nature open-access full text",
    kind: "data",
    category: "research",
    summary: "Full text of an open-access Springer Nature / BMC / Nature article by DOI, split into sections.",
    description:
      "Pulls the JATS XML of an open-access article from the Springer Nature Open Access API and returns title, license, abstract, section headings, figure captions, reference count and body text (paged with text_offset/max_chars). Only open-access content is available.",
    upstream: "Springer Nature",
    attribution: SN_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        doi: { type: "string" },
        text_offset: { type: "integer", minimum: 0, default: 0 },
        max_chars: { type: "integer", minimum: 500, maximum: 60000, default: 12000 },
      },
      required: ["doi"],
    },
    example: { doi: "10.1186/s40537-019-0197-0", max_chars: 1500 },
    requiresEnv: "SPRINGER_OPENACCESS_API_KEY",
    cacheTtl: 86400,
    probe: { everyMinutes: 180 },
    limits: `${SN_LIMITS} Full text only for open-access items; subscription articles return metadata only via springer.search.`,
    async run({ doi, text_offset, max_chars }) {
      const d = String(doi).replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").trim();
      const k = key("SPRINGER_OPENACCESS_API_KEY");
      let xml: string;
      try {
        xml = await guarded([k], () => getText(`${SN}/openaccess/jats?q=${q(`doi:${d}`)}&api_key=${k}`, { timeoutMs: 25_000 }));
      } catch (e) {
        if (e instanceof Error && e.message === "not found") throw new UpstreamError("not in the Springer Nature open-access corpus (unknown DOI or subscription-only)");
        throw e;
      }
      const article = xml.match(/<(article|book-part-wrapper)\b[\s\S]*<\/\1>/)?.[0];
      if (!article) throw new UpstreamError("not in the Springer Nature open-access corpus (unknown DOI or subscription-only)");
      const tag = (t: string, s = article) => s.match(new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)</${t}>`))?.[1] ?? "";
      const toText = (s: string) =>
        decodeEntities(
          s
            .replace(/<(table-wrap|fig|disp-formula|ref-list|supplementary-material)\b[\s\S]*?<\/\1>/g, " ")
            .replace(/<inline-formula\b[\s\S]*?<\/inline-formula>/g, "[formula]")
            .replace(/<title\b[^>]*>([\s\S]*?)<\/title>/g, "\n\n## $1\n")
            .replace(/<\/p>/g, "\n")
            .replace(/<[^>]+>/g, ""),
        )
          .replace(/[ \t]+/g, " ")
          .replace(/ *\n */g, "\n")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
      const body = tag("body");
      const text = toText(body);
      const off = Number(text_offset);
      const max = Number(max_chars);
      const meta = tag("article-meta") || tag("book-part-meta") || article;
      const authors = [...meta.matchAll(/<contrib\b[^>]*contrib-type="author"[^>]*>([\s\S]*?)<\/contrib>/g)]
        .map((m) => `${stripTags(tag("given-names", m[1]))} ${stripTags(tag("surname", m[1]))}`.trim())
        .filter(Boolean);
      const license = tag("license", meta);
      const pub = meta.match(/<pub-date\b[^>]*>([\s\S]*?)<\/pub-date>/)?.[1] ?? "";
      const y = stripTags(tag("year", pub));
      const mo = stripTags(tag("month", pub));
      const da = stripTags(tag("day", pub));
      return {
        doi: d,
        title: clean(tag("article-title", meta) || tag("title", meta)),
        journal: clean(tag("journal-title")) || null,
        authors: authors.slice(0, 40),
        published: y ? [y, mo && mo.padStart(2, "0"), mo && da && da.padStart(2, "0")].filter(Boolean).join("-") : null,
        license: license ? clean(license) || null : null,
        license_url: meta.match(/<license\b[^>]*xlink:href="([^"]+)"/)?.[1] ?? meta.match(/<ali:license_ref[^>]*>([^<]+)</)?.[1] ?? null,
        abstract: clean(tag("abstract", meta)).replace(/^Abstract\s+/, "") || null,
        keywords: [...meta.matchAll(/<kwd>([\s\S]*?)<\/kwd>/g)].map((m) => clean(m[1])).slice(0, 20),
        sections: [...body.matchAll(/<sec\b[^>]*>\s*(?:<label>[^<]*<\/label>\s*)?<title>([\s\S]*?)<\/title>/g)].map((m) => clean(m[1])).slice(0, 60),
        figures: [...article.matchAll(/<fig\b[^>]*>([\s\S]*?)<\/fig>/g)]
          .map((m) => ({ label: clean(tag("label", m[1])) || null, caption: cut(clean(tag("caption", m[1])), 400) }))
          .slice(0, 30),
        reference_count: (article.match(/<ref\b/g) ?? []).length,
        full_text_chars: text.length,
        text_offset: off,
        text: text.slice(off, off + max) || null,
        next_text_offset: off + max < text.length ? off + max : null,
        url: `https://doi.org/${d}`,
      };
    },
  },
  {
    slug: "springer.protocols",
    name: "Springer Nature life-science protocols",
    kind: "data",
    category: "research",
    summary: "Find lab protocols and methods (Nature Protocols, Springer Protocols) with the techniques, organisms, cell lines and antibodies they use.",
    description:
      "Springer Nature LifeScience metadata: filter by keyword, DOI, ISSN, ISBN, journal id and publication date range. Each result carries machine-extracted techniques, organisms, cell lines and antibodies, plus links to the protocol page and PDF.",
    upstream: "Springer Nature",
    attribution: SN_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        keyword: { type: "string", description: "e.g. CRISPR, organoid, western blot" },
        doi: { type: "string" },
        issn: { type: "string", description: "e.g. 1754-2189 (Nature Protocols)" },
        isbn: { type: "string" },
        journal_id: { type: "string" },
        date_from: { type: "string", description: "YYYY-MM-DD" },
        date_to: { type: "string", description: "YYYY-MM-DD" },
        page: { type: "integer", minimum: 1, default: 1 },
        limit: { type: "integer", minimum: 1, maximum: 10, default: 5 },
      },
    },
    example: { keyword: "CRISPR", date_from: "2024-01-01", limit: 3 },
    requiresEnv: "SPRINGER_LIFESCIENCE_API_KEY",
    cacheTtl: 3600,
    probe: { everyMinutes: 120 },
    limits:
      "Free key: page_size at most 10; at least one filter needed. Filters by technique, organism, cell line, antibody, title, journal name or year are premium (403); those annotations are still returned in results.",
    async run(i) {
      const body: Record<string, unknown> = { page: Number(i.page), page_size: Number(i.limit) };
      for (const f of ["keyword", "doi", "issn", "isbn", "journal_id", "date_from", "date_to"]) if (i[f]) body[f] = String(i[f]).trim();
      if (Object.keys(body).length === 2) throw new UpstreamError("give at least one of keyword, doi, issn, isbn, journal_id, date_from, date_to");
      const k = key("SPRINGER_LIFESCIENCE_API_KEY");
      type Ent = { version?: { entities: string[]; version_name: string }[] };
      type LsRec = {
        doi: string; title: string; source?: string; authors?: { firstName: string; middleName?: string; lastName: string }[]; publication_date?: string; onlineDate?: string;
        contentType?: string; keywords?: string[]; issn?: string; eIssn?: string; isbn?: string; eIsbn?: string; homePageUrl?: string; pdfLink?: string;
        technique?: Ent; organism?: Ent; celline?: Ent; antibody?: Ent;
      };
      const r = await guarded([k], () =>
        getJson<{ total: number; results: LsRec[] }>(`${SN}/lifescience/v1/metadata`, {
          method: "POST",
          headers: { api_key: k, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      const ents = (e?: Ent) => e?.version?.[e.version.length - 1]?.entities ?? [];
      return {
        total: r.total,
        page: Number(i.page),
        results: r.results.map((x) => ({
          doi: x.doi,
          title: clean(x.title),
          source: x.source ?? null,
          authors: (x.authors ?? []).map((a) => [a.firstName, a.middleName, a.lastName].filter(Boolean).join(" ")).slice(0, 25),
          published: isoDay(x.publication_date),
          online: isoDay(x.onlineDate),
          content_type: x.contentType ?? null,
          keywords: x.keywords ?? [],
          techniques: ents(x.technique),
          organisms: ents(x.organism),
          cell_lines: ents(x.celline),
          antibodies: ents(x.antibody),
          issn: x.issn || null,
          eissn: x.eIssn || null,
          isbn: x.isbn || null,
          url: x.homePageUrl || `https://doi.org/${x.doi}`,
          pdf_url: x.pdfLink || null,
        })),
      };
    },
  },
];

// ---------------------------------------------------------------------------------------------
// Merriam-Webster Collegiate Dictionary and Thesaurus
// ---------------------------------------------------------------------------------------------

const MW_ATTR =
  "Definitions from Merriam-Webster's Collegiate® Dictionary and Thesaurus, © Merriam-Webster, Inc. (merriam-webster.com). Show the Merriam-Webster name and link with the content; non-commercial use under the Merriam-Webster API terms.";
const MW_LIMITS = "Free non-commercial key: 1,000 queries per day per reference (Collegiate and Thesaurus keys are separate). Learner's, Medical, Spanish, Elementary/Intermediate/School dictionaries are not subscribed on these keys.";

/** Turns MW inline markup ({bc}, {it}, {sx|word||}, {d_link|word|id} ...) into plain text. */
function mwText(s: string): string {
  return s
    .replace(/\{bc\}/g, ": ")
    .replace(/\{ldquo\}/g, "“")
    .replace(/\{rdquo\}/g, "”")
    .replace(/\{p_br\}/g, "\n")
    .replace(/\{(?:a_link|d_link|i_link|et_link|mat|sx|dxt)\|([^|}]*)[^}]*\}/g, "$1")
    .replace(/\{(?:dx|dx_def|dx_ety|ma)\}[\s\S]*?\{\/(?:dx|dx_def|dx_ety|ma)\}/g, "")
    .replace(/\{\/?[a-z_]+\}/g, "")
    .replace(/\s+/g, " ")
    .replace(/^[:\s]+/, "")
    .trim();
}

function mwAudio(audio?: string): string | null {
  if (!audio) return null;
  const sub = audio.startsWith("bix") ? "bix" : audio.startsWith("gg") ? "gg" : /^[^a-z]/i.test(audio) ? "number" : audio[0];
  return `https://media.merriam-webster.com/audio/prons/en/us/mp3/${sub}/${audio}.mp3`;
}

type MwPr = { mw?: string; ipa?: string; sound?: { audio?: string } };
const mwProns = (prs?: MwPr[]) => (prs ?? []).map((p) => ({ written: p.mw ?? p.ipa ?? null, audio: mwAudio(p.sound?.audio) })).filter((p) => p.written || p.audio);

type MwSense = { sn?: string; sls?: string[]; lbs?: string[]; dt?: [string, unknown][]; sdsense?: { sd: string; dt?: [string, unknown][] } } & Record<string, unknown>;

/** Walks an MW `sseq` (sense sequence) and yields every sense with its number. */
function mwSenses(def: { vd?: string; sseq?: unknown[][] }[] | undefined): { verb_type: string | null; sense: MwSense }[] {
  const out: { verb_type: string | null; sense: MwSense }[] = [];
  for (const d of def ?? []) {
    const walk = (node: unknown) => {
      if (!Array.isArray(node)) return;
      if (typeof node[0] === "string") {
        const [t, v] = node as [string, unknown];
        if (t === "sense" || t === "sen") out.push({ verb_type: d.vd ?? null, sense: v as MwSense });
        else if (t === "bs") walk(["sense", (v as { sense: MwSense }).sense]);
        else if (t === "pseq") (v as unknown[]).forEach(walk);
        return;
      }
      node.forEach(walk);
    };
    (d.sseq ?? []).forEach(walk);
  }
  return out;
}

function mwDt(dt: [string, unknown][] | undefined, withExamples: boolean) {
  let text = "";
  const examples: string[] = [];
  const notes: string[] = [];
  for (const [t, v] of dt ?? []) {
    if (t === "text") {
      text += ` ${v as string}`;
    } else if (t === "vis") {
      if (withExamples) for (const e of v as { t: string }[]) examples.push(mwText(e.t));
    } else if (t === "uns") {
      for (const u of v as [string, unknown][][]) for (const [ut, uv] of u) if (ut === "text") notes.push(mwText(uv as string));
    } else if (t === "snote") {
      for (const [st, sv] of v as [string, unknown][]) if (st === "t") notes.push(mwText(sv as string));
    }
  }
  return { text: mwText(text), examples, notes };
}

async function mwFetch(ref: "collegiate" | "thesaurus", word: string): Promise<unknown[]> {
  const k = key(ref === "collegiate" ? "MW_DICTIONARY_KEY" : "MW_THESAURUS_KEY");
  const raw = await guarded([k], () => getText(`https://www.dictionaryapi.com/api/v3/references/${ref}/json/${q(word.trim().toLowerCase())}?key=${k}`));
  if (!raw.trim().startsWith("[")) throw new UpstreamError(`Merriam-Webster refused the request: ${scrub(raw, [k]).slice(0, 120)}`);
  return JSON.parse(raw) as unknown[];
}

const MW_TOOLS: BuiltinTool[] = [
  {
    slug: "mw.define",
    name: "Merriam-Webster dictionary",
    kind: "data",
    category: "utility",
    summary: "Merriam-Webster Collegiate definitions: numbered senses, examples, pronunciation with audio, etymology, first use date and inflections.",
    description:
      "Looks a word or phrase up in Merriam-Webster's Collegiate Dictionary. Returns each homograph (noun, verb ...) with numbered senses, usage labels, example sentences, pronunciations and MP3 audio links, inflections, etymology, date of first known use, run-on words, idioms, synonym discussions and illustration links. Misspellings return spelling suggestions instead.",
    upstream: "Merriam-Webster",
    attribution: MW_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        word: { type: "string" },
        max_entries: { type: "integer", minimum: 1, maximum: 10, default: 4 },
        include_examples: { type: "boolean", default: true },
        include_quotes: { type: "boolean", default: false, description: "Attributed usage quotations from published sources" },
      },
      required: ["word"],
    },
    example: { word: "serendipity", max_entries: 2 },
    requiresEnv: "MW_DICTIONARY_KEY",
    cacheTtl: 86400,
    probe: { everyMinutes: 180 },
    globalDailyLimit: 900,
    limits: MW_LIMITS,
    async run({ word, max_entries, include_examples, include_quotes }) {
      const data = await mwFetch("collegiate", String(word));
      if (data.length === 0) return { word, found: false, suggestions: [], entries: [] };
      if (typeof data[0] === "string") return { word, found: false, suggestions: data as string[], entries: [] };
      type MwEntry = {
        meta: { id: string; stems?: string[]; offensive?: boolean };
        hom?: number;
        hwi: { hw: string; prs?: MwPr[] };
        fl?: string;
        lbs?: string[];
        ins?: { il?: string; if?: string; ifc?: string; prs?: MwPr[] }[];
        vrs?: { vl?: string; va: string }[];
        def?: { vd?: string; sseq?: unknown[][] }[];
        cxs?: { cxl: string; cxtis: { cxt: string }[] }[];
        et?: [string, string][];
        date?: string;
        shortdef?: string[];
        uros?: { ure: string; fl: string; prs?: MwPr[] }[];
        dros?: { drp: string; def?: { sseq?: unknown[][] }[] }[];
        syns?: { pl?: string; pt?: [string, unknown][] }[];
        art?: { artid: string; capt?: string };
        quotes?: { t: string; aq?: { auth?: string; source?: string; aqdate?: string } }[];
      };
      const entries = (data as MwEntry[]).filter((e) => e?.meta).slice(0, Number(max_entries));
      return {
        word,
        found: true,
        entries: entries.map((e) => ({
          id: e.meta.id,
          headword: e.hwi.hw.replace(/\*/g, ""),
          syllables: e.hwi.hw.includes("*") ? e.hwi.hw.split("*") : null,
          homograph: e.hom ?? null,
          part_of_speech: e.fl ?? null,
          labels: e.lbs ?? [],
          offensive: !!e.meta.offensive,
          pronunciations: mwProns(e.hwi.prs),
          inflections: (e.ins ?? []).map((x) => ({ form: (x.if ?? x.ifc ?? "").replace(/\*/g, ""), label: x.il ?? null })).filter((x) => x.form),
          variants: (e.vrs ?? []).map((v) => (v.vl ? `${v.vl} ${v.va.replace(/\*/g, "")}` : v.va.replace(/\*/g, ""))),
          short_definitions: e.shortdef ?? [],
          senses: mwSenses(e.def).map(({ verb_type, sense }) => {
            const main = mwDt(sense.dt, !!include_examples);
            const sd = sense.sdsense ? mwDt(sense.sdsense.dt, !!include_examples) : null;
            return {
              number: sense.sn ?? null,
              ...(verb_type ? { verb_type } : {}),
              labels: [...(sense.lbs ?? []), ...(sense.sls ?? [])],
              definition: main.text + (sd ? `; ${sense.sdsense!.sd}: ${sd.text}` : ""),
              ...(include_examples ? { examples: [...main.examples, ...(sd?.examples ?? [])].slice(0, 4) } : {}),
              ...(main.notes.length ? { notes: main.notes } : {}),
            };
          }),
          cross_references: (e.cxs ?? []).map((c) => `${c.cxl} ${c.cxtis.map((t) => t.cxt.replace(/:\d+$/, "")).join(", ")}`),
          etymology: e.et ? mwText(e.et.filter(([t]) => t === "text").map(([, v]) => v).join(" ")) || null : null,
          first_known_use: e.date ? mwText(e.date) : null,
          run_ons: (e.uros ?? []).map((u) => ({ word: u.ure.replace(/\*/g, ""), part_of_speech: u.fl, pronunciations: mwProns(u.prs) })),
          phrases: (e.dros ?? []).map((d) => ({
            phrase: d.drp,
            definitions: mwSenses(d.def).map(({ sense }) => mwDt(sense.dt, false).text).filter(Boolean),
          })),
          synonym_discussion: (e.syns ?? []).map((s) => ({
            title: s.pl ?? null,
            text: mwText((s.pt ?? []).filter(([t]) => t === "text").map(([, v]) => v as string).join(" ")),
          })),
          illustration: e.art ? { url: `https://www.merriam-webster.com/assets/mw/static/art/dict/${e.art.artid}.gif`, caption: e.art.capt ? mwText(e.art.capt) : null } : null,
          ...(include_quotes
            ? { quotes: (e.quotes ?? []).slice(0, 5).map((x) => ({ text: mwText(x.t), author: x.aq?.auth ?? null, source: x.aq?.source ? mwText(x.aq.source) : null, date: x.aq?.aqdate ?? null })) }
            : {}),
          stems: e.meta.stems ?? [],
        })),
        source_url: `https://www.merriam-webster.com/dictionary/${q(String(word).trim())}`,
      };
    },
  },
  {
    slug: "mw.thesaurus",
    name: "Merriam-Webster thesaurus",
    kind: "data",
    category: "utility",
    summary: "Synonyms, antonyms, related and near-opposite words for each sense of a word, from Merriam-Webster's Collegiate Thesaurus.",
    description:
      "Looks a word up in Merriam-Webster's Collegiate Thesaurus and returns, per sense, the definition, an example, synonyms, related words, near antonyms, antonyms and synonymous phrases (with regional labels such as British). Misspellings return suggestions.",
    upstream: "Merriam-Webster",
    attribution: MW_ATTR,
    inputSchema: {
      type: "object",
      properties: { word: { type: "string" }, max_entries: { type: "integer", minimum: 1, maximum: 10, default: 3 } },
      required: ["word"],
    },
    example: { word: "happy", max_entries: 1 },
    requiresEnv: "MW_THESAURUS_KEY",
    cacheTtl: 86400,
    probe: { everyMinutes: 180 },
    globalDailyLimit: 900,
    limits: MW_LIMITS,
    async run({ word, max_entries }) {
      const data = await mwFetch("thesaurus", String(word));
      if (data.length === 0) return { word, found: false, suggestions: [], entries: [] };
      if (typeof data[0] === "string") return { word, found: false, suggestions: data as string[], entries: [] };
      type W = { wd: string; wsls?: string[] };
      const words = (lists: unknown) =>
        uniq(((lists as W[][] | undefined) ?? []).flat().map((w) => (w.wsls?.length ? `${w.wd} (${w.wsls.join(", ")})` : w.wd)));
      type ThEntry = { meta: { id: string; stems?: string[] }; hwi: { hw: string }; fl?: string; def?: { sseq?: unknown[][] }[]; shortdef?: string[] };
      const entries = (data as ThEntry[]).filter((e) => e?.meta).slice(0, Number(max_entries));
      return {
        word,
        found: true,
        entries: entries.map((e) => ({
          id: e.meta.id,
          headword: e.hwi.hw,
          part_of_speech: e.fl ?? null,
          senses: mwSenses(e.def).map(({ sense }) => {
            const dt = mwDt(sense.dt, true);
            return {
              number: sense.sn ?? null,
              definition: dt.text,
              example: dt.examples[0] ?? null,
              synonyms: words(sense.syn_list),
              related: words(sense.rel_list),
              phrases: words(sense.phrase_list),
              near_antonyms: words(sense.near_list),
              antonyms: words(sense.ant_list),
            };
          }),
          stems: e.meta.stems ?? [],
        })),
        source_url: `https://www.merriam-webster.com/thesaurus/${q(String(word).trim())}`,
      };
    },
  },
];

// ---------------------------------------------------------------------------------------------
// DPLA — Digital Public Library of America
// ---------------------------------------------------------------------------------------------

const DPLA = "https://api.dp.la/v2";
const DPLA_ATTR =
  "Metadata: Digital Public Library of America (dp.la), released CC0. Each item stays with its contributing institution under the rights statement shown with it; credit the data provider.";
const DPLA_LIMITS = "Free DPLA key: no published rate limit (fair use); up to 500 items per page. No collections endpoint (404) and no geographic radius filter on this API version.";

type DplaDoc = {
  id: string;
  dataProvider?: { name?: string } | string;
  provider?: { name?: string };
  isShownAt?: string;
  object?: string;
  iiifManifest?: string;
  rights?: string;
  rightsCategory?: string;
  sourceResource?: {
    title?: string | string[];
    creator?: string | string[];
    contributor?: string | string[];
    publisher?: string | string[];
    date?: { displayDate?: string; begin?: string; end?: string } | { displayDate?: string; begin?: string; end?: string }[];
    description?: string | string[];
    type?: string | string[];
    format?: string | string[];
    extent?: string | string[];
    subject?: { name: string }[];
    spatial?: { name?: string; coordinates?: string; country?: string; state?: string }[];
    language?: { name?: string }[];
    collection?: { title?: string } | { title?: string }[];
    rights?: string | string[];
    identifier?: string | string[];
  };
};

const DPLA_FILTERS: Record<string, string> = {
  title: "sourceResource.title",
  creator: "sourceResource.creator",
  subject: "sourceResource.subject.name",
  type: "sourceResource.type",
  state: "sourceResource.spatial.state",
  place: "sourceResource.spatial.name",
  language: "sourceResource.language.name",
  provider: "provider.name",
  institution: "dataProvider.name",
  collection: "sourceResource.collection.title",
  rights_category: "rightsCategory",
  date_after: "sourceResource.date.after",
  date_before: "sourceResource.date.before",
};

const DPLA_FILTER_PROPS = {
  title: { type: "string" as const },
  creator: { type: "string" as const },
  subject: { type: "string" as const },
  type: { type: "string" as const, enum: ["image", "text", "sound", "moving image", "physical object", "interactive resource", "dataset", "collection"] },
  state: { type: "string" as const, description: "US state, e.g. Maine" },
  place: { type: "string" as const, description: "Place name in item metadata" },
  language: { type: "string" as const, description: "e.g. English, French, Spanish" },
  provider: { type: "string" as const, description: 'Hub, e.g. "Smithsonian Institution"' },
  institution: { type: "string" as const, description: 'Contributing institution, e.g. "Boston Public Library"' },
  collection: { type: "string" as const },
  rights_category: {
    type: "string" as const,
    enum: ["Unlimited Re-Use", "Re-use With Conditions", "Re-use, No Modification", "Permission or Fair Use", "Unspecified Rights Status"],
  },
  date_after: { type: "string" as const, description: "YYYY or YYYY-MM-DD" },
  date_before: { type: "string" as const, description: "YYYY or YYYY-MM-DD" },
};

function dplaParams(i: Record<string, unknown>): string {
  const p: string[] = [];
  if (i.query) p.push(`q=${q(String(i.query))}`);
  for (const [k, field] of Object.entries(DPLA_FILTERS)) {
    if (i[k] === undefined || i[k] === "") continue;
    const v = String(i[k]);
    p.push(`${field}=${q(k.startsWith("date_") || !/\s|,/.test(v) ? v : `"${v.replace(/"/g, "")}"`)}`);
  }
  return p.join("&");
}

function shapeDpla(d: DplaDoc, full: boolean) {
  const s = d.sourceResource ?? {};
  const dates = asArray(s.date);
  const desc = asArray(s.description).map((x) => clean(x)).filter(Boolean);
  return {
    id: d.id,
    title: asArray(s.title)[0] ?? null,
    creators: asArray(s.creator),
    date: dates[0]?.displayDate ?? null,
    date_begin: dates[0]?.begin ?? null,
    date_end: dates[0]?.end ?? null,
    type: asArray(s.type),
    format: asArray(s.format).slice(0, 5),
    subjects: (s.subject ?? []).map((x) => x.name).slice(0, full ? 30 : 8),
    places: (s.spatial ?? []).map((x) => ({ name: x.name ?? null, coordinates: x.coordinates ?? null })).slice(0, full ? 20 : 3),
    language: (s.language ?? []).map((x) => x.name).filter(Boolean),
    description: full ? desc.slice(0, 8) : desc[0] ? cut(desc[0], 300) : null,
    ...(full
      ? {
          contributors: asArray(s.contributor),
          publisher: asArray(s.publisher),
          extent: asArray(s.extent),
          collections: asArray(s.collection).map((c) => c.title).filter(Boolean),
          identifiers: asArray(s.identifier).slice(0, 10),
          rights_statement: asArray(s.rights).join(" ") || null,
          iiif_manifest: d.iiifManifest ?? null,
        }
      : {}),
    provider: d.provider?.name ?? null,
    institution: typeof d.dataProvider === "string" ? d.dataProvider : (d.dataProvider?.name ?? null),
    rights: d.rights ?? null,
    rights_category: d.rightsCategory ?? null,
    image: d.object ?? null,
    url: d.isShownAt ?? null,
    dpla_url: `https://dp.la/item/${d.id}`,
  };
}

async function dplaGet<T>(path: string): Promise<T> {
  const k = key("DPLA_API_KEY");
  return guarded([k], () => getJson<T>(`${DPLA}/${path}${path.includes("?") ? "&" : "?"}api_key=${k}`));
}

const DPLA_TOOLS: BuiltinTool[] = [
  {
    slug: "dpla.search",
    name: "DPLA library & archive search",
    kind: "data",
    category: "search",
    summary: "Search 50M+ photos, books, maps, recordings and documents from US libraries, archives and museums, with rights info.",
    description:
      "Searches the Digital Public Library of America. Filter by title, creator, subject, type, US state, place, language, hub, contributing institution, collection, rights category and date range; sort by relevance, date or title. Each item links to the holding institution, a thumbnail and its rights statement.",
    upstream: "Digital Public Library of America",
    attribution: DPLA_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords; supports AND/OR/NOT, quotes and wildcards" },
        ...DPLA_FILTER_PROPS,
        sort: { type: "string", enum: ["relevance", "date_asc", "date_desc", "title"], default: "relevance" },
        page: { type: "integer", minimum: 1, maximum: 100, default: 1 },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    example: { query: "lighthouse", state: "Maine", type: "image", limit: 3 },
    requiresEnv: "DPLA_API_KEY",
    cacheTtl: 3600,
    probe: { everyMinutes: 30 },
    limits: DPLA_LIMITS,
    async run(i) {
      const params = dplaParams(i);
      if (!params) throw new UpstreamError("give a query or at least one filter");
      const sort = { date_asc: "&sort_by=sourceResource.date.begin&sort_order=asc", date_desc: "&sort_by=sourceResource.date.begin&sort_order=desc", title: "&sort_by=sourceResource.title" }[String(i.sort)] ?? "";
      const r = await dplaGet<{ count: number; docs: DplaDoc[] }>(`items?${params}${sort}&page=${Number(i.page)}&page_size=${Number(i.limit)}`);
      return { total: r.count, page: Number(i.page), items: r.docs.map((d) => shapeDpla(d, false)) };
    },
  },
  {
    slug: "dpla.item",
    name: "DPLA item record",
    kind: "data",
    category: "search",
    summary: "Full DPLA record for one item id: all titles, creators, subjects, places with coordinates, collections, rights and IIIF manifest.",
    description: "Fetches one Digital Public Library of America item by its 32-character id (from dpla.search or a dp.la/item URL).",
    upstream: "Digital Public Library of America",
    attribution: DPLA_ATTR,
    inputSchema: { type: "object", properties: { id: { type: "string", description: "DPLA id or https://dp.la/item/<id> URL" } }, required: ["id"] },
    example: { id: "c18efab436fc7b078657752d3dbcea12" },
    requiresEnv: "DPLA_API_KEY",
    cacheTtl: 86400,
    probe: { everyMinutes: 60 },
    limits: DPLA_LIMITS,
    async run({ id }) {
      const clean_id = String(id).trim().split("/").pop()!.replace(/[^a-f0-9]/gi, "");
      if (!clean_id) throw new UpstreamError("invalid DPLA id");
      const r = await dplaGet<{ count: number; docs: DplaDoc[] }>(`items/${clean_id}`);
      if (!r.docs?.[0]) throw new UpstreamError("not found");
      return shapeDpla(r.docs[0], true);
    },
  },
  {
    slug: "dpla.facets",
    name: "DPLA collection breakdown",
    kind: "data",
    category: "search",
    summary: "Count DPLA items for a search by type, institution, hub, rights, decade, state, subject, language, format, collection or creator.",
    description: "Runs a DPLA search with no items and returns facet counts, e.g. which institutions hold the most lighthouse photos, how many are free to reuse, or how items spread across decades.",
    upstream: "Digital Public Library of America",
    attribution: DPLA_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        ...DPLA_FILTER_PROPS,
        facets: {
          type: "array",
          description: "Any of: type, provider, institution, rights_category, decade, year, state, country, subject, language, format, collection",
          default: ["type", "institution", "rights_category", "decade"],
        },
        size: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    example: { query: "lighthouse", facets: ["institution", "rights_category", "decade"], size: 5 },
    requiresEnv: "DPLA_API_KEY",
    cacheTtl: 86400,
    probe: { everyMinutes: 120 },
    limits: DPLA_LIMITS,
    async run(i) {
      const map: Record<string, string> = {
        type: "sourceResource.type", provider: "provider.name", institution: "dataProvider.name", rights_category: "rightsCategory", decade: "sourceResource.date.begin",
        year: "sourceResource.date.begin", state: "sourceResource.spatial.state", country: "sourceResource.spatial.country", subject: "sourceResource.subject.name",
        language: "sourceResource.language.name", format: "sourceResource.format", collection: "sourceResource.collection.title",
      };
      const wanted = asArray(i.facets as string[] | string).map(String).filter((f) => map[f]);
      if (!wanted.length) throw new UpstreamError(`facets must include at least one of: ${Object.keys(map).join(", ")}`);
      const params = dplaParams(i);
      if (!params) throw new UpstreamError("give a query or at least one filter");
      const size = Number(i.size);
      const fields = uniq(wanted.map((f) => map[f]));
      type Facet = { _type: string; terms?: { term: string; count: number }[]; entries?: { time: string; count: number }[] };
      const r = await dplaGet<{ count: number; facets: Record<string, Facet> }>(`items?${params}&page_size=0&facets=${fields.join(",")}&facet_size=${Math.max(size, 2)}`);
      const out: Record<string, { value: string; count: number }[]> = {};
      for (const f of wanted) {
        const fc = r.facets?.[map[f]];
        if (!fc) continue;
        if (fc.entries) {
          const years = fc.entries.map((e) => ({ year: Number(e.time.slice(0, 4)), count: e.count })).filter((e) => Number.isFinite(e.year));
          if (f === "decade") {
            const dec = new Map<number, number>();
            for (const e of years) dec.set(Math.floor(e.year / 10) * 10, (dec.get(Math.floor(e.year / 10) * 10) ?? 0) + e.count);
            out[f] = [...dec].sort((a, b) => b[1] - a[1]).slice(0, size).map(([d, c]) => ({ value: `${d}s`, count: c }));
          } else out[f] = years.sort((a, b) => b.count - a.count).slice(0, size).map((e) => ({ value: String(e.year), count: e.count }));
        } else out[f] = (fc.terms ?? []).slice(0, size).map((t) => ({ value: t.term, count: t.count }));
      }
      return { total: r.count, facets: out };
    },
  },
];

// ---------------------------------------------------------------------------------------------
// Europeana — European cultural heritage
// ---------------------------------------------------------------------------------------------

const EU = "https://api.europeana.eu";
const EU_ATTR =
  "Data: Europeana (europeana.eu). Metadata is CC0; each item's media is under the rights statement given with it (rights field). Credit the providing institution.";
const EU_LIMITS =
  "Personal key: 50,000 requests per hour (ratelimit-policy header). Search `start` paging is capped near 1,000 results; use cursor for deeper paging. Writing (galleries, annotations) needs user login and is not offered.";

type LangMap = Record<string, string[] | string> | undefined;
/** Picks the English value of an Europeana language map, else the default, else any. */
function pick(m: LangMap): string[] {
  if (!m) return [];
  const v = m.en ?? m.def ?? Object.values(m)[0];
  return asArray(v as string | string[]).filter((x) => typeof x === "string");
}
const notUri = (s: string) => !/^https?:\/\/|^#|^urn:/.test(s);
/** Every value of a language map, all languages. */
const allLangs = (m: LangMap) => (m ? Object.values(m).flatMap((v) => asArray(v as string | string[])) : []);
const uniqCi = (a: string[]) => a.filter((x, i) => a.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i);

async function euGet<T>(path: string): Promise<T> {
  const k = key("EUROPEANA_API_KEY");
  const r = await guarded([k], () => getJson<T>(`${EU}/${path}${path.includes("?") ? "&" : "?"}wskey=${k}`));
  // Europeana echoes the key back in several fields; never pass it on.
  return JSON.parse(scrub(JSON.stringify(r), [k])) as T;
}
const euId = (raw: string) => {
  const m = String(raw).trim().match(/(?:item|record\/v2)?\/?(\d+\/[^/?#.\s]+)(?:\.json)?/);
  if (!m) throw new UpstreamError("Europeana id should look like 90402/SK_C_251");
  return m[1];
};

type EuItem = {
  id: string;
  title?: string[];
  dcTitleLangAware?: LangMap;
  dcCreator?: string[];
  dcCreatorLangAware?: LangMap;
  dcDescriptionLangAware?: LangMap;
  year?: string[];
  type?: string;
  country?: string[];
  language?: string[];
  dataProvider?: string[];
  provider?: string[];
  rights?: string[];
  edmIsShownBy?: string[];
  edmIsShownAt?: string[];
  edmPreview?: string[];
  edmPlaceLabelLangAware?: LangMap;
  edmTimespanLabelLangAware?: LangMap;
  edmAgentLabelLangAware?: LangMap;
  edmConceptPrefLabelLangAware?: LangMap;
  dcTypeLangAware?: LangMap;
};

const EU_TOOLS: BuiltinTool[] = [
  {
    slug: "europeana.search",
    name: "Europeana cultural heritage search",
    kind: "data",
    category: "search",
    summary: "Search 50M+ artworks, books, photos, newspapers, recordings and 3D objects from European museums, libraries and archives.",
    description:
      "Searches Europeana. `query` supports who:, what:, where:, when:, title:, subject: fields, AND/OR/NOT and quotes. Filter by media type, reuse rights, providing country, language, institution, year range, has media/thumbnail, dominant colour and full-text (newspapers). Each item links to Europeana and the source institution with its rights statement.",
    upstream: "Europeana",
    attribution: EU_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: 'e.g. vermeer, who:"Rembrandt", where:Paris AND what:poster' },
        type: { type: "string", enum: ["any", "IMAGE", "TEXT", "SOUND", "VIDEO", "3D"], default: "any" },
        reusability: { type: "string", enum: ["any", "open", "restricted", "permission"], default: "any", description: "open = public domain / CC0 / CC BY / CC BY-SA" },
        country: { type: "string", description: "Providing country in English, e.g. Netherlands" },
        language: { type: "string", description: "Two-letter metadata language, e.g. nl" },
        institution: { type: "string", description: "Data provider name, e.g. Rijksmuseum" },
        year_from: { type: "integer" },
        year_to: { type: "integer" },
        has_media: { type: "boolean", default: false },
        has_thumbnail: { type: "boolean", default: false },
        colour: { type: "string", description: "Dominant colour as hex, e.g. #F4A460 (images only)" },
        full_text_only: { type: "boolean", default: false, description: "Only items with searchable full text (newspapers, books)" },
        sort: { type: "string", enum: ["relevance", "newest_added", "recently_updated", "completeness", "random"], default: "relevance" },
        rows: { type: "integer", minimum: 1, maximum: 50, default: 10 },
        start: { type: "integer", minimum: 1, maximum: 1000, default: 1 },
        cursor: { type: "string", description: 'Deep paging: "*" for the first page, then next_cursor' },
      },
      required: ["query"],
    },
    example: { query: "vermeer", type: "IMAGE", reusability: "open", rows: 3 },
    requiresEnv: "EUROPEANA_API_KEY",
    cacheTtl: 3600,
    probe: { everyMinutes: 30 },
    limits: EU_LIMITS,
    async run(i) {
      const p = [`query=${q(String(i.query))}`, `rows=${Number(i.rows)}`, "profile=rich"];
      const qf: string[] = [];
      if (i.type && i.type !== "any") qf.push(`TYPE:${String(i.type)}`);
      if (i.country) qf.push(`COUNTRY:"${String(i.country)}"`);
      if (i.language) qf.push(`LANGUAGE:${String(i.language).toLowerCase()}`);
      if (i.institution) qf.push(`DATA_PROVIDER:"${String(i.institution)}"`);
      if (i.year_from || i.year_to) qf.push(`YEAR:[${i.year_from ? Number(i.year_from) : "*"} TO ${i.year_to ? Number(i.year_to) : "*"}]`);
      for (const f of qf) p.push(`qf=${q(f)}`);
      if (i.reusability && i.reusability !== "any") p.push(`reusability=${String(i.reusability)}`);
      if (i.has_media) p.push("media=true");
      if (i.has_thumbnail) p.push("thumbnail=true");
      if (i.colour) p.push(`colourpalette=${q(String(i.colour).toUpperCase().replace(/^#?/, "#"))}`);
      if (i.full_text_only) p.push("text_fulltext=true");
      const sort = { newest_added: "timestamp_created+desc", recently_updated: "timestamp_update+desc", completeness: "COMPLETENESS+desc", random: "random" }[String(i.sort)];
      if (sort) p.push(`sort=${sort}`);
      if (i.cursor) p.push(`cursor=${q(String(i.cursor))}`);
      else p.push(`start=${Number(i.start)}`);
      const r = await euGet<{ totalResults: number; items?: EuItem[]; nextCursor?: string }>(`record/v2/search.json?${p.join("&")}`);
      return {
        total: r.totalResults,
        ...(i.cursor ? { next_cursor: r.nextCursor ?? null } : { start: Number(i.start) }),
        items: (r.items ?? []).map((x) => ({
          id: x.id.replace(/^\//, ""),
          title: pick(x.dcTitleLangAware)[0] ?? x.title?.[0] ?? null,
          creators: uniqCi([...pick(x.dcCreatorLangAware), ...(x.dcCreator ?? []), ...pick(x.edmAgentLabelLangAware)].filter(notUri)).slice(0, 5),
          year: x.year?.[0] ? Number(x.year[0]) : null,
          date_label: allLangs(x.edmTimespanLabelLangAware).find((t) => /^\d/.test(t)) ?? allLangs(x.edmTimespanLabelLangAware).find((t) => /\d/.test(t)) ?? null,
          type: x.type ?? null,
          object_type: pick(x.dcTypeLangAware).filter(notUri)[0] ?? null,
          description: pick(x.dcDescriptionLangAware)[0] ? cut(clean(pick(x.dcDescriptionLangAware)[0]), 300) : null,
          places: pick(x.edmPlaceLabelLangAware).slice(0, 3),
          concepts: pick(x.edmConceptPrefLabelLangAware).slice(0, 5),
          country: x.country?.[0] ?? null,
          language: x.language?.[0] ?? null,
          institution: x.dataProvider?.[0] ?? null,
          aggregator: x.provider?.[0] ?? null,
          rights: x.rights?.[0] ?? null,
          image: x.edmIsShownBy?.[0] ?? null,
          thumbnail: x.edmPreview?.[0] ?? null,
          source_url: x.edmIsShownAt?.[0] ?? null,
          url: `https://www.europeana.eu/item${x.id}`,
        })),
      };
    },
  },
  {
    slug: "europeana.record",
    name: "Europeana item record",
    kind: "data",
    category: "search",
    summary: "Full Europeana record: titles, descriptions, creators with life dates, dates, materials, dimensions, subjects, places, media files and rights.",
    description:
      "Fetches one Europeana item by id (e.g. 90402/SK_C_251 or a europeana.eu/item URL). Merges the provider and Europeana proxies into clean English-first fields, resolves agents, concepts, places and time spans, lists web resources (MIME type, size, dimensions, dominant colours) and gives the IIIF manifest and a ready-made attribution line.",
    upstream: "Europeana",
    attribution: EU_ATTR,
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    example: { id: "90402/SK_C_251" },
    requiresEnv: "EUROPEANA_API_KEY",
    cacheTtl: 86400,
    probe: { everyMinutes: 60 },
    limits: EU_LIMITS,
    async run({ id }) {
      const rid = euId(String(id));
      type Ctx = { about: string; prefLabel?: LangMap; begin?: LangMap; end?: LangMap; latitude?: LangMap; longitude?: LangMap } & Record<string, unknown>;
      type Proxy = Record<string, LangMap> & { europeanaProxy?: boolean; edmType?: string };
      type WebRes = { about: string; ebucoreHasMimeType?: string; ebucoreFileByteSize?: number; ebucoreWidth?: number; ebucoreHeight?: number; edmComponentColor?: string[]; textAttributionSnippet?: string; webResourceEdmRights?: LangMap; dctermsIsReferencedBy?: string[] };
      type Obj = {
        about: string; type?: string; proxies: Proxy[]; agents?: Ctx[]; concepts?: Ctx[]; places?: Ctx[]; timespans?: Ctx[]; organizations?: Ctx[];
        aggregations?: { edmIsShownAt?: string; edmIsShownBy?: string; edmRights?: LangMap; edmDataProvider?: LangMap; edmProvider?: LangMap; webResources?: WebRes[] }[];
        europeanaAggregation?: { edmCountry?: LangMap; edmLanguage?: LangMap; edmPreview?: string; edmRights?: LangMap };
        timestamp_created?: string; timestamp_update?: string; europeanaCompleteness?: number;
      };
      const r = await euGet<{ object: Obj }>(`record/v2/${rid}.json`);
      const o = r.object;
      const prov = o.proxies.find((p) => !p.europeanaProxy) ?? o.proxies[0];
      const eur = o.proxies.find((p) => p.europeanaProxy);
      const field = (f: string) => uniq([...pick(prov?.[f]), ...pick(eur?.[f])]);
      const ctxLabel = new Map<string, string>();
      for (const c of [...(o.agents ?? []), ...(o.concepts ?? []), ...(o.places ?? []), ...(o.timespans ?? []), ...(o.organizations ?? [])])
        if (pick(c.prefLabel)[0]) ctxLabel.set(c.about, pick(c.prefLabel)[0]);
      const resolve = (vals: string[]) => uniqCi(vals.map((v) => ctxLabel.get(v) ?? v).filter(notUri));
      const agg = o.aggregations?.[0];
      const label = (m: LangMap) => resolve(pick(m))[0] ?? pick(m)[0] ?? null;
      return {
        id: rid,
        type: o.type ?? null,
        titles: field("dcTitle"),
        alternative_titles: field("dctermsAlternative"),
        descriptions: field("dcDescription").map((d) => cut(clean(d), 1500)).slice(0, 5),
        creators: (o.agents ?? []).map((a) => ({
          name: pick(a.prefLabel)[0] ?? null,
          born: pick(a.begin)[0] ?? pick(a.rdaGr2DateOfBirth as LangMap).find((x) => /\d/.test(x)) ?? null,
          died: pick(a.end)[0] ?? pick(a.rdaGr2DateOfDeath as LangMap).find((x) => /\d/.test(x)) ?? null,
          info: pick(a.rdaGr2BiographicalInformation as LangMap)[0] ?? null,
          uri: a.about,
        })),
        creator_names: resolve([...pick(prov?.dcCreator), ...pick(prov?.dcContributor)]),
        dates: uniq([...field("dctermsCreated"), ...field("dcDate"), ...field("dctermsIssued")].filter(notUri)),
        year: pick(eur?.year)[0] ? Number(pick(eur?.year)[0]) : null,
        object_types: resolve(field("dcType")),
        materials: resolve([...field("dcFormat"), ...field("dctermsMedium")]),
        dimensions: field("dctermsExtent"),
        subjects: resolve(field("dcSubject")).slice(0, 20),
        concepts: (o.concepts ?? []).map((c) => pick(c.prefLabel)[0]).filter(Boolean).slice(0, 20),
        places: (o.places ?? []).map((p) => ({ name: pick(p.prefLabel)[0] ?? null, latitude: num(pick(p.latitude)[0]), longitude: num(pick(p.longitude)[0]) })),
        spatial: resolve(field("dctermsSpatial")),
        time_spans: (o.timespans ?? []).map((t) => ({ label: pick(t.prefLabel)[0] ?? null, begin: pick(t.begin)[0] ?? null, end: pick(t.end)[0] ?? null })),
        identifiers: field("dcIdentifier").slice(0, 10),
        language: pick(o.europeanaAggregation?.edmLanguage)[0] ?? null,
        country: pick(o.europeanaAggregation?.edmCountry)[0] ?? null,
        institution: label(agg?.edmDataProvider),
        aggregator: label(agg?.edmProvider),
        rights: pick(agg?.edmRights)[0] ?? pick(o.europeanaAggregation?.edmRights)[0] ?? null,
        media: (agg?.webResources ?? [])
          .filter((w) => w.ebucoreHasMimeType && w.ebucoreHasMimeType !== "text/html")
          .slice(0, 20)
          .map((w) => ({
            url: w.about,
            mime_type: w.ebucoreHasMimeType ?? null,
            bytes: w.ebucoreFileByteSize || null,
            width: w.ebucoreWidth ?? null,
            height: w.ebucoreHeight ?? null,
            colours: w.edmComponentColor ?? [],
            rights: pick(w.webResourceEdmRights)[0] ?? null,
          })),
        attribution_line: agg?.webResources?.find((w) => w.textAttributionSnippet)?.textAttributionSnippet ?? null,
        iiif_manifest: agg?.webResources?.flatMap((w) => w.dctermsIsReferencedBy ?? []).find((u) => /iiif/.test(u)) ?? `https://iiif.europeana.eu/presentation/${rid}/manifest`,
        image: agg?.edmIsShownBy ?? null,
        thumbnail: o.europeanaAggregation?.edmPreview ?? null,
        source_url: agg?.edmIsShownAt ?? null,
        completeness: o.europeanaCompleteness ?? null,
        created: o.timestamp_created ?? null,
        updated: o.timestamp_update ?? null,
        url: `https://www.europeana.eu/item/${rid}`,
      };
    },
  },
  {
    slug: "europeana.facets",
    name: "Europeana collection breakdown",
    kind: "data",
    category: "search",
    summary: "Count Europeana items for a search by media type, country, institution, rights, year, language or reusability.",
    description: "Runs a Europeana search with zero rows and returns facet counts, e.g. which countries or museums hold the most items on a subject, or how many are openly reusable.",
    upstream: "Europeana",
    attribution: EU_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        facets: {
          type: "array",
          description: "Any of: TYPE, COUNTRY, DATA_PROVIDER, PROVIDER, RIGHTS, REUSABILITY, YEAR, LANGUAGE, MIME_TYPE, IMAGE_SIZE, COLOURPALETTE",
          default: ["TYPE", "COUNTRY", "DATA_PROVIDER", "REUSABILITY"],
        },
        size: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
      required: ["query"],
    },
    example: { query: "vermeer", facets: ["TYPE", "COUNTRY", "REUSABILITY"], size: 5 },
    requiresEnv: "EUROPEANA_API_KEY",
    cacheTtl: 86400,
    probe: { everyMinutes: 120 },
    limits: EU_LIMITS,
    async run({ query, facets, size }) {
      const allowed = ["TYPE", "COUNTRY", "DATA_PROVIDER", "PROVIDER", "RIGHTS", "REUSABILITY", "YEAR", "LANGUAGE", "MIME_TYPE", "IMAGE_SIZE", "COLOURPALETTE"];
      const want = asArray(facets as string[] | string).map((f) => String(f).toUpperCase()).filter((f) => allowed.includes(f));
      if (!want.length) throw new UpstreamError(`facets must include one of ${allowed.join(", ")}`);
      const n = Number(size);
      const r = await euGet<{ totalResults: number; facets?: { name: string; fields: { label: string; count: number }[] }[] }>(
        `record/v2/search.json?query=${q(String(query))}&rows=0&profile=facets&facet=${want.join(",")}&${want.map((f) => `f.${f}.facet.limit=${n}`).join("&")}`,
      );
      return {
        total: r.totalResults,
        facets: Object.fromEntries((r.facets ?? []).map((f) => [f.name, f.fields.slice(0, n).map((x) => ({ value: x.label, count: x.count }))])),
      };
    },
  },
  {
    slug: "europeana.entities",
    name: "Europeana named entities",
    kind: "data",
    category: "search",
    summary: "Europeana's linked-data authorities: people, places, concepts, time periods and institutions, with names in many languages and Wikidata links.",
    description:
      "mode=search finds entities by name; mode=suggest autocompletes a partial name; mode=get resolves an entity id such as agent/60404 or a data.europeana.eu URI. Returns labels, description, life dates, coordinates, homepages, sameAs links and how many Europeana items reference it.",
    upstream: "Europeana",
    attribution: EU_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["search", "suggest", "get"], default: "search" },
        query: { type: "string", description: "Name (search/suggest)" },
        id: { type: "string", description: "For get: agent/60404 or http://data.europeana.eu/agent/60404" },
        type: { type: "string", enum: ["any", "agent", "place", "concept", "timespan", "organization"], default: "any" },
        limit: { type: "integer", minimum: 1, maximum: 25, default: 5 },
      },
    },
    example: { mode: "search", query: "vermeer", type: "agent", limit: 2 },
    requiresEnv: "EUROPEANA_API_KEY",
    cacheTtl: 86400,
    probe: { everyMinutes: 120 },
    limits: EU_LIMITS,
    async run({ mode, query, id, type, limit }) {
      type Ent = Record<string, unknown> & { id: string; type: string; prefLabel?: Record<string, string>; altLabel?: Record<string, string[]>; isShownBy?: { id?: string; thumbnail?: string }; isAggregatedBy?: { recordCount?: number } };
      // Linked values arrive as {"@id": uri} or {id: uri}; hand back the URI.
      const ref = (v: unknown): string | null => {
        if (typeof v === "string") return v;
        if (!v || typeof v !== "object") return null;
        const o = v as Record<string, unknown>;
        return typeof o["@id"] === "string" ? o["@id"] : typeof o.id === "string" ? o.id : null;
      };
      const s1 = (v: unknown) => (Array.isArray(v) ? ref(v[0]) : ref(v));
      const en = (v: unknown) => {
        if (!v || typeof v !== "object" || Array.isArray(v) || "@id" in v || "id" in v) return s1(v);
        const m = v as Record<string, unknown>;
        return s1(m.en ?? m.def ?? Object.values(m)[0]);
      };
      const shape = (e: Ent, full: boolean) => ({
        id: e.id.replace("http://data.europeana.eu/", ""),
        uri: e.id,
        type: e.type,
        name: en(e.prefLabel),
        description: en(e.description) ?? en(e.biographicalInformation) ?? (Array.isArray(e.note) ? (e.note[0] as string) : en(e.note)),
        ...(full ? { names: e.prefLabel ?? {}, also_known_as: (e.altLabel?.en ?? []).slice(0, 15) } : {}),
        born: en(e.dateOfBirth) ?? en(e.begin),
        died: en(e.dateOfDeath) ?? en(e.end),
        birth_place: en(e.placeOfBirth),
        death_place: en(e.placeOfDeath),
        professions: asArray(e.professionOrOccupation as unknown[] | undefined).map(ref).filter((x): x is string => !!x).slice(0, 5),
        latitude: typeof e.lat === "number" ? e.lat : null,
        longitude: typeof e.long === "number" ? e.long : null,
        homepage: s1(e.homepage),
        same_as: asArray((e.sameAs ?? e.exactMatch) as string[] | undefined).slice(0, full ? 20 : 4),
        image: e.isShownBy?.id ?? null,
        item_count: e.isAggregatedBy?.recordCount ?? null,
        url: `https://www.europeana.eu/${{ Agent: "person", Place: "place", Concept: "topic", TimeSpan: "time", Organization: "organisation" }[e.type] ?? "collections"}/${e.id.split("/").pop()}`,
      });
      const t = type && type !== "any" ? `&type=${String(type)}` : "";
      if (mode === "get") {
        if (!id) throw new UpstreamError("give id, e.g. agent/60404");
        const m = String(id).match(/(agent|place|concept|timespan|organization)\/(?:base\/)?(\d+)/);
        if (!m) throw new UpstreamError("id should look like agent/60404");
        return shape(await euGet<Ent>(`entity/${m[1]}/${m[2]}.json`), true);
      }
      if (!query) throw new UpstreamError("give query");
      if (mode === "suggest") {
        const r = await euGet<{ total: number; items?: Ent[] }>(`entity/suggest?text=${q(String(query))}${t}`);
        return { total: r.total, results: (r.items ?? []).slice(0, Number(limit)).map((e) => shape(e, false)) };
      }
      const r = await euGet<{ partOf?: { total?: number }; total?: number; items?: Ent[] }>(`entity/search?query=${q(String(query))}${t}&pageSize=${Number(limit)}`);
      return { total: r.partOf?.total ?? r.total ?? 0, results: (r.items ?? []).map((e) => shape(e, false)) };
    },
  },
];

// ---------------------------------------------------------------------------------------------
// Podcast Index
// ---------------------------------------------------------------------------------------------

const PI = "https://api.podcastindex.org/api/1.0";
const PI_ATTR = "Data: Podcast Index (podcastindex.org), the open podcast directory. Audio, transcripts and artwork belong to each podcast's publisher.";
const PI_LIMITS =
  "Free key: no fixed quota (fair use). Search returns at most ~60 feeds per call. Write endpoints (add feed, hub notify) are not offered. Apple/iTunes passthrough endpoints are not used.";

async function piGet<T>(path: string): Promise<T> {
  const k = key("PODCASTINDEX_KEY");
  const s = key("PODCASTINDEX_SECRET");
  const date = String(Math.floor(Date.now() / 1000));
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(k + s + date));
  const auth = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return guarded([k, s, auth], () =>
    getJson<T>(`${PI}/${path}`, { headers: { "X-Auth-Key": k, "X-Auth-Date": date, Authorization: auth, "User-Agent": USER_AGENT } }),
  );
}

type PiFeed = {
  id: number; podcastGuid?: string; title: string; url: string; link?: string; description?: string; author?: string; ownerName?: string; image?: string; artwork?: string;
  language?: string; categories?: Record<string, string> | null; episodeCount?: number; newestItemPublishTime?: number; lastUpdateTime?: number; itunesId?: number | null;
  explicit?: boolean; medium?: string; dead?: number; trendScore?: number; funding?: { url: string; message: string }; value?: { model: { type: string }; destinations: unknown[] };
};
type PiEpisode = {
  id: number; title: string; link?: string; description?: string; guid?: string; datePublished?: number; enclosureUrl?: string; enclosureType?: string; enclosureLength?: number;
  duration?: number | null; explicit?: number; episode?: number | null; season?: number | null; episodeType?: string; image?: string; feedImage?: string; feedId?: number;
  feedTitle?: string; feedLanguage?: string; chaptersUrl?: string | null; transcriptUrl?: string | null; transcripts?: { url: string; type: string }[];
  persons?: { name: string; role?: string; group?: string; href?: string }[]; soundbite?: unknown; soundbites?: { startTime: number; duration: number; title?: string }[];
};

const shapeFeed = (f: PiFeed, full = false) => ({
  feed_id: f.id,
  guid: f.podcastGuid ?? null,
  title: f.title,
  author: f.author || f.ownerName || null,
  description: f.description ? cut(clean(f.description), full ? 2000 : 300) : null,
  language: f.language || null,
  categories: f.categories ? Object.values(f.categories) : [],
  medium: f.medium ?? null,
  episode_count: f.episodeCount ?? null,
  newest_episode: unixIso(f.newestItemPublishTime),
  ...(f.trendScore !== undefined ? { trend_score: f.trendScore } : {}),
  explicit: f.explicit ?? null,
  dead: f.dead ? true : false,
  itunes_id: f.itunesId ?? null,
  image: f.artwork || f.image || null,
  feed_url: f.url,
  website: f.link || null,
  ...(full ? { last_updated: unixIso(f.lastUpdateTime), funding: f.funding ?? null, value4value: f.value ? { type: f.value.model.type, recipients: f.value.destinations.length } : null } : {}),
  url: `https://podcastindex.org/podcast/${f.id}`,
});

const shapeEpisode = (e: PiEpisode, descChars = 400) => ({
  episode_id: e.id,
  title: e.title,
  published: unixIso(e.datePublished),
  duration_seconds: e.duration || null,
  season: e.season || null,
  episode: e.episode ?? null,
  type: e.episodeType ?? null,
  explicit: e.explicit === 1,
  description: e.description ? cut(clean(e.description), descChars) : null,
  audio_url: e.enclosureUrl ?? null,
  audio_type: e.enclosureType ?? null,
  transcripts: e.transcripts?.length ? e.transcripts.map((t) => ({ url: t.url, type: t.type })) : e.transcriptUrl ? [{ url: e.transcriptUrl, type: null }] : [],
  chapters_url: e.chaptersUrl ?? null,
  people: (e.persons ?? []).map((p) => ({ name: p.name, role: p.role ?? null })),
  feed_id: e.feedId ?? null,
  feed_title: e.feedTitle ?? null,
  image: e.image || e.feedImage || null,
  link: e.link || null,
  url: `https://podcastindex.org/podcast/${e.feedId}?episode=${e.id}`,
});

/** Transcript file (SRT, VTT, JSON, HTML or text) to plain text. */
function transcriptToText(body: string, type: string): string {
  if (/json/.test(type) || body.trim().startsWith("{")) {
    try {
      const j = JSON.parse(body) as { segments?: { body?: string; speaker?: string }[] };
      return (j.segments ?? []).map((s) => (s.speaker ? `${s.speaker}: ${s.body ?? ""}` : (s.body ?? ""))).join(" ").replace(/\s+/g, " ").trim();
    } catch {
      /* fall through */
    }
  }
  if (/html/.test(type) || /^\s*</.test(body)) return clean(body.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " "));
  return body
    .replace(/^WEBVTT.*$/m, "")
    .split(/\r?\n/)
    .filter((l) => l.trim() && !/^\d+$/.test(l.trim()) && !/-->/.test(l) && !/^NOTE\b/.test(l))
    .map((l) => l.replace(/<[^>]+>/g, "").trim())
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

const PI_TOOLS: BuiltinTool[] = [
  {
    slug: "podcastindex.search",
    name: "Podcast search",
    kind: "data",
    category: "media",
    summary: "Search 4.7M+ podcasts by keywords or title, find episodes featuring a person, or search music feeds.",
    description:
      "Searches the Podcast Index. mode=term matches title, author and owner; title matches titles only; person returns episodes where a person is host, guest or mentioned; music searches music-medium feeds; medium lists feeds declaring a podcast:medium such as audiobook or video. Optional filters for language-clean results and value-for-value (Lightning) feeds.",
    upstream: "Podcast Index",
    attribution: PI_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        mode: {
          type: "string",
          enum: ["term", "title", "person", "music", "medium"],
          default: "term",
          description: "medium: query is a podcast:medium value (music, audiobook, video, film, newsletter, blog) and lists feeds of that medium",
        },
        clean_only: { type: "boolean", default: false, description: "Exclude feeds marked explicit" },
        value_only: { type: "boolean", default: false, description: "Only value-for-value (Lightning) feeds" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
      required: ["query"],
    },
    example: { query: "history of rome", limit: 3 },
    requiresEnv: "PODCASTINDEX_KEY",
    requiresEnvAll: ["PODCASTINDEX_SECRET"],
    cacheTtl: 3600,
    probe: { everyMinutes: 30 },
    limits: PI_LIMITS,
    async run({ query, mode, clean_only, value_only, limit }) {
      const n = Number(limit);
      if (mode === "medium") {
        const m = String(query).trim().toLowerCase();
        const r = await piGet<{ feeds?: PiFeed[] }>(`podcasts/bymedium?medium=${q(m)}&max=${n}`);
        return { count: r.feeds?.length ?? 0, podcasts: (r.feeds ?? []).slice(0, n).map((f) => shapeFeed(f)) };
      }
      const path = { term: "search/byterm", title: "search/bytitle", person: "search/byperson", music: "search/music/byterm" }[String(mode)] ?? "search/byterm";
      const extra = `${clean_only ? "&clean" : ""}${value_only ? "&val=any" : ""}${mode === "title" ? "&similar" : ""}`;
      const r = await piGet<{ count: number; feeds?: PiFeed[]; items?: PiEpisode[] }>(`${path}?q=${q(String(query))}&max=${n}${extra}&fulltext`);
      if (mode === "person") return { count: r.items?.length ?? 0, episodes: (r.items ?? []).slice(0, n).map((e) => shapeEpisode(e, 300)) };
      return { count: r.feeds?.length ?? 0, podcasts: (r.feeds ?? []).slice(0, n).map((f) => shapeFeed(f)) };
    },
  },
  {
    slug: "podcastindex.podcast",
    name: "Podcast details",
    kind: "data",
    category: "media",
    summary: "One podcast by Podcast Index feed id, RSS URL, Apple Podcasts id or podcast GUID, with its latest episodes.",
    description: "Returns the feed's metadata (author, categories, language, episode count, funding and value-for-value info) and optionally its most recent episodes.",
    upstream: "Podcast Index",
    attribution: PI_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        feed_id: { type: "integer" },
        feed_url: { type: "string" },
        itunes_id: { type: "integer", description: "Apple Podcasts id" },
        guid: { type: "string", description: "podcast:guid" },
        episodes: { type: "integer", minimum: 0, maximum: 20, default: 5 },
      },
    },
    example: { feed_id: 920666, episodes: 2 },
    requiresEnv: "PODCASTINDEX_KEY",
    requiresEnvAll: ["PODCASTINDEX_SECRET"],
    cacheTtl: 3600,
    probe: { everyMinutes: 60 },
    limits: PI_LIMITS,
    async run({ feed_id, feed_url, itunes_id, guid, episodes }) {
      const path = feed_id
        ? `podcasts/byfeedid?id=${Number(feed_id)}`
        : feed_url
          ? `podcasts/byfeedurl?url=${q(String(feed_url))}`
          : itunes_id
            ? `podcasts/byitunesid?id=${Number(itunes_id)}`
            : guid
              ? `podcasts/byguid?guid=${q(String(guid))}`
              : null;
      if (!path) throw new UpstreamError("give feed_id, feed_url, itunes_id or guid");
      const r = await piGet<{ feed?: PiFeed | [] }>(path);
      const f = r.feed && !Array.isArray(r.feed) && r.feed.id ? r.feed : null;
      if (!f) throw new UpstreamError("podcast not found in Podcast Index");
      const n = Number(episodes);
      const eps = n > 0 ? await piGet<{ items?: PiEpisode[] }>(`episodes/byfeedid?id=${f.id}&max=${n}&fulltext`) : { items: [] };
      return { ...shapeFeed(f, true), latest_episodes: (eps.items ?? []).map((e) => shapeEpisode(e, 300)) };
    },
  },
  {
    slug: "podcastindex.episodes",
    name: "Podcast episodes",
    kind: "data",
    category: "media",
    summary: "Episodes of a podcast (by feed id, RSS URL, Apple id or GUID), or one episode by id, with audio, transcript and chapter links.",
    description:
      "Lists episodes newest-first, optionally only those published since a date. With episode_id returns that single episode. Each episode carries the audio file, duration, season/number, people (hosts, guests) and Podcasting 2.0 transcript and chapter URLs; pair with podcastindex.transcript to read one.",
    upstream: "Podcast Index",
    attribution: PI_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        episode_id: { type: "integer" },
        feed_id: { type: "integer" },
        feed_url: { type: "string" },
        itunes_id: { type: "integer" },
        guid: { type: "string", description: "podcast:guid of the show" },
        since: { type: "string", description: "Only episodes published after this ISO date" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 10 },
      },
    },
    example: { feed_id: 920666, limit: 2 },
    requiresEnv: "PODCASTINDEX_KEY",
    requiresEnvAll: ["PODCASTINDEX_SECRET"],
    cacheTtl: 3600,
    probe: { everyMinutes: 60 },
    limits: PI_LIMITS,
    async run({ episode_id, feed_id, feed_url, itunes_id, guid, since, limit }) {
      if (episode_id) {
        const r = await piGet<{ episode?: PiEpisode | [] }>(`episodes/byid?id=${Number(episode_id)}&fulltext`);
        const e = r.episode && !Array.isArray(r.episode) ? r.episode : null;
        if (!e) throw new UpstreamError("episode not found");
        return { episodes: [shapeEpisode(e, 4000)] };
      }
      const base = feed_id
        ? `episodes/byfeedid?id=${Number(feed_id)}`
        : feed_url
          ? `episodes/byfeedurl?url=${q(String(feed_url))}`
          : itunes_id
            ? `episodes/byitunesid?id=${Number(itunes_id)}`
            : guid
              ? `episodes/bypodcastguid?guid=${q(String(guid))}`
              : null;
      if (!base) throw new UpstreamError("give episode_id, feed_id, feed_url, itunes_id or guid");
      let sinceQ = "";
      if (since) {
        const t = Date.parse(String(since));
        if (Number.isNaN(t)) throw new UpstreamError("since must be an ISO date");
        sinceQ = `&since=${Math.floor(t / 1000)}`;
      }
      const r = await piGet<{ count: number; items?: PiEpisode[] }>(`${base}&max=${Number(limit)}${sinceQ}&fulltext`);
      return { count: r.items?.length ?? 0, episodes: (r.items ?? []).map((e) => shapeEpisode(e, 500)) };
    },
  },
  {
    slug: "podcastindex.transcript",
    name: "Podcast episode transcript",
    kind: "data",
    category: "media",
    summary: "Read the publisher-provided transcript (and chapters) of a podcast episode as plain text.",
    description:
      "Looks up an episode by id, downloads its Podcasting 2.0 transcript (SRT, WebVTT, JSON or HTML; plain text preferred) and returns clean text paged with text_offset/max_chars, plus chapter titles and start times when the feed publishes them. Only episodes whose publisher supplies a transcript have one.",
    upstream: "Podcast Index",
    attribution: PI_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        episode_id: { type: "integer" },
        include_chapters: { type: "boolean", default: true },
        text_offset: { type: "integer", minimum: 0, default: 0 },
        max_chars: { type: "integer", minimum: 500, maximum: 60000, default: 15000 },
      },
      required: ["episode_id"],
    },
    example: { episode_id: 64171109295, max_chars: 1000 },
    requiresEnv: "PODCASTINDEX_KEY",
    requiresEnvAll: ["PODCASTINDEX_SECRET"],
    cacheTtl: 86400,
    probe: { everyMinutes: 180, weight: 3 },
    limits: `${PI_LIMITS} Transcripts exist only when the publisher adds a podcast:transcript tag; files over 3 MB are skipped.`,
    async run({ episode_id, include_chapters, text_offset, max_chars }) {
      const r = await piGet<{ episode?: PiEpisode | [] }>(`episodes/byid?id=${Number(episode_id)}&fulltext`);
      const e = r.episode && !Array.isArray(r.episode) ? r.episode : null;
      if (!e) throw new UpstreamError("episode not found");
      const list = e.transcripts?.length ? e.transcripts : e.transcriptUrl ? [{ url: e.transcriptUrl, type: "" }] : [];
      const rank = (t: string) => (/plain/.test(t) ? 0 : /json/.test(t) ? 1 : /srt|vtt/.test(t) ? 2 : 3);
      const best = [...list].sort((a, b) => rank(a.type) - rank(b.type))[0];
      let text = "";
      if (best) {
        const res = await safeFetch(best.url, { headers: { "user-agent": USER_AGENT }, maxBytes: 3_000_000, timeoutMs: 20_000 }).catch((err: unknown) => {
          throw new UpstreamError(`could not download transcript: ${err instanceof Error ? err.message : String(err)}`);
        });
        if (res.status >= 400) throw new UpstreamError(`transcript host returned HTTP ${res.status}`);
        text = transcriptToText(res.body, best.type || res.headers.get("content-type") || "");
      }
      let chapters: { start_seconds: number; title: string }[] | null = null;
      if (include_chapters && e.chaptersUrl) {
        const c = await safeFetch(e.chaptersUrl, { headers: { "user-agent": USER_AGENT }, maxBytes: 1_000_000, timeoutMs: 10_000 }).catch(() => null);
        try {
          const j = c && c.status < 400 ? (JSON.parse(c.body) as { chapters?: { startTime: number; title?: string; toc?: boolean }[] }) : null;
          chapters = (j?.chapters ?? []).filter((x) => x.toc !== false).map((x) => ({ start_seconds: x.startTime, title: x.title ?? "" }));
        } catch {
          chapters = null;
        }
      }
      const off = Number(text_offset);
      const max = Number(max_chars);
      return {
        episode_id: e.id,
        title: e.title,
        published: unixIso(e.datePublished),
        has_transcript: !!best,
        transcript_url: best?.url ?? null,
        transcript_type: best?.type || null,
        transcript_chars: text.length,
        text_offset: off,
        text: text.slice(off, off + max) || null,
        next_text_offset: off + max < text.length ? off + max : null,
        chapters,
        audio_url: e.enclosureUrl ?? null,
      };
    },
  },
  {
    slug: "podcastindex.trending",
    name: "Trending podcasts",
    kind: "data",
    category: "media",
    summary: "Podcasts trending right now on the Podcast Index, filterable by language and category.",
    description: "Returns the current trending feeds with a trend score. Filter by language code (en, de ...), include or exclude categories (names or ids from podcastindex.categories) and recency of the latest episode.",
    upstream: "Podcast Index",
    attribution: PI_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        language: { type: "string", description: "e.g. en, es, de" },
        categories: { type: "string", description: "Comma list, e.g. History,Science" },
        exclude_categories: { type: "string" },
        since_hours: { type: "integer", minimum: 1, maximum: 720, description: "Only feeds with an episode in this many hours" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 10 },
      },
    },
    example: { language: "en", categories: "History", limit: 3 },
    requiresEnv: "PODCASTINDEX_KEY",
    requiresEnvAll: ["PODCASTINDEX_SECRET"],
    cacheTtl: 3600,
    probe: { everyMinutes: 60 },
    limits: PI_LIMITS,
    async run({ language, categories, exclude_categories, since_hours, limit }) {
      const p = [`max=${Number(limit)}`];
      if (language) p.push(`lang=${q(String(language))}`);
      if (categories) p.push(`cat=${q(String(categories))}`);
      if (exclude_categories) p.push(`notcat=${q(String(exclude_categories))}`);
      if (since_hours) p.push(`since=${Math.floor(Date.now() / 1000) - Number(since_hours) * 3600}`);
      const r = await piGet<{ feeds?: PiFeed[] }>(`podcasts/trending?${p.join("&")}`);
      const feeds = r.feeds ?? [];
      return { count: feeds.length, podcasts: feeds.map((f) => shapeFeed(f)) };
    },
  },
  {
    slug: "podcastindex.recent",
    name: "Newest podcast episodes and feeds",
    kind: "data",
    category: "media",
    summary: "What just happened in podcasting: newest episodes, recently updated feeds, newly added feeds, live episodes or soundbites.",
    description:
      "kind=episodes: the most recent episodes across the index (optionally excluding a word or limited to a language); feeds: feeds with new episodes; new_feeds: feeds just added to the index; live: episodes currently live-streaming; soundbites: recent publisher-marked highlight clips.",
    upstream: "Podcast Index",
    attribution: PI_ATTR,
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["episodes", "feeds", "new_feeds", "live", "soundbites"], default: "episodes" },
        language: { type: "string", description: "feeds only" },
        categories: { type: "string", description: "feeds only, comma list" },
        exclude_word: { type: "string", description: "episodes only: drop items whose title contains this" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 10 },
      },
    },
    example: { kind: "episodes", limit: 3 },
    requiresEnv: "PODCASTINDEX_KEY",
    requiresEnvAll: ["PODCASTINDEX_SECRET"],
    cacheTtl: 600,
    probe: { everyMinutes: 60 },
    limits: PI_LIMITS,
    async run({ kind, language, categories, exclude_word, limit }) {
      const n = Number(limit);
      if (kind === "feeds" || kind === "new_feeds") {
        const p = [`max=${n}`];
        if (language) p.push(`lang=${q(String(language))}`);
        if (categories) p.push(`cat=${q(String(categories))}`);
        const r = await piGet<{ feeds?: PiFeed[] }>(`${kind === "feeds" ? "recent/feeds" : "recent/newfeeds"}?${p.join("&")}`);
        return { kind, podcasts: (r.feeds ?? []).map((f) => shapeFeed(f)) };
      }
      if (kind === "soundbites") {
        type Sb = { enclosureUrl: string; title?: string; startTime: number; duration: number; episodeId: number; episodeTitle?: string; feedTitle?: string; feedId: number };
        const r = await piGet<{ items?: Sb[] }>(`recent/soundbites?max=${n}`);
        return {
          kind,
          soundbites: (r.items ?? []).map((s) => ({
            title: s.title || null,
            start_seconds: s.startTime,
            duration_seconds: s.duration,
            audio_url: s.enclosureUrl,
            episode_id: s.episodeId,
            episode_title: s.episodeTitle ?? null,
            feed_id: s.feedId,
            feed_title: s.feedTitle ?? null,
          })),
        };
      }
      const path = kind === "live" ? `episodes/live?max=${n}` : `recent/episodes?max=${n}${exclude_word ? `&excludeString=${q(String(exclude_word))}` : ""}&fulltext`;
      const r = await piGet<{ items?: PiEpisode[] }>(path);
      return { kind, episodes: (r.items ?? []).map((e) => shapeEpisode(e, 300)) };
    },
  },
  {
    slug: "podcastindex.categories",
    name: "Podcast categories and index stats",
    kind: "data",
    category: "media",
    summary: "The Podcast Index category list (ids and names for filters) and live totals: feeds, episodes, and how many published recently.",
    description: "Returns every category with its id, plus index statistics (total feeds and episodes, feeds with new episodes in the last 3/10/30/90 days).",
    upstream: "Podcast Index",
    attribution: PI_ATTR,
    inputSchema: { type: "object", properties: {} },
    example: {},
    requiresEnv: "PODCASTINDEX_KEY",
    requiresEnvAll: ["PODCASTINDEX_SECRET"],
    cacheTtl: 86400,
    probe: { everyMinutes: 240, weight: 2 },
    limits: PI_LIMITS,
    async run() {
      const [c, s] = await Promise.all([
        piGet<{ feeds?: { id: number; name: string }[] }>("categories/list"),
        piGet<{ stats?: Record<string, number> }>("stats/current").catch(() => ({ stats: undefined })),
      ]);
      const st = s.stats ?? {};
      return {
        stats: s.stats
          ? {
              feeds_total: st.feedCountTotal ?? null,
              episodes_total: st.episodeCountTotal ?? null,
              feeds_new_episodes_3d: st.feedsWithNewEpisodes3days ?? null,
              feeds_new_episodes_10d: st.feedsWithNewEpisodes10days ?? null,
              feeds_new_episodes_30d: st.feedsWithNewEpisodes30days ?? null,
              feeds_new_episodes_90d: st.feedsWithNewEpisodes90days ?? null,
            }
          : null,
        categories: (c.feeds ?? []).map((x) => ({ id: x.id, name: x.name })),
      };
    },
  },
];

export const RESEARCH_KEYED_TOOLS: BuiltinTool[] = [...CORE_TOOLS, ...SN_TOOLS, ...MW_TOOLS, ...DPLA_TOOLS, ...EU_TOOLS, ...PI_TOOLS];
