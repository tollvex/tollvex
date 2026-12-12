import "server-only";
import { getJson, q, stripTags, UpstreamError, type BuiltinTool } from "./shared";

/* ---------- SEC EDGAR (US public domain; fair access: identify the client, under 10 req/s) ---------- */

type Ticker = { cik: number; ticker: string; title: string };
let tickers: Promise<Ticker[]> | null = null;
/** SEC's ticker list (~800 KB), loaded once per isolate. */
function secTickers(): Promise<Ticker[]> {
  tickers ??= getJson<Record<string, { cik_str: number; ticker: string; title: string }>>("https://www.sec.gov/files/company_tickers.json", { timeoutMs: 20_000 })
    .then((o) => Object.values(o).map((t) => ({ cik: t.cik_str, ticker: t.ticker, title: t.title })))
    .catch((e) => {
      tickers = null;
      throw e;
    });
  return tickers;
}

const cik10 = (cik: number) => String(cik).padStart(10, "0");

/** Resolves a ticker, CIK or company name to one SEC registrant. */
async function findCompany(query: string): Promise<Ticker> {
  const s = query.trim();
  const list = await secTickers();
  if (/^\d{1,10}$/.test(s)) {
    const hit = list.find((t) => t.cik === Number(s));
    if (hit) return hit;
    return { cik: Number(s), ticker: "", title: "" };
  }
  const up = s.toUpperCase();
  const byTicker = list.find((t) => t.ticker === up);
  if (byTicker) return byTicker;
  const low = s.toLowerCase();
  const byName = list.find((t) => t.title.toLowerCase() === low) ?? list.find((t) => t.title.toLowerCase().startsWith(low)) ?? list.find((t) => t.title.toLowerCase().includes(low));
  if (!byName) throw new UpstreamError(`no SEC registrant matches "${s}"`);
  return byName;
}

type Submissions = {
  cik: string;
  name: string;
  tickers: string[];
  exchanges: string[];
  sic: string;
  sicDescription: string;
  category: string;
  fiscalYearEnd: string;
  stateOfIncorporation: string;
  website: string;
  addresses: { business?: { city?: string; stateOrCountry?: string } };
  filings: { recent: { accessionNumber: string[]; filingDate: string[]; reportDate: string[]; form: string[]; primaryDocument: string[]; primaryDocDescription: string[] } };
};

const submissions = (cik: number) => getJson<Submissions>(`https://data.sec.gov/submissions/CIK${cik10(cik)}.json`, { timeoutMs: 20_000 });

const company = { type: "string" as const, description: "Ticker (AAPL), CIK (320193) or company name" };

/** Concepts tried in order for each headline figure; companies tag the same idea differently. */
const FIGURES: Record<string, string[]> = {
  revenue: ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet", "RevenueFromContractWithCustomerIncludingAssessedTax"],
  net_income: ["NetIncomeLoss", "ProfitLoss"],
  operating_income: ["OperatingIncomeLoss"],
  total_assets: ["Assets"],
  total_liabilities: ["Liabilities"],
  stockholders_equity: ["StockholdersEquity"],
  cash: ["CashAndCashEquivalentsAtCarryingValue"],
  eps_diluted: ["EarningsPerShareDiluted"],
};

type Concept = { label: string; units: Record<string, { end: string; start?: string; val: number; fy: number; fp: string; form: string; filed: string }[]> };

