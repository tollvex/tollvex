import "server-only";
import { safeFetch, USER_AGENT } from "../net";
import { decodeEntities, getJson, q, UpstreamError, type BuiltinTool } from "./shared";

const pkg = { type: "string" as const, description: "Package name" };

/** Go module proxy paths escape capital letters as "!" + lowercase. */
const goEscape = (path: string) => path.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`);

/** robots.txt groups: user agents and their allow/disallow rules, plus sitemaps. */
function parseRobots(txt: string) {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  const sitemaps: string[] = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(val.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "sitemap") sitemaps.push(val);
    else if ((key === "allow" || key === "disallow") && current) current.rules.push({ allow: key === "allow", path: val });
  }
  return { groups, sitemaps };
}

/** Google-style matching: the longest matching rule wins; "*" wildcards and "$" end anchors. */
function robotsAllows(rules: { allow: boolean; path: string }[], path: string): { allowed: boolean; rule: string | null } {
  let best: { allow: boolean; path: string } | null = null;
  for (const r of rules) {
    if (!r.path) continue; // "Disallow:" with no path allows everything
    // "$" is left unescaped on purpose: in robots.txt it anchors the end, as in a regex.
    const re = new RegExp("^" + r.path.replace(/[.+?^{}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*"));
    if (re.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return { allowed: best ? best.allow : true, rule: best ? `${best.allow ? "Allow" : "Disallow"}: ${best.path}` : null };
}

const SECURITY_HEADERS: { name: string; why: string }[] = [
  { name: "strict-transport-security", why: "forces HTTPS on later visits" },
  { name: "content-security-policy", why: "limits where scripts and other content can load from" },
  { name: "x-content-type-options", why: "stops MIME sniffing (should be nosniff)" },
  { name: "x-frame-options", why: "blocks clickjacking (or use CSP frame-ancestors)" },
  { name: "referrer-policy", why: "controls how much of the URL is sent as Referer" },
  { name: "permissions-policy", why: "turns off browser features the site does not use" },
];

export const MORE_TOOLS: BuiltinTool[] = [
  /* ---------- package registries ---------- */
  {
    slug: "endoflife.product",
    name: "End-of-life dates",
    kind: "data",
    category: "dev",
    summary: "Release cycles, support and end-of-life dates for 400+ products (Node.js, Python, Ubuntu, PostgreSQL...).",
    description: "From endoflife.date. Use the product slug, e.g. nodejs, python, ubuntu, postgresql, kubernetes, django.",
    upstream: "endoflife.date",
    attribution: "Data: endoflife.date (MIT License).",
    inputSchema: { type: "object", properties: { product: { type: "string", description: "e.g. nodejs" }, limit: { type: "integer", minimum: 1, maximum: 30, default: 6 } }, required: ["product"] },
    example: { product: "nodejs", limit: 4 },
    async run({ product, limit }) {
      const slug = String(product).toLowerCase().trim().replace(/[^a-z0-9.+-]+/g, "-");
      type Cycle = { cycle: string; releaseDate?: string; eol: string | boolean; latest?: string; latestReleaseDate?: string; lts?: string | boolean; support?: string | boolean };
      let cycles: Cycle[];
      try {
        cycles = await getJson<Cycle[]>(`https://endoflife.date/api/${q(slug)}.json`);
      } catch (e) {
        if (!(e instanceof UpstreamError) || e.message !== "not found") throw e;
        const all = await getJson<string[]>("https://endoflife.date/api/all.json");
        const close = all.filter((p) => p.includes(slug) || slug.includes(p)).slice(0, 10);
        throw new UpstreamError(`unknown product "${slug}"${close.length ? `; did you mean: ${close.join(", ")}` : ""}`);
      }
      const today = new Date().toISOString().slice(0, 10);
      return {
        product: slug,
        cycles: cycles.slice(0, Number(limit)).map((c) => ({
          cycle: c.cycle,
          released: c.releaseDate ?? null,
          latest: c.latest ?? null,
          latest_released: c.latestReleaseDate ?? null,
          lts: c.lts ?? null,
          active_support_until: c.support ?? null,
          eol: c.eol,
          supported: c.eol === false || (typeof c.eol === "string" && c.eol > today),
        })),
        url: `https://endoflife.date/${slug}`,
      };
    },
  },
  {
    slug: "depsdev.package",
    name: "Open source package insights",
    kind: "data",
    category: "dev",
    summary: "License, known security advisories and links for an npm, PyPI, Go, Maven, Cargo or NuGet package.",
    description: "From Google's deps.dev. Defaults to the package's default (latest stable) version.",
    upstream: "deps.dev",
    attribution: "Data: deps.dev by Google (CC BY 4.0).",
    inputSchema: {
      type: "object",
      properties: {
        system: { type: "string", enum: ["npm", "pypi", "go", "maven", "cargo", "nuget"] },
        name: pkg,
        version: { type: "string", description: "Default: the default version" },
      },
      required: ["system", "name"],
    },
    example: { system: "npm", name: "express" },
    async run({ system, name, version }) {
      const sys = String(system).toUpperCase();
      const n = q(String(name));
      let v = version ? String(version) : "";
      if (!v) {
        const p = await getJson<{ versions: { versionKey: { version: string }; isDefault: boolean; publishedAt?: string }[] }>(`https://api.deps.dev/v3/systems/${sys}/packages/${n}`, { timeoutMs: 20_000 });
        v = (p.versions.find((x) => x.isDefault) ?? p.versions[p.versions.length - 1])?.versionKey.version ?? "";
        if (!v) throw new UpstreamError("no versions found");
      }
      type Ver = { publishedAt?: string; isDeprecated: boolean; deprecatedReason?: string; licenses: string[]; advisoryKeys: { id: string }[]; links: { label: string; url: string }[] };
      const d = await getJson<Ver>(`https://api.deps.dev/v3/systems/${sys}/packages/${n}/versions/${q(v)}`);
      return {
        system: String(system),
        name,
        version: v,
        published: d.publishedAt ?? null,
        deprecated: d.isDeprecated ? d.deprecatedReason || true : false,
        licenses: d.licenses,
        advisories: d.advisoryKeys.map((a) => ({ id: a.id, url: `https://osv.dev/vulnerability/${a.id}` })),
        links: Object.fromEntries(d.links.map((l) => [l.label.toLowerCase(), l.url])),
        url: `https://deps.dev/${String(system).toLowerCase()}/${n}/${q(v)}`,
      };
    },
  },
  {
    slug: "rubygems.package",
    name: "RubyGems package",
    kind: "api",
    category: "dev",
    summary: "Latest version, downloads, license and links for a Ruby gem.",
    description: "From the RubyGems.org API.",
    upstream: "RubyGems.org",
    attribution: "Data: RubyGems.org API.",
    inputSchema: { type: "object", properties: { name: pkg }, required: ["name"] },
    example: { name: "rails" },
    async run({ name }) {
      type Gem = { name: string; version: string; version_created_at: string; downloads: number; version_downloads: number; info: string; licenses: string[] | null; authors: string; homepage_uri: string | null; source_code_uri: string | null; project_uri: string };
      const g = await getJson<Gem>(`https://rubygems.org/api/v1/gems/${q(String(name))}.json`);
      return {
        name: g.name,
        version: g.version,
        released: g.version_created_at?.slice(0, 10) ?? null,
        downloads_total: g.downloads,
        downloads_this_version: g.version_downloads,
        summary: g.info,
        licenses: g.licenses ?? [],
        authors: g.authors,
        homepage: g.homepage_uri,
        source: g.source_code_uri,
        url: g.project_uri,
      };
    },
  },
  {
    slug: "go.module",
    name: "Go module",
    kind: "api",
    category: "dev",
    summary: "Latest version and release time of a Go module, from the Go module proxy.",
    description: "Module path such as github.com/gin-gonic/gin. Includes the version list.",
    upstream: "proxy.golang.org",
    attribution: "Data: Go module proxy (proxy.golang.org).",
    inputSchema: { type: "object", properties: { module: { type: "string", description: "e.g. github.com/gin-gonic/gin" } }, required: ["module"] },
    example: { module: "github.com/gin-gonic/gin" },
    async run({ module }) {
      const path = String(module).trim().replace(/^https?:\/\//, "");
      const esc = goEscape(path);
      type Latest = { Version: string; Time: string; Origin?: { URL?: string } };
      const [latest, list] = await Promise.all([
        getJson<Latest>(`https://proxy.golang.org/${esc}/@latest`),
        fetch(`https://proxy.golang.org/${esc}/@v/list`, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(15_000) }).then((r) => (r.ok ? r.text() : "")),
      ]);
      const versions = list.split("\n").filter(Boolean);
      return {
        module: path,
        latest: latest.Version,
        released: latest.Time,
        repository: latest.Origin?.URL ?? null,
        version_count: versions.length,
        recent_versions: versions.slice(-10).reverse(),
        docs: `https://pkg.go.dev/${path}`,
      };
    },
  },
  {
    slug: "maven.search",
    name: "Maven Central search",
    kind: "api",
    category: "dev",
    summary: "Find Java/Kotlin libraries on Maven Central: group, artifact, latest version.",
    description: "Give group and artifact for one library (most reliable), or a keyword to search.",
    upstream: "Maven Central, deps.dev",
    attribution: "Data: deps.dev (Google Open Source Insights, CC BY 4.0) and Maven Central search (search.maven.org).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords, e.g. json parser" },
        group: { type: "string", description: "e.g. com.google.guava" },
        artifact: { type: "string", description: "e.g. guava" },
        limit: { type: "integer", minimum: 1, maximum: 20, default: 5 },
      },
    },
    example: { group: "com.google.guava", artifact: "guava" },
    async run({ query, group, artifact, limit }) {
      if (group && artifact) {
        type V = { versionKey: { version: string }; publishedAt?: string; isDefault: boolean };
        const name = `${group}:${artifact}`;
        const { versions } = await getJson<{ versions: V[] }>(`https://api.deps.dev/v3/systems/maven/packages/${q(name)}`);
        const at = (v: V) => Date.parse(v.publishedAt ?? "") || 0;
        const newest = versions.find((v) => v.isDefault) ?? [...versions].sort((a, b) => at(b) - at(a))[0];
        if (!newest) throw new UpstreamError("no published versions");
        return {
          total: 1,
          artifacts: [
            {
              group,
              artifact,
              latest: newest.versionKey.version,
              updated: newest.publishedAt?.slice(0, 10) ?? null,
              versions: versions.length,
              dependency: `${name}:${newest.versionKey.version}`,
              url: `https://central.sonatype.com/artifact/${group}/${artifact}`,
            },
          ],
        };
      }
      const parts = [group && `g:"${group}"`, artifact && `a:"${artifact}"`].filter(Boolean).join(" AND ");
      const term = parts || String(query ?? "");
      if (!term) throw new UpstreamError("give query, or group and/or artifact");
      type Doc = { g: string; a: string; latestVersion: string; timestamp: number; versionCount: number; p: string };
      const j = await getJson<{ response: { numFound: number; docs: Doc[] } }>(`https://search.maven.org/solrsearch/select?q=${q(term)}&rows=${Number(limit)}&wt=json`, { timeoutMs: 20_000 }).catch((e) => {
        throw new UpstreamError(`Maven Central search is not answering (${e instanceof Error ? e.message : e}); give both group and artifact to look a library up directly`);
      });
      return {
        total: j.response.numFound,
        artifacts: j.response.docs.map((d) => ({
          group: d.g,
          artifact: d.a,
          latest: d.latestVersion,
          updated: new Date(d.timestamp).toISOString().slice(0, 10),
          versions: d.versionCount,
          packaging: d.p,
          dependency: `${d.g}:${d.a}:${d.latestVersion}`,
          url: `https://central.sonatype.com/artifact/${d.g}/${d.a}`,
        })),
      };
    },
  },
  {
    slug: "nuget.package",
    name: "NuGet package",
    kind: "api",
    category: "dev",
    summary: "Latest version, downloads and description of a .NET package on NuGet.",
    description: "From the NuGet search service.",
    upstream: "NuGet.org",
    attribution: "Data: NuGet.org API.",
    inputSchema: { type: "object", properties: { name: pkg }, required: ["name"] },
    example: { name: "Newtonsoft.Json" },
    async run({ name }) {
      type P = { id: string; version: string; description: string; totalDownloads: number; projectUrl?: string; licenseUrl?: string; authors: string[] | string; tags?: string[]; verified?: boolean; versions: { version: string }[] };
      const j = await getJson<{ data: P[] }>(`https://azuresearch-usnc.nuget.org/query?q=packageid:${q(String(name))}&take=1&semVerLevel=2.0.0&prerelease=false`);
      const p = j.data[0];
      if (!p) throw new UpstreamError(`no NuGet package "${name}"`);
      return {
        id: p.id,
        version: p.version,
        description: p.description?.slice(0, 500) ?? null,
        downloads_total: p.totalDownloads,
        authors: Array.isArray(p.authors) ? p.authors : [p.authors],
        verified_owner: p.verified ?? null,
        tags: p.tags?.slice(0, 10) ?? [],
        project: p.projectUrl ?? null,
        recent_versions: p.versions.slice(-8).reverse().map((v) => v.version),
        url: `https://www.nuget.org/packages/${p.id}`,
      };
    },
  },
  {
    slug: "packagist.package",
    name: "Packagist (PHP) package",
    kind: "api",
    category: "dev",
    summary: "Latest version, license and requirements of a PHP Composer package.",
    description: "Package name as vendor/package, e.g. laravel/framework.",
    upstream: "Packagist.org",
    attribution: "Data: Packagist.org.",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "vendor/package" } }, required: ["name"] },
    example: { name: "guzzlehttp/guzzle" },
    async run({ name }) {
      const n = String(name).toLowerCase().trim();
      if (!/^[a-z0-9]([_.-]?[a-z0-9]+)*\/[a-z0-9](([_.]|-{1,2})?[a-z0-9]+)*$/.test(n)) throw new UpstreamError("name must look like vendor/package");
      type V = { version: string; description?: string; homepage?: string; license?: string[]; time?: string; require?: Record<string, string>; source?: { url: string } };
      const j = await getJson<{ packages: Record<string, V[]> }>(`https://repo.packagist.org/p2/${n}.json`, { timeoutMs: 20_000 });
      const versions = j.packages[n] ?? [];
      const latest = versions.find((v) => !/dev|alpha|beta|rc/i.test(v.version)) ?? versions[0];
      if (!latest) throw new UpstreamError("no versions found");
      const first = versions[0] ?? latest; // the minified format only repeats fields that change
      return {
        name: n,
        latest: latest.version,
        released: latest.time?.slice(0, 10) ?? null,
        description: latest.description ?? first.description ?? null,
        license: latest.license ?? first.license ?? [],
        requires: latest.require ?? first.require ?? {},
        source: latest.source?.url ?? first.source?.url ?? null,
        homepage: latest.homepage ?? first.homepage ?? null,
        url: `https://packagist.org/packages/${n}`,
      };
    },
  },

  /* ---------- environment and web ---------- */
  {
    slug: "carbon.intensity_uk",
    name: "UK grid carbon intensity",
    kind: "data",
    category: "geo",
    summary: "Carbon intensity (gCO2/kWh) and generation mix of the British electricity grid right now.",
    description: "National figures, or a region by postcode outcode (e.g. SW1A, M1, EH1). Useful to schedule work for when the grid is cleaner.",
    upstream: "National Energy System Operator Carbon Intensity API",
    attribution: "Data: Carbon Intensity API, National Energy System Operator (CC BY 4.0).",
    inputSchema: { type: "object", properties: { postcode: { type: "string", description: "UK outcode, e.g. SW1A; omit for national" } } },
    example: {},
    async run({ postcode }) {
      type Mix = { fuel: string; perc: number }[];
      if (postcode) {
        const out = String(postcode).toUpperCase().trim().split(/\s+/)[0];
        type R = { data: { shortname: string; data: { from: string; to: string; intensity: { forecast: number; index: string }; generationmix: Mix }[] }[] };
        const j = await getJson<R>(`https://api.carbonintensity.org.uk/regional/postcode/${q(out)}`).catch((e) => {
          throw e instanceof UpstreamError && /400/.test(e.message) ? new UpstreamError(`unknown UK outcode "${out}"`) : e;
        });
        const r = j.data[0];
        const d = r.data[0];
        return { region: r.shortname, postcode: out, from: d.from, to: d.to, intensity_g_per_kwh: d.intensity.forecast, index: d.intensity.index, generation_mix_percent: Object.fromEntries(d.generationmix.map((m) => [m.fuel, m.perc])) };
      }
      const [i, g] = await Promise.all([
        getJson<{ data: { from: string; to: string; intensity: { forecast: number; actual: number | null; index: string } }[] }>("https://api.carbonintensity.org.uk/intensity"),
        getJson<{ data: { generationmix: Mix } }>("https://api.carbonintensity.org.uk/generation"),
      ]);
      const d = i.data[0];
      return {
        region: "Great Britain",
        from: d.from,
        to: d.to,
        intensity_g_per_kwh: d.intensity.actual ?? d.intensity.forecast,
        forecast_g_per_kwh: d.intensity.forecast,
        index: d.intensity.index,
        generation_mix_percent: Object.fromEntries(g.data.generationmix.map((m) => [m.fuel, m.perc])),
      };
    },
  },
  {
    slug: "wayback.lookup",
    name: "Wayback Machine lookup",
    kind: "api",
    category: "web",
    summary: "Find the archived copy of a web page closest to a date in the Internet Archive.",
    description: "Returns the snapshot URL and time. Good for dead links and seeing how a page looked before.",
    upstream: "Internet Archive Wayback Machine",
    attribution: "Archive: Internet Archive Wayback Machine (web.archive.org).",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD, default: the newest snapshot" } },
      required: ["url"],
    },
    example: { url: "example.com", date: "2010-01-01" },
    async run({ url, date }) {
      const ts = date ? String(date).replace(/\D/g, "").slice(0, 14) : "";
      type W = { archived_snapshots: { closest?: { available: boolean; url: string; timestamp: string; status: string } } };
      const j = await getJson<W>(`https://archive.org/wayback/available?url=${q(String(url))}${ts ? `&timestamp=${ts}` : ""}`, { timeoutMs: 20_000 });
      const c = j.archived_snapshots.closest;
      if (!c?.available) return { url, archived: false, snapshot: null };
      const t = c.timestamp;
      return {
        url,
        archived: true,
        snapshot: c.url.replace(/^http:/, "https:"),
        captured_at: `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}T${t.slice(8, 10)}:${t.slice(10, 12)}:${t.slice(12, 14)}Z`,
        http_status: c.status,
        all_captures: `https://web.archive.org/web/*/${String(url)}`,
      };
    },
  },
  {
    slug: "web.robots",
    name: "robots.txt check",
    kind: "api",
    category: "web",
    summary: "Read a site's robots.txt: may a given crawler fetch a path, which rules apply, which sitemaps exist.",
    description: "Check before you crawl. Uses the longest-match rule (as Google does) with * and $ patterns.",
    upstream: "The site itself",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Any URL on the site; its path is the one checked" },
        user_agent: { type: "string", default: "*", description: "Crawler name, e.g. GPTBot" },
      },
      required: ["url"],
    },
    example: { url: "https://www.wikipedia.org/wiki/Special:Random", user_agent: "GPTBot" },
    async run({ url, user_agent }) {
      const u = new URL(/^https?:\/\//i.test(String(url)) ? String(url) : `https://${url}`);
      const res = await safeFetch(`${u.origin}/robots.txt`, { headers: { "user-agent": USER_AGENT }, maxBytes: 500_000 });
      if (res.status === 404 || res.status === 410) return { site: u.origin, robots_txt: false, allowed: true, note: "no robots.txt: everything is allowed" };
      if (res.status >= 400) throw new UpstreamError(`robots.txt returned HTTP ${res.status}`);
      const { groups, sitemaps } = parseRobots(res.body);
      const ua = String(user_agent).toLowerCase();
      const group = groups.find((g) => g.agents.some((a) => a !== "*" && ua.includes(a))) ?? groups.find((g) => g.agents.includes("*"));
      const path = u.pathname + u.search;
      const verdict = robotsAllows(group?.rules ?? [], path);
      return {
        site: u.origin,
        robots_txt: true,
        user_agent,
        path,
        allowed: verdict.allowed,
        matched_rule: verdict.rule,
        group_for: group?.agents ?? null,
        rules_in_group: group?.rules.length ?? 0,
        named_agents: [...new Set(groups.flatMap((g) => g.agents).filter((a) => a !== "*"))].slice(0, 40),
        sitemaps,
      };
    },
  },
  {
    slug: "web.headers",
    name: "Security headers check",
    kind: "api",
    category: "web",
    summary: "Check a site's HTTP security headers (HSTS, CSP, X-Frame-Options...) and get a grade.",
    description: "Fetches the URL and reports which recommended security headers are present or missing, plus server and caching headers.",
    upstream: "The site itself",
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    example: { url: "https://github.com" },
    async run({ url }) {
      const target = /^https?:\/\//i.test(String(url)) ? String(url) : `https://${url}`;
      const res = await safeFetch(target, { headers: { "user-agent": USER_AGENT }, maxBytes: 2_000_000 });
      const h = res.headers;
      const checks = SECURITY_HEADERS.map((s) => ({ header: s.name, present: h.has(s.name), value: h.get(s.name)?.slice(0, 300) ?? null, why: s.why }));
      // CSP frame-ancestors covers clickjacking too.
      const xfo = checks.find((c) => c.header === "x-frame-options")!;
      if (!xfo.present && /frame-ancestors/i.test(h.get("content-security-policy") ?? "")) Object.assign(xfo, { present: true, value: "(via CSP frame-ancestors)" });
      const score = checks.filter((c) => c.present).length;
      const https = res.url.startsWith("https:");
      const grade = !https ? "F" : ["F", "E", "D", "C", "B", "A", "A+"][score];
      return {
        url: res.url,
        status: res.status,
        https,
        grade,
        score: `${score}/${checks.length}`,
        headers: checks,
        missing: checks.filter((c) => !c.present).map((c) => c.header),
        server: h.get("server"),
        powered_by: h.get("x-powered-by"),
        cache_control: h.get("cache-control"),
      };
    },
  },
  {
    slug: "web.sitemap",
    name: "Sitemap reader",
    kind: "api",
    category: "web",
    summary: "List the pages in a site's XML sitemap (or the child sitemaps of a sitemap index).",
    description: "Give a sitemap URL, or a site URL to use the sitemap named in robots.txt (or /sitemap.xml).",
    upstream: "The site itself",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 500, default: 50 } },
      required: ["url"],
    },
    example: { url: "https://www.sitemaps.org", limit: 10 },
    async run({ url, limit }) {
      const u = new URL(/^https?:\/\//i.test(String(url)) ? String(url) : `https://${url}`);
      let sitemapUrl = u.toString();
      if (!/\.xml(\.gz)?$|sitemap/i.test(u.pathname)) {
        const robots = await safeFetch(`${u.origin}/robots.txt`, { headers: { "user-agent": USER_AGENT }, maxBytes: 500_000 }).catch(() => null);
        sitemapUrl = (robots && robots.status < 400 ? parseRobots(robots.body).sitemaps[0] : undefined) ?? `${u.origin}/sitemap.xml`;
      }
      if (/\.gz$/i.test(sitemapUrl)) throw new UpstreamError("gzipped sitemaps are not supported; pass an uncompressed sitemap URL");
      const res = await safeFetch(sitemapUrl, { headers: { "user-agent": USER_AGENT, accept: "application/xml,text/xml" }, maxBytes: 5_000_000, timeoutMs: 25_000 });
      if (res.status >= 400) throw new UpstreamError(`sitemap returned HTTP ${res.status}`);
      const xml = res.body;
      const isIndex = /<sitemapindex[\s>]/i.test(xml);
      const blocks = xml.match(isIndex ? /<sitemap>[\s\S]*?<\/sitemap>/gi : /<url>[\s\S]*?<\/url>/gi) ?? [];
      const tag = (b: string, t: string) => {
        const m = b.match(new RegExp(`<${t}>\\s*(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?\\s*</${t}>`, "i"));
        return m ? decodeEntities(m[1].trim()) : null;
      };
      const entries = blocks.slice(0, Number(limit)).map((b) => ({ loc: tag(b, "loc"), lastmod: tag(b, "lastmod") }));
      return { sitemap: res.url, type: isIndex ? "sitemap index" : "urlset", total: blocks.length, entries };
    },
  },
];
