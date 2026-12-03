import "server-only";
import { createHash } from "node:crypto";
import { PRICE, UpstreamError, type BuiltinTool } from "./shared";

/** Unit factors to a base unit per dimension. Temperature is handled separately. */
const UNITS: Record<string, Record<string, number>> = {
  length: { mm: 0.001, cm: 0.01, m: 1, km: 1000, in: 0.0254, ft: 0.3048, yd: 0.9144, mi: 1609.344, nmi: 1852 },
  mass: { mg: 1e-6, g: 0.001, kg: 1, t: 1000, oz: 0.028349523125, lb: 0.45359237, st: 6.35029318 },
  volume: { ml: 0.001, l: 1, m3: 1000, tsp: 0.00492892, tbsp: 0.0147868, cup: 0.236588, floz: 0.0295735, pt: 0.473176, qt: 0.946353, gal: 3.78541 },
  speed: { "m/s": 1, "km/h": 1 / 3.6, mph: 0.44704, kn: 0.514444 },
  area: { m2: 1, km2: 1e6, ha: 1e4, acre: 4046.8564224, ft2: 0.09290304, mi2: 2589988.110336 },
  data: { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 },
  time: { s: 1, min: 60, h: 3600, d: 86400, wk: 604800 },
};
const TEMPS = ["c", "f", "k"];
const toC = (v: number, u: string) => (u === "c" ? v : u === "f" ? ((v - 32) * 5) / 9 : v - 273.15);
const fromC = (v: number, u: string) => (u === "c" ? v : u === "f" ? (v * 9) / 5 + 32 : v + 273.15);

function zoned(date: Date, tz: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "shortOffset" })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return { timezone: tz, local: `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`, offset: parts.timeZoneName };
}

export const UTILITY_TOOLS: BuiltinTool[] = [
  {
    slug: "time.convert",
    name: "Time zone converter",
    kind: "api",
    category: "utility",
    summary: "Current time anywhere, or convert a timestamp between IANA time zones.",
    description: "Computed locally with the IANA tz database. Omit `time` to get the current time.",
    priceMicros: PRICE.local,
    upstream: "Computed",
    inputSchema: {
      type: "object",
      properties: {
        time: { type: "string", description: "ISO-8601 timestamp with offset, default now" },
        zones: { type: "array", description: 'IANA zones, e.g. ["America/New_York","Asia/Jakarta"]' },
      },
      required: ["zones"],
    },
    example: { zones: ["America/New_York", "Europe/London", "Asia/Tokyo"] },
    async run({ time, zones }) {
      const d = time ? new Date(String(time)) : new Date();
      if (Number.isNaN(d.getTime())) throw new UpstreamError("time is not a valid ISO-8601 timestamp");
      const out = (zones as unknown[]).slice(0, 20).map((z) => {
        try {
          return zoned(d, String(z));
        } catch {
          return { timezone: String(z), error: "unknown time zone" };
        }
      });
      return { utc: d.toISOString(), zones: out };
    },
  },
  {
    slug: "unit.convert",
    name: "Unit converter",
    kind: "api",
    category: "utility",
    summary: "Convert length, mass, volume, speed, area, data size, time and temperature.",
    description: `Computed locally. Units: ${Object.values(UNITS).map((u) => Object.keys(u).join(", ")).join("; ")}; temperature c, f, k.`,
    priceMicros: PRICE.local,
    upstream: "Computed",
    inputSchema: {
      type: "object",
      properties: { value: { type: "number" }, from: { type: "string" }, to: { type: "string" } },
      required: ["value", "from", "to"],
    },
    example: { value: 26.2, from: "mi", to: "km" },
    async run({ value, from, to }) {
      const f = String(from).toLowerCase();
      const t = String(to).toLowerCase();
      const v = Number(value);
      if (TEMPS.includes(f) && TEMPS.includes(t)) return { value: v, from: f, to: t, result: Number(fromC(toC(v, f), t).toFixed(6)) };
      const dim = Object.entries(UNITS).find(([, u]) => f in u && t in u);
      if (!dim) throw new UpstreamError(`cannot convert ${f} to ${t}`);
      const [name, u] = dim;
      return { value: v, from: f, to: t, dimension: name, result: Number(((v * u[f]) / u[t]).toPrecision(12)) };
    },
  },
  {
    slug: "hash.text",
    name: "Hash text",
    kind: "api",
    category: "utility",
    summary: "MD5, SHA-1, SHA-256 or SHA-512 digest of a string, hex or base64.",
    description: "Computed locally.",
    priceMicros: PRICE.local,
    upstream: "Computed",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        algorithm: { type: "string", enum: ["md5", "sha1", "sha256", "sha512"], default: "sha256" },
        encoding: { type: "string", enum: ["hex", "base64"], default: "hex" },
      },
      required: ["text"],
    },
    example: { text: "hello tollvex", algorithm: "sha256" },
    async run({ text, algorithm, encoding }) {
      return { algorithm, encoding, digest: createHash(String(algorithm)).update(String(text)).digest(encoding as "hex" | "base64") };
    },
  },
  {
    slug: "text.stats",
    name: "Text statistics",
    kind: "api",
    category: "utility",
    summary: "Word, sentence and character counts, reading time and top keywords of a text.",
    description: "Computed locally. Keywords skip common English stop words.",
    priceMicros: PRICE.local,
    upstream: "Computed",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    example: { text: "Tollvex lets agents pay per call. Agents find tools, call them, and pay only for successful calls." },
    async run({ text }) {
      const s = String(text);
      const words = s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
      const stop = new Set("the a an and or but of to in on for with at by from is are was were be been it this that as not no do does did so if then than they them their we you your i he she his her its our".split(" "));
      const freq = new Map<string, number>();
      for (const w of words) if (w.length > 2 && !stop.has(w)) freq.set(w, (freq.get(w) ?? 0) + 1);
      return {
        characters: s.length,
        characters_no_spaces: s.replace(/\s/g, "").length,
        words: words.length,
        sentences: (s.match(/[^.!?]+[.!?]+/g) ?? [s]).filter((x) => x.trim()).length,
        paragraphs: s.split(/\n\s*\n/).filter((p) => p.trim()).length,
        reading_time_min: Number((words.length / 238).toFixed(1)),
        top_keywords: [...freq].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([word, count]) => ({ word, count })),
      };
    },
  },
];
