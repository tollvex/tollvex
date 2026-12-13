import "server-only";
import { getJson, q, stripTags, UpstreamError, type BuiltinTool } from "./shared";

type MetObject = {
  objectID: number;
  title: string;
  artistDisplayName: string;
  objectDate: string;
  medium: string;
  department: string;
  culture: string;
  isPublicDomain: boolean;
  primaryImageSmall: string;
  objectURL: string;
  creditLine: string;
};

/** Image search on Wikimedia Commons, in the shape openverse.images returns. Commons only hosts files free for commercial use. */
async function commonsImages(query: string, limit: number, licenseType: string) {
  type Meta = Record<string, { value: string } | undefined>;
  type Page = { title: string; index: number; imageinfo?: { url: string; thumburl?: string; descriptionurl: string; width: number; height: number; extmetadata?: Meta }[] };
  const j = await getJson<{ query?: { searchinfo?: { totalhits: number }; pages?: Record<string, Page> } }>(
    `https://commons.wikimedia.org/w/api.php?action=query&format=json&generator=search&gsrnamespace=6&gsrsearch=${q(`filetype:bitmap ${query}`)}&gsrlimit=${limit}&prop=imageinfo&iiprop=url|size|extmetadata&iiurlwidth=640`,
  );
  const images = Object.values(j.query?.pages ?? {})
    .sort((a, b) => a.index - b.index)
    .flatMap((p) => {
      const i = p.imageinfo?.[0];
      if (!i) return [];
      const m = i.extmetadata ?? {};
      const creator = m.Artist ? stripTags(m.Artist.value) : null;
      const license = m.LicenseShortName?.value ?? "see page";
      const title = p.title.replace(/^File:/, "").replace(/\.\w+$/, "");
      return [{ title, creator, license, license_url: m.LicenseUrl?.value ?? null, credit: `"${title}"${creator ? ` by ${creator}` : ""}, ${license}, via Wikimedia Commons`, url: i.url, thumbnail: i.thumburl ?? i.url, page: i.descriptionurl, source: "wikimedia_commons", size: `${i.width}x${i.height}` }];
    });
  return { total: images.length, images, note: `Openverse was unavailable; results are from Wikimedia Commons${licenseType === "modification" ? " (check that each license allows changes)" : ""}.` };
}

