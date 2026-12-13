import "server-only";
import type { Kind } from "../categories";
import { USER_AGENT } from "../net";
import type { InputSchema } from "../schema";

/**
 * A first-party resource. `run` gets validated input (defaults applied) and
 * returns JSON-serialisable output. Throwing means "failed, not charged".
 */
export type BuiltinTool = {
  slug: string;
  name: string;
  kind: Kind;
  category: string;
  summary: string;
  description: string;
  /** Worst-case Claude cost of one call in micro-USD; set only on AI skills, counts against the free AI limit. */
  aiCostMicros?: number;
  upstream: string;
  /** Source credit and license notice returned with every result (required by many upstream terms). */
  attribution?: string;
  inputSchema: InputSchema;
  example: Record<string, unknown>;
  /** `usedToday`: fresh calls all users made today, given when globalDailyLimit is set. */
  run: (input: Record<string, unknown>, ctx?: { usedToday: number }) => Promise<unknown>;
  /** Env var (an upstream API key) the tool needs; hidden from the catalog until it is set. */
  requiresEnv?: string;
  /** Extra env vars that must also be set (for example a key and its secret). */
  requiresEnvAll?: string[];
  /** Result cache TTL in seconds (0 or unset: never cached). Overrides the table in cache.ts. */
  cacheTtl?: number;
  /**
   * Health probe settings. `false`: never probed (scarce quota or slow upstream; status comes
   * from real calls). `everyMinutes`: minimum gap between probes. `weight`: subrequests one probe makes.
   */
  probe?: false | { everyMinutes?: number; weight?: number };
  /** Successful upstream calls allowed per UTC day across all users, to protect a small free quota. */
  globalDailyLimit?: number;
  /** The part of that one user may take per UTC day, so nobody uses it up for everyone. */
  userDailyLimit?: number;
  /** Plain-language notes on what the upstream's free plan cannot do or how much it allows. */
  limits?: string;
};

export const isAvailable = (t: BuiltinTool) =>
  (!t.requiresEnv || !!process.env[t.requiresEnv]) && (t.requiresEnvAll ?? []).every((k) => !!process.env[k]);

export const q = encodeURIComponent;

export class UpstreamError extends Error {}

/**
 * Fetch with one retry on HTTP 429 (honouring Retry-After up to 3 s), and
 * upstream error text included in the message so failures are diagnosable.
 */
async function request(url: string, init: RequestInit & { timeoutMs?: number }, accept?: string): Promise<Response> {
  const { timeoutMs = 15_000, headers, ...rest } = init;
  const go = () =>
    fetch(url, {
      ...rest,
      headers: { "user-agent": USER_AGENT, ...(accept ? { accept } : {}), ...(headers as Record<string, string>) },
      signal: AbortSignal.timeout(timeoutMs),
    });
  let res = await go();
  if (res.status === 429) {
    const wait = Math.min(Number(res.headers.get("retry-after")) * 1000 || 1_500, 3_000);
    await new Promise((r) => setTimeout(r, wait));
    res = await go();
  } else if ([502, 503, 504, 520, 521, 522, 523, 524].includes(res.status)) {
    // Free upstreams blip; one quick retry clears most of these.
    await new Promise((r) => setTimeout(r, 800));
    res = await go();
  }
  if (res.status === 404) throw new UpstreamError("not found");
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 140);
    throw new UpstreamError(`upstream returned HTTP ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  return res;
}

export async function getJson<T = unknown>(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  return (await (await request(url, init, "application/json")).json()) as T;
}

export async function getText(url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<string> {
  return (await request(url, init)).text();
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'" };
export const decodeEntities = (s: string) =>
  s
    .replace(/&(nbsp|amp|lt|gt|quot|#39|apos);/g, (_, e) => ENTITIES[e])
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));

export function htmlToText(html: string): { title: string; text: string } {
  const title = decodeEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? "");
  const text = decodeEntities(
    html
      .replace(/<(script|style|noscript|svg|head|nav|footer)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<\/(p|div|h[1-6]|li|tr|br|section|article)>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
  return { title, text };
}

/** Pulls the text of the first `<tag>` inside an XML fragment. */
export const xmlTag = (xml: string, tag: string) =>
  decodeEntities(xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"))?.[1]?.replace(/<!\[CDATA\[|\]\]>/g, "").trim() ?? "");

export const stripTags = (s: string) => decodeEntities(s.replace(/<[^>]+>/g, "")).trim();

/** Rows -> CSV text, for Runs that return tables. */
export function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const cols = Object.keys(rows[0]);
  const cell = (v: unknown) => {
    const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n");
}

export type Country = {
  name: { common: string; official: string };
  cca2: string;
  cca3: string;
  capital: string[];
  region: string;
  subregion: string;
  area: number;
  languages?: Record<string, string>;
  currencies?: Record<string, { name: string; symbol?: string }>;
  borders: string[];
  callingCodes: string[];
  tld: string[];
  latlng: number[];
  landlocked: boolean;
  unMember: boolean;
  altSpellings: string[];
};

let countriesCache: Promise<Country[]> | null = null;

/** mledoze/countries dataset (ODbL), cached per isolate. */
export function countries(): Promise<Country[]> {
  countriesCache ??= getJson<Country[]>("https://cdn.jsdelivr.net/gh/mledoze/countries@master/dist/countries.json").catch((e) => {
    countriesCache = null;
    throw e;
  });
  return countriesCache;
}

export async function findCountry(query: string): Promise<Country> {
  const s = query.trim().toLowerCase();
  const list = await countries();
  const hit =
    list.find((c) => c.cca2.toLowerCase() === s || c.cca3.toLowerCase() === s) ??
    list.find((c) => c.name.common.toLowerCase() === s || c.name.official.toLowerCase() === s) ??
    list.find((c) => c.altSpellings.some((a) => a.toLowerCase() === s)) ??
    list.find((c) => c.name.common.toLowerCase().includes(s));
  if (!hit) throw new UpstreamError(`no country found for "${query}"`);
  return hit;
}

/** IMF DataMapper series for one indicator and country (ISO3): year -> value. */
export async function imfSeries(indicator: string, iso3: string): Promise<{ label: string; unit: string; values: Record<string, number> }> {
  const [data, meta] = await Promise.all([
    getJson<{ values?: Record<string, Record<string, Record<string, number>>> }>(`https://www.imf.org/external/datamapper/api/v1/${q(indicator)}/${q(iso3)}`),
    // The per-indicator metadata path returns data instead of labels; the full list is ~50 KB.
    getJson<{ indicators?: Record<string, { label: string; unit: string }> }>("https://www.imf.org/external/datamapper/api/v1/indicators").catch(
      (): { indicators?: Record<string, { label: string; unit: string }> } => ({}),
    ),
  ]);
  const values = data.values?.[indicator]?.[iso3];
  if (!values) throw new UpstreamError(`no IMF data for ${indicator} / ${iso3}`);
  const m = meta.indicators?.[indicator];
  return { label: m?.label ?? indicator, unit: m?.unit ?? "", values };
}

