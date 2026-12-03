import "server-only";
import { isIP } from "node:net";
import { safeFetch, USER_AGENT } from "../net";
import { decodeEntities, getJson, htmlToText, PRICE, q, UpstreamError, xmlTag, type BuiltinTool } from "./shared";

const pkgName = { type: "string" as const, description: "Package name" };

async function fetchPage(url: string, maxBytes = 2_000_000) {
  const res = await safeFetch(String(url), {
    headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5" },
    maxBytes,
  });
  if (res.status >= 400) throw new UpstreamError(`page returned HTTP ${res.status}`);
  return res;
}

const meta = (html: string, key: string) => {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${key}["'][^>]*>`, "i");
  const tag = html.match(re)?.[0];
  return tag ? decodeEntities(tag.match(/content=["']([^"']*)["']/i)?.[1] ?? "") || null : null;
};

let bootstrap: Promise<{ services: [string[], string[]][] }> | null = null;
/** IANA RDAP bootstrap (TLD -> registry RDAP server), cached per isolate. */
function rdapBootstrap() {
  bootstrap ??= getJson<{ services: [string[], string[]][] }>("https://data.iana.org/rdap/dns.json").catch((e) => {
    bootstrap = null;
    throw e;
  });
  return bootstrap;
}

const DNS_TYPES: Record<string, number> = { A: 1, NS: 2, CNAME: 5, SOA: 6, MX: 15, TXT: 16, AAAA: 28, CAA: 257 };

export const DEV_TOOLS: BuiltinTool[] = [
  {
    slug: "npm.package",
    name: "npm package info",
    kind: "api",
    category: "dev",
    summary: "Latest version, license, repo, dependencies and weekly downloads of an npm package.",
    description: "Combines the npm registry (latest manifest) and the npm downloads API.",
    priceMicros: PRICE.multi,
    upstream: "npm registry",
    inputSchema: { type: "object", properties: { name: pkgName }, required: ["name"] },
    example: { name: "zod" },
    async run({ name }) {
      const n = String(name).trim();
      const [m, dl] = await Promise.all([
        getJson<Record<string, unknown> & { repository?: { url?: string } | string; dependencies?: Record<string, string> }>(
          `https://registry.npmjs.org/${n.replace("/", "%2F")}/latest`,
        ),
        getJson<{ downloads: number }>(`https://api.npmjs.org/downloads/point/last-week/${n}`).catch(() => ({ downloads: null })),
      ]);
      const repo = typeof m.repository === "string" ? m.repository : m.repository?.url ?? null;
      return {
        name: m.name,
        version: m.version,
        description: m.description ?? null,
        license: m.license ?? null,
        homepage: m.homepage ?? null,
        repository: repo?.replace(/^git\+/, "").replace(/\.git$/, "") ?? null,
        dependencies: Object.keys(m.dependencies ?? {}).length,
        weekly_downloads: dl.downloads,
        url: `https://www.npmjs.com/package/${n}`,
      };
    },
  },
  {
    slug: "npm.search",
    name: "npm package search",
    kind: "api",
    category: "dev",
    summary: "Search the npm registry by keywords with quality and popularity scores.",
    description: "npm registry search API.",
    priceMicros: PRICE.basic,
    upstream: "npm registry",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, limit: { type: "integer", default: 10, minimum: 1, maximum: 50 } },
      required: ["query"],
    },
    example: { query: "markdown parser", limit: 5 },
    async run({ query, limit }) {
      const r = await getJson<{ objects: { package: { name: string; version: string; description?: string; links?: { npm?: string } }; score: { final: number; detail: { popularity: number; quality: number } } }[] }>(
        `https://registry.npmjs.org/-/v1/search?text=${q(String(query))}&size=${limit}`,
      );
      return r.objects.map((o) => ({
        name: o.package.name,
        version: o.package.version,
        description: o.package.description ?? null,
        score: Number(o.score.final.toFixed(3)),
        url: o.package.links?.npm ?? `https://www.npmjs.com/package/${o.package.name}`,
      }));
    },
  },
  {
    slug: "pypi.package",
    name: "PyPI package info",
    kind: "api",
    category: "dev",
    summary: "Latest version, license, Python requirement and links of a PyPI package.",
    description: "PyPI JSON API.",
    priceMicros: PRICE.basic,
    upstream: "PyPI",
    inputSchema: { type: "object", properties: { name: pkgName }, required: ["name"] },
    example: { name: "httpx" },
    async run({ name }) {
      const r = await getJson<{ info: Record<string, unknown> & { project_urls?: Record<string, string> | null }; releases: Record<string, { upload_time: string }[]> }>(
        `https://pypi.org/pypi/${q(String(name).trim())}/json`,
      );
      const i = r.info;
      const latestFiles = r.releases[String(i.version)] ?? [];
      return {
        name: i.name,
        version: i.version,
        summary: i.summary ?? null,
        license: (i.license_expression as string) || (String(i.license ?? "").slice(0, 80) || null),
        requires_python: i.requires_python ?? null,
        released_at: latestFiles[0]?.upload_time ?? null,
        release_count: Object.keys(r.releases).length,
        project_urls: i.project_urls ?? {},
        url: i.package_url,
      };
    },
  },
  {
    slug: "crates.package",
    name: "crates.io crate info",
    kind: "api",
    category: "dev",
    summary: "Rust crate version, downloads, repository and description.",
    description: "crates.io API.",
    priceMicros: PRICE.basic,
    upstream: "crates.io",
    inputSchema: { type: "object", properties: { name: pkgName }, required: ["name"] },
    example: { name: "serde" },
    async run({ name }) {
      const r = await getJson<{ crate: { name: string; max_stable_version: string; description: string; downloads: number; recent_downloads: number; repository: string | null; updated_at: string } }>(
        `https://crates.io/api/v1/crates/${q(String(name).trim())}`,
      );
      const c = r.crate;
      return {
        name: c.name,
        version: c.max_stable_version,
        description: c.description,
        downloads: c.downloads,
        recent_downloads_90d: c.recent_downloads,
        repository: c.repository,
        updated_at: c.updated_at,
        url: `https://crates.io/crates/${c.name}`,
      };
    },
  },
  {
    slug: "osv.vulns",
    name: "Package vulnerability check",
    kind: "api",
    category: "dev",
    summary: "Known vulnerabilities (CVE/GHSA) for a package version, via OSV.dev.",
    description: "Queries OSV.dev. Ecosystems include npm, PyPI, crates.io, Go, Maven, RubyGems, NuGet, Packagist.",
    priceMicros: PRICE.basic,
    upstream: "OSV.dev",
    inputSchema: {
      type: "object",
      properties: {
        name: pkgName,
        ecosystem: { type: "string", enum: ["npm", "PyPI", "crates.io", "Go", "Maven", "RubyGems", "NuGet", "Packagist"], default: "npm" },
        version: { type: "string", description: "Exact version; omit for all known vulns" },
      },
      required: ["name"],
    },
    example: { name: "lodash", ecosystem: "npm", version: "4.17.15" },
    async run({ name, ecosystem, version }) {
      const r = await getJson<{ vulns?: { id: string; summary?: string; aliases?: string[]; published: string; database_specific?: { severity?: string } }[] }>(
        "https://api.osv.dev/v1/query",
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ package: { name, ecosystem }, ...(version ? { version } : {}) }) },
      );
      const vulns = (r.vulns ?? []).map((v) => ({
        id: v.id,
        aliases: v.aliases ?? [],
        summary: v.summary ?? null,
        severity: v.database_specific?.severity ?? null,
        published: v.published,
        url: `https://osv.dev/vulnerability/${v.id}`,
      }));
      return { package: name, ecosystem, version: version ?? null, count: vulns.length, vulns };
    },
  },
  {
    slug: "dns.lookup",
    name: "DNS lookup",
    kind: "api",
    category: "web",
    summary: "Resolve A, AAAA, MX, TXT, NS, CNAME, SOA or CAA records for a domain.",
    description: "DNS-over-HTTPS via Cloudflare's 1.1.1.1 resolver.",
    priceMicros: PRICE.basic,
    upstream: "Cloudflare DNS",
    inputSchema: {
      type: "object",
      properties: {
        domain: { type: "string" },
        types: { type: "array", description: "Record types, default [\"A\",\"AAAA\",\"MX\",\"TXT\",\"NS\"]" },
      },
      required: ["domain"],
    },
    example: { domain: "example.com", types: ["A", "MX", "TXT"] },
    async run({ domain, types }) {
      const list = (Array.isArray(types) && types.length ? types : ["A", "AAAA", "MX", "TXT", "NS"]).map((t) => String(t).toUpperCase());
      const bad = list.filter((t) => !DNS_TYPES[t]);
      if (bad.length) throw new UpstreamError(`unsupported record types: ${bad.join(", ")}`);
      const out: Record<string, string[]> = {};
      await Promise.all(
        list.map(async (t) => {
          const r = await getJson<{ Answer?: { type: number; data: string }[] }>(
            `https://cloudflare-dns.com/dns-query?name=${q(String(domain))}&type=${t}`,
            { headers: { accept: "application/dns-json" } },
          );
          out[t] = (r.Answer ?? []).filter((a) => a.type === DNS_TYPES[t]).map((a) => a.data);
        }),
      );
      return { domain, records: out };
    },
  },
  {
    slug: "rdap.domain",
    name: "Domain registration (RDAP)",
    kind: "api",
    category: "web",
    summary: "Registrar, creation/expiry dates, status and nameservers of a domain.",
    description: "Modern WHOIS replacement. Finds the registry's RDAP server from the IANA bootstrap file and queries it directly. Some registries (for example .org) rate-limit cloud traffic; failed lookups are not charged.",
    priceMicros: PRICE.basic,
    upstream: "IANA RDAP / registries",
    inputSchema: { type: "object", properties: { domain: { type: "string" } }, required: ["domain"] },
    example: { domain: "wikipedia.com" },
    async run({ domain }) {
      const d = String(domain).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      const tld = d.split(".").pop() ?? "";
      const boot = await rdapBootstrap();
      const server = boot.services.find(([tlds]) => tlds.includes(tld))?.[1][0];
      if (!server) throw new UpstreamError(`no RDAP server known for .${tld}`);
      const r = await getJson<{ ldhName: string; status?: string[]; events?: { eventAction: string; eventDate: string }[]; nameservers?: { ldhName: string }[]; entities?: { roles: string[]; vcardArray?: [string, [string, object, string, string][]] }[] }>(
        `${server.replace(/\/$/, "")}/domain/${q(d)}`,
        { headers: { accept: "application/rdap+json, application/json" } },
      );
      const ev = (a: string) => r.events?.find((e) => e.eventAction === a)?.eventDate ?? null;
      const registrar = r.entities?.find((e) => e.roles.includes("registrar"))?.vcardArray?.[1]?.find((f) => f[0] === "fn")?.[3] ?? null;
      return {
        domain: r.ldhName?.toLowerCase() ?? d,
        registrar,
        registered: ev("registration"),
        expires: ev("expiration"),
        last_changed: ev("last changed"),
        status: r.status ?? [],
        nameservers: (r.nameservers ?? []).map((n) => n.ldhName.toLowerCase()),
        rdap_server: server,
      };
    },
  },
  {
    slug: "http.check",
    name: "HTTP status & headers",
    kind: "api",
    category: "web",
    summary: "Status code, response time, security headers and server info for a URL.",
    description: "Fetches the URL (following redirects, private addresses refused) and reports status, timing, content type and the presence of common security headers.",
    priceMicros: PRICE.fetch,
    upstream: "Direct fetch",
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    example: { url: "https://example.com" },
    async run({ url }) {
      const t0 = Date.now();
      const res = await safeFetch(String(url), { headers: { "user-agent": USER_AGENT }, maxBytes: 3_000_000 });
      const h = res.headers;
      const sec = ["strict-transport-security", "content-security-policy", "x-frame-options", "x-content-type-options", "referrer-policy", "permissions-policy"];
      return {
        url: res.url,
        status: res.status,
        response_ms: Date.now() - t0,
        content_type: h.get("content-type"),
        content_length: res.body.length,
        server: h.get("server"),
        cache_control: h.get("cache-control"),
        security_headers: Object.fromEntries(sec.map((k) => [k, h.has(k)])),
      };
    },
  },
  {
    slug: "web.read",
    name: "Web page reader",
    kind: "api",
    category: "web",
    summary: "Fetch a public web page and return its readable text.",
    description: "Downloads a public http(s) page (max 2 MB), strips markup and returns title + text, truncated to `max_chars`. Private network addresses are refused.",
    priceMicros: PRICE.fetch,
    upstream: "Direct fetch",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "Public http(s) URL" }, max_chars: { type: "integer", default: 20000, minimum: 500, maximum: 100000 } },
      required: ["url"],
    },
    example: { url: "https://en.wikipedia.org/wiki/Toll_road", max_chars: 3000 },
    async run({ url, max_chars }) {
      const res = await fetchPage(String(url));
      const type = res.headers.get("content-type") ?? "";
      const { title, text } = type.includes("html") ? htmlToText(res.body) : { title: "", text: res.body };
      const lim = Number(max_chars);
      return { url: res.url, title, content_type: type, truncated: text.length > lim, text: text.slice(0, lim) };
    },
  },
  {
    slug: "web.metadata",
    name: "Page metadata",
    kind: "api",
    category: "web",
    summary: "Title, description, Open Graph, Twitter card, canonical URL and favicon of a page.",
    description: "Reads the page head only. Useful for link previews and SEO checks.",
    priceMicros: PRICE.fetch,
    upstream: "Direct fetch",
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    example: { url: "https://github.com" },
    async run({ url }) {
      const res = await fetchPage(String(url));
      const head = res.body.slice(0, 200_000);
      const link = (rel: string) => head.match(new RegExp(`<link[^>]+rel=["'][^"']*${rel}[^"']*["'][^>]*>`, "i"))?.[0]?.match(/href=["']([^"']+)["']/i)?.[1] ?? null;
      const abs = (u: string | null) => (u ? new URL(u, res.url).toString() : null);
      return {
        url: res.url,
        title: htmlToText(`<title>${head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? ""}</title>`).title || null,
        description: meta(head, "description"),
        canonical: abs(link("canonical")),
        favicon: abs(link("icon")),
        lang: head.match(/<html[^>]+lang=["']([^"']+)["']/i)?.[1] ?? null,
        open_graph: { title: meta(head, "og:title"), description: meta(head, "og:description"), image: abs(meta(head, "og:image")), type: meta(head, "og:type"), site_name: meta(head, "og:site_name") },
        twitter: { card: meta(head, "twitter:card"), site: meta(head, "twitter:site"), image: abs(meta(head, "twitter:image")) },
      };
    },
  },
  {
    slug: "web.links",
    name: "Page link extractor",
    kind: "api",
    category: "web",
    summary: "All links on a page, split into internal and external, with anchor text.",
    description: "Fetches the page and returns de-duplicated absolute links.",
    priceMicros: PRICE.fetch,
    upstream: "Direct fetch",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" }, limit: { type: "integer", default: 100, minimum: 1, maximum: 500 } },
      required: ["url"],
    },
    example: { url: "https://news.ycombinator.com", limit: 20 },
    async run({ url, limit }) {
      const res = await fetchPage(String(url));
      const origin = new URL(res.url).origin;
      const seen = new Map<string, string>();
      for (const m of res.body.matchAll(/<a\s[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
        try {
          const href = new URL(decodeEntities(m[1]), res.url);
          if (!/^https?:$/.test(href.protocol)) continue;
          const key = href.toString();
          if (!seen.has(key)) seen.set(key, htmlToText(m[2]).text.slice(0, 120));
        } catch {
          /* bad URL */
        }
        if (seen.size >= Number(limit)) break;
      }
      const links = [...seen].map(([href, text]) => ({ href, text, internal: href.startsWith(origin) }));
      return { url: res.url, count: links.length, internal: links.filter((l) => l.internal).length, links };
    },
  },
  {
    slug: "feed.read",
    name: "RSS / Atom feed reader",
    kind: "api",
    category: "web",
    summary: "Parse any RSS or Atom feed into clean items.",
    description: "Fetches a public feed URL and returns title, link, date and summary of each item.",
    priceMicros: PRICE.fetch,
    upstream: "Direct fetch",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "Feed URL" }, limit: { type: "integer", default: 10, minimum: 1, maximum: 50 } },
      required: ["url"],
    },
    example: { url: "https://hnrss.org/frontpage", limit: 5 },
    async run({ url, limit }) {
      const res = await fetchPage(String(url));
      const xml = res.body;
      const atom = /<feed[\s>]/i.test(xml.slice(0, 2000));
      const parts = xml.split(atom ? /<entry[\s>]/i : /<item[\s>]/i).slice(1, Number(limit) + 1);
      const items = parts.map((p) => ({
        title: xmlTag(p, "title"),
        link: atom ? p.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] ?? null : xmlTag(p, "link") || null,
        published: xmlTag(p, atom ? "updated" : "pubDate") || xmlTag(p, "published") || null,
        summary: htmlToText(xmlTag(p, atom ? "summary" : "description")).text.slice(0, 400) || null,
      }));
      return { feed_title: xmlTag(xml.split(atom ? /<entry[\s>]/i : /<item[\s>]/i)[0], "title"), format: atom ? "atom" : "rss", items };
    },
  },
  {
    slug: "ip.lookup",
    name: "IP geolocation",
    kind: "api",
    category: "web",
    summary: "Country, region, city, coordinates, ASN/organisation and timezone of a public IP.",
    description: "Tries several free geolocation providers in turn (ipwho.is, GeoJS, ipinfo, iplocation.net) and reports which one answered. Fields a provider lacks are null.",
    priceMicros: PRICE.basic,
    upstream: "ipwho.is / GeoJS / ipinfo / iplocation.net",
    inputSchema: { type: "object", properties: { ip: { type: "string", description: "IPv4 or IPv6 address" } }, required: ["ip"] },
    example: { ip: "8.8.8.8" },
    async run({ ip }) {
      const addr = String(ip).trim();
      if (!isIP(addr)) throw new UpstreamError("not a valid IP address");
      const FIELDS = ["country", "country_code", "region", "city", "latitude", "longitude", "asn", "org", "timezone"] as const;
      const empty = Object.fromEntries(FIELDS.map((f) => [f, null]));
      type Geo = Partial<Record<(typeof FIELDS)[number], unknown>>;
      const providers: [string, () => Promise<Geo>][] = [
        ["ipwho.is", async () => {
          const r = await getJson<Record<string, unknown> & { success: boolean; connection?: { asn: number; org: string }; timezone?: { id: string } }>(`https://ipwho.is/${q(addr)}`, { timeoutMs: 5_000 });
          if (!r.success) throw new UpstreamError("lookup failed");
          return { country: r.country, country_code: r.country_code, region: r.region, city: r.city, latitude: r.latitude, longitude: r.longitude, asn: r.connection?.asn, org: r.connection?.org, timezone: r.timezone?.id } as Geo;
        }],
        ["GeoJS", async () => {
          const r = await getJson<Record<string, string | number>>(`https://get.geojs.io/v1/ip/geo/${q(addr)}.json`, { timeoutMs: 5_000 });
          return { country: r.country, country_code: r.country_code, region: r.region, city: r.city, latitude: Number(r.latitude), longitude: Number(r.longitude), asn: r.asn, org: r.organization_name, timezone: r.timezone } as Geo;
        }],
        ["ipinfo", async () => {
          const r = await getJson<Record<string, string>>(`https://ipinfo.io/${q(addr)}/json`, { timeoutMs: 5_000 });
          const [la, lo] = (r.loc ?? "").split(",").map(Number);
          const asn = r.org?.match(/^AS(\d+)/)?.[1];
          return { country_code: r.country, region: r.region, city: r.city, latitude: la ?? null, longitude: lo ?? null, asn: asn ? Number(asn) : null, org: r.org?.replace(/^AS\d+\s*/, "") ?? null, timezone: r.timezone } as Geo;
        }],
        ["iplocation.net", async () => {
          const r = await getJson<Record<string, string>>(`https://api.iplocation.net/?ip=${q(addr)}`, { timeoutMs: 5_000 });
          if (r.response_code !== "200") throw new UpstreamError(r.response_message ?? "lookup failed");
          return { country: r.country_name, country_code: r.country_code2, org: r.isp } as Geo;
        }],
      ];
      const errors: string[] = [];
      for (const [source, fn] of providers) {
        try {
          const g = await fn();
          return { ip: addr, type: isIP(addr) === 6 ? "IPv6" : "IPv4", source, ...empty, ...Object.fromEntries(Object.entries(g).map(([k, v]) => [k, v === undefined || v === "" ? null : v])) };
        } catch (e) {
          errors.push(`${source}: ${e instanceof Error ? e.message.slice(0, 60) : e}`);
        }
      }
      throw new UpstreamError(`all providers failed (${errors.join("; ")})`);
    },
  },
  {
    slug: "qr.create",
    name: "QR code generator",
    kind: "api",
    category: "utility",
    summary: "Create a QR code PNG for any text or URL (returned as a data URL).",
    description: "Renders via goqr.me's public QR API and returns the image inline as base64.",
    priceMicros: PRICE.basic,
    upstream: "goqr.me",
    inputSchema: {
      type: "object",
      properties: { data: { type: "string", description: "Text or URL to encode" }, size: { type: "integer", default: 300, minimum: 100, maximum: 1000 } },
      required: ["data"],
    },
    example: { data: "https://tollvex.com", size: 200 },
    async run({ data, size }) {
      const res = await fetch(`https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&format=png&data=${q(String(data))}`, {
        headers: { "user-agent": USER_AGENT },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new UpstreamError(`upstream returned HTTP ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      return { format: "png", size, bytes: bytes.length, data_url: `data:image/png;base64,${bytes.toString("base64")}` };
    },
  },
];