export const GOV_TOOLS: BuiltinTool[] = [
  {
    slug: "sec.company",
    name: "SEC company lookup",
    kind: "data",
    category: "finance",
    summary: "US public company profile from SEC EDGAR: CIK, tickers, industry, fiscal year, recent filings.",
    description: "Look up a registrant by ticker, CIK or name. Data from SEC EDGAR (public domain).",
    upstream: "SEC EDGAR",
    attribution: "Data: U.S. Securities and Exchange Commission, EDGAR (public domain).",
    inputSchema: { type: "object", properties: { company }, required: ["company"] },
    example: { company: "AAPL" },
    async run({ company: c }) {
      const t = await findCompany(String(c));
      const s = await submissions(t.cik);
      const r = s.filings.recent;
      return {
        cik: Number(s.cik),
        name: s.name,
        tickers: s.tickers,
        exchanges: s.exchanges,
        industry: s.sicDescription || null,
        sic: s.sic || null,
        filer_category: s.category || null,
        fiscal_year_end: s.fiscalYearEnd ? `${s.fiscalYearEnd.slice(0, 2)}-${s.fiscalYearEnd.slice(2)}` : null,
        state_of_incorporation: s.stateOfIncorporation || null,
        hq: [s.addresses.business?.city, s.addresses.business?.stateOrCountry].filter(Boolean).join(", ") || null,
        website: s.website || null,
        latest_10k: r.form.findIndex((f) => f === "10-K") >= 0 ? r.filingDate[r.form.indexOf("10-K")] : null,
        latest_10q: r.form.findIndex((f) => f === "10-Q") >= 0 ? r.filingDate[r.form.indexOf("10-Q")] : null,
        edgar_url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik10(t.cik)}`,
      };
    },
  },
  {
    slug: "sec.filings",
    name: "SEC filings",
    kind: "data",
    category: "finance",
    summary: "Recent SEC filings of a US public company (10-K, 10-Q, 8-K, ...), with document links.",
    description: "Newest first. Filter by form type. Data from SEC EDGAR (public domain).",
    upstream: "SEC EDGAR",
    attribution: "Data: U.S. Securities and Exchange Commission, EDGAR (public domain).",
    inputSchema: {
      type: "object",
      properties: {
        company,
        forms: { type: "array", description: 'Form types to keep, e.g. ["10-K","8-K"]; default all' },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
      required: ["company"],
    },
    example: { company: "MSFT", forms: ["10-K", "10-Q"], limit: 5 },
    async run({ company: c, forms, limit }) {
      const t = await findCompany(String(c));
      const s = await submissions(t.cik);
      const r = s.filings.recent;
      const want = Array.isArray(forms) && forms.length ? new Set(forms.map((f) => String(f).toUpperCase())) : null;
      const out = [];
      for (let i = 0; i < r.form.length && out.length < Number(limit); i++) {
        if (want && !want.has(r.form[i].toUpperCase())) continue;
        const acc = r.accessionNumber[i].replace(/-/g, "");
        out.push({
          form: r.form[i],
          filed: r.filingDate[i],
          period: r.reportDate[i] || null,
          description: r.primaryDocDescription[i] || null,
          url: `https://www.sec.gov/Archives/edgar/data/${t.cik}/${acc}/${r.primaryDocument[i]}`,
        });
      }
      return { company: s.name, cik: t.cik, filings: out };
    },
  },
  {
    slug: "sec.financials",
    name: "SEC financial facts",
    kind: "data",
    category: "finance",
    summary: "Headline financials (revenue, net income, assets, cash, EPS) from a company's XBRL filings.",
    description: "Latest annual (10-K) values per figure, plus the previous years, from SEC XBRL company concepts. Values are as reported, in the filing's units.",
    upstream: "SEC EDGAR XBRL",
    attribution: "Data: U.S. Securities and Exchange Commission, EDGAR XBRL (public domain).",
    inputSchema: {
      type: "object",
      properties: { company, years: { type: "integer", minimum: 1, maximum: 10, default: 3 } },
      required: ["company"],
    },
    example: { company: "AAPL", years: 3 },
    async run({ company: c, years }) {
      const t = await findCompany(String(c));
      const n = Number(years);
      const figures: Record<string, unknown> = {};
      await Promise.all(
        Object.entries(FIGURES).map(async ([name, tags]) => {
          for (const tag of tags) {
            let concept: Concept;
            try {
              concept = await getJson<Concept>(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik10(t.cik)}/us-gaap/${tag}.json`, { timeoutMs: 15_000 });
            } catch {
              continue; // not tagged by this company; try the next concept
            }
            const [unit, rows] = Object.entries(concept.units)[0] ?? [];
            if (!rows) continue;
            // Full fiscal years from 10-K filings, one value per fiscal year (the latest filed).
            const annual = new Map<number, { fy: number; end: string; val: number }>();
            for (const r of rows) {
              if (r.form !== "10-K" || r.fp !== "FY") continue;
              const days = r.start ? (Date.parse(r.end) - Date.parse(r.start)) / 86_400_000 : 365;
              if (r.start && (days < 350 || days > 380)) continue;
              annual.set(r.fy, { fy: r.fy, end: r.end, val: r.val });
            }
            const list = [...annual.values()].sort((a, b) => b.fy - a.fy).slice(0, n);
            if (!list.length) continue;
            figures[name] = { concept: tag, unit, values: list };
            return;
          }
        }),
      );
      if (!Object.keys(figures).length) throw new UpstreamError("no XBRL financial data for this company");
      return { company: t.title || null, cik: t.cik, figures };
    },
  },

  /* ---------- NOAA National Weather Service (US public domain) ---------- */
  {
    slug: "nws.alerts",
    name: "US weather alerts",
    kind: "data",
    category: "geo",
    summary: "Active US weather watches, warnings and advisories from the National Weather Service.",
    description: "By US state (two-letter code) or by a latitude/longitude point. US only.",
    upstream: "NOAA National Weather Service",
    attribution: "Data: NOAA National Weather Service (public domain).",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", description: "Two-letter US state code, e.g. CA" },
        latitude: { type: "number" },
        longitude: { type: "number" },
        severity: { type: "string", enum: ["Extreme", "Severe", "Moderate", "Minor"], description: "Minimum severity to include" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    example: { state: "AK", limit: 5 },
    async run({ state, latitude, longitude, severity, limit }) {
      let where: string;
      if (state) {
        const s = String(state).toUpperCase();
        if (!/^[A-Z]{2}$/.test(s)) throw new UpstreamError("state must be a two-letter code");
        where = `area=${s}`;
      } else if (latitude !== undefined && longitude !== undefined) {
        where = `point=${Number(latitude).toFixed(4)},${Number(longitude).toFixed(4)}`;
      } else throw new UpstreamError("give a state, or latitude and longitude");
      type Alert = { properties: { event: string; severity: string; urgency: string; certainty: string; headline: string | null; areaDesc: string; effective: string; expires: string; senderName: string; description: string; instruction: string | null } };
      const j = await getJson<{ features: Alert[] }>(`https://api.weather.gov/alerts/active?${where}`, { headers: { accept: "application/geo+json" } });
      const rank = ["Minor", "Moderate", "Severe", "Extreme"];
      const min = severity ? rank.indexOf(String(severity)) : -1;
      const alerts = j.features
        .map((f) => f.properties)
        .filter((p) => rank.indexOf(p.severity) >= min)
        .slice(0, Number(limit))
        .map((p) => ({
          event: p.event,
          severity: p.severity,
          urgency: p.urgency,
          headline: p.headline,
          areas: p.areaDesc,
          effective: p.effective,
          expires: p.expires,
          issued_by: p.senderName,
          description: p.description?.slice(0, 1200) ?? null,
          instruction: p.instruction?.slice(0, 600) ?? null,
        }));
      return { query: where, count: alerts.length, alerts };
    },
  },

  /* ---------- Federal Register (US public domain) ---------- */
  {
    slug: "federalregister.search",
    name: "Federal Register search",
    kind: "data",
    category: "search",
    summary: "Search US federal rules, proposed rules, notices and presidential documents.",
    description: "Full-text search of the Federal Register since 1994, newest first.",
    upstream: "FederalRegister.gov",
    attribution: "Data: FederalRegister.gov, Office of the Federal Register (public domain).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        type: { type: "string", enum: ["RULE", "PRORULE", "NOTICE", "PRESDOCU"], description: "Document type" },
        agency: { type: "string", description: "Agency slug, e.g. environmental-protection-agency" },
        limit: { type: "integer", minimum: 1, maximum: 20, default: 5 },
      },
      required: ["query"],
    },
    example: { query: "artificial intelligence", type: "RULE", limit: 3 },
    async run({ query, type, agency, limit }) {
      const p = new URLSearchParams({ per_page: String(limit), order: "newest", "conditions[term]": String(query) });
      if (type) p.set("conditions[type][]", String(type));
      if (agency) p.set("conditions[agencies][]", String(agency));
      ["title", "type", "abstract", "document_number", "publication_date", "agencies", "html_url", "pdf_url"].forEach((f) => p.append("fields[]", f));
      type Doc = { title: string; type: string; abstract: string | null; document_number: string; publication_date: string; agencies: { name: string }[]; html_url: string; pdf_url: string };
      const j = await getJson<{ count: number; results?: Doc[] }>(`https://www.federalregister.gov/api/v1/documents.json?${p}`);
      return {
        total: j.count,
        documents: (j.results ?? []).map((d) => ({
          title: d.title,
          type: d.type,
          published: d.publication_date,
          agencies: d.agencies.map((a) => a.name),
          abstract: d.abstract?.slice(0, 600) ?? null,
          document_number: d.document_number,
          url: d.html_url,
          pdf: d.pdf_url,
        })),
      };
    },
  },

  /* ---------- NASA (public domain) ---------- */
  {
    slug: "nasa.events",
    name: "NASA natural events",
    kind: "data",
    category: "science",
    summary: "Ongoing natural events worldwide (wildfires, storms, volcanoes, ice) from NASA EONET.",
    description: "Open events newest first, with category, latest position and sources.",
    upstream: "NASA EONET",
    attribution: "Data: NASA Earth Observatory Natural Event Tracker (EONET), public domain.",
    inputSchema: {
      type: "object",
      properties: {
        category: { type: "string", enum: ["wildfires", "severeStorms", "volcanoes", "seaLakeIce", "floods", "earthquakes", "drought", "dustHaze", "landslides", "snow", "tempExtremes", "waterColor", "manmade"] },
        days: { type: "integer", minimum: 1, maximum: 365, default: 30 },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    example: { category: "wildfires", limit: 5 },
    async run({ category, days, limit }) {
      const p = new URLSearchParams({ status: "open", days: String(days), limit: String(limit) });
      if (category) p.set("category", String(category));
      type Ev = { id: string; title: string; categories: { title: string }[]; sources: { id: string; url: string }[]; geometry: { date: string; type: string; coordinates: unknown; magnitudeValue?: number | null; magnitudeUnit?: string | null }[]; link: string };
      const go = () => getJson<{ events: Ev[] }>(`https://eonet.gsfc.nasa.gov/api/v3/events?${p}`, { timeoutMs: 20_000 });
      // EONET throttles per address and Workers share theirs; a later attempt usually gets through.
      const again = async (e: unknown) => {
        if (!/HTTP 429/.test(String(e))) throw e;
        await new Promise((r) => setTimeout(r, 1_500 + Math.random() * 2_500));
        return go();
      };
      const j = await go().catch(again).catch(again);
      return {
        events: j.events.map((e) => {
          const g = e.geometry[e.geometry.length - 1];
          return {
            id: e.id,
            title: e.title,
            categories: e.categories.map((c) => c.title),
            last_seen: g?.date ?? null,
            position: g?.type === "Point" ? { longitude: (g.coordinates as number[])[0], latitude: (g.coordinates as number[])[1] } : null,
            magnitude: g?.magnitudeValue != null ? `${g.magnitudeValue} ${g.magnitudeUnit ?? ""}`.trim() : null,
            sources: e.sources.map((s) => s.url),
          };
        }),
      };
    },
  },
  {
    slug: "nasa.images",
    name: "NASA image library",
    kind: "data",
    category: "science",
    summary: "Search NASA's image and video library: missions, planets, astronauts, launches.",
    description: "Returns titles, dates, descriptions and image links. NASA media is generally public domain; check the NASA media guidelines for logos and people.",
    upstream: "NASA Image and Video Library",
    attribution: "Images: NASA Image and Video Library (generally public domain; see nasa.gov/nasa-brand-center/images-and-media).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        media: { type: "string", enum: ["image", "video", "audio"], default: "image" },
        limit: { type: "integer", minimum: 1, maximum: 25, default: 5 },
      },
      required: ["query"],
    },
    example: { query: "apollo 11 moon landing", limit: 3 },
    async run({ query, media, limit }) {
      type Item = { href: string; data: { title: string; description?: string; date_created: string; nasa_id: string; center?: string; keywords?: string[] }[]; links?: { href: string; rel: string }[] };
      const j = await getJson<{ collection: { items: Item[]; metadata?: { total_hits: number } } }>(
        `https://images-api.nasa.gov/search?q=${q(String(query))}&media_type=${q(String(media))}&page_size=${Number(limit)}`,
      );
      return {
        total: j.collection.metadata?.total_hits ?? null,
        items: j.collection.items.slice(0, Number(limit)).map((it) => {
          const d = it.data[0];
          return {
            title: d.title,
            date: d.date_created?.slice(0, 10) ?? null,
            center: d.center ?? null,
            description: d.description ? stripTags(d.description).slice(0, 500) : null,
            keywords: d.keywords?.slice(0, 8) ?? [],
            preview: it.links?.find((l) => l.rel === "preview")?.href ?? null,
            page: `https://images.nasa.gov/details/${d.nasa_id}`,
          };
        }),
      };
    },
  },

  /* ---------- FRED (needs a free API key) ---------- */
  {
    slug: "fred.series",
    name: "FRED economic series",
    kind: "data",
    category: "finance",
    summary: "US and global economic time series from FRED (St. Louis Fed): GDP, CPI, unemployment, rates.",
    description: "Search series by keyword, or pass a series id (e.g. UNRATE, CPIAUCSL, GDP, FEDFUNDS) to get its latest observations.",
    upstream: "FRED, Federal Reserve Bank of St. Louis",
    attribution: "Source: FRED, Federal Reserve Bank of St. Louis. This product uses the FRED API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.",
    requiresEnv: "FRED_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        series_id: { type: "string", description: "e.g. UNRATE" },
        search: { type: "string", description: "Keywords to find a series id" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 12 },
      },
    },
    example: { series_id: "UNRATE", limit: 6 },
    async run({ series_id, search, limit }) {
      const key = process.env.FRED_API_KEY!;
      const base = "https://api.stlouisfed.org/fred";
      if (!series_id) {
        if (!search) throw new UpstreamError("give series_id or search");
        type S = { id: string; title: string; frequency: string; units: string; observation_end: string; popularity: number };
        const j = await getJson<{ seriess: S[] }>(`${base}/series/search?search_text=${q(String(search))}&api_key=${key}&file_type=json&limit=${Number(limit)}&order_by=popularity&sort_order=desc`);
        return { series: j.seriess.map((s) => ({ id: s.id, title: s.title, frequency: s.frequency, units: s.units, last_observation: s.observation_end })) };
      }
      const id = String(series_id).toUpperCase();
      type Info = { seriess: { id: string; title: string; frequency: string; units: string; last_updated: string; notes?: string }[] };
      const [info, obs] = await Promise.all([
        getJson<Info>(`${base}/series?series_id=${q(id)}&api_key=${key}&file_type=json`),
        getJson<{ observations: { date: string; value: string }[] }>(`${base}/series/observations?series_id=${q(id)}&api_key=${key}&file_type=json&sort_order=desc&limit=${Number(limit)}`),
      ]);
      const s = info.seriess[0];
      return {
        id: s.id,
        title: s.title,
        frequency: s.frequency,
        units: s.units,
        last_updated: s.last_updated,
        observations: obs.observations.map((o) => ({ date: o.date, value: o.value === "." ? null : Number(o.value) })),
      };
    },
  },
];