export const CULTURE_TOOLS: BuiltinTool[] = [
  {
    slug: "met.artworks",
    name: "Met Museum artworks",
    kind: "data",
    category: "search",
    summary: "Search The Metropolitan Museum of Art collection: title, artist, date, medium and image.",
    description: "Searches the Met's open collection API. Public-domain works (Open Access) can be reused freely; others are shown for reference.",
    upstream: "The Metropolitan Museum of Art",
    attribution: "Data: The Metropolitan Museum of Art Collection API. Open Access images and data are CC0.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        public_domain_only: { type: "boolean", default: false },
        limit: { type: "integer", minimum: 1, maximum: 6, default: 3 },
      },
      required: ["query"],
    },
    example: { query: "sunflowers", limit: 3 },
    async run({ query, public_domain_only, limit }) {
      const n = Number(limit);
      const s = await getJson<{ total: number; objectIDs: number[] | null }>(
        `https://collectionapi.metmuseum.org/public/collection/v1.1/search?q=${q(String(query))}&hasImages=true&limit=${Math.min(n * 2, 12)}`,
      );
      // Each object is one more request; fetch at most 12 so a call stays well under the Workers subrequest limit.
      const ids = (s.objectIDs ?? []).slice(0, Math.min(n * 2, 12));
      const objects = (await Promise.all(ids.map((id) => getJson<MetObject>(`https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`).catch(() => null))))
        .filter((o): o is MetObject => !!o && (!public_domain_only || o.isPublicDomain))
        .slice(0, n);
      return {
        total: s.total,
        artworks: objects.map((o) => ({
          id: o.objectID,
          title: o.title,
          artist: o.artistDisplayName || null,
          date: o.objectDate || null,
          medium: o.medium || null,
          department: o.department || null,
          culture: o.culture || null,
          public_domain: o.isPublicDomain,
          image: o.primaryImageSmall || null,
          url: o.objectURL,
          credit: o.creditLine || null,
        })),
      };
    },
  },
  {
    slug: "openverse.images",
    name: "Openly licensed images",
    kind: "data",
    category: "search",
    summary: "Find Creative Commons and public-domain images, with the license and credit line for each.",
    description: "Searches Openverse (WordPress.org). Each result carries its own license; follow it and credit the creator when you reuse an image.",
    upstream: "Openverse",
    attribution: "Search: Openverse (openverse.org). Each image is under the license shown with it.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        license_type: { type: "string", enum: ["all", "commercial", "modification"], default: "all", description: "commercial = allows commercial use" },
        limit: { type: "integer", minimum: 1, maximum: 20, default: 5 },
      },
      required: ["query"],
    },
    example: { query: "lighthouse", license_type: "commercial", limit: 3 },
    async run({ query, license_type, limit }) {
      type Img = { title: string; creator: string | null; license: string; license_version: string; license_url: string; url: string; thumbnail: string; foreign_landing_url: string; source: string; attribution: string | null; width?: number; height?: number };
      const lt = license_type === "all" ? "" : `&license_type=${q(String(license_type))}`;
      const j = await getJson<{ result_count: number; results: Img[] }>(`https://api.openverse.org/v1/images/?q=${q(String(query))}&page_size=${Number(limit)}${lt}`).catch((e) => {
        if (/HTTP (429|5\d\d|403)|timeout/i.test(String(e))) return null;
        throw e;
      });
      // Openverse blocks shared server IPs at busy times; Wikimedia Commons has the same kind of openly licensed images.
      if (!j) return commonsImages(String(query), Number(limit), String(license_type));
      return {
        total: j.result_count,
        images: j.results.map((i) => ({
          title: i.title,
          creator: i.creator,
          license: `${i.license.toUpperCase()} ${i.license_version}`.trim(),
          license_url: i.license_url,
          credit: i.attribution,
          url: i.url,
          thumbnail: i.thumbnail,
          page: i.foreign_landing_url,
          source: i.source,
          size: i.width && i.height ? `${i.width}x${i.height}` : null,
        })),
      };
    },
  },
  {
    slug: "gbif.species",
    name: "Species lookup",
    kind: "data",
    category: "science",
    summary: "Identify a species by name: taxonomy, status, common names and how many occurrences are recorded.",
    description: "Matches a scientific or common name against the GBIF backbone taxonomy.",
    upstream: "GBIF",
    attribution: "Data: GBIF.org (Global Biodiversity Information Facility), backbone taxonomy and occurrence index.",
    inputSchema: { type: "object", properties: { name: { type: "string", description: "Scientific or common name, e.g. Panthera leo or red fox" } }, required: ["name"] },
    example: { name: "Panthera leo" },
    async run({ name }) {
      type Match = { usageKey?: number; scientificName?: string; canonicalName?: string; rank?: string; status?: string; matchType: string; confidence?: number; kingdom?: string; phylum?: string; class?: string; order?: string; family?: string; genus?: string };
      let m = await getJson<Match>(`https://api.gbif.org/v1/species/match?name=${q(String(name))}`);
      if (!m.usageKey) {
        // Not a scientific name: try vernacular (common) names.
        const s = await getJson<{ results: { key: number; nubKey?: number }[] }>(`https://api.gbif.org/v1/species/search?q=${q(String(name))}&qField=VERNACULAR&limit=1&datasetKey=d7dddbf4-2cf0-4f39-9b2a-bb099caae36c`);
        const key = s.results[0]?.nubKey ?? s.results[0]?.key;
        if (!key) throw new UpstreamError(`no species matches "${name}"`);
        const sp = await getJson<Match & { key: number }>(`https://api.gbif.org/v1/species/${key}`);
        m = { ...sp, usageKey: sp.key, matchType: "VERNACULAR" };
      }
      const [vern, occ] = await Promise.all([
        getJson<{ results: { vernacularName: string; language: string }[] }>(`https://api.gbif.org/v1/species/${m.usageKey}/vernacularNames?limit=50`).catch(() => ({ results: [] })),
        getJson<number>(`https://api.gbif.org/v1/occurrence/count?taxonKey=${m.usageKey}`).catch(() => null),
      ]);
      const english = [...new Set(vern.results.filter((v) => v.language === "eng").map((v) => v.vernacularName))].slice(0, 5);
      return {
        key: m.usageKey,
        scientific_name: m.scientificName,
        canonical_name: m.canonicalName,
        rank: m.rank,
        status: m.status,
        match: m.matchType,
        common_names_en: english,
        taxonomy: { kingdom: m.kingdom, phylum: m.phylum, class: m.class, order: m.order, family: m.family, genus: m.genus },
        occurrences_recorded: occ,
        url: `https://www.gbif.org/species/${m.usageKey}`,
      };
    },
  },
  {
    slug: "wikipedia.onthisday",
    name: "On this day",
    kind: "data",
    category: "search",
    summary: "Notable events, births and deaths on a calendar day, from Wikipedia.",
    description: "Defaults to today (UTC). Each item links to its Wikipedia article.",
    upstream: "Wikimedia Feed API",
    attribution: "Text: Wikipedia contributors, CC BY-SA 4.0, via the Wikimedia Feed API.",
    inputSchema: {
      type: "object",
      properties: {
        month: { type: "integer", minimum: 1, maximum: 12 },
        day: { type: "integer", minimum: 1, maximum: 31 },
        type: { type: "string", enum: ["selected", "events", "births", "deaths", "holidays"], default: "selected" },
        limit: { type: "integer", minimum: 1, maximum: 30, default: 8 },
        language: { type: "string", default: "en", description: "Wikipedia language code" },
      },
    },
    example: { type: "selected", limit: 5 },
    async run({ month, day, type, limit, language }) {
      const now = new Date();
      const mm = String(month ?? now.getUTCMonth() + 1).padStart(2, "0");
      const dd = String(day ?? now.getUTCDate()).padStart(2, "0");
      const lang = String(language).replace(/[^a-z-]/gi, "") || "en";
      type Item = { text: string; year?: number; pages: { titles?: { normalized: string }; content_urls?: { desktop: { page: string } } }[] };
      const j = await getJson<Record<string, Item[]>>(`https://api.wikimedia.org/feed/v1/wikipedia/${lang}/onthisday/${q(String(type))}/${mm}/${dd}`, { timeoutMs: 20_000 });
      const items = (j[String(type)] ?? []).slice(0, Number(limit));
      return {
        date: `${mm}-${dd}`,
        type,
        items: items.map((i) => ({
          year: i.year ?? null,
          text: i.text,
          article: i.pages[0]?.titles?.normalized ?? null,
          url: i.pages[0]?.content_urls?.desktop.page ?? null,
        })),
      };
    },
  },
  {
    slug: "zenodo.search",
    name: "Research datasets and software",
    kind: "data",
    category: "research",
    summary: "Search Zenodo for open research datasets, software, papers and posters, with DOIs and licenses.",
    description: "Zenodo (CERN) hosts open research outputs of every kind. Each record shows its license.",
    upstream: "Zenodo",
    attribution: "Metadata: Zenodo (CERN), CC0. Each record is under the license shown with it.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        type: { type: "string", enum: ["dataset", "software", "publication", "poster", "presentation", "image", "video"] },
        limit: { type: "integer", minimum: 1, maximum: 20, default: 5 },
      },
      required: ["query"],
    },
    example: { query: "climate model", type: "dataset", limit: 3 },
    async run({ query, type, limit }) {
      type Hit = { doi?: string; links: { self_html: string }; metadata: { title: string; publication_date: string; creators: { name: string }[]; description?: string; resource_type: { type: string; title?: string }; license?: { id: string }; access_right?: string } };
      const t = type ? `&type=${q(String(type))}` : "";
      const j = await getJson<{ hits: { total: number; hits: Hit[] } }>(`https://zenodo.org/api/records?q=${q(String(query))}&size=${Number(limit)}&sort=bestmatch${t}`, { timeoutMs: 20_000 });
      return {
        total: j.hits.total,
        records: j.hits.hits.map((h) => ({
          title: h.metadata.title,
          type: h.metadata.resource_type.title ?? h.metadata.resource_type.type,
          published: h.metadata.publication_date,
          creators: h.metadata.creators.slice(0, 5).map((c) => c.name),
          license: h.metadata.license?.id ?? null,
          access: h.metadata.access_right ?? null,
          doi: h.doi ?? null,
          description: h.metadata.description ? stripTags(h.metadata.description).slice(0, 400) : null,
          url: h.links.self_html,
        })),
      };
    },
  },
];
