import "server-only";
import { DEV_TOOLS } from "./dev";
import { FINANCE_TOOLS } from "./finance";
import { GEO_TOOLS } from "./geo";
import { SEARCH_TOOLS } from "./search";
import { toCsv, UpstreamError, type BuiltinTool } from "./shared";

const ALL = [...DEV_TOOLS, ...SEARCH_TOOLS, ...GEO_TOOLS, ...FINANCE_TOOLS];
const call = <T>(slug: string, input: Record<string, unknown>) => ALL.find((t) => t.slug === slug)!.run(input) as Promise<T>;
const settle = async <T>(p: Promise<T>): Promise<T | { error: string }> => {
  try {
    return await p;
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
};
const failed = (v: unknown): v is { error: string } => typeof v === "object" && v !== null && "error" in v;

type Check = { check: string; status: "pass" | "warn" | "fail" | "info"; detail: string };

export const RUN_TOOLS: BuiltinTool[] = [
  {
    slug: "run.package_health",
    name: "npm package health report",
    kind: "run",
    category: "dev",
    summary: "One call: version, downloads, known vulnerabilities and GitHub activity for an npm package.",
    description: "Runs npm.package, osv.vulns and github.repo, then scores each area. Returns a checks table and CSV.",
    priceMicros: 3_000,
    upstream: "npm, OSV.dev, GitHub",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "npm package name" } }, required: ["name"] },
    example: { name: "express" },
    async run({ name }) {
      const pkg = await call<{ name: string; version: string; license: string | null; repository: string | null; weekly_downloads: number | null; dependencies: number }>("npm.package", { name });
      const gh = pkg.repository?.match(/github\.com\/([\w.-]+\/[\w.-]+)/)?.[1];
      const [vulns, repo] = await Promise.all([
        settle(call<{ count: number; vulns: { id: string; severity: string | null }[] }>("osv.vulns", { name: pkg.name, ecosystem: "npm", version: pkg.version })),
        gh ? settle(call<{ stars: number; open_issues: number; pushed_at: string; archived: boolean }>("github.repo", { repo: gh })) : Promise.resolve(null),
      ]);
      const checks: Check[] = [
        { check: "latest version", status: "info", detail: pkg.version },
        { check: "license", status: pkg.license ? "pass" : "warn", detail: pkg.license ?? "none declared" },
        { check: "weekly downloads", status: (pkg.weekly_downloads ?? 0) > 10_000 ? "pass" : "warn", detail: String(pkg.weekly_downloads ?? "unknown") },
        { check: "direct dependencies", status: pkg.dependencies > 30 ? "warn" : "pass", detail: String(pkg.dependencies) },
        failed(vulns)
          ? { check: "known vulnerabilities", status: "warn", detail: `lookup failed: ${vulns.error}` }
          : { check: "known vulnerabilities", status: vulns.count ? "fail" : "pass", detail: vulns.count ? vulns.vulns.map((v) => v.id).slice(0, 5).join(", ") : "none for this version" },
      ];
      if (repo && !failed(repo)) {
        const days = Math.round((Date.now() - Date.parse(repo.pushed_at)) / 86_400_000);
        checks.push(
          { check: "repo archived", status: repo.archived ? "fail" : "pass", detail: String(repo.archived) },
          { check: "last push", status: days > 365 ? "warn" : "pass", detail: `${days} days ago` },
          { check: "stars / open issues", status: "info", detail: `${repo.stars} / ${repo.open_issues}` },
        );
      } else {
        checks.push({ check: "github repo", status: "warn", detail: repo ? `lookup failed: ${repo.error}` : "no GitHub repository linked" });
      }
      const score = checks.filter((c) => c.status === "pass").length / checks.filter((c) => c.status !== "info").length;
      return { package: pkg.name, version: pkg.version, score: Number(score.toFixed(2)), checks, csv: toCsv(checks) };
    },
  },
  {
    slug: "run.domain_audit",
    name: "Domain & website audit",
    kind: "run",
    category: "web",
    summary: "DNS, email auth (SPF/DMARC), registration expiry, HTTPS and security headers for a domain.",
    description: "Runs dns.lookup, rdap.domain, http.check and web.metadata, then reports pass/warn/fail per check with a CSV.",
    priceMicros: 6_000,
    upstream: "Cloudflare DNS, RDAP, direct fetch",
    inputSchema: { type: "object", properties: { domain: { type: "string", description: "e.g. example.com" } }, required: ["domain"] },
    example: { domain: "github.com" },
    async run({ domain }) {
      const d = String(domain).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      const [dns, dmarc, rdap, http, meta] = await Promise.all([
        settle(call<{ records: Record<string, string[]> }>("dns.lookup", { domain: d, types: ["A", "AAAA", "MX", "TXT", "NS", "CAA"] })),
        settle(call<{ records: Record<string, string[]> }>("dns.lookup", { domain: `_dmarc.${d}`, types: ["TXT"] })),
        settle(call<{ registrar: string | null; expires: string | null }>("rdap.domain", { domain: d })),
        settle(call<{ status: number; response_ms: number; url: string; security_headers: Record<string, boolean> }>("http.check", { url: `https://${d}` })),
        settle(call<{ title: string | null; description: string | null; open_graph: { image: string | null } }>("web.metadata", { url: `https://${d}` })),
      ]);
      const checks: Check[] = [];
      if (failed(dns)) checks.push({ check: "dns", status: "fail", detail: dns.error });
      else {
        const r = dns.records;
        checks.push(
          { check: "A / AAAA records", status: r.A.length ? "pass" : "fail", detail: `${r.A.length} IPv4, ${r.AAAA.length} IPv6` },
          { check: "MX records", status: r.MX.length ? "pass" : "warn", detail: r.MX.slice(0, 3).join(" | ") || "none" },
          { check: "SPF", status: r.TXT.some((t) => t.includes("v=spf1")) ? "pass" : "warn", detail: r.TXT.find((t) => t.includes("v=spf1"))?.slice(0, 120) ?? "missing" },
          { check: "CAA", status: r.CAA.length ? "pass" : "info", detail: r.CAA.length ? `${r.CAA.length} record(s)` : "none" },
        );
      }
      const dm = !failed(dmarc) ? dmarc.records.TXT.find((t) => t.includes("v=DMARC1")) : undefined;
      checks.push({ check: "DMARC", status: dm ? "pass" : "warn", detail: dm?.slice(0, 120) ?? "missing" });
      if (failed(rdap)) checks.push({ check: "registration", status: "warn", detail: rdap.error });
      else {
        const days = rdap.expires ? Math.round((Date.parse(rdap.expires) - Date.now()) / 86_400_000) : null;
        checks.push({ check: "registration expiry", status: days === null ? "info" : days < 30 ? "fail" : days < 90 ? "warn" : "pass", detail: days === null ? "unknown" : `${days} days (${rdap.registrar ?? "unknown registrar"})` });
      }
      if (failed(http)) checks.push({ check: "HTTPS", status: "fail", detail: http.error });
      else {
        checks.push({ check: "HTTPS response", status: http.status < 400 ? "pass" : "fail", detail: `HTTP ${http.status} in ${http.response_ms} ms` });
        for (const [h, ok] of Object.entries(http.security_headers)) checks.push({ check: `header: ${h}`, status: ok ? "pass" : "warn", detail: ok ? "present" : "missing" });
      }
      if (!failed(meta)) {
        checks.push({ check: "title & description", status: meta.title && meta.description ? "pass" : "warn", detail: meta.title ?? "no title" });
        checks.push({ check: "social preview image", status: meta.open_graph.image ? "pass" : "warn", detail: meta.open_graph.image ?? "no og:image" });
      }
      const graded = checks.filter((c) => c.status !== "info");
      return { domain: d, score: Number((graded.filter((c) => c.status === "pass").length / graded.length).toFixed(2)), checks, csv: toCsv(checks) };
    },
  },
  {
    slug: "run.paper_scan",
    name: "Literature scan",
    kind: "run",
    category: "science",
    summary: "Top-cited papers plus the newest preprints on a topic, merged into one table.",
    description: "Runs openalex.works (most cited) and arxiv.search (newest), de-duplicates by title and returns rows plus CSV.",
    priceMicros: 2_000,
    upstream: "OpenAlex, arXiv",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, limit: { type: "integer", default: 10, minimum: 2, maximum: 25 } },
      required: ["query"],
    },
    example: { query: "speculative decoding", limit: 6 },
    async run({ query, limit }) {
      const half = Math.ceil(Number(limit) / 2);
      const [cited, recent] = await Promise.all([
        settle(call<{ title: string; year: number; authors: string[]; cited_by: number; doi: string | null; open_access_url: string | null }[]>("openalex.works", { query, sort: "cited", limit: half })),
        settle(call<{ title: string; authors: string[]; published: string; url: string }[]>("arxiv.search", { query, sort: "submittedDate", limit: half })),
      ]);
      if (failed(cited) && failed(recent)) throw new UpstreamError(`both sources failed: ${cited.error}; ${recent.error}`);
      const rows: Record<string, unknown>[] = [];
      const seen = new Set<string>();
      const add = (r: Record<string, unknown>) => {
        const key = String(r.title).toLowerCase().replace(/\W+/g, "");
        if (seen.has(key)) return;
        seen.add(key);
        rows.push(r);
      };
      if (!failed(cited)) cited.forEach((p) => add({ source: "most cited", title: p.title, year: p.year, authors: p.authors.slice(0, 3).join("; "), cited_by: p.cited_by, link: p.open_access_url ?? (p.doi ? p.doi : null) }));
      if (!failed(recent)) recent.forEach((p) => add({ source: "newest", title: p.title, year: Number(p.published.slice(0, 4)), authors: p.authors.slice(0, 3).join("; "), cited_by: null, link: p.url }));
      return { query, count: rows.length, partial: failed(cited) || failed(recent), rows, csv: toCsv(rows) };
    },
  },
  {
    slug: "run.city_brief",
    name: "City brief",
    kind: "run",
    category: "geo",
    summary: "Weather outlook, air quality, daylight, country facts and upcoming holidays for a city.",
    description: "Runs weather.forecast, air.quality, sun.times, country.info and holidays.list in parallel.",
    priceMicros: 3_000,
    upstream: "Open-Meteo, REST Countries, Nager.Date, sunrise-sunset.org",
    inputSchema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    example: { city: "Barcelona" },
    async run({ city }) {
      const fc = await call<{ place: { name: string; country: string; timezone: string }; days: Record<string, unknown>[] }>("weather.forecast", { city, days: 3 });
      const [air, sun, country] = await Promise.all([
        settle(call<{ current: Record<string, unknown> }>("air.quality", { city })),
        settle(call<Record<string, unknown>>("sun.times", { city })),
        settle(call<{ name: string; iso2: string; capital: string; population: number; currencies: { code: string }[]; languages: string[] }>("country.info", { country: fc.place.country })),
      ]);
      let upcoming: unknown = null;
      if (!failed(country)) {
        const h = await settle(call<{ holidays: { date: string; name: string }[] }>("holidays.list", { country: country.iso2 }));
        const today = new Date().toISOString().slice(0, 10);
        upcoming = failed(h) ? h : h.holidays.filter((x) => x.date >= today).slice(0, 3);
      }
      return {
        city: fc.place.name,
        country: fc.place.country,
        timezone: fc.place.timezone,
        forecast: fc.days,
        air_quality: failed(air) ? air : air.current,
        daylight: failed(sun) ? sun : { sunrise: sun.sunrise, sunset: sun.sunset, day_length_hours: sun.day_length_hours },
        country_facts: failed(country) ? country : { capital: country.capital, population: country.population, currencies: country.currencies.map((c) => c.code), languages: country.languages },
        upcoming_holidays: upcoming,
      };
    },
  },
  {
    slug: "run.market_snapshot",
    name: "Crypto & macro snapshot",
    kind: "run",
    category: "finance",
    summary: "Spot prices, FX rates, top DeFi chains and the busiest prediction markets in one call.",
    description: "Runs crypto.price, fx.rates, defi.chains and polymarket.markets in parallel. Sections that fail are reported, not hidden.",
    priceMicros: 3_000,
    upstream: "Coinbase, ECB, DefiLlama, Polymarket",
    inputSchema: {
      type: "object",
      properties: { coins: { type: "array", description: 'default ["BTC","ETH","SOL"]' }, currencies: { type: "array", description: 'default ["EUR","JPY","GBP"]' } },
    },
    example: {},
    async run({ coins, currencies }) {
      const c = Array.isArray(coins) && coins.length ? coins : ["BTC", "ETH", "SOL"];
      const f = Array.isArray(currencies) && currencies.length ? currencies : ["EUR", "JPY", "GBP"];
      const [crypto, fx, defi, markets] = await Promise.all([
        settle(call("crypto.price", { symbols: c, vs: "USD" })),
        settle(call("fx.rates", { base: "USD", symbols: f })),
        settle(call("defi.chains", { limit: 5 })),
        settle(call("polymarket.markets", { limit: 5 })),
      ]);
      return { at: new Date().toISOString(), crypto, fx, defi_top_chains: defi, prediction_markets: markets };
    },
  },
];