/** Geocoding shared by several geo tools. */
export type Place = { name: string; country: string; country_code: string; region: string | null; type: string; latitude: number; longitude: number };

export const OSM_ATTRIBUTION = "Geocoding: Photon (Nominatim as fallback), data © OpenStreetMap contributors (ODbL)";

/** Photon (komoot) search over OpenStreetMap, restricted to populated places by default. */
async function photon(query: string, limit: number, placesOnly: boolean): Promise<Place[]> {
  const r = await getJson<{ features: { properties: Record<string, string>; geometry: { coordinates: [number, number] } }[] }>(
    `https://photon.komoot.io/api/?q=${q(query)}&limit=${limit}&lang=en${placesOnly ? "&osm_tag=place" : ""}`,
  );
  return r.features.map((f) => ({
    name: f.properties.name,
    country: f.properties.country ?? null,
    country_code: f.properties.countrycode ?? null,
    region: f.properties.state ?? null,
    type: f.properties.osm_value ?? f.properties.type,
    // MET Norway rejects more than 4 decimals.
    latitude: Number(f.geometry.coordinates[1].toFixed(4)),
    longitude: Number(f.geometry.coordinates[0].toFixed(4)),
  }));
}

/** Nominatim (OSM Foundation), used only when Photon is down. Policy: max 1 req/s, identifying UA. */
async function nominatim(query: string, limit: number): Promise<Place[]> {
  const r = await getJson<{ name: string; display_name: string; lat: string; lon: string; type: string; address?: Record<string, string> }[]>(
    `https://nominatim.openstreetmap.org/search?q=${q(query)}&format=jsonv2&limit=${limit}&addressdetails=1&accept-language=en`,
  );
  return r.map((p) => ({
    name: p.name || p.display_name.split(",")[0],
    country: p.address?.country ?? "",
    country_code: (p.address?.country_code ?? "").toUpperCase(),
    region: p.address?.state ?? null,
    type: p.type,
    latitude: Number(Number(p.lat).toFixed(4)),
    longitude: Number(Number(p.lon).toFixed(4)),
  }));
}

/** Place search: Photon first, Nominatim when Photon is unreachable. */
export async function searchPlaces(query: string, limit = 5, placesOnly = true): Promise<Place[]> {
  try {
    return await photon(query, limit, placesOnly);
  } catch (e) {
    if (e instanceof UpstreamError && e.message === "not found") throw e;
    return nominatim(query, limit);
  }
}

export async function geocode(city: string): Promise<Place> {
  const [place] = await searchPlaces(city, 1);
  if (!place) throw new UpstreamError(`no place found for "${city}"`);
  return place;
}
