import "server-only";
import { getJson, OSM_ATTRIBUTION, q, searchPlaces, UpstreamError, type BuiltinTool } from "./shared";

/*
 * Keyed weather, air quality, maps, routing and transport upstreams.
 * Keys are read only inside run() via process.env and are never echoed: every
 * keyed call goes through keyed(), which strips the key from error messages.
 */

// Upstream JSON is loosely shaped and trimmed field by field below.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type L = any;

// ---------- shared helpers ----------

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new UpstreamError(`${name} is not configured`);
  return v;
}

/** Runs an upstream call and removes the secret (raw and URL-encoded) from any error message. */
async function keyed<T>(secret: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new UpstreamError(msg.split(secret).join("***").split(q(secret)).join("***"));
  }
}

/** Query string from an object, skipping empty values. */
function qs(params: Record<string, string | number | boolean | undefined | null>): string {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${q(String(v))}`)
    .join("&");
}

const postJson = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

type Pt = { lat: number; lon: number; label: string | null };
const COORD = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/;

/** "lat,lon" or a place name (geocoded with Photon/OSM, no key). */
async function resolvePoint(s: string): Promise<Pt> {
  const m = s.match(COORD);
  if (m) {
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new UpstreamError(`"${s}" is not a valid "lat,lon" pair`);
    return { lat, lon, label: null };
  }
  // Not restricted to populated places, so landmarks and addresses ("Brandenburg Gate, Berlin") resolve too.
  const [p] = await searchPlaces(s, 1, false);
  if (!p) throw new UpstreamError(`no place found for "${s}"`);
  return { lat: p.latitude, lon: p.longitude, label: [p.name, p.region, p.country].filter(Boolean).join(", ") };
}

/** Point from input.lat/lon, else input[key] (place name or "lat,lon"). */
async function pointFrom(input: Record<string, unknown>, key = "place"): Promise<Pt> {
  if (typeof input.lat === "number" && typeof input.lon === "number") return { lat: input.lat, lon: input.lon, label: null };
  if (input[key] !== undefined && input[key] !== "") return resolvePoint(String(input[key]));
  throw new UpstreamError(`give "${key}" (a place name or "lat,lon") or both "lat" and "lon"`);
}

/** Resolves a list of places/coordinates, geocoding at most `maxNames` names to bound subrequests. */
async function resolvePoints(items: unknown, field: string, min: number, max: number, maxNames = 3): Promise<Pt[]> {
  const list = strList(items);
  if (list.length < min || list.length > max) throw new UpstreamError(`"${field}" needs ${min} to ${max} entries`);
  const names = list.filter((s) => !COORD.test(s)).length;
  if (names > maxNames) throw new UpstreamError(`at most ${maxNames} entries of "${field}" may be place names; give the rest as "lat,lon"`);
  return Promise.all(list.map(resolvePoint));
}

function strList(v: unknown): string[] {
  if (v === undefined || v === null || v === "") return [];
  if (Array.isArray(v)) return v.map((x) => (Array.isArray(x) ? x.join(",") : String(x)).trim()).filter(Boolean);
  return String(v)
    .split(/[;|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const r1 = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n * 10) / 10 : null);
const r2 = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n * 100) / 100 : null);
const r5 = (n: number) => Math.round(n * 1e5) / 1e5;

function km(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

/** Bounding box of a circle: [minLat, minLon, maxLat, maxLon]. */
function bboxAround(p: { lat: number; lon: number }, radiusKm: number): [number, number, number, number] {
  const dLat = radiusKm / 111.32;
  const dLon = radiusKm / (111.32 * Math.max(Math.cos((p.lat * Math.PI) / 180), 0.01));
  return [r5(p.lat - dLat), r5(p.lon - dLon), r5(p.lat + dLat), r5(p.lon + dLon)];
}

/** Polygon area in km² (equirectangular approximation, fine for city-scale shapes). */
function areaKm2(points: { lat: number; lon: number }[]): number {
  if (points.length < 3) return 0;
  const lat0 = (points.reduce((s, p) => s + p.lat, 0) / points.length) * (Math.PI / 180);
  const xy = points.map((p) => [p.lon * 111.32 * Math.cos(lat0), p.lat * 110.57]);
  let s = 0;
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i];
    const [x2, y2] = xy[(i + 1) % xy.length];
    s += x1 * y2 - x2 * y1;
  }
  return Math.round(Math.abs(s / 2) * 100) / 100;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function isoDate(v: unknown, field: string): string {
  const s = String(v ?? "").trim();
  if (!DATE.test(s) || Number.isNaN(Date.parse(s))) throw new UpstreamError(`"${field}" must be a date like 2026-07-01`);
  return s;
}
const today = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const isoFromEpoch = (s: unknown) => (typeof s === "number" && s > 0 ? new Date(s * 1000).toISOString() : null);

// Shared schema fields.
const place = { type: "string" as const, description: 'Place name (e.g. "Lisbon") or "lat,lon". Ignored when lat and lon are given.' };
const lat = { type: "number" as const, minimum: -90, maximum: 90, description: "Latitude (use with lon instead of place)" };
const lon = { type: "number" as const, minimum: -180, maximum: 180, description: "Longitude (use with lat instead of place)" };

// =====================================================================
// WeatherAPI.com (free plan)
// =====================================================================

const WA_ATTR = "Weather: WeatherAPI.com (https://www.weatherapi.com/). The free plan requires a visible link back to WeatherAPI.com.";
const WA_LIMITS =
  "WeatherAPI Free plan: 100,000 calls/month; forecast 3 days; history only for the past day; 1-day marine; no future (14-300 day) weather, tides, bulk, solar irradiance, pollen, evapotranspiration or 15-minute data.";

async function weatherapi<T = L>(path: string, params: Record<string, string | number | undefined>): Promise<T> {
  const key = need("WEATHERAPI_KEY");
  return keyed(key, () => getJson<T>(`https://api.weatherapi.com/v1/${path}.json?key=${q(key)}&${qs(params)}`));
}

const waLocation = {
  type: "string" as const,
  description: 'City, "lat,lon", US zip, UK postcode, Canada postal code, "iata:LHR", "metar:EGLL" or an IP address',
};

function waQ(input: Record<string, unknown>): string {
  if (typeof input.lat === "number" && typeof input.lon === "number") return `${input.lat},${input.lon}`;
  const s = String(input.location ?? "").trim();
  if (!s) throw new UpstreamError('give "location" or both "lat" and "lon"');
  return s;
}

const waLoc = (l: L) => ({
  name: l.name,
  region: l.region || null,
  country: l.country,
  latitude: l.lat,
  longitude: l.lon,
  timezone: l.tz_id,
  local_time: l.localtime,
});

const waAq = (a: L) =>
  a
    ? {
        pm2_5_ugm3: r1(a.pm2_5),
        pm10_ugm3: r1(a.pm10),
        o3_ugm3: r1(a.o3),
        no2_ugm3: r1(a.no2),
        so2_ugm3: r1(a.so2),
        co_ugm3: r1(a.co),
        us_epa_index: a["us-epa-index"] ?? null,
        gb_defra_index: a["gb-defra-index"] ?? null,
      }
    : undefined;

const waHour = (h: L) => ({
  time_local: h.time,
  temp_c: h.temp_c,
  feelslike_c: h.feelslike_c,
  condition: String(h.condition?.text ?? "").trim(),
  chance_of_rain_pct: h.chance_of_rain,
  chance_of_snow_pct: h.chance_of_snow,
  precip_mm: h.precip_mm,
  snow_cm: h.snow_cm,
  humidity_pct: h.humidity,
  cloud_pct: h.cloud,
  wind_kph: h.wind_kph,
  wind_dir: h.wind_dir,
  gust_kph: h.gust_kph,
  pressure_mb: h.pressure_mb,
  visibility_km: h.vis_km,
  uv_index: h.uv,
});

const waAstro = (a: L) =>
  a
    ? {
        sunrise: a.sunrise,
        sunset: a.sunset,
        moonrise: a.moonrise,
        moonset: a.moonset,
        moon_phase: a.moon_phase,
        moon_illumination_pct: Number(a.moon_illumination),
      }
    : undefined;

const waDay = (d: L, hourly: boolean) => ({
  date: d.date,
  temp_max_c: d.day.maxtemp_c,
  temp_min_c: d.day.mintemp_c,
  temp_avg_c: d.day.avgtemp_c,
  condition: String(d.day.condition?.text ?? "").trim(),
  precip_mm: d.day.totalprecip_mm,
  snow_cm: d.day.totalsnow_cm,
  chance_of_rain_pct: d.day.daily_chance_of_rain,
  chance_of_snow_pct: d.day.daily_chance_of_snow,
  wind_max_kph: d.day.maxwind_kph,
  humidity_avg_pct: d.day.avghumidity,
  visibility_avg_km: d.day.avgvis_km,
  uv_index: d.day.uv,
  air_quality: waAq(d.day.air_quality),
  astro: waAstro(d.astro),
  hours: hourly ? (d.hour ?? []).map(waHour) : undefined,
});

const waAlert = (a: L) => ({
  event: a.event,
  headline: a.headline,
  severity: a.severity || null,
  urgency: a.urgency || null,
  certainty: a.certainty || null,
  category: a.category || null,
  areas: a.areas || null,
  effective: a.effective,
  expires: a.expires,
  description: String(a.desc ?? "").slice(0, 1500),
  instruction: String(a.instruction ?? "").slice(0, 800) || null,
});

const WEATHERAPI_TOOLS: BuiltinTool[] = [
  {
    slug: "weatherapi.current",
    name: "Current weather + air quality (WeatherAPI)",
    kind: "data",
    category: "geo",
    summary: "Live conditions and air quality for a city, coordinates, postcode, airport code or IP address.",
    description:
      "WeatherAPI.com realtime: temperature, feels-like, wind and gusts, pressure, humidity, cloud, visibility, UV, dew point, plus pollutant concentrations (μg/m³) with US EPA and UK DEFRA indexes. Location can be a name, lat/lon, zip/postcode, IATA/METAR code or IP.",
    upstream: "WeatherAPI.com",
    attribution: WA_ATTR,
    requiresEnv: "WEATHERAPI_KEY",
    inputSchema: {
      type: "object",
      properties: { location: waLocation, lat, lon, air_quality: { type: "boolean", default: true, description: "Include air quality" } },
    },
    example: { location: "London" },
    cacheTtl: 600,
    probe: { everyMinutes: 60 },
    limits: WA_LIMITS,
    async run(input) {
      const r = await weatherapi("current", { q: waQ(input), aqi: input.air_quality === false ? "no" : "yes" });
      const c = r.current;
      return {
        location: waLoc(r.location),
        observed_local: c.last_updated,
        current: {
          temp_c: c.temp_c,
          feelslike_c: c.feelslike_c,
          condition: String(c.condition?.text ?? "").trim(),
          is_day: c.is_day === 1,
          humidity_pct: c.humidity,
          dewpoint_c: c.dewpoint_c,
          wind_kph: c.wind_kph,
          wind_dir: c.wind_dir,
          wind_degree: c.wind_degree,
          gust_kph: c.gust_kph,
          pressure_mb: c.pressure_mb,
          precip_mm: c.precip_mm,
          cloud_pct: c.cloud,
          visibility_km: c.vis_km,
          uv_index: c.uv,
        },
        air_quality: waAq(c.air_quality),
      };
    },
  },
  {
    slug: "weatherapi.forecast",
    name: "3-day forecast with hourly detail (WeatherAPI)",
    kind: "data",
    category: "geo",
    summary: "Daily (and optional hourly) forecast for up to 3 days with rain/snow chances, astronomy, air quality and alerts.",
    description:
      "WeatherAPI.com forecast. Per day: min/max/avg temperature, precipitation and snow totals, chance of rain/snow, max wind, humidity, UV, sunrise/sunset/moon phase and forecast air quality. Set hourly=true for 24 hourly rows per day and alerts=true for government weather alerts.",
    upstream: "WeatherAPI.com",
    attribution: WA_ATTR,
    requiresEnv: "WEATHERAPI_KEY",
    inputSchema: {
      type: "object",
      properties: {
        location: waLocation,
        lat,
        lon,
        days: { type: "integer", default: 3, minimum: 1, maximum: 3, description: "Days ahead including today (free plan max 3)" },
        hourly: { type: "boolean", default: false },
        alerts: { type: "boolean", default: false },
        air_quality: { type: "boolean", default: false },
      },
    },
    example: { location: "Tokyo", days: 2 },
    cacheTtl: 1800,
    probe: { everyMinutes: 60 },
    limits: WA_LIMITS,
    async run(input) {
      const r = await weatherapi("forecast", {
        q: waQ(input),
        days: Math.min(Number(input.days) || 3, 3),
        aqi: input.air_quality ? "yes" : "no",
        alerts: input.alerts ? "yes" : "no",
      });
      return {
        location: waLoc(r.location),
        units: "°C, mm, cm (snow), km/h, km, hPa",
        days: r.forecast.forecastday.map((d: L) => waDay(d, input.hourly === true)),
        alerts: input.alerts ? (r.alerts?.alert ?? []).map(waAlert) : undefined,
      };
    },
  },
  {
    slug: "weatherapi.history",
    name: "Yesterday's observed weather (WeatherAPI)",
    kind: "data",
    category: "geo",
    summary: "Observed daily summary and optional hourly weather for a recent past day.",
    description:
      "WeatherAPI.com history for one recent date (default yesterday): min/max/avg temperature, precipitation, wind, humidity, astronomy, and hourly rows on request. The free plan only covers the most recent past day; use visualcrossing.history or noaa.climate_data for older dates.",
    upstream: "WeatherAPI.com",
    attribution: WA_ATTR,
    requiresEnv: "WEATHERAPI_KEY",
    inputSchema: {
      type: "object",
      properties: {
        location: waLocation,
        lat,
        lon,
        date: { type: "string", description: "YYYY-MM-DD within the last 7 days (default yesterday; the free plan guarantees only the past day)" },
        hourly: { type: "boolean", default: false },
      },
    },
    example: { location: "Berlin" },
    cacheTtl: 21600,
    probe: { everyMinutes: 180 },
    limits: WA_LIMITS,
    async run(input) {
      const date = input.date ? isoDate(input.date, "date") : today(-1);
      const age = dayDiff(date, today());
      if (age < 0 || age > 7) throw new UpstreamError("date must be within the last 7 days (free plan: past day only); use visualcrossing.history for older dates");
      const r = await weatherapi("history", { q: waQ(input), dt: date });
      const d = r.forecast?.forecastday?.[0];
      if (!d) throw new UpstreamError(`no history returned for ${date}`);
      return { location: waLoc(r.location), units: "°C, mm, cm (snow), km/h, km, hPa", day: waDay(d, input.hourly === true) };
    },
  },
  {
    slug: "weatherapi.marine",
    name: "Marine and surf forecast (WeatherAPI)",
    kind: "data",
    category: "geo",
    summary: "Today's hourly wave height, swell height/direction/period and water temperature for a sea point.",
    description:
      "WeatherAPI.com marine forecast for a coastal or offshore point (best given as lat,lon over water): significant wave height, swell height, direction and period, water temperature, wind and gusts, every `step_hours` hours. Free plan: 1 day; tides are not included.",
    upstream: "WeatherAPI.com",
    attribution: WA_ATTR,
    requiresEnv: "WEATHERAPI_KEY",
    inputSchema: {
      type: "object",
      properties: {
        location: { ...waLocation, description: 'Coastal place or "lat,lon" at sea' },
        lat,
        lon,
        step_hours: { type: "integer", default: 3, minimum: 1, maximum: 6, description: "Return every Nth hour" },
      },
    },
    example: { lat: 50.1, lon: -5.5 },
    cacheTtl: 3600,
    probe: { everyMinutes: 120 },
    limits: `${WA_LIMITS} Marine: 1 day only, no tide data on Free.`,
    async run(input) {
      const r = await weatherapi("marine", { q: waQ(input), days: 1 });
      const d = r.forecast?.forecastday?.[0];
      if (!d) throw new UpstreamError("no marine forecast for this point");
      const step = Number(input.step_hours) || 3;
      return {
        location: waLoc(r.location),
        date: d.date,
        units: "m (waves), s (period), °C, km/h, degrees (direction swell comes from)",
        day: { temp_max_c: d.day?.maxtemp_c, temp_min_c: d.day?.mintemp_c, wind_max_kph: d.day?.maxwind_kph, condition: String(d.day?.condition?.text ?? "").trim() },
        hours: (d.hour ?? [])
          .filter((_: L, i: number) => i % step === 0)
          .map((h: L) => ({
            time_local: h.time,
            significant_wave_height_m: h.sig_ht_mt,
            swell_height_m: h.swell_ht_mt,
            swell_dir_deg: h.swell_dir,
            swell_dir_compass: h.swell_dir_16_point,
            swell_period_s: h.swell_period_secs,
            water_temp_c: h.water_temp_c,
            air_temp_c: h.temp_c,
            wind_kph: h.wind_kph,
            wind_dir: h.wind_dir,
            gust_kph: h.gust_kph,
            visibility_km: h.vis_km,
            condition: String(h.condition?.text ?? "").trim(),
          })),
      };
    },
  },
  {
    slug: "weatherapi.astronomy",
    name: "Sun and moon times (WeatherAPI)",
    kind: "data",
    category: "geo",
    summary: "Sunrise, sunset, moonrise, moonset, moon phase and illumination for a place and date.",
    description: "WeatherAPI.com astronomy for any date (local times at the location), including whether the sun and moon are currently up.",
    upstream: "WeatherAPI.com",
    attribution: WA_ATTR,
    requiresEnv: "WEATHERAPI_KEY",
    inputSchema: {
      type: "object",
      properties: { location: waLocation, lat, lon, date: { type: "string", description: "YYYY-MM-DD (default today)" } },
    },
    example: { location: "Tokyo" },
    cacheTtl: 21600,
    probe: { everyMinutes: 240 },
    limits: WA_LIMITS,
    async run(input) {
      const date = input.date ? isoDate(input.date, "date") : today();
      const r = await weatherapi("astronomy", { q: waQ(input), dt: date });
      const a = r.astronomy?.astro ?? {};
      return { location: waLoc(r.location), date, times: "local time at the location", ...waAstro(a), is_sun_up: a.is_sun_up === 1, is_moon_up: a.is_moon_up === 1 };
    },
  },
  {
    slug: "weatherapi.alerts",
    name: "Government weather alerts (WeatherAPI)",
    kind: "data",
    category: "geo",
    summary: "Active weather warnings for a location (US, UK, EU and other national services).",
    description:
      "WeatherAPI.com alerts feed: event, headline, severity, urgency, affected areas, effective/expiry times, description and instructions. An empty list means no active alert. Free plan coverage is limited (mainly US/UK/EU).",
    upstream: "WeatherAPI.com",
    attribution: WA_ATTR,
    requiresEnv: "WEATHERAPI_KEY",
    inputSchema: { type: "object", properties: { location: waLocation, lat, lon } },
    example: { location: "Anchorage" },
    cacheTtl: 900,
    probe: { everyMinutes: 120 },
    limits: `${WA_LIMITS} Alerts are "limited" on Free.`,
    async run(input) {
      const r = await weatherapi("alerts", { q: waQ(input) });
      const alerts = (r.alerts?.alert ?? []).map(waAlert);
      return { location: waLoc(r.location), count: alerts.length, alerts };
    },
  },
  {
    slug: "weatherapi.location",
    name: "Location search, time zone and IP lookup (WeatherAPI)",
    kind: "data",
    category: "geo",
    summary: "Autocomplete place names, get a location's time zone and local time, or geolocate an IP address.",
    description:
      'mode=search: matching cities with region, country and coordinates (autocomplete). mode=timezone: IANA time zone and current local time for a location. mode=ip: city, region, country, coordinates and time zone for an IPv4/IPv6 address.',
    upstream: "WeatherAPI.com",
    attribution: WA_ATTR,
    requiresEnv: "WEATHERAPI_KEY",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["search", "timezone", "ip"], default: "search" },
        query: { type: "string", description: "Partial place name (search), any location (timezone) or an IP address (ip)" },
      },
      required: ["query"],
    },
    example: { mode: "search", query: "Springfield" },
    cacheTtl: 86400,
    probe: { everyMinutes: 240 },
    limits: WA_LIMITS,
    async run({ mode, query }) {
      const s = String(query);
      if (mode === "ip") {
        const r = await weatherapi("ip", { q: s });
        return {
          ip: r.ip,
          type: r.type,
          city: r.city || null,
          region: r.region || null,
          country: r.country_name,
          country_code: r.country_code,
          continent: r.continent_name,
          is_eu: r.is_eu === "true" || r.is_eu === true,
          latitude: r.lat,
          longitude: r.lon,
          timezone: r.tz_id,
          local_time: r.localtime,
        };
      }
      if (mode === "timezone") return { location: waLoc((await weatherapi("timezone", { q: s })).location) };
      const r = await weatherapi<L[]>("search", { q: s });
      return { query: s, results: r.map((p) => ({ id: p.id, name: p.name, region: p.region || null, country: p.country, latitude: p.lat, longitude: p.lon })) };
    },
  },
];

// =====================================================================
// Visual Crossing Timeline API
// =====================================================================

const VC_ATTR = "Weather: Visual Crossing Weather (https://www.visualcrossing.com/). Attribution with a link is required on the free plan.";
const VC_LIMITS = "Visual Crossing Free: 1,000 records/day (one record per location-day; a year of daily history costs 365). This tool caps ranges to protect that quota.";
const VC_UNITS: Record<string, string> = {
  metric: "°C, mm (precip), cm (snow), km/h, km, hPa (mb)",
  us: "°F, inches, mph, miles, hPa (mb)",
  uk: "°C, mm (precip), cm (snow), mph, miles, hPa (mb)",
  base: "Kelvin, mm, m/s, km, hPa (mb)",
};

async function visualCrossing(location: string, range: string, params: Record<string, string | number | undefined>): Promise<L> {
  const key = need("VISUALCROSSING_KEY");
  return keyed(key, () =>
    getJson(
      `https://weather.visualcrossing.com/VisualCrossingWebServices/rest/services/timeline/${q(location)}/${range}?key=${q(key)}&contentType=json&${qs(params)}`,
    ),
  );
}

async function vcLocation(input: Record<string, unknown>): Promise<string> {
  if (typeof input.lat === "number" && typeof input.lon === "number") return `${input.lat},${input.lon}`;
  const s = String(input.location ?? "").trim();
  if (!s) throw new UpstreamError('give "location" or both "lat" and "lon"');
  return s;
}

const vcHour = (h: L) => ({
  time: h.datetime,
  temp: h.temp,
  feelslike: h.feelslike,
  humidity_pct: h.humidity,
  precip: h.precip,
  precip_prob_pct: h.precipprob,
  snow: h.snow,
  wind_speed: h.windspeed,
  wind_gust: h.windgust,
  wind_dir_deg: h.winddir,
  pressure_mb: h.pressure,
  cloud_cover_pct: h.cloudcover,
  visibility: h.visibility,
  uv_index: h.uvindex,
  conditions: h.conditions,
});

const vcDay = (d: L) => ({
  date: d.datetime,
  temp_max: d.tempmax,
  temp_min: d.tempmin,
  temp_mean: d.temp,
  feelslike_max: d.feelslikemax,
  feelslike_min: d.feelslikemin,
  dew_point: d.dew,
  humidity_pct: d.humidity,
  precip: d.precip,
  precip_prob_pct: d.precipprob,
  precip_cover_pct: d.precipcover,
  precip_type: d.preciptype ?? null,
  snow: d.snow,
  snow_depth: d.snowdepth,
  wind_speed: d.windspeed,
  wind_gust: d.windgust,
  wind_dir_deg: d.winddir,
  pressure_mb: d.pressure,
  cloud_cover_pct: d.cloudcover,
  visibility: d.visibility,
  solar_radiation_wm2: d.solarradiation,
  solar_energy_mjm2: d.solarenergy,
  uv_index: d.uvindex,
  severe_risk: d.severerisk,
  sunrise: d.sunrise,
  sunset: d.sunset,
  moon_phase: d.moonphase,
  conditions: d.conditions,
  description: d.description,
  source: d.source === "obs" ? "observed" : d.source === "fcst" ? "forecast" : d.source === "stats" ? "climate statistics" : d.source === "comb" ? "observed + forecast" : d.source,
  hours: Array.isArray(d.hours) ? d.hours.map(vcHour) : undefined,
});

const vcLocationSchema = { type: "string" as const, description: 'Address, city, postcode or "lat,lon"' };
const unitGroup = { type: "string" as const, enum: ["metric", "us", "uk", "base"], default: "metric" };

const vcHead = (r: L, unit: string) => ({
  resolved_address: r.resolvedAddress,
  latitude: r.latitude,
  longitude: r.longitude,
  timezone: r.timezone,
  utc_offset_hours: r.tzoffset,
  units: VC_UNITS[unit] ?? unit,
  records_used: r.queryCost,
});

const VISUALCROSSING_TOOLS: BuiltinTool[] = [
  {
    slug: "visualcrossing.history",
    name: "Historical weather, any date since 1970 (Visual Crossing)",
    kind: "data",
    category: "geo",
    summary: "Observed daily weather (and hourly for short ranges) for any place and date range back to the 1970s.",
    description:
      "Visual Crossing Timeline API for past dates: temperature range and mean, feels-like, humidity, dew point, precipitation amount/coverage/type, snow and snow depth, wind and gusts, pressure, cloud, visibility, solar radiation, UV, sunrise/sunset, moon phase and a text summary. Up to 31 days per call; hourly rows when the range is 2 days or less.",
    upstream: "Visual Crossing",
    attribution: VC_ATTR,
    requiresEnv: "VISUALCROSSING_KEY",
    inputSchema: {
      type: "object",
      properties: {
        location: vcLocationSchema,
        lat,
        lon,
        start_date: { type: "string", description: "YYYY-MM-DD" },
        end_date: { type: "string", description: "YYYY-MM-DD (default start_date; max 31 days after it)" },
        hourly: { type: "boolean", default: false, description: "Include hourly rows (ranges of 2 days or less)" },
        unit_group: unitGroup,
      },
      required: ["start_date"],
    },
    example: { location: "New York", start_date: "1999-12-31", end_date: "2000-01-01" },
    cacheTtl: 86400,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 12,
    limits: `${VC_LIMITS} Max 31 days per call here.`,
    async run(input) {
      const start = isoDate(input.start_date, "start_date");
      const end = input.end_date ? isoDate(input.end_date, "end_date") : start;
      const span = dayDiff(start, end);
      if (span < 0) throw new UpstreamError("end_date is before start_date");
      if (span > 30) throw new UpstreamError("range is limited to 31 days per call (the free quota is 1,000 day-records/day)");
      const hourly = input.hourly === true && span <= 1;
      const unit = String(input.unit_group ?? "metric");
      const r = await visualCrossing(await vcLocation(input), `${start}/${end}`, { unitGroup: unit, include: hourly ? "days,hours" : "days" });
      return { ...vcHead(r, unit), days: (r.days ?? []).map(vcDay) };
    },
  },
  {
    slug: "visualcrossing.forecast",
    name: "15-day forecast with current conditions and alerts (Visual Crossing)",
    kind: "data",
    category: "geo",
    summary: "Up to 15 days of daily forecast (hourly for 1-2 days), plus current conditions and weather alerts.",
    description:
      "Visual Crossing Timeline forecast: daily temperature, precipitation and probability, snow, wind, pressure, cloud, UV, solar radiation, severe-weather risk and text summaries; current conditions; and active alerts where the national service publishes them.",
    upstream: "Visual Crossing",
    attribution: VC_ATTR,
    requiresEnv: "VISUALCROSSING_KEY",
    inputSchema: {
      type: "object",
      properties: {
        location: vcLocationSchema,
        lat,
        lon,
        days: { type: "integer", default: 7, minimum: 1, maximum: 15 },
        hourly: { type: "boolean", default: false, description: "Include hourly rows (only when days <= 2)" },
        unit_group: unitGroup,
      },
    },
    example: { location: "Lisbon", days: 3 },
    cacheTtl: 1800,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 25,
    limits: VC_LIMITS,
    async run(input) {
      const days = Math.min(Math.max(Number(input.days) || 7, 1), 15);
      const unit = String(input.unit_group ?? "metric");
      const hourly = input.hourly === true && days <= 2;
      const r = await visualCrossing(await vcLocation(input), `next${days - 1}days`, {
        unitGroup: unit,
        include: `days,current,alerts${hourly ? ",hours" : ""}`,
      });
      const c = r.currentConditions;
      return {
        ...vcHead(r, unit),
        current: c
          ? {
              time_local: c.datetime,
              temp: c.temp,
              feelslike: c.feelslike,
              humidity_pct: c.humidity,
              precip: c.precip,
              wind_speed: c.windspeed,
              wind_gust: c.windgust,
              wind_dir_deg: c.winddir,
              pressure_mb: c.pressure,
              cloud_cover_pct: c.cloudcover,
              visibility: c.visibility,
              uv_index: c.uvindex,
              conditions: c.conditions,
            }
          : null,
        days: (r.days ?? []).slice(0, days).map(vcDay),
        alerts: (r.alerts ?? []).map((a: L) => ({ event: a.event, headline: a.headline, onset: a.onset, ends: a.ends, description: String(a.description ?? "").slice(0, 1200) })),
      };
    },
  },
  {
    slug: "visualcrossing.climate",
    name: "Climate normals and long-range outlook (Visual Crossing)",
    kind: "data",
    category: "geo",
    summary: "Typical weather for any calendar date: min/mean/max of temperature and precipitation from decades of records.",
    description:
      "For each date, Visual Crossing returns its value (observed for past dates, forecast for the next 15 days, climate statistics beyond that) together with the historical normal range [lowest, typical, highest] for max temperature, min temperature and precipitation. Useful for 'what is the weather usually like in Tokyo in April' and trip planning months ahead.",
    upstream: "Visual Crossing",
    attribution: VC_ATTR,
    requiresEnv: "VISUALCROSSING_KEY",
    inputSchema: {
      type: "object",
      properties: {
        location: vcLocationSchema,
        lat,
        lon,
        start_date: { type: "string", description: "YYYY-MM-DD (any year, past or future)" },
        end_date: { type: "string", description: "YYYY-MM-DD (default start_date; max 14 days after it)" },
        unit_group: unitGroup,
      },
      required: ["start_date"],
    },
    example: { location: "Tokyo", start_date: "2027-04-01" },
    cacheTtl: 86400,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 15,
    limits: `${VC_LIMITS} Max 14 days per call here.`,
    async run(input) {
      const start = isoDate(input.start_date, "start_date");
      const end = input.end_date ? isoDate(input.end_date, "end_date") : start;
      const span = dayDiff(start, end);
      if (span < 0) throw new UpstreamError("end_date is before start_date");
      if (span > 13) throw new UpstreamError("range is limited to 14 days per call");
      const unit = String(input.unit_group ?? "metric");
      const r = await visualCrossing(await vcLocation(input), `${start}/${end}`, {
        unitGroup: unit,
        include: "days",
        elements: "datetime,tempmax,tempmin,temp,precip,precipprob,humidity,windspeed,conditions,source,normal",
      });
      const range = (a: unknown) => (Array.isArray(a) ? { lowest: a[0], typical: a[1], highest: a[2] } : null);
      return {
        ...vcHead(r, unit),
        note: "normal_* are the historical [lowest, typical, highest] values for that calendar date",
        days: (r.days ?? []).map((d: L) => ({
          date: d.datetime,
          value_source: vcDay(d).source,
          temp_max: d.tempmax,
          temp_min: d.tempmin,
          temp_mean: d.temp,
          precip: d.precip,
          precip_prob_pct: d.precipprob,
          conditions: d.conditions ?? null,
          normal_temp_max: range(d.normal?.tempmax),
          normal_temp_min: range(d.normal?.tempmin),
          normal_precip: range(d.normal?.precip),
        })),
      };
    },
  },
];

// =====================================================================
// NOAA NCEI Climate Data Online v2
// =====================================================================

const NOAA_ATTR = "Climate data: NOAA National Centers for Environmental Information (NCEI), Climate Data Online. U.S. Government work, no copyright restrictions; cite NOAA NCEI.";
const NOAA_LIMITS = "NOAA CDO token: 5 requests/second and 10,000/day. Daily data (GHCND) is limited to under 1 year per call, monthly/annual to 10 years; max 1,000 rows per page.";
const NOAA_DATASETS = ["GHCND", "GSOM", "GSOY", "NORMAL_DLY", "NORMAL_MLY", "NORMAL_ANN", "PRECIP_15", "PRECIP_HLY"];

async function noaa(path: string): Promise<L> {
  const token = need("NOAA_CDO_TOKEN");
  return keyed(token, () => getJson(`https://www.ncei.noaa.gov/cdo-web/api/v2/${path}`, { headers: { token }, timeoutMs: 25_000 }));
}

const noaaStation = (s: L, from?: Pt) => ({
  id: s.id,
  name: s.name,
  latitude: s.latitude,
  longitude: s.longitude,
  elevation_m: s.elevation ?? null,
  first_date: s.mindate,
  last_date: s.maxdate,
  data_coverage: s.datacoverage,
  distance_km: from ? r1(km(from, { lat: s.latitude, lon: s.longitude })) : undefined,
});

const NOAA_DEFAULT_TYPES: Record<string, string> = {
  GHCND: "TMAX,TMIN,TAVG,PRCP,SNOW,SNWD,AWND",
  GSOM: "TAVG,TMAX,TMIN,PRCP,SNOW,EMXT,EMNT",
  GSOY: "TAVG,TMAX,TMIN,PRCP,SNOW,EMXT,EMNT",
};

const NOAA_TOOLS: BuiltinTool[] = [
  {
    slug: "noaa.stations",
    name: "Weather stations near a place (NOAA CDO)",
    kind: "data",
    category: "geo",
    summary: "Find NOAA/GHCN climate stations near a place, with their record period and data coverage.",
    description:
      "Searches NOAA Climate Data Online stations in a box around a place (worldwide GHCN network). Returns station ids for noaa.climate_data, first/last dates with data, coverage and distance. Filter by dataset and by stations that report a given datatype (e.g. TMAX) or have data after a date.",
    upstream: "NOAA NCEI Climate Data Online",
    attribution: NOAA_ATTR,
    requiresEnv: "NOAA_CDO_TOKEN",
    inputSchema: {
      type: "object",
      properties: {
        place,
        lat,
        lon,
        radius_km: { type: "number", default: 25, minimum: 1, maximum: 150 },
        dataset: { type: "string", enum: NOAA_DATASETS, default: "GHCND" },
        datatype: { type: "string", description: "Only stations reporting this datatype, e.g. TMAX, PRCP, SNOW" },
        active_since: { type: "string", description: "Only stations with data after this date (YYYY-MM-DD)" },
        limit: { type: "integer", default: 10, minimum: 1, maximum: 50 },
      },
    },
    example: { place: "London", radius_km: 30, datatype: "TMAX" },
    cacheTtl: 86400,
    probe: { everyMinutes: 240 },
    limits: NOAA_LIMITS,
    async run(input) {
      const p = await pointFrom(input);
      const [a, b, c, d] = bboxAround(p, Number(input.radius_km) || 25);
      const r = await noaa(
        `stations?${qs({
          extent: `${a},${b},${c},${d}`,
          datasetid: String(input.dataset ?? "GHCND"),
          datatypeid: input.datatype ? String(input.datatype).toUpperCase() : undefined,
          startdate: input.active_since ? isoDate(input.active_since, "active_since") : undefined,
          limit: 1000,
        })}`,
      );
      const stations = ((r.results ?? []) as L[])
        .map((s) => noaaStation(s, p))
        .filter((s) => (s.distance_km ?? 0) <= (Number(input.radius_km) || 25))
        .sort((x, y) => (x.distance_km ?? 0) - (y.distance_km ?? 0));
      return { center: { latitude: p.lat, longitude: p.lon, place: p.label }, total: stations.length, stations: stations.slice(0, Number(input.limit) || 10) };
    },
  },
  {
    slug: "noaa.climate_data",
    name: "Station climate records: daily, monthly, yearly (NOAA CDO)",
    kind: "data",
    category: "geo",
    summary: "Official observed temperature, precipitation and snow by day, month or year for a station or the best station near a place.",
    description:
      "NOAA CDO data from GHCN-Daily (GHCND), Global Summary of the Month (GSOM) or Year (GSOY). Give a station_id from noaa.stations, or a place and the nearest station that reports the first requested datatype over the range is chosen. Rows are pivoted to one object per date. Common datatypes: TMAX/TMIN/TAVG (temperature), PRCP (precipitation), SNOW (snowfall), SNWD (snow depth), AWND (avg wind), EMXT/EMNT (monthly/annual extremes).",
    upstream: "NOAA NCEI Climate Data Online",
    attribution: NOAA_ATTR,
    requiresEnv: "NOAA_CDO_TOKEN",
    inputSchema: {
      type: "object",
      properties: {
        station_id: { type: "string", description: 'e.g. "GHCND:USW00014732" (LaGuardia). Overrides place.' },
        place,
        lat,
        lon,
        dataset: { type: "string", enum: ["GHCND", "GSOM", "GSOY"], default: "GHCND" },
        start_date: { type: "string", description: "YYYY-MM-DD" },
        end_date: { type: "string", description: "YYYY-MM-DD (GHCND: under 1 year after start; GSOM/GSOY: up to 10 years)" },
        datatypes: { type: "string", description: "Comma list, e.g. TMAX,TMIN,PRCP (defaults per dataset)" },
        units: { type: "string", enum: ["metric", "standard"], default: "metric" },
      },
      required: ["start_date", "end_date"],
    },
    example: { station_id: "GHCND:USW00014732", start_date: "2026-11-01", end_date: "2026-11-07" },
    cacheTtl: 86400,
    probe: { everyMinutes: 240 },
    limits: NOAA_LIMITS,
    async run(input) {
      const dataset = String(input.dataset ?? "GHCND");
      const start = isoDate(input.start_date, "start_date");
      const end = isoDate(input.end_date, "end_date");
      const span = dayDiff(start, end);
      if (span < 0) throw new UpstreamError("end_date is before start_date");
      if (dataset === "GHCND" && span >= 365) throw new UpstreamError("GHCND (daily) ranges must be under 1 year; use GSOM for longer periods");
      if (dataset !== "GHCND" && span > 3653) throw new UpstreamError("GSOM/GSOY ranges are limited to 10 years");
      const types = String(input.datatypes || NOAA_DEFAULT_TYPES[dataset])
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      let station: ReturnType<typeof noaaStation> | null = null;
      let stationId = input.station_id ? String(input.station_id).trim() : "";
      if (!stationId) {
        const p = await pointFrom(input);
        const [a, b, c, d] = bboxAround(p, 40);
        const r = await noaa(`stations?${qs({ extent: `${a},${b},${c},${d}`, datasetid: dataset, datatypeid: types[0], startdate: start, enddate: end, limit: 1000 })}`);
        const list = ((r.results ?? []) as L[]).map((s) => noaaStation(s, p));
        const good = list.filter((s) => s.data_coverage >= 0.9 && s.last_date >= end);
        station = (good.length ? good : list).sort((x, y) => (x.distance_km ?? 0) - (y.distance_km ?? 0))[0] ?? null;
        if (!station) throw new UpstreamError(`no ${dataset} station reporting ${types[0]} within 40 km for that period`);
        stationId = station.id;
      }
      const base = `data?${qs({ datasetid: dataset, stationid: stationId, startdate: start, enddate: end, units: String(input.units ?? "metric"), limit: 1000 })}&${types
        .map((t) => `datatypeid=${q(t)}`)
        .join("&")}`;
      const rows: L[] = [];
      for (let page = 0; page < 3; page++) {
        const r = await noaa(`${base}&offset=${page * 1000 + 1}`);
        rows.push(...(r.results ?? []));
        if (!r.metadata || r.metadata.resultset.count <= (page + 1) * 1000) break;
      }
      const cut = dataset === "GHCND" ? 10 : dataset === "GSOM" ? 7 : 4;
      const byDate = new Map<string, Record<string, unknown>>();
      for (const row of rows) {
        const k = String(row.date).slice(0, cut);
        const e = byDate.get(k) ?? { date: k };
        e[row.datatype] = row.value;
        byDate.set(k, e);
      }
      return {
        station: station ?? { id: stationId },
        dataset,
        units:
          input.units === "standard"
            ? "°F, inches (precip/snow), mph"
            : "°C, mm (precip/snow/snow depth), m/s (wind)",
        datatypes: types,
        count: byDate.size,
        rows: [...byDate.values()],
        note: byDate.size === 0 ? "no data for these datatypes and dates at this station (data usually lags a few days)" : undefined,
      };
    },
  },
  {
    slug: "noaa.catalog",
    name: "Climate datasets, datatypes and locations (NOAA CDO)",
    kind: "data",
    category: "geo",
    summary: "Browse NOAA CDO datasets, the datatypes each offers, and location ids (countries, US states, cities).",
    description:
      "mode=datasets: all CDO datasets with date coverage. mode=datatypes: datatype codes and names for a dataset (e.g. what GHCND measures). mode=location_categories: category ids. mode=locations: locations in a category (CNTRY, ST, CITY, CNTY, ZIP...) filtered by a name search.",
    upstream: "NOAA NCEI Climate Data Online",
    attribution: NOAA_ATTR,
    requiresEnv: "NOAA_CDO_TOKEN",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["datasets", "datatypes", "location_categories", "locations"], default: "datasets" },
        dataset: { type: "string", default: "GHCND", description: "For mode=datatypes" },
        category: { type: "string", default: "CITY", description: "For mode=locations: CITY, CNTRY, ST, CNTY, ZIP, CLIM_REG..." },
        search: { type: "string", description: "Case-insensitive name filter (datatypes and locations)" },
        limit: { type: "integer", default: 50, minimum: 1, maximum: 200 },
      },
    },
    example: { mode: "datatypes", dataset: "GHCND", search: "temperature" },
    cacheTtl: 86400,
    probe: { everyMinutes: 720 },
    limits: NOAA_LIMITS,
    async run(input) {
      const mode = String(input.mode ?? "datasets");
      const s = String(input.search ?? "").toLowerCase();
      const limit = Number(input.limit) || 50;
      const match = (x: L) => !s || String(x.name).toLowerCase().includes(s) || String(x.id).toLowerCase().includes(s);
      if (mode === "datasets") {
        const r = await noaa("datasets?limit=1000");
        return { datasets: (r.results ?? []).map((d: L) => ({ id: d.id, name: d.name, first_date: d.mindate, last_date: d.maxdate, coverage: d.datacoverage })) };
      }
      if (mode === "location_categories") return { categories: (await noaa("locationcategories?limit=100")).results ?? [] };
      if (mode === "datatypes") {
        const r = await noaa(`datatypes?datasetid=${q(String(input.dataset ?? "GHCND"))}&limit=1000`);
        const list = (r.results ?? []).filter(match);
        return { dataset: input.dataset, total: list.length, datatypes: list.slice(0, limit).map((d: L) => ({ id: d.id, name: d.name, first_date: d.mindate, last_date: d.maxdate })) };
      }
      const cat = String(input.category ?? "CITY").toUpperCase();
      const out: L[] = [];
      for (let page = 0; page < 3; page++) {
        const r = await noaa(`locations?locationcategoryid=${q(cat)}&sortfield=name&limit=1000&offset=${page * 1000 + 1}`);
        out.push(...(r.results ?? []));
        if (!r.metadata || r.metadata.resultset.count <= (page + 1) * 1000) break;
      }
      const list = out.filter(match);
      return { category: cat, total: list.length, locations: list.slice(0, limit).map((l: L) => ({ id: l.id, name: l.name, first_date: l.mindate, last_date: l.maxdate, coverage: l.datacoverage })) };
    },
  },
];

// =====================================================================
// WAQI (World Air Quality Index)
// =====================================================================

const WAQI_ATTR =
  "Air quality: World Air Quality Index Project (https://waqi.info). WAQI terms require crediting both WAQI and the originating monitoring agency for each station (listed in `sources`).";
const WAQI_LIMITS = "WAQI token: free for non-commercial use, rate limited (1,000 requests/second per token per docs). Values are US-EPA-scale sub-indexes, not raw concentrations.";

async function waqi(path: string): Promise<L> {
  const token = need("WAQI_TOKEN");
  const r = await keyed(token, () => getJson<L>(`https://api.waqi.info/${path}${path.includes("?") ? "&" : "?"}token=${q(token)}`));
  if (r.status !== "ok") throw new UpstreamError(`WAQI: ${typeof r.data === "string" ? r.data : "request failed"}`);
  return r.data;
}

const aqiBand = (aqi: number | null) =>
  aqi == null
    ? null
    : aqi <= 50
      ? "good"
      : aqi <= 100
        ? "moderate"
        : aqi <= 150
          ? "unhealthy for sensitive groups"
          : aqi <= 200
            ? "unhealthy"
            : aqi <= 300
              ? "very unhealthy"
              : "hazardous";

const WAQI_TOOLS: BuiltinTool[] = [
  {
    slug: "waqi.feed",
    name: "Station air quality with forecast (WAQI)",
    kind: "data",
    category: "geo",
    summary: "Real-time AQI, per-pollutant sub-indexes, weather and a multi-day pollutant forecast from the nearest WAQI station.",
    description:
      "World Air Quality Index feed for a city name, coordinates (nearest station) or station id (from waqi.search/waqi.map). Returns overall AQI with band, dominant pollutant, sub-indexes for PM2.5, PM10, O3, NO2, SO2, CO, station weather, daily forecasts (PM2.5, PM10, O3, UV) and the agencies to credit. Covers 100+ countries.",
    upstream: "WAQI (aqicn.org)",
    attribution: WAQI_ATTR,
    requiresEnv: "WAQI_TOKEN",
    inputSchema: {
      type: "object",
      properties: {
        place: { type: "string", description: 'City name (WAQI city feed, falls back to nearest station) or "lat,lon"' },
        lat,
        lon,
        station_id: { type: "integer", description: "WAQI station uid (overrides place)" },
      },
    },
    example: { place: "London" },
    cacheTtl: 900,
    probe: { everyMinutes: 60 },
    limits: WAQI_LIMITS,
    async run(input) {
      let d: L;
      let from: Pt | undefined;
      const stationKm = (x: L) => (from && x?.city?.geo ? km(from, { lat: x.city.geo[0], lon: x.city.geo[1] }) : null);
      if (input.station_id) d = await waqi(`feed/@${Number(input.station_id)}/`);
      else if ((typeof input.lat === "number" && typeof input.lon === "number") || COORD.test(String(input.place ?? ""))) {
        from = await pointFrom(input);
        d = await waqi(`feed/geo:${from.lat};${from.lon}/`);
      } else {
        const name = String(input.place ?? "").trim();
        if (!name) throw new UpstreamError('give "place", "lat"/"lon" or "station_id"');
        const byGeo = async () => {
          from = await resolvePoint(name);
          return waqi(`feed/geo:${from.lat};${from.lon}/`);
        };
        try {
          d = await waqi(`feed/${q(name)}/`);
          // A city feed can point at a station that stopped reporting; prefer a fresher one within 50 km.
          if (Date.now() - Date.parse(d.time?.iso ?? "") > 24 * 3_600_000) {
            const alt = await byGeo().catch(() => null);
            const altKm = alt ? stationKm(alt) : null;
            if (alt && altKm !== null && altKm <= 50 && Date.parse(alt.time?.iso ?? "") > Date.parse(d.time?.iso ?? "")) d = alt;
          }
        } catch {
          d = await byGeo();
        }
      }
      const distance = stationKm(d);
      const iaqi = d.iaqi ?? {};
      const v = (k: string) => (iaqi[k]?.v ?? null) as number | null;
      // The overall AQI is the highest pollutant sub-index; WAQI sends "-" when it has not computed one yet.
      const subs = ["pm25", "pm10", "o3", "no2", "so2", "co"].map(v).filter((x): x is number => typeof x === "number");
      const aqi = Number.isFinite(Number(d.aqi)) ? Number(d.aqi) : subs.length ? Math.round(Math.max(...subs)) : null;
      const todayStr = today();
      const fc: Record<string, L[]> = {};
      for (const [k, arr] of Object.entries((d.forecast?.daily ?? {}) as Record<string, L[]>)) {
        const rows = arr.filter((x) => x.day >= todayStr).map((x) => ({ date: x.day, avg: x.avg, min: x.min, max: x.max }));
        if (rows.length) fc[k] = rows;
      }
      return {
        station: {
          id: d.idx,
          name: d.city?.name,
          latitude: d.city?.geo?.[0],
          longitude: d.city?.geo?.[1],
          distance_km: distance === null ? undefined : r1(distance),
          url: d.city?.url,
        },
        warnings: [
          distance !== null && distance > 50 ? `nearest reporting station is ${Math.round(distance)} km away` : "",
          Date.now() - Date.parse(d.time?.iso ?? "") > 24 * 3_600_000 ? "this station's latest reading is more than a day old; try waqi.map for other stations nearby" : "",
        ].filter(Boolean),
        measured_at: d.time?.iso ?? null,
        age_hours: d.time?.iso ? r1((Date.now() - Date.parse(d.time.iso)) / 3_600_000) : null,
        aqi,
        aqi_band: aqiBand(aqi),
        aqi_note: Number.isFinite(Number(d.aqi)) ? undefined : "station had no overall AQI; using the highest pollutant sub-index",
        dominant_pollutant: d.dominentpol || null,
        sub_indexes_us_aqi: { pm25: v("pm25"), pm10: v("pm10"), o3: v("o3"), no2: v("no2"), so2: v("so2"), co: v("co") },
        weather: { temp_c: v("t"), humidity_pct: v("h"), pressure_hpa: v("p"), wind_ms: v("w"), dew_c: v("dew") },
        forecast_daily_aqi: fc,
        sources: (d.attributions ?? []).map((a: L) => ({ name: a.name, url: a.url })),
      };
    },
  },
  {
    slug: "waqi.search",
    name: "Air quality station search (WAQI)",
    kind: "data",
    category: "geo",
    summary: "Find WAQI monitoring stations by name with their current AQI.",
    description: "Keyword search across WAQI stations worldwide (city, district or station name). Returns station ids usable in waqi.feed, location, country and latest AQI.",
    upstream: "WAQI (aqicn.org)",
    attribution: WAQI_ATTR,
    requiresEnv: "WAQI_TOKEN",
    inputSchema: { type: "object", properties: { keyword: { type: "string" }, limit: { type: "integer", default: 15, minimum: 1, maximum: 50 } }, required: ["keyword"] },
    example: { keyword: "Berlin" },
    cacheTtl: 900,
    probe: { everyMinutes: 120 },
    limits: WAQI_LIMITS,
    async run({ keyword, limit }) {
      const d: L[] = await waqi(`search/?keyword=${q(String(keyword))}`);
      return {
        keyword,
        count: d.length,
        stations: d.slice(0, Number(limit) || 15).map((s) => {
          const aqi = Number(s.aqi);
          return {
            id: s.uid,
            name: s.station?.name,
            country: s.station?.country ?? null,
            latitude: s.station?.geo?.[0],
            longitude: s.station?.geo?.[1],
            aqi: Number.isFinite(aqi) ? aqi : null,
            aqi_band: Number.isFinite(aqi) ? aqiBand(aqi) : null,
            measured_local: s.time?.stime ?? null,
            utc_offset: s.time?.tz ?? null,
          };
        }),
      };
    },
  },
  {
    slug: "waqi.map",
    name: "Air quality stations in an area (WAQI)",
    kind: "data",
    category: "geo",
    summary: "Every WAQI station around a point with its current AQI, sorted by distance, plus an area summary.",
    description: "WAQI map-bounds query for a circle around a place (converted to a box). Stations without a current reading are dropped. Summary gives min, median and max AQI across the area.",
    upstream: "WAQI (aqicn.org)",
    attribution: WAQI_ATTR,
    requiresEnv: "WAQI_TOKEN",
    inputSchema: {
      type: "object",
      properties: { place, lat, lon, radius_km: { type: "number", default: 15, minimum: 1, maximum: 200 }, limit: { type: "integer", default: 25, minimum: 1, maximum: 100 } },
    },
    example: { place: "Paris", radius_km: 10 },
    cacheTtl: 900,
    probe: { everyMinutes: 120 },
    limits: WAQI_LIMITS,
    async run(input) {
      const p = await pointFrom(input);
      const radius = Number(input.radius_km) || 15;
      const [a, b, c, d] = bboxAround(p, radius);
      const data: L[] = await waqi(`map/bounds/?latlng=${a},${b},${c},${d}`);
      const list = data
        .filter((s) => Number.isFinite(Number(s.aqi)))
        .map((s) => ({
          id: s.uid,
          name: s.station?.name,
          latitude: s.lat,
          longitude: s.lon,
          aqi: Number(s.aqi),
          aqi_band: aqiBand(Number(s.aqi)),
          measured_at: s.station?.time ?? null,
          distance_km: r1(km(p, { lat: s.lat, lon: s.lon })) as number,
        }))
        .filter((s) => s.distance_km <= radius)
        .sort((x, y) => x.distance_km - y.distance_km);
      const vals = list.map((s) => s.aqi).sort((x, y) => x - y);
      return {
        center: { latitude: p.lat, longitude: p.lon, place: p.label },
        summary: vals.length ? { stations: vals.length, min_aqi: vals[0], median_aqi: vals[Math.floor(vals.length / 2)], max_aqi: vals[vals.length - 1] } : { stations: 0 },
        stations: list.slice(0, Number(input.limit) || 25),
      };
    },
  },
];

// =====================================================================
// AirNow (US EPA)
// =====================================================================

const AIRNOW_ATTR = "Air quality: U.S. EPA AirNow (https://www.airnow.gov) and its state, local and tribal partner agencies. Data are preliminary and not fully verified.";
const AIRNOW_LIMITS =
  "AirNow: US, Canada (some) and Mexico border only; 500 requests/hour per key. Legacy zip/lat-long historical endpoints retired 2026-09-30 (HTTP 410); /aq/dailydata/ is not usable without the (login-only) docs.";

async function airnow(path: string, params: Record<string, string | number | undefined>): Promise<L[]> {
  const key = need("AIRNOW_API_KEY");
  return keyed(key, () => getJson<L[]>(`https://www.airnowapi.org/aq/${path}/?format=application/json&${qs(params)}&API_KEY=${q(key)}`));
}

/** Location params for AirNow: reporting area code, zip, or a point. */
async function airnowWhere(input: Record<string, unknown>): Promise<{ params: Record<string, string | number | undefined>; by: "racode" | "zip" | "point"; label: string }> {
  if (input.reporting_area_code) return { params: { reportingAreaCode: String(input.reporting_area_code) }, by: "racode", label: String(input.reporting_area_code) };
  if (input.zip_code) return { params: { zipCode: String(input.zip_code), distance: Number(input.distance_miles) || 25 }, by: "zip", label: `zip ${input.zip_code}` };
  const p = await pointFrom(input);
  return { params: { latitude: r5(p.lat), longitude: r5(p.lon), distance: Number(input.distance_miles) || 25 }, by: "point", label: p.label ?? `${p.lat},${p.lon}` };
}

const airnowWhereSchema = {
  zip_code: { type: "string" as const, description: "US ZIP code" },
  place: { type: "string" as const, description: 'US place name or "lat,lon" (used when no zip_code)' },
  lat,
  lon,
  reporting_area_code: { type: "string" as const, description: 'AirNow reporting area code, e.g. "ca098" (San Francisco); overrides the others' },
  distance_miles: { type: "integer" as const, default: 25, minimum: 1, maximum: 100, description: "Search radius for the nearest reporting area" },
};

const AIRNOW_TOOLS: BuiltinTool[] = [
  {
    slug: "airnow.current",
    name: "US official current AQI (EPA AirNow)",
    kind: "data",
    category: "geo",
    summary: "Current NowCast AQI per pollutant for a US ZIP code, place, coordinates or AirNow reporting area.",
    description:
      "EPA AirNow current observations: NowCast AQI and category for PM2.5, PM10 and ozone in the reporting area nearest to the location, with the monitor or area that produced it. US (plus some Canada/Mexico border areas) only.",
    upstream: "EPA AirNow",
    attribution: AIRNOW_ATTR,
    requiresEnv: "AIRNOW_API_KEY",
    inputSchema: { type: "object", properties: airnowWhereSchema },
    example: { zip_code: "10001" },
    cacheTtl: 900,
    probe: { everyMinutes: 60 },
    limits: AIRNOW_LIMITS,
    async run(input) {
      const w = await airnowWhere(input);
      const rows = await airnow(w.by === "racode" ? "observation/current/racode" : "observation/current/ziplatlong", w.params);
      return {
        query: w.label,
        count: rows.length,
        observations: rows.map((o) => ({
          parameter: o.parameterName,
          aqi: o.nowcastAQI ?? o.AQI ?? null,
          category: o.aqiCategoryName ?? o.Category?.Name ?? null,
          reporting_area: o.reportingAreaName ?? o.ReportingArea ?? null,
          reporting_area_code: o.reportingAreaCode ?? null,
          site: o.siteName ?? null,
          agency: o.reportingAgency ?? o.reportingAreaAgency ?? null,
          observed_local: `${o.dateObserved} ${o.hourObserved} ${o.localTimeZone ?? ""}`.trim(),
        })),
        note: rows.length === 0 ? "no AirNow reporting area within that distance (AirNow covers the US and some border areas)" : undefined,
      };
    },
  },
  {
    slug: "airnow.forecast",
    name: "US official AQI forecast (EPA AirNow)",
    kind: "data",
    category: "geo",
    summary: "Agency-issued daily AQI forecasts (today, tomorrow, sometimes more) for a US location, or past forecasts by date.",
    description:
      "EPA AirNow forecasts issued by local air agencies: AQI and category per pollutant per day, action-day flag and the forecaster's discussion. Give start_date/end_date to retrieve forecasts that were issued for past dates.",
    upstream: "EPA AirNow",
    attribution: AIRNOW_ATTR,
    requiresEnv: "AIRNOW_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        ...airnowWhereSchema,
        start_date: { type: "string", description: "YYYY-MM-DD: return historical forecasts valid from this date" },
        end_date: { type: "string", description: "YYYY-MM-DD (default start_date, max 31 days)" },
      },
    },
    example: { zip_code: "94103" },
    cacheTtl: 3600,
    probe: { everyMinutes: 120 },
    limits: AIRNOW_LIMITS,
    async run(input) {
      const w = await airnowWhere(input);
      let rows: L[];
      if (input.start_date) {
        const start = isoDate(input.start_date, "start_date");
        const end = input.end_date ? isoDate(input.end_date, "end_date") : start;
        if (dayDiff(start, end) < 0 || dayDiff(start, end) > 31) throw new UpstreamError("end_date must be 0-31 days after start_date");
        rows = await airnow("forecast/historical", { ...w.params, startDate: start, endDate: end });
      } else rows = await airnow("forecast/current", w.params);
      return {
        query: w.label,
        count: rows.length,
        forecasts: rows.map((f) => ({
          date_valid: f.dateValid ?? f.DateForecast?.trim() ?? null,
          date_issued: f.dateIssue ?? f.DateIssue?.trim() ?? null,
          parameter: f.parameterName ?? f.ParameterName,
          aqi: (f.aqi ?? f.AQI) >= 0 ? (f.aqi ?? f.AQI) : null,
          category: f.categoryName ?? f.Category?.Name ?? null,
          action_day: f.actionDay ?? f.ActionDay ?? false,
          reporting_area: f.reportingArea ?? f.ReportingArea ?? null,
          reporting_area_code: f.reportingAreaCode ?? null,
          state: f.stateCode ?? f.StateCode ?? null,
          agency: f.forecastAgency ?? null,
          discussion: String(f.discussion ?? f.Discussion ?? "").slice(0, 800) || null,
        })),
      };
    },
  },
  {
    slug: "airnow.state_history",
    name: "US daily AQI history by state (EPA AirNow)",
    kind: "data",
    category: "geo",
    summary: "Daily AQI per reporting area and pollutant across a US state for past dates.",
    description:
      "EPA AirNow historical observations by state: one row per date, reporting area and pollutant with the daily AQI and category. Filter by reporting area name and pollutant. Up to 14 days per call.",
    upstream: "EPA AirNow",
    attribution: AIRNOW_ATTR,
    requiresEnv: "AIRNOW_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        state_code: { type: "string", description: 'Two-letter US state, e.g. "CA"' },
        start_date: { type: "string", description: "YYYY-MM-DD" },
        end_date: { type: "string", description: "YYYY-MM-DD (default start_date; max 14 days)" },
        reporting_area: { type: "string", description: 'Filter: reporting area name contains, e.g. "San Francisco"' },
        parameter: { type: "string", enum: ["PM2.5", "PM10", "OZONE", "NO2", "CO", "SO2"], description: "Filter by pollutant" },
        limit: { type: "integer", default: 200, minimum: 1, maximum: 1000 },
      },
      required: ["state_code", "start_date"],
    },
    example: { state_code: "CA", start_date: "2026-12-01", reporting_area: "San Francisco" },
    cacheTtl: 86400,
    probe: { everyMinutes: 240 },
    limits: AIRNOW_LIMITS,
    async run(input) {
      const start = isoDate(input.start_date, "start_date");
      const end = input.end_date ? isoDate(input.end_date, "end_date") : start;
      if (dayDiff(start, end) < 0 || dayDiff(start, end) > 13) throw new UpstreamError("end_date must be 0-13 days after start_date");
      const rows = await airnow("observation/historical/state", { stateCode: String(input.state_code).toUpperCase(), startDate: start, endDate: end });
      const area = String(input.reporting_area ?? "").toLowerCase();
      const param = String(input.parameter ?? "").toUpperCase();
      const list = rows
        .filter((r) => (!area || String(r.reportingAreaName).toLowerCase().includes(area)) && (!param || String(r.parameterName).toUpperCase() === param))
        .map((r) => ({ date: r.dateObserved, reporting_area: r.reportingAreaName, parameter: r.parameterName, daily_aqi: r.dailyAQI, category: r.dailyAQICategoryName }));
      return { state: String(input.state_code).toUpperCase(), start_date: start, end_date: end, total: list.length, rows: list.slice(0, Number(input.limit) || 200) };
    },
  },
  {
    slug: "airnow.monitors",
    name: "US hourly monitor readings near a point (EPA AirNow)",
    kind: "data",
    category: "geo",
    summary: "Hourly pollutant concentrations and AQI from individual monitoring sites around a US location.",
    description:
      "EPA AirNow monitoring-site data in a box around a point: per site and hour, the pollutant value with unit (μg/m³ or ppb/ppm), raw concentration, AQI and category, plus site name, agency and AQS code. Defaults to the last 3 hours (UTC). Data are preliminary.",
    upstream: "EPA AirNow",
    attribution: AIRNOW_ATTR,
    requiresEnv: "AIRNOW_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        place: { type: "string", description: 'US place name or "lat,lon"' },
        lat,
        lon,
        radius_km: { type: "number", default: 15, minimum: 1, maximum: 75 },
        start_hour: { type: "string", description: 'UTC hour "YYYY-MM-DDTHH" (default 3 hours ago)' },
        end_hour: { type: "string", description: 'UTC hour "YYYY-MM-DDTHH" (default 1 hour ago; max 24 hours after start)' },
        parameters: { type: "string", default: "PM25,OZONE", description: "Comma list of PM25, PM10, OZONE, NO2, CO, SO2" },
      },
    },
    example: { place: "San Francisco", radius_km: 15 },
    cacheTtl: 1800,
    probe: { everyMinutes: 120 },
    limits: AIRNOW_LIMITS,
    async run(input) {
      const p = await pointFrom(input);
      const [a, b, c, d] = bboxAround(p, Number(input.radius_km) || 15);
      const hour = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString().slice(0, 13);
      const HOUR = /^\d{4}-\d{2}-\d{2}T\d{2}$/;
      const start = input.start_hour ? String(input.start_hour) : hour(3);
      const end = input.end_hour ? String(input.end_hour) : hour(1);
      if (!HOUR.test(start) || !HOUR.test(end)) throw new UpstreamError('hours must look like "2026-12-01T05" (UTC)');
      const spanH = (Date.parse(`${end}:00Z`) - Date.parse(`${start}:00Z`)) / 3_600_000;
      if (spanH < 0 || spanH > 24) throw new UpstreamError("end_hour must be 0-24 hours after start_hour");
      const rows = await airnow("data", {
        startDate: start,
        endDate: end,
        parameters: String(input.parameters ?? "PM25,OZONE").replace(/\s+/g, ""),
        BBOX: `${b},${a},${d},${c}`,
        dataType: "B",
        verbose: 1,
        monitorType: 2,
        includerawconcentrations: 1,
      });
      const sites = new Map<string, L>();
      for (const r of rows) {
        const id = r.FullAQSCode ?? `${r.Latitude},${r.Longitude}`;
        const s = sites.get(id) ?? {
          site: r.SiteName,
          agency: r.AgencyName,
          aqs_code: r.FullAQSCode ?? null,
          latitude: r.Latitude,
          longitude: r.Longitude,
          distance_km: r1(km(p, { lat: r.Latitude, lon: r.Longitude })),
          readings: [] as L[],
        };
        s.readings.push({
          utc: `${r.UTC}Z`,
          parameter: r.Parameter,
          value: r.Value,
          unit: r.Unit,
          raw_concentration: r.RawConcentration >= 0 ? r.RawConcentration : null,
          aqi: r.AQI >= 0 ? r.AQI : null,
          category: r.Category,
        });
        sites.set(id, s);
      }
      const list = [...sites.values()].sort((x, y) => x.distance_km - y.distance_km);
      return {
        center: { latitude: p.lat, longitude: p.lon, place: p.label },
        hours_utc: { start, end },
        category_scale: "1 good, 2 moderate, 3 unhealthy for sensitive groups, 4 unhealthy, 5 very unhealthy, 6 hazardous",
        site_count: list.length,
        sites: list.slice(0, 25),
      };
    },
  },
];

// =====================================================================
// OpenCage geocoder
// =====================================================================

const OC_ATTR = "Geocoding: OpenCage (https://opencagedata.com), data © OpenStreetMap contributors (ODbL) and other open sources; what3words annotation © what3words.";
const OC_LIMITS = "OpenCage Free trial plan: 2,500 requests/day, 1 request/second; no commercial use on the free tier.";

async function opencage(params: Record<string, string | number | undefined>): Promise<L> {
  const key = need("OPENCAGE_API_KEY");
  return keyed(key, () => getJson(`https://api.opencagedata.com/geocode/v1/json?key=${q(key)}&${qs(params)}`));
}

function ocResult(r: L) {
  const a = r.annotations ?? {};
  const c = r.components ?? {};
  return {
    formatted: r.formatted,
    latitude: r.geometry?.lat,
    longitude: r.geometry?.lng,
    confidence: r.confidence,
    type: c._type,
    category: c._category,
    components: Object.fromEntries(Object.entries(c).filter(([k]) => !k.startsWith("_") && k !== "ISO_3166-1_alpha-3")),
    bounds: r.bounds ?? null,
    annotations: r.annotations
      ? {
          timezone: a.timezone ? { name: a.timezone.name, utc_offset: a.timezone.offset_string, abbreviation: a.timezone.short_name, dst_now: a.timezone.now_in_dst === 1 } : null,
          currency: a.currency ? { code: a.currency.iso_code, name: a.currency.name, symbol: a.currency.symbol } : null,
          calling_code: a.callingcode ?? null,
          flag: a.flag ?? null,
          what3words: a.what3words?.words ?? null,
          sun_utc: a.sun
            ? {
                rise: isoFromEpoch(a.sun.rise?.apparent),
                set: isoFromEpoch(a.sun.set?.apparent),
                civil_dawn: isoFromEpoch(a.sun.rise?.civil),
                civil_dusk: isoFromEpoch(a.sun.set?.civil),
              }
            : null,
          road: a.roadinfo ? { drive_on: a.roadinfo.drive_on, speed_unit: a.roadinfo.speed_in, road: a.roadinfo.road ?? null, road_type: a.roadinfo.road_type ?? null, max_speed: a.roadinfo.maxspeed ?? null } : null,
          geohash: a.geohash ?? null,
          mgrs: a.MGRS ?? null,
          maidenhead: a.Maidenhead ?? null,
          dms: a.DMS ?? null,
          qibla_deg: a.qibla ?? null,
          nuts: a.NUTS ? Object.fromEntries(Object.entries(a.NUTS as Record<string, { code: string }>).map(([k, v]) => [k, v.code])) : null,
          un_m49_regions: a.UN_M49?.regions ? Object.keys(a.UN_M49.regions) : null,
          wikidata: a.wikidata ?? null,
          osm_url: a.OSM?.url ?? null,
        }
      : undefined,
  };
}

const ocCommon = {
  language: { type: "string" as const, default: "en", description: "IETF language for results, e.g. en, de, ja" },
  annotations: { type: "boolean" as const, default: true, description: "Include time zone, currency, what3words, sun, road and code annotations" },
};

const OPENCAGE_TOOLS: BuiltinTool[] = [
  {
    slug: "opencage.geocode",
    name: "Address geocoding with rich annotations (OpenCage)",
    kind: "data",
    category: "geo",
    summary: "Address or place to coordinates, structured address, plus time zone, currency, what3words, sunrise/sunset, driving side and grid codes.",
    description:
      "OpenCage forward geocoding (worldwide, multiple open sources). Each result has a formatted address, confidence (1-10 by bounding-box size), address components and annotations: IANA time zone, currency, calling code, flag, what3words address, sunrise/sunset (UTC), road info (drive side, speed units), geohash, MGRS, Maidenhead, DMS, NUTS codes, UN M49 regions, Wikidata id. Filter by country codes, a bounding box or bias towards a point.",
    upstream: "OpenCage",
    attribution: OC_ATTR,
    requiresEnv: "OPENCAGE_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Address, place or postcode" },
        country_codes: { type: "string", description: 'Comma list of ISO 3166-1 alpha-2 codes to restrict to, e.g. "pt,es"' },
        proximity: { type: "string", description: '"lat,lon" to bias results towards' },
        bounds: { type: "string", description: '"min_lon,min_lat,max_lon,max_lat" to restrict to' },
        limit: { type: "integer", default: 3, minimum: 1, maximum: 10 },
        min_confidence: { type: "integer", minimum: 1, maximum: 10 },
        ...ocCommon,
      },
      required: ["query"],
    },
    example: { query: "Brandenburg Gate, Berlin", limit: 1 },
    cacheTtl: 86400,
    probe: { everyMinutes: 180 },
    globalDailyLimit: 2200,
    limits: OC_LIMITS,
    async run(input) {
      const r = await opencage({
        q: String(input.query),
        countrycode: input.country_codes ? String(input.country_codes).toLowerCase().replace(/\s+/g, "") : undefined,
        proximity: input.proximity ? String(input.proximity).replace(/\s+/g, "") : undefined,
        bounds: input.bounds ? String(input.bounds).replace(/\s+/g, "") : undefined,
        limit: Number(input.limit) || 3,
        min_confidence: input.min_confidence ? Number(input.min_confidence) : undefined,
        language: String(input.language ?? "en"),
        no_annotations: input.annotations === false ? 1 : undefined,
        no_record: 1,
      });
      return { query: input.query, total: r.total_results, results: (r.results ?? []).map(ocResult), daily_quota_remaining: r.rate?.remaining ?? null };
    },
  },
  {
    slug: "opencage.reverse",
    name: "Reverse geocoding with annotations (OpenCage)",
    kind: "data",
    category: "geo",
    summary: "Coordinates to the nearest address, with time zone, currency, what3words, sun times and road info.",
    description: "OpenCage reverse geocoding: formatted address and components for a point, plus the same annotations as opencage.geocode (time zone, currency, what3words, sunrise/sunset, road, geohash, MGRS, NUTS...). Set address_only for a shorter formatted string.",
    upstream: "OpenCage",
    attribution: OC_ATTR,
    requiresEnv: "OPENCAGE_API_KEY",
    inputSchema: {
      type: "object",
      properties: { lat: { ...lat, description: "Latitude" }, lon: { ...lon, description: "Longitude" }, address_only: { type: "boolean", default: false }, ...ocCommon },
      required: ["lat", "lon"],
    },
    example: { lat: 40.7484, lon: -73.9857 },
    cacheTtl: 86400,
    probe: { everyMinutes: 180 },
    globalDailyLimit: 2200,
    limits: OC_LIMITS,
    async run(input) {
      const r = await opencage({
        q: `${Number(input.lat)},${Number(input.lon)}`,
        language: String(input.language ?? "en"),
        no_annotations: input.annotations === false ? 1 : undefined,
        address_only: input.address_only ? 1 : undefined,
        no_record: 1,
      });
      const first = r.results?.[0];
      if (!first) throw new UpstreamError("no address found for that point");
      return { ...ocResult(first), daily_quota_remaining: r.rate?.remaining ?? null };
    },
  },
];

// =====================================================================
// openrouteservice (HeiGIT), new host api.heigit.org
// =====================================================================

const ORS_ATTR = "Routing and geodata: openrouteservice.org by HeiGIT, map data © OpenStreetMap contributors (ODbL).";
const ORS_LIMITS =
  "openrouteservice Standard (free) plan, per docs: directions 2,000/day (40/min), isochrones 500/day (20/min), matrix 500/day (40/min), geocoding 1,000/day (100/min), elevation 2,000/day, POIs 500/day, optimization 500/day, snap 2,000/day. Old host api.openrouteservice.org is deprecated.";
const ORS_PROFILES = ["driving-car", "driving-hgv", "cycling-regular", "cycling-road", "cycling-mountain", "cycling-electric", "foot-walking", "foot-hiking", "wheelchair"];

async function ors<T = L>(path: string, body?: unknown, accept?: string): Promise<T> {
  const key = need("ORS_API_KEY");
  const headers: Record<string, string> = { authorization: key, ...(accept ? { accept } : {}) };
  return keyed(key, () => getJson<T>(`https://api.heigit.org/${path}`, body === undefined ? { headers } : postJson(body, headers)));
}

const profile = { type: "string" as const, enum: ORS_PROFILES, default: "driving-car" };
const lonlat = (p: Pt) => [r5(p.lon), r5(p.lat)];

const peliasFeature = (f: L) => ({
  name: f.properties?.name,
  label: f.properties?.label,
  layer: f.properties?.layer,
  latitude: f.geometry?.coordinates?.[1],
  longitude: f.geometry?.coordinates?.[0],
  confidence: f.properties?.confidence ?? null,
  distance_km: f.properties?.distance ?? null,
  housenumber: f.properties?.housenumber ?? null,
  street: f.properties?.street ?? null,
  postalcode: f.properties?.postalcode ?? null,
  neighbourhood: f.properties?.neighbourhood ?? null,
  locality: f.properties?.locality ?? null,
  region: f.properties?.region ?? null,
  country: f.properties?.country ?? null,
  country_code: f.properties?.country_a ?? null,
  source: f.properties?.source ?? null,
  id: f.properties?.gid ?? null,
});

let poiCategories: Promise<Record<string, number>> | null = null;
function orsPoiCategories(): Promise<Record<string, number>> {
  poiCategories ??= ors<Record<string, { id: number; children: Record<string, Record<string, number>> }>>("openpoiservice/v0/pois", { request: "list" })
    .then((tree) => {
      const out: Record<string, number> = {};
      for (const [group, g] of Object.entries(tree)) {
        out[group] = g.id;
        for (const sub of Object.values(g.children ?? {})) for (const [name, id] of Object.entries(sub)) out[name] = id;
      }
      return out;
    })
    .catch((e) => {
      poiCategories = null;
      throw e;
    });
  return poiCategories;
}

const ORS_TOOLS: BuiltinTool[] = [
  {
    slug: "ors.directions",
    name: "Turn-by-turn directions: car, truck, bike, foot, wheelchair (openrouteservice)",
    kind: "data",
    category: "geo",
    summary: "Route between places for 9 travel profiles with distance, time, climb, step-by-step instructions and an encoded polyline.",
    description:
      "openrouteservice directions on OpenStreetMap: from, to and optional via points (names or lat,lon). Profiles: car, heavy goods vehicle, regular/road/mountain/electric bike, walking, hiking, wheelchair. Options: shortest vs fastest, avoid highways/tollways/ferries/fords/steps, up to 2 alternative routes, elevation (ascent/descent). Output distances in km, durations in minutes, steps, and the geometry as a Google encoded polyline (precision 5).",
    upstream: "openrouteservice (HeiGIT)",
    attribution: ORS_ATTR,
    requiresEnv: "ORS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: 'Start: place name or "lat,lon"' },
        to: { type: "string", description: 'Destination: place name or "lat,lon"' },
        via: { type: "array", description: 'Optional intermediate stops (place names or "lat,lon"), max 8' },
        profile,
        preference: { type: "string", enum: ["recommended", "fastest", "shortest"], default: "recommended" },
        avoid: { type: "array", description: "Any of highways, tollways, ferries, fords, steps (steps only for foot/wheelchair, fords not for driving)" },
        alternatives: { type: "integer", default: 0, minimum: 0, maximum: 2, description: "Extra alternative routes (only without via points)" },
        elevation: { type: "boolean", default: false, description: "Include ascent/descent" },
        steps: { type: "boolean", default: true, description: "Include turn-by-turn steps" },
        language: { type: "string", default: "en", description: "Instruction language (en, de, es, fr, it, pt, nl, ...)" },
      },
      required: ["from", "to"],
    },
    example: { from: "38.7369,-9.1427", to: "38.7223,-9.1393", profile: "foot-walking" },
    cacheTtl: 3600,
    probe: { everyMinutes: 180 },
    globalDailyLimit: 1800,
    limits: ORS_LIMITS,
    async run(input) {
      const via = strList(input.via);
      if (via.length > 8) throw new UpstreamError("at most 8 via points");
      const pts = await resolvePoints([String(input.from), ...via, String(input.to)], "from/via/to", 2, 10, 3);
      const prof = String(input.profile ?? "driving-car");
      const alts = via.length === 0 ? Number(input.alternatives) || 0 : 0;
      const body: L = {
        coordinates: pts.map(lonlat),
        preference: String(input.preference ?? "recommended"),
        instructions: input.steps !== false,
        language: String(input.language ?? "en"),
        elevation: input.elevation === true,
        units: "km",
      };
      const avoid = strList(input.avoid);
      if (avoid.length) body.options = { avoid_features: avoid };
      if (alts > 0) body.alternative_routes = { target_count: alts + 1, share_factor: 0.6, weight_factor: 1.6 };
      const r = await ors(`openrouteservice/v2/directions/${q(prof)}/json`, body);
      return {
        profile: prof,
        points: pts.map((p) => ({ latitude: p.lat, longitude: p.lon, place: p.label })),
        routes: (r.routes ?? []).map((rt: L) => ({
          distance_km: r2(rt.summary?.distance),
          duration_min: r1((rt.summary?.duration ?? 0) / 60),
          ascent_m: rt.summary?.ascent ?? rt.ascent ?? null,
          descent_m: rt.summary?.descent ?? rt.descent ?? null,
          legs: (rt.segments ?? []).length === 0 ? undefined : (rt.segments as L[]).map((s: L) => ({
            distance_km: r2(s.distance),
            duration_min: r1(s.duration / 60),
            steps:
              input.steps === false
                ? undefined
                : (s.steps ?? []).map((st: L) => ({ instruction: st.instruction, road: st.name && st.name !== "-" ? st.name : null, distance_km: r2(st.distance), duration_s: Math.round(st.duration) })),
          })),
          warnings: (rt.warnings ?? []).map((w: L) => w.message),
          polyline: rt.geometry,
          polyline_note: input.elevation ? "encoded polyline with elevation (3D)" : "Google encoded polyline, precision 5",
        })),
      };
    },
  },
  {
    slug: "ors.isochrones",
    name: "Reachability areas / isochrones (openrouteservice)",
    kind: "data",
    category: "geo",
    summary: "Area reachable from a point within given minutes or kilometres, with area size and resident population.",
    description:
      "openrouteservice isochrones: for each range (minutes of travel or km of distance) by car, bike, foot, truck or wheelchair, returns the reachable area in km², reach factor (how close to a perfect circle) and estimated population inside (GHSL). Set include_geometry for the polygon coordinates.",
    upstream: "openrouteservice (HeiGIT)",
    attribution: `${ORS_ATTR} Population: GHSL (European Commission JRC).`,
    requiresEnv: "ORS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        place,
        lat,
        lon,
        profile,
        range_type: { type: "string", enum: ["time", "distance"], default: "time" },
        ranges: { type: "array", default: [10, 20], description: "Up to 5 values: minutes (time) or km (distance). Max 60 min for car, 20 min / 20 km for others per ORS limits" },
        include_geometry: { type: "boolean", default: false },
      },
    },
    example: { place: "38.72,-9.14", profile: "cycling-regular", ranges: [10] },
    cacheTtl: 86400,
    probe: { everyMinutes: 240 },
    globalDailyLimit: 450,
    limits: ORS_LIMITS,
    async run(input) {
      const p = await pointFrom(input);
      const type = String(input.range_type ?? "time");
      const ranges = (Array.isArray(input.ranges) ? input.ranges : [10, 20]).map(Number).filter((n) => n > 0).slice(0, 5);
      if (!ranges.length) throw new UpstreamError("ranges must contain positive numbers");
      const prof = String(input.profile ?? "driving-car");
      const r = await ors(
        `openrouteservice/v2/isochrones/${q(prof)}`,
        {
          locations: [lonlat(p)],
          range: ranges.map((v) => (type === "time" ? v * 60 : v * 1000)),
          range_type: type,
          attributes: ["area", "reachfactor", "total_pop"],
          area_units: "km",
        },
        "application/geo+json",
      );
      return {
        center: { latitude: p.lat, longitude: p.lon, place: p.label },
        profile: prof,
        range_type: type,
        areas: (r.features ?? [])
          .map((f: L) => ({
            range: type === "time" ? `${f.properties.value / 60} min` : `${f.properties.value / 1000} km`,
            area_km2: r2(f.properties.area),
            reach_factor: f.properties.reachfactor ?? null,
            population: f.properties.total_pop ?? null,
            polygon_points: f.geometry?.coordinates?.[0]?.length ?? 0,
            polygon_lonlat: input.include_geometry ? f.geometry?.coordinates?.[0]?.map((c: number[]) => [r5(c[0]), r5(c[1])]) : undefined,
          }))
          .sort((a: L, b: L) => a.area_km2 - b.area_km2),
      };
    },
  },
  {
    slug: "ors.matrix",
    name: "Travel time and distance matrix (openrouteservice)",
    kind: "data",
    category: "geo",
    summary: "Many-to-many travel times and distances between up to 25 locations for any travel profile.",
    description:
      "openrouteservice matrix: give locations (names or lat,lon; at most 3 names), optionally which indexes are sources and destinations. Returns minutes and km for every pair, labelled with the input, plus how far each point was snapped to the road network.",
    upstream: "openrouteservice (HeiGIT)",
    attribution: ORS_ATTR,
    requiresEnv: "ORS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        locations: { type: "array", description: 'Place names or "lat,lon" strings (2-25, at most 3 names)' },
        sources: { type: "array", description: "Indexes of locations used as origins (default all)" },
        destinations: { type: "array", description: "Indexes of locations used as destinations (default all)" },
        profile,
      },
      required: ["locations"],
    },
    example: { locations: ["38.72,-9.14", "38.70,-9.20", "38.75,-9.10"], profile: "driving-car" },
    cacheTtl: 3600,
    probe: { everyMinutes: 240 },
    globalDailyLimit: 450,
    limits: ORS_LIMITS,
    async run(input) {
      const labels = strList(input.locations);
      const pts = await resolvePoints(labels, "locations", 2, 25, 3);
      const idx = (v: unknown) => (Array.isArray(v) && v.length ? v.map(Number) : undefined);
      const src = idx(input.sources);
      const dst = idx(input.destinations);
      const prof = String(input.profile ?? "driving-car");
      const r = await ors(`openrouteservice/v2/matrix/${q(prof)}`, {
        locations: pts.map(lonlat),
        sources: src,
        destinations: dst,
        metrics: ["distance", "duration"],
        units: "km",
      });
      const si = src ?? pts.map((_, i) => i);
      const di = dst ?? pts.map((_, i) => i);
      return {
        profile: prof,
        units: { duration: "minutes", distance: "km" },
        cells: si.flatMap((s, a) =>
          di.map((d, b) => ({
            from: labels[s],
            to: labels[d],
            duration_min: r.durations?.[a]?.[b] == null ? null : r1(r.durations[a][b] / 60),
            distance_km: r2(r.distances?.[a]?.[b]),
          })),
        ),
        snapped_m: (r.sources ?? []).map((s: L, i: number) => ({ location: labels[si[i]], snapped_distance_m: r1(s?.snapped_distance) })),
      };
    },
  },
  {
    slug: "ors.geocode",
    name: "Geocoding, autocomplete and reverse (openrouteservice Pelias)",
    kind: "data",
    category: "geo",
    summary: "Search addresses and venues, autocomplete partial input, structured address search, or reverse geocode a point.",
    description:
      "openrouteservice's Pelias geocoder over OpenStreetMap, OpenAddresses, Who's On First and GeoNames. mode=search (free text), autocomplete (type-ahead, biased to a focus point), structured (address + locality + country fields) or reverse (nearest features to lat/lon). Filter by country and layer (venue, address, street, locality, region, country...).",
    upstream: "openrouteservice (HeiGIT) / Pelias",
    attribution: `${ORS_ATTR} Geocoding data also from OpenAddresses, Who's On First and GeoNames (CC BY).`,
    requiresEnv: "ORS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["search", "autocomplete", "structured", "reverse"], default: "search" },
        text: { type: "string", description: "Free text (search/autocomplete)" },
        address: { type: "string", description: "Structured: street and house number" },
        locality: { type: "string", description: "Structured: city" },
        postalcode: { type: "string", description: "Structured" },
        country: { type: "string", description: "Structured country, or ISO alpha-2/3 filter for other modes" },
        lat: { ...lat, description: "Reverse point, or focus point for search/autocomplete" },
        lon: { ...lon, description: "Reverse point, or focus point for search/autocomplete" },
        layers: { type: "string", description: "Comma list: venue,address,street,neighbourhood,locality,county,region,country,postalcode" },
        size: { type: "integer", default: 5, minimum: 1, maximum: 20 },
      },
    },
    example: { mode: "search", text: "Torre de Belém", country: "PRT", size: 2 },
    cacheTtl: 86400,
    probe: { everyMinutes: 240 },
    globalDailyLimit: 900,
    limits: ORS_LIMITS,
    async run(input) {
      const mode = String(input.mode ?? "search");
      const hasPt = typeof input.lat === "number" && typeof input.lon === "number";
      const common = { size: Number(input.size) || 5, layers: input.layers ? String(input.layers).replace(/\s+/g, "") : undefined };
      let path: string;
      if (mode === "reverse") {
        if (!hasPt) throw new UpstreamError("reverse needs lat and lon");
        path = `reverse?${qs({ "point.lat": Number(input.lat), "point.lon": Number(input.lon), "boundary.country": input.country ? String(input.country) : undefined, ...common })}`;
      } else if (mode === "structured") {
        path = `search/structured?${qs({ address: input.address as string, locality: input.locality as string, postalcode: input.postalcode as string, country: input.country as string, ...common })}`;
      } else {
        if (!input.text) throw new UpstreamError(`${mode} needs "text"`);
        path = `${mode === "autocomplete" ? "autocomplete" : "search"}?${qs({
          text: String(input.text),
          "focus.point.lat": hasPt ? Number(input.lat) : undefined,
          "focus.point.lon": hasPt ? Number(input.lon) : undefined,
          "boundary.country": input.country ? String(input.country) : undefined,
          ...common,
        })}`;
      }
      const r = await ors(`pelias/v1/${path}`);
      return { mode, results: (r.features ?? []).map(peliasFeature) };
    },
  },
  {
    slug: "ors.elevation",
    name: "Terrain elevation for points or a path (openrouteservice)",
    kind: "data",
    category: "geo",
    summary: "Ground elevation in metres for one point or along a line of up to 2,000 points, with climb totals.",
    description:
      "openrouteservice elevation service (SRTM/GMTED data, ~30-90 m resolution). One point: its elevation. Several points: elevation of each vertex of the line, plus min, max, total ascent and descent.",
    upstream: "openrouteservice (HeiGIT)",
    attribution: "Elevation: openrouteservice.org by HeiGIT, SRTM data by CGIAR-CSI and GMTED2010 (USGS).",
    requiresEnv: "ORS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        points: { type: "array", description: 'One or more "lat,lon" strings or place names (at most 3 names, 2,000 points)' },
      },
      required: ["points"],
    },
    example: { points: ["38.72,-9.14", "38.71,-9.13", "38.70,-9.12"] },
    cacheTtl: 86400,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 1800,
    limits: ORS_LIMITS,
    async run(input) {
      const pts = await resolvePoints(input.points, "points", 1, 2000, 3);
      if (pts.length === 1) {
        const r = await ors("openelevationservice/v0/point", { format_in: "point", format_out: "point", geometry: lonlat(pts[0]) });
        return { points: [{ latitude: pts[0].lat, longitude: pts[0].lon, place: pts[0].label, elevation_m: r.geometry?.[2] ?? null }] };
      }
      const r = await ors("openelevationservice/v0/line", { format_in: "polyline", format_out: "polyline", geometry: pts.map(lonlat) });
      const g: number[][] = r.geometry ?? [];
      let up = 0;
      let down = 0;
      for (let i = 1; i < g.length; i++) {
        const d = g[i][2] - g[i - 1][2];
        if (d > 0) up += d;
        else down -= d;
      }
      const el = g.map((c) => c[2]);
      return {
        summary: { min_m: Math.min(...el), max_m: Math.max(...el), ascent_m: up, descent_m: down },
        points: g.map((c, i) => ({ latitude: r5(c[1]), longitude: r5(c[0]), place: pts[i]?.label ?? null, elevation_m: c[2] })),
      };
    },
  },
  {
    slug: "ors.pois",
    name: "Points of interest around a location (openrouteservice)",
    kind: "data",
    category: "geo",
    summary: "OpenStreetMap shops, restaurants, transport, healthcare and more within a radius, with tags like opening hours and website.",
    description:
      "openrouteservice openpoiservice: OSM POIs within up to 2 km of a point, sorted by distance, optionally filtered by category names (e.g. pharmacy, cafe, hotel, supermarket, atm, hospital) or group names (e.g. sustenance, healthcare). mode=categories lists every category name.",
    upstream: "openrouteservice (HeiGIT) / openpoiservice",
    attribution: ORS_ATTR,
    requiresEnv: "ORS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["search", "categories"], default: "search" },
        place,
        lat,
        lon,
        radius_m: { type: "integer", default: 500, minimum: 10, maximum: 2000 },
        categories: { type: "array", description: 'Category or group names, e.g. ["cafe","restaurant"]' },
        limit: { type: "integer", default: 20, minimum: 1, maximum: 200 },
      },
    },
    example: { place: "38.72,-9.14", radius_m: 300, categories: ["cafe", "restaurant"], limit: 5 },
    cacheTtl: 86400,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 450,
    limits: ORS_LIMITS,
    async run(input) {
      if (input.mode === "categories") {
        const cats = await orsPoiCategories();
        return { count: Object.keys(cats).length, categories: Object.keys(cats).sort() };
      }
      const p = await pointFrom(input);
      const names = strList(input.categories).map((s) => s.toLowerCase().replace(/\s+/g, "_"));
      let ids: number[] | undefined;
      if (names.length) {
        const cats = await orsPoiCategories();
        const unknown = names.filter((n) => cats[n] === undefined);
        if (unknown.length) throw new UpstreamError(`unknown POI categories: ${unknown.join(", ")} (use mode=categories)`);
        ids = names.map((n) => cats[n]);
      }
      const groupIds = ids?.filter((i) => i % 100 === 0);
      const catIds = ids?.filter((i) => i % 100 !== 0);
      const filters: L = {};
      if (catIds?.length) filters.category_ids = catIds;
      if (groupIds?.length) filters.category_group_ids = groupIds;
      const r = await ors("openpoiservice/v0/pois", {
        request: "pois",
        geometry: { buffer: Number(input.radius_m) || 500, geojson: { type: "Point", coordinates: lonlat(p) } },
        filters: Object.keys(filters).length ? filters : undefined,
        limit: Number(input.limit) || 20,
        sortby: "distance",
      });
      return {
        center: { latitude: p.lat, longitude: p.lon, place: p.label },
        pois: (r.features ?? []).map((f: L) => {
          const cat = Object.values(f.properties?.category_ids ?? {}) as L[];
          const t = f.properties?.osm_tags ?? {};
          return {
            name: t.name ?? null,
            category: cat.map((c) => c.category_name),
            group: cat[0]?.category_group ?? null,
            latitude: f.geometry?.coordinates?.[1],
            longitude: f.geometry?.coordinates?.[0],
            distance_m: Math.round(f.properties?.distance ?? 0),
            opening_hours: t.opening_hours ?? null,
            website: t.website ?? null,
            phone: t.phone ?? null,
            wheelchair: t.wheelchair ?? null,
            address: [t["addr:street"], t["addr:housenumber"]].filter(Boolean).join(" ") || null,
            osm: `https://www.openstreetmap.org/${["node", "way", "relation"][(f.properties?.osm_type ?? 1) - 1] ?? "node"}/${f.properties?.osm_id}`,
          };
        }),
      };
    },
  },
  {
    slug: "ors.optimize",
    name: "Route optimization: best visiting order (openrouteservice VROOM)",
    kind: "data",
    category: "geo",
    summary: "Best order to visit up to 50 stops with 1-3 vehicles from a depot (travelling-salesman / vehicle routing).",
    description:
      "openrouteservice optimization (VROOM): give a start (depot), stops and optional end (default: back to start). Returns per vehicle the ordered stops with arrival time offsets and total driving time. Stops can be names (at most 3 names in total) or lat,lon.",
    upstream: "openrouteservice (HeiGIT) / VROOM",
    attribution: ORS_ATTR,
    requiresEnv: "ORS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        start: { type: "string", description: 'Depot: place or "lat,lon"' },
        stops: { type: "array", description: 'Stops to visit: "lat,lon" strings or place names (2-50)' },
        end: { type: "string", description: "Where routes end (default: start). Use 'none' for open routes." },
        vehicles: { type: "integer", default: 1, minimum: 1, maximum: 3 },
        profile: { type: "string", enum: ["driving-car", "driving-hgv", "cycling-regular", "foot-walking"], default: "driving-car" },
        service_minutes: { type: "number", default: 0, minimum: 0, maximum: 240, description: "Time spent at each stop" },
      },
      required: ["start", "stops"],
    },
    example: { start: "38.73,-9.13", stops: ["38.72,-9.14", "38.71,-9.15", "38.74,-9.16"] },
    cacheTtl: 3600,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 450,
    limits: ORS_LIMITS,
    async run(input) {
      const stopLabels = strList(input.stops);
      const endRaw = String(input.end ?? "").trim();
      const all = [String(input.start), ...stopLabels, ...(endRaw && endRaw !== "none" ? [endRaw] : [])];
      const pts = await resolvePoints(all, "start/stops/end", 3, 52, 3);
      const start = pts[0];
      const stops = pts.slice(1, 1 + stopLabels.length);
      const end = endRaw === "none" ? null : endRaw ? pts[pts.length - 1] : start;
      const service = Math.round((Number(input.service_minutes) || 0) * 60);
      const prof = String(input.profile ?? "driving-car");
      const r = await ors("vroom/v0", {
        jobs: stops.map((s, i) => ({ id: i + 1, location: lonlat(s), service })),
        vehicles: Array.from({ length: Number(input.vehicles) || 1 }, (_, i) => ({ id: i + 1, profile: prof, start: lonlat(start), ...(end ? { end: lonlat(end) } : {}) })),
      });
      return {
        profile: prof,
        total_duration_min: r1((r.summary?.duration ?? 0) / 60),
        unassigned: (r.unassigned ?? []).map((u: L) => stopLabels[u.id - 1]),
        routes: (r.routes ?? []).map((rt: L) => ({
          vehicle: rt.vehicle,
          driving_min: r1(rt.duration / 60),
          order: (rt.steps ?? []).map((s: L) => ({
            type: s.type,
            stop: s.type === "job" ? stopLabels[s.job - 1] : s.type === "start" ? String(input.start) : endRaw || String(input.start),
            arrival_offset_min: r1(s.arrival / 60),
          })),
        })),
      };
    },
  },
  {
    slug: "ors.snap",
    name: "Snap points to the road network (openrouteservice)",
    kind: "data",
    category: "geo",
    summary: "Nearest routable road position and street name for GPS points.",
    description: "openrouteservice snapping: moves each point to the nearest road usable by the profile within a radius, returning snapped coordinates, the street name and the snap distance. Unsnappable points return null.",
    upstream: "openrouteservice (HeiGIT)",
    attribution: ORS_ATTR,
    requiresEnv: "ORS_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        points: { type: "array", description: '"lat,lon" strings (1-100)' },
        profile,
        radius_m: { type: "integer", default: 300, minimum: 1, maximum: 5000 },
      },
      required: ["points"],
    },
    example: { points: ["38.72,-9.14", "51.5074,-0.1278"], profile: "driving-car" },
    cacheTtl: 86400,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 1800,
    limits: ORS_LIMITS,
    async run(input) {
      const pts = await resolvePoints(input.points, "points", 1, 100, 0);
      const prof = String(input.profile ?? "driving-car");
      const r = await ors(`openrouteservice/v2/snap/${q(prof)}`, { locations: pts.map(lonlat), radius: Number(input.radius_m) || 300 });
      return {
        profile: prof,
        points: (r.locations ?? []).map((s: L, i: number) => ({
          input: `${pts[i].lat},${pts[i].lon}`,
          snapped: s ? { latitude: r5(s.location[1]), longitude: r5(s.location[0]), road: s.name ?? null, snapped_distance_m: r1(s.snapped_distance) } : null,
        })),
      };
    },
  },
];

// =====================================================================
// TomTom
// =====================================================================

const TT_ATTR = "Maps, search, routing and traffic: © TomTom (https://www.tomtom.com). TomTom terms do not allow storing results beyond temporary caching.";
const TT_LIMITS =
  "TomTom Freemium: 2,500 free non-tile requests/day shared by all TomTom tools (some APIs count extra); POI Details, Time Zone and Waypoint Optimization returned 403/404 for this key.";

async function tomtom<T = L>(path: string, params: Record<string, string | number | boolean | undefined>, body?: unknown, extraQuery = ""): Promise<T> {
  const key = need("TOMTOM_API_KEY");
  const url = `https://api.tomtom.com/${path}?key=${q(key)}&${qs(params)}${extraQuery}`;
  return keyed(key, () => getJson<T>(url, body === undefined ? {} : postJson(body)));
}

const ttPoi = (r: L) => ({
  type: r.type,
  name: r.poi?.name ?? null,
  categories: r.poi?.categories ?? undefined,
  brand: r.poi?.brands?.[0]?.name ?? undefined,
  address: r.address?.freeformAddress ?? null,
  municipality: r.address?.municipality ?? null,
  country_code: r.address?.countryCode ?? null,
  postal_code: r.address?.postalCode ?? null,
  latitude: r.position?.lat,
  longitude: r.position?.lon,
  distance_m: r.dist != null ? Math.round(r.dist) : undefined,
  detour_s: r.detourTime ?? undefined,
  phone: r.poi?.phone ?? undefined,
  website: r.poi?.url ?? undefined,
  opening_hours: r.poi?.openingHours?.timeRanges
    ? r.poi.openingHours.timeRanges.map((t: L) => `${t.startTime.date} ${String(t.startTime.hour).padStart(2, "0")}:${String(t.startTime.minute).padStart(2, "0")}-${String(t.endTime.hour).padStart(2, "0")}:${String(t.endTime.minute).padStart(2, "0")}`)
    : undefined,
  ev_availability_id: r.dataSources?.chargingAvailability?.id ?? undefined,
  match_score: r.score != null ? r2(r.score) : undefined,
  id: r.id,
});

const ttTravelMode = { type: "string" as const, enum: ["car", "truck", "taxi", "bus", "van", "motorcycle", "bicycle", "pedestrian"], default: "car" };
const ttPt = (p: Pt) => `${r5(p.lat)},${r5(p.lon)}`;

const TT_INCIDENT_TYPES: Record<number, string> = {
  0: "unknown",
  1: "accident",
  2: "fog",
  3: "dangerous conditions",
  4: "rain",
  5: "ice",
  6: "jam",
  7: "lane closed",
  8: "road closed",
  9: "road works",
  10: "wind",
  11: "flooding",
  14: "broken down vehicle",
};
const TT_MAGNITUDE = ["unknown", "minor", "moderate", "major", "undefined (e.g. closure)"];
const TT_FRC = ["motorway", "major road", "other major road", "secondary road", "local connecting road", "local road of high importance", "local road"];

const ttRouteSummary = (s: L) => ({
  distance_km: r2(s.lengthInMeters / 1000),
  duration_min: r1(s.travelTimeInSeconds / 60),
  traffic_delay_min: r1((s.trafficDelayInSeconds ?? 0) / 60),
  no_traffic_duration_min: s.noTrafficTravelTimeInSeconds != null ? r1(s.noTrafficTravelTimeInSeconds / 60) : undefined,
  historic_traffic_duration_min: s.historicTrafficTravelTimeInSeconds != null ? r1(s.historicTrafficTravelTimeInSeconds / 60) : undefined,
  departure: s.departureTime,
  arrival: s.arrivalTime,
  fuel_consumption_l: s.fuelConsumptionInLiters ?? undefined,
  battery_consumption_kwh: s.batteryConsumptionInkWh != null ? r2(s.batteryConsumptionInkWh) : undefined,
});

const TOMTOM_TOOLS: BuiltinTool[] = [
  {
    slug: "tomtom.search",
    name: "Place, POI and address search (TomTom)",
    kind: "data",
    category: "geo",
    summary: "Fuzzy search for businesses, POIs, categories and addresses near a point, with phone, website, opening hours and distance.",
    description:
      "TomTom Search API. mode=fuzzy (anything), poi (businesses by name/brand), category (e.g. 'pharmacy', 'parking', 'electric vehicle station'), geocode (addresses), nearby (every POI around the point, no query) or autocomplete (query completions with matched categories/brands). Bias or restrict with a point and radius and country codes.",
    upstream: "TomTom Search API",
    attribution: TT_ATTR,
    requiresEnv: "TOMTOM_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["fuzzy", "poi", "category", "geocode", "nearby", "autocomplete"], default: "fuzzy" },
        query: { type: "string", description: "Search text (not needed for nearby)" },
        near: { type: "string", description: 'Place or "lat,lon" to search around' },
        lat,
        lon,
        radius_m: { type: "integer", minimum: 10, maximum: 50000, description: "Restrict to this radius around the point" },
        country_codes: { type: "string", description: 'Comma list of ISO alpha-2 codes, e.g. "GB,IE"' },
        opening_hours: { type: "boolean", default: false, description: "Include next 7 days of opening hours for POIs" },
        language: { type: "string", default: "en-GB" },
        limit: { type: "integer", default: 10, minimum: 1, maximum: 100 },
      },
    },
    example: { mode: "category", query: "coffee", near: "51.5074,-0.1278", radius_m: 800, limit: 3 },
    cacheTtl: 3600,
    probe: { everyMinutes: 240 },
    globalDailyLimit: 400,
    limits: TT_LIMITS,
    async run(input) {
      const mode = String(input.mode ?? "fuzzy");
      const hasNear = (typeof input.lat === "number" && typeof input.lon === "number") || !!input.near;
      const p = hasNear ? await pointFrom(input, "near") : null;
      const query = String(input.query ?? "").trim();
      if (mode !== "nearby" && !query) throw new UpstreamError(`mode ${mode} needs "query"`);
      if (mode === "nearby" && !p) throw new UpstreamError('mode nearby needs "near" or lat/lon');
      const params = {
        lat: p ? r5(p.lat) : undefined,
        lon: p ? r5(p.lon) : undefined,
        radius: input.radius_m ? Number(input.radius_m) : undefined,
        countrySet: input.country_codes ? String(input.country_codes).replace(/\s+/g, "") : undefined,
        language: String(input.language ?? "en-GB"),
        limit: Number(input.limit) || 10,
        openingHours: input.opening_hours ? "nextSevenDays" : undefined,
      };
      if (mode === "autocomplete") {
        const r = await tomtom(`search/2/autocomplete/${q(query)}.json`, { ...params, openingHours: undefined, radius: input.radius_m ? Number(input.radius_m) : undefined });
        return {
          query,
          suggestions: (r.results ?? []).map((s: L) => ({
            segments: (s.segments ?? []).map((g: L) => ({ type: g.type, value: g.value, matched_alternative: g.matchedAlternativeName ?? undefined })),
          })),
        };
      }
      const path =
        mode === "nearby"
          ? "search/2/nearbySearch/.json"
          : `search/2/${mode === "poi" ? "poiSearch" : mode === "category" ? "categorySearch" : mode === "geocode" ? "geocode" : "search"}/${q(query.replace(/[/\\?#]/g, " "))}.json`;
      const r = await tomtom(path, params);
      return { mode, query: query || null, center: p ? { latitude: p.lat, longitude: p.lon, place: p.label } : null, total: r.summary?.totalResults ?? null, results: (r.results ?? []).map(ttPoi) };
    },
  },
  {
    slug: "tomtom.reverse_geocode",
    name: "Reverse geocode with speed limit (TomTom)",
    kind: "data",
    category: "geo",
    summary: "Street address for coordinates, including the road's speed limit and road use where known.",
    description: "TomTom reverse geocoding: freeform and structured address (street, number, municipality, subdivision, postcode, country) for a point, plus the speed limit and road-use classes of the matched road.",
    upstream: "TomTom Search API",
    attribution: TT_ATTR,
    requiresEnv: "TOMTOM_API_KEY",
    inputSchema: {
      type: "object",
      properties: { lat: { ...lat, description: "Latitude" }, lon: { ...lon, description: "Longitude" }, language: { type: "string", default: "en-GB" } },
      required: ["lat", "lon"],
    },
    example: { lat: 51.5034, lon: -0.1276 },
    cacheTtl: 86400,
    probe: { everyMinutes: 240 },
    globalDailyLimit: 300,
    limits: TT_LIMITS,
    async run(input) {
      const r = await tomtom(`search/2/reverseGeocode/${Number(input.lat)},${Number(input.lon)}.json`, {
        returnSpeedLimit: true,
        returnRoadUse: true,
        language: String(input.language ?? "en-GB"),
      });
      const a = r.addresses?.[0];
      if (!a) throw new UpstreamError("no address found for that point");
      const ad = a.address ?? {};
      return {
        address: ad.freeformAddress,
        street: ad.streetName ?? null,
        number: ad.streetNumber ?? null,
        municipality: ad.municipality ?? null,
        subdivision: ad.countrySubdivisionName ?? ad.countrySubdivision ?? null,
        postal_code: ad.postalCode ?? ad.extendedPostalCode ?? null,
        country: ad.country,
        country_code: ad.countryCode,
        speed_limit: ad.speedLimit ?? null,
        road_use: a.roadUse ?? null,
        matched_position: a.position,
      };
    },
  },
  {
    slug: "tomtom.route",
    name: "Traffic-aware routing (TomTom)",
    kind: "data",
    category: "geo",
    summary: "Route with live traffic delay, alternatives and guidance for car, truck, taxi, bus, van, motorcycle, bike or foot.",
    description:
      "TomTom Routing calculateRoute: from, to and up to 8 via points (names or lat,lon). Uses live and historic traffic; reports travel time with/without traffic, delay, departure/arrival times (UTC), and optional turn-by-turn guidance. Route types fastest, shortest, eco, thrilling; avoid tolls, motorways, ferries, unpaved roads; depart_at for future departures; up to 3 alternatives.",
    upstream: "TomTom Routing API",
    attribution: TT_ATTR,
    requiresEnv: "TOMTOM_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: 'Start: place or "lat,lon"' },
        to: { type: "string", description: 'Destination: place or "lat,lon"' },
        via: { type: "array", description: "Optional via points (max 8)" },
        travel_mode: ttTravelMode,
        route_type: { type: "string", enum: ["fastest", "shortest", "eco", "thrilling"], default: "fastest" },
        traffic: { type: "boolean", default: true },
        avoid: { type: "array", description: "Any of tollRoads, motorways, ferries, unpavedRoads, carpools, borderCrossings, tunnels" },
        depart_at: { type: "string", description: 'ISO date-time or "now"' },
        alternatives: { type: "integer", default: 0, minimum: 0, maximum: 3 },
        instructions: { type: "boolean", default: false },
      },
      required: ["from", "to"],
    },
    example: { from: "51.5074,-0.1278", to: "51.7520,-1.2577" },
    cacheTtl: 300,
    probe: { everyMinutes: 240 },
    globalDailyLimit: 400,
    limits: TT_LIMITS,
    async run(input) {
      const via = strList(input.via);
      if (via.length > 8) throw new UpstreamError("at most 8 via points");
      const pts = await resolvePoints([String(input.from), ...via, String(input.to)], "from/via/to", 2, 10, 3);
      const params: Record<string, string | number | boolean | undefined> = {
        travelMode: String(input.travel_mode ?? "car"),
        routeType: String(input.route_type ?? "fastest"),
        traffic: input.traffic !== false,
        computeTravelTimeFor: "all",
        departAt: input.depart_at ? String(input.depart_at) : undefined,
        maxAlternatives: Number(input.alternatives) || undefined,
        instructionsType: input.instructions ? "text" : undefined,
        language: input.instructions ? "en-GB" : undefined,
      };
      const avoid = strList(input.avoid);
      const extra = avoid.map((a) => `&avoid=${q(a)}`).join("");
      const r = await tomtom(`routing/1/calculateRoute/${pts.map(ttPt).join(":")}/json`, params, undefined, extra);
      return {
        points: pts.map((p) => ({ latitude: p.lat, longitude: p.lon, place: p.label })),
        routes: (r.routes ?? []).map((rt: L) => ({
          ...ttRouteSummary(rt.summary),
          legs: rt.legs?.length > 1 ? rt.legs.map((l: L) => ttRouteSummary(l.summary)) : undefined,
          instructions: input.instructions
            ? (rt.guidance?.instructions ?? []).map((i: L) => ({ message: i.message, street: i.street ?? null, at_km: r2(i.routeOffsetInMeters / 1000), at_min: r1(i.travelTimeInSeconds / 60) }))
            : undefined,
        })),
      };
    },
  },
  {
    slug: "tomtom.reachable_range",
    name: "Reachable range within a time or distance budget (TomTom)",
    kind: "data",
    category: "geo",
    summary: "Polygon of everywhere reachable from a point within N minutes or N km, using live traffic.",
    description:
      "TomTom calculateReachableRange: boundary polygon (lat/lon points) reachable from the origin within a time budget (minutes) or distance budget (km), for car, truck, taxi, bus, van, motorcycle, bicycle or pedestrian, with approximate area in km².",
    upstream: "TomTom Routing API",
    attribution: TT_ATTR,
    requiresEnv: "TOMTOM_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        place,
        lat,
        lon,
        budget_type: { type: "string", enum: ["time", "distance"], default: "time" },
        budget: { type: "number", default: 15, minimum: 1, maximum: 300, description: "Minutes (time) or km (distance)" },
        travel_mode: ttTravelMode,
        traffic: { type: "boolean", default: true },
        include_polygon: { type: "boolean", default: true },
      },
    },
    example: { place: "51.5074,-0.1278", budget: 10 },
    cacheTtl: 900,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 200,
    limits: TT_LIMITS,
    async run(input) {
      const p = await pointFrom(input);
      const time = input.budget_type !== "distance";
      const budget = Number(input.budget) || 15;
      const r = await tomtom(`routing/1/calculateReachableRange/${ttPt(p)}/json`, {
        timeBudgetInSec: time ? Math.round(budget * 60) : undefined,
        distanceBudgetInMeters: time ? undefined : Math.round(budget * 1000),
        travelMode: String(input.travel_mode ?? "car"),
        traffic: input.traffic !== false,
      });
      const boundary = ((r.reachableRange?.boundary ?? []) as L[]).map((b) => ({ lat: b.latitude, lon: b.longitude }));
      return {
        center: { latitude: p.lat, longitude: p.lon, place: p.label },
        budget: time ? `${budget} min` : `${budget} km`,
        travel_mode: String(input.travel_mode ?? "car"),
        area_km2: areaKm2(boundary),
        max_extent_km: r1(Math.max(0, ...boundary.map((b) => km(p, b)))),
        polygon_points: boundary.length,
        polygon_latlon: input.include_polygon === false ? undefined : boundary.map((b) => [r5(b.lat), r5(b.lon)]),
      };
    },
  },
  {
    slug: "tomtom.matrix",
    name: "Traffic-aware travel time matrix (TomTom)",
    kind: "data",
    category: "geo",
    summary: "Travel times, distances and live traffic delays from each origin to each destination (up to 25 pairs).",
    description: "TomTom Matrix Routing v1 (synchronous): for every origin-destination pair, route length, travel time with current traffic, and traffic delay. Origins and destinations are names (max 3 in total) or lat,lon.",
    upstream: "TomTom Routing API",
    attribution: TT_ATTR,
    requiresEnv: "TOMTOM_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        origins: { type: "array", description: 'Place names or "lat,lon"' },
        destinations: { type: "array", description: 'Place names or "lat,lon"' },
        travel_mode: { type: "string", enum: ["car", "truck", "pedestrian"], default: "car" },
      },
      required: ["origins", "destinations"],
    },
    example: { origins: ["51.50,-0.12"], destinations: ["51.52,-0.10", "51.48,-0.20"] },
    cacheTtl: 600,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 100,
    limits: `${TT_LIMITS} Each matrix cell may count as a request toward the daily quota.`,
    async run(input) {
      const oL = strList(input.origins);
      const dL = strList(input.destinations);
      if (oL.length * dL.length > 25) throw new UpstreamError("origins x destinations must be at most 25 pairs");
      const pts = await resolvePoints([...oL, ...dL], "origins/destinations", 2, 26, 3);
      const o = pts.slice(0, oL.length);
      const d = pts.slice(oL.length);
      const asPoint = (p: Pt) => ({ point: { latitude: r5(p.lat), longitude: r5(p.lon) } });
      const r = await tomtom("routing/1/matrix/sync/json", { travelMode: String(input.travel_mode ?? "car"), routeType: "fastest", traffic: true }, { origins: o.map(asPoint), destinations: d.map(asPoint) });
      return {
        units: { duration: "minutes", distance: "km" },
        cells: o.flatMap((_, i) =>
          d.map((__, j) => {
            const c = r.matrix?.[i]?.[j];
            const s = c?.response?.routeSummary;
            return {
              from: oL[i],
              to: dL[j],
              duration_min: s ? r1(s.travelTimeInSeconds / 60) : null,
              distance_km: s ? r2(s.lengthInMeters / 1000) : null,
              traffic_delay_min: s ? r1((s.trafficDelayInSeconds ?? 0) / 60) : null,
              error: c && c.statusCode !== 200 ? (c.response?.errorText ?? `status ${c.statusCode}`) : undefined,
            };
          }),
        ),
      };
    },
  },
  {
    slug: "tomtom.traffic_flow",
    name: "Live traffic speed on a road (TomTom)",
    kind: "data",
    category: "geo",
    summary: "Current vs free-flow speed, travel time and closure status for the road segment nearest a point.",
    description: "TomTom Traffic Flow segment data: road class, current speed, free-flow speed, congestion percentage, current and free-flow travel time across the segment, data confidence and whether the road is closed.",
    upstream: "TomTom Traffic API",
    attribution: TT_ATTR,
    requiresEnv: "TOMTOM_API_KEY",
    inputSchema: { type: "object", properties: { place, lat, lon, unit: { type: "string", enum: ["KMPH", "MPH"], default: "KMPH" } } },
    example: { place: "51.5074,-0.1278" },
    cacheTtl: 120,
    probe: { everyMinutes: 240 },
    globalDailyLimit: 300,
    limits: TT_LIMITS,
    async run(input) {
      const p = await pointFrom(input);
      const unit = String(input.unit ?? "KMPH");
      const r = await tomtom("traffic/services/4/flowSegmentData/absolute/10/json", { point: ttPt(p), unit });
      const f = r.flowSegmentData;
      if (!f) throw new UpstreamError("no road segment found near that point");
      const coords = f.coordinates?.coordinate ?? [];
      return {
        point: { latitude: p.lat, longitude: p.lon, place: p.label },
        road_class: TT_FRC[Number(String(f.frc).replace("FRC", ""))] ?? f.frc,
        speed_unit: unit === "MPH" ? "mph" : "km/h",
        current_speed: f.currentSpeed,
        free_flow_speed: f.freeFlowSpeed,
        congestion_pct: f.freeFlowSpeed ? Math.max(0, Math.round((1 - f.currentSpeed / f.freeFlowSpeed) * 100)) : null,
        current_travel_time_s: f.currentTravelTime,
        free_flow_travel_time_s: f.freeFlowTravelTime,
        confidence: f.confidence,
        road_closed: f.roadClosure === true,
        segment: coords.length ? { start: [r5(coords[0].latitude), r5(coords[0].longitude)], end: [r5(coords[coords.length - 1].latitude), r5(coords[coords.length - 1].longitude)], points: coords.length } : null,
      };
    },
  },
  {
    slug: "tomtom.traffic_incidents",
    name: "Traffic incidents, jams, closures and roadworks (TomTom)",
    kind: "data",
    category: "geo",
    summary: "Current accidents, jams, closures and roadworks around a place with delay, length, roads and times.",
    description:
      "TomTom Traffic Incident Details v5 in a box around a point (max ~45 km radius, 10,000 km²): type, severity (magnitude of delay), description, from/to, road numbers, length, delay in seconds, start/end time and a location. Filter by incident types.",
    upstream: "TomTom Traffic API",
    attribution: TT_ATTR,
    requiresEnv: "TOMTOM_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        place,
        lat,
        lon,
        radius_km: { type: "number", default: 5, minimum: 0.5, maximum: 45 },
        types: { type: "array", description: "Filter: accident, jam, road closed, lane closed, road works, broken down vehicle, dangerous conditions, flooding, ice, fog, rain, wind" },
        language: { type: "string", default: "en-GB" },
        limit: { type: "integer", default: 30, minimum: 1, maximum: 200 },
      },
    },
    example: { place: "51.5074,-0.1278", radius_km: 4, limit: 5 },
    cacheTtl: 300,
    probe: { everyMinutes: 240 },
    globalDailyLimit: 300,
    limits: TT_LIMITS,
    async run(input) {
      const p = await pointFrom(input);
      const [a, b, c, d] = bboxAround(p, Number(input.radius_km) || 5);
      const want = strList(input.types).map((s) => s.toLowerCase());
      const cats = Object.entries(TT_INCIDENT_TYPES)
        .filter(([, n]) => want.includes(n))
        .map(([k]) => k);
      const fields = "{incidents{type,geometry{type,coordinates},properties{iconCategory,magnitudeOfDelay,events{description,code},startTime,endTime,from,to,length,delay,roadNumbers}}}";
      const r = await tomtom("traffic/services/5/incidentDetails", {
        bbox: `${b},${a},${d},${c}`,
        fields,
        language: String(input.language ?? "en-GB"),
        timeValidityFilter: "present",
        categoryFilter: cats.length ? cats.join(",") : undefined,
      });
      const list = ((r.incidents ?? []) as L[]).map((i) => {
        const pr = i.properties ?? {};
        const g = i.geometry?.type === "Point" ? i.geometry.coordinates : i.geometry?.coordinates?.[0];
        return {
          type: TT_INCIDENT_TYPES[pr.iconCategory] ?? `category ${pr.iconCategory}`,
          severity: TT_MAGNITUDE[pr.magnitudeOfDelay] ?? null,
          description: (pr.events ?? []).map((e: L) => e.description).join("; "),
          from: pr.from ?? null,
          to: pr.to ?? null,
          roads: pr.roadNumbers ?? [],
          length_m: pr.length != null ? Math.round(pr.length) : null,
          delay_s: pr.delay ?? null,
          start: pr.startTime ?? null,
          end: pr.endTime ?? null,
          latitude: g ? r5(g[1]) : null,
          longitude: g ? r5(g[0]) : null,
        };
      });
      const sev = (s: string | null) => TT_MAGNITUDE.indexOf(s ?? "unknown");
      list.sort((x, y) => sev(y.severity) - sev(x.severity) || (y.delay_s ?? 0) - (x.delay_s ?? 0));
      return { center: { latitude: p.lat, longitude: p.lon, place: p.label }, total: list.length, incidents: list.slice(0, Number(input.limit) || 30) };
    },
  },
  {
    slug: "tomtom.ev_chargers",
    name: "EV charging stations with live availability (TomTom)",
    kind: "data",
    category: "geo",
    summary: "Nearby EV charging stations with connector types, power and real-time free/occupied counts.",
    description:
      "TomTom EV search around a point (optionally by connector type and minimum power), then live Charging Availability for the closest stations: per connector type and power level, how many points are available, occupied, reserved, out of service or unknown.",
    upstream: "TomTom Search API (EV Charging Availability)",
    attribution: TT_ATTR,
    requiresEnv: "TOMTOM_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        place,
        lat,
        lon,
        radius_m: { type: "integer", default: 2000, minimum: 100, maximum: 50000 },
        connector_types: { type: "string", description: "Comma list, e.g. IEC62196Type2CCS,IEC62196Type2CableAttached,Chademo,Tesla" },
        min_power_kw: { type: "number", minimum: 0, maximum: 400 },
        limit: { type: "integer", default: 4, minimum: 1, maximum: 4, description: "Stations returned with live availability (max 4)" },
      },
    },
    example: { place: "51.5074,-0.1278", radius_m: 1500, limit: 2 },
    cacheTtl: 300,
    probe: { everyMinutes: 360, weight: 3 },
    globalDailyLimit: 80,
    limits: `${TT_LIMITS} Each call uses 1 search + 1 availability request per station.`,
    async run(input) {
      const p = await pointFrom(input);
      const limit = Math.min(Number(input.limit) || 4, 4);
      const s = await tomtom("search/2/categorySearch/electric%20vehicle%20station.json", {
        lat: r5(p.lat),
        lon: r5(p.lon),
        radius: Number(input.radius_m) || 2000,
        categorySet: 7309,
        limit,
        connectorSet: input.connector_types ? String(input.connector_types).replace(/\s+/g, "") : undefined,
        minPowerKW: input.min_power_kw ? Number(input.min_power_kw) : undefined,
      });
      const stations = await Promise.all(
        ((s.results ?? []) as L[]).map(async (r) => {
          const base = ttPoi(r);
          const id = base.ev_availability_id;
          const avail = id ? await tomtom("search/2/chargingAvailability.json", { chargingAvailability: id }).catch(() => null) : null;
          return {
            name: base.name,
            brand: base.brand ?? null,
            address: base.address,
            latitude: base.latitude,
            longitude: base.longitude,
            distance_m: base.distance_m,
            phone: base.phone ?? null,
            connectors_listed: (r.chargingPark?.connectors ?? []).map((c: L) => ({ type: c.connectorType, power_kw: c.ratedPowerKW ?? null, current: c.currentType ?? null })),
            live_availability: avail
              ? (avail.connectors ?? []).map((c: L) => ({
                  type: c.type,
                  total: c.total,
                  available: c.availability?.current?.available ?? null,
                  occupied: c.availability?.current?.occupied ?? null,
                  reserved: c.availability?.current?.reserved ?? null,
                  out_of_service: c.availability?.current?.outOfService ?? null,
                  unknown: c.availability?.current?.unknown ?? null,
                  power_levels_kw: (c.availability?.perPowerLevel ?? []).map((l: L) => l.powerKW),
                }))
              : null,
          };
        }),
      );
      return { center: { latitude: p.lat, longitude: p.lon, place: p.label }, stations };
    },
  },
  {
    slug: "tomtom.ev_route",
    name: "Long-distance EV route with charging stops (TomTom)",
    kind: "data",
    category: "geo",
    summary: "Electric-vehicle route that plans charging stops: where to charge, for how long, and battery left on arrival.",
    description:
      "TomTom Long Distance EV Routing: given battery capacity, current charge and a consumption curve, plans the route and the charging parks to stop at (name, operator, address, plug type, power, charge time, target charge), with total driving and charging time and remaining charge at arrival. Defaults model a mid-size EV with CCS.",
    upstream: "TomTom Routing API",
    attribution: TT_ATTR,
    requiresEnv: "TOMTOM_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: 'Start: place or "lat,lon"' },
        to: { type: "string", description: 'Destination: place or "lat,lon"' },
        battery_kwh: { type: "number", default: 60, minimum: 10, maximum: 200, description: "Usable battery capacity" },
        current_charge_kwh: { type: "number", default: 40, minimum: 1, maximum: 200 },
        min_arrival_charge_kwh: { type: "number", description: "Default 10% of battery" },
        min_stop_charge_kwh: { type: "number", description: "Lowest charge allowed when arriving at a charger (default 10% of battery)" },
        max_charge_power_kw: { type: "number", default: 150, minimum: 7, maximum: 350 },
        consumption: { type: "string", default: "50,8.2:130,21.3", description: 'Speed(km/h),kWh/100km pairs, e.g. "50,8.2:130,21.3"' },
        plug_types: { type: "string", default: "IEC_62196_Type_2_Connector_Cable_Attached,Combo_to_IEC_62196_Type_2_Base", description: "TomTom plug type names, comma separated" },
      },
      required: ["from", "to"],
    },
    example: { from: "51.5074,-0.1278", to: "53.4808,-2.2426", battery_kwh: 40, current_charge_kwh: 10 },
    cacheTtl: 1800,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 60,
    limits: TT_LIMITS,
    async run(input) {
      const [a, b] = await resolvePoints([String(input.from), String(input.to)], "from/to", 2, 2, 2);
      const cap = Number(input.battery_kwh) || 60;
      const cur = Math.min(Number(input.current_charge_kwh) || 40, cap);
      const power = Number(input.max_charge_power_kw) || 150;
      const r = await tomtom(
        `routing/1/calculateLongDistanceEVRoute/${ttPt(a)}:${ttPt(b)}/json`,
        {
          vehicleEngineType: "electric",
          constantSpeedConsumptionInkWhPerHundredkm: String(input.consumption ?? "50,8.2:130,21.3").replace(/\s+/g, ""),
          currentChargeInkWh: cur,
          maxChargeInkWh: cap,
          minChargeAtDestinationInkWh: Number(input.min_arrival_charge_kwh) || r1(cap * 0.1) || 4,
          minChargeAtChargingStopsInkWh: Number(input.min_stop_charge_kwh) || r1(cap * 0.1) || 4,
        },
        {
          chargingParameters: {
            batteryCurve: [
              { stateOfChargeInkWh: r1(cap * 0.5), maxPowerInkW: power },
              { stateOfChargeInkWh: r1(cap * 0.8), maxPowerInkW: Math.round(power * 0.6) },
              { stateOfChargeInkWh: cap, maxPowerInkW: Math.max(7, Math.round(power * 0.2)) },
            ],
            chargingConnectors: [
              {
                currentType: "DC",
                plugTypes: String(input.plug_types ?? "IEC_62196_Type_2_Connector_Cable_Attached,Combo_to_IEC_62196_Type_2_Base")
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean),
                efficiency: 0.9,
                baseLoadInkW: 0.2,
                maxPowerInkW: power,
              },
            ],
            chargingTimeOffsetInSec: 60,
          },
        },
      );
      const rt = r.routes?.[0];
      if (!rt) throw new UpstreamError("no EV route found");
      const s = rt.summary;
      return {
        from: { latitude: a.lat, longitude: a.lon, place: a.label },
        to: { latitude: b.lat, longitude: b.lon, place: b.label },
        summary: {
          ...ttRouteSummary(s),
          total_charging_min: r1((s.totalChargingTimeInSeconds ?? 0) / 60),
          battery_used_kwh: r2(s.batteryConsumptionInkWh),
          arrival_charge_kwh: r2(s.remainingChargeAtArrivalInkWh),
        },
        charging_stops: ((rt.legs ?? []) as L[])
          .filter((l) => l.summary?.chargingInformationAtEndOfLeg)
          .map((l) => {
            const ci = l.summary.chargingInformationAtEndOfLeg;
            const loc = ci.chargingParkLocation ?? {};
            return {
              name: ci.chargingParkName ?? null,
              operator: ci.chargingParkOperatorName ?? null,
              address: [loc.street, loc.city, loc.postalCode, loc.countryCode].filter(Boolean).join(", ") || null,
              latitude: loc.coordinate?.latitude ?? null,
              longitude: loc.coordinate?.longitude ?? null,
              arrive_with_kwh: r2(l.summary.remainingChargeAtArrivalInkWh),
              charge_to_kwh: r2(ci.targetChargeInkWh),
              charging_min: r1(ci.chargingTimeInSeconds / 60),
              plug: ci.chargingConnectionInfo?.chargingPlugType ?? null,
              power_kw: ci.chargingConnectionInfo?.chargingPowerInkW ?? null,
              drive_before_km: r2(l.summary.lengthInMeters / 1000),
            };
          }),
      };
    },
  },
  {
    slug: "tomtom.along_route",
    name: "Find places along a route (TomTom)",
    kind: "data",
    category: "geo",
    summary: "Search for fuel, food, chargers or anything along the route between two places, ranked by detour time.",
    description:
      "Calculates the route from A to B with TomTom Routing, then runs TomTom Search Along Route for the query (e.g. 'petrol station', 'coffee', 'electric vehicle station') within a maximum detour, returning each match with its detour time in seconds.",
    upstream: "TomTom Routing + Search API",
    attribution: TT_ATTR,
    requiresEnv: "TOMTOM_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for, e.g. coffee, petrol station, electric vehicle station" },
        from: { type: "string", description: 'Start: place or "lat,lon"' },
        to: { type: "string", description: 'Destination: place or "lat,lon"' },
        max_detour_min: { type: "number", default: 5, minimum: 1, maximum: 60 },
        travel_mode: { type: "string", enum: ["car", "truck", "pedestrian", "bicycle"], default: "car" },
        limit: { type: "integer", default: 10, minimum: 1, maximum: 20 },
      },
      required: ["query", "from", "to"],
    },
    example: { query: "coffee", from: "51.5074,-0.1278", to: "51.52,-0.08", max_detour_min: 3, limit: 3 },
    cacheTtl: 1800,
    probe: { everyMinutes: 720, weight: 2 },
    globalDailyLimit: 80,
    limits: `${TT_LIMITS} Uses 2 requests (route + search).`,
    async run(input) {
      const [a, b] = await resolvePoints([String(input.from), String(input.to)], "from/to", 2, 2, 2);
      const mode = String(input.travel_mode ?? "car");
      const route = await tomtom(`routing/1/calculateRoute/${ttPt(a)}:${ttPt(b)}/json`, { travelMode: mode, routeRepresentation: "polyline" });
      const rt = route.routes?.[0];
      const all: { latitude: number; longitude: number }[] = (rt?.legs ?? []).flatMap((l: L) => l.points ?? []);
      if (all.length < 2) throw new UpstreamError("no route between those points");
      const step = Math.max(1, Math.ceil(all.length / 300));
      const pts = all.filter((_, i) => i % step === 0 || i === all.length - 1).map((p) => ({ lat: r5(p.latitude), lon: r5(p.longitude) }));
      const r = await tomtom(
        `search/2/searchAlongRoute/${q(String(input.query).replace(/[/\\?#]/g, " "))}.json`,
        { maxDetourTime: Math.round((Number(input.max_detour_min) || 5) * 60), limit: Number(input.limit) || 10, spreadingMode: "auto" },
        { route: { points: pts } },
      );
      return {
        query: input.query,
        route: ttRouteSummary(rt.summary),
        results: ((r.results ?? []) as L[]).map(ttPoi).sort((x, y) => (x.detour_s ?? 0) - (y.detour_s ?? 0)),
      };
    },
  },
];

// =====================================================================
// what3words (free plan: autosuggest + languages only)
// =====================================================================

const W3W_ATTR = "what3words (https://what3words.com). 3-word addresses © what3words; display them with the /// prefix per brand guidelines.";
const W3W_LIMITS =
  "what3words Free plan: only autosuggest and available-languages. convert-to-coordinates, convert-to-3wa and grid-section return QuotaExceeded (402); autosuggest-with-coordinates is not enabled. For coordinates -> 3 words use opencage.reverse (what3words annotation).";

async function w3w(path: string, params: Record<string, string | number | boolean | undefined>): Promise<L> {
  const key = need("W3W_API_KEY");
  return keyed(key, () => getJson(`https://api.what3words.com/v3/${path}?${qs(params)}&key=${q(key)}`));
}

const W3W_TOOLS: BuiltinTool[] = [
  {
    slug: "what3words.autosuggest",
    name: "Validate and correct a what3words address (what3words)",
    kind: "data",
    category: "geo",
    summary: "Turn a possibly misspelt or partial ///three.word.address into ranked valid suggestions with nearest place and country.",
    description:
      "what3words AutoSuggest: corrects typos and incomplete 3-word addresses, ranks candidates and gives each one's nearest place and country. Focus on a place or clip to a country, circle or bounding box to improve ranking. Coordinates are not returned on the free plan.",
    upstream: "what3words",
    attribution: W3W_ATTR,
    requiresEnv: "W3W_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        input: { type: "string", description: 'Full or partial 3-word address, e.g. "filled.count.soa"' },
        focus: { type: "string", description: 'Place or "lat,lon" to rank nearby suggestions higher' },
        clip_country: { type: "string", description: 'Comma list of ISO alpha-2 codes, e.g. "GB"' },
        clip_radius_km: { type: "number", minimum: 1, maximum: 5000, description: "With focus: only suggestions within this radius" },
        language: { type: "string", description: "Language code of the input (see what3words.languages)" },
        prefer_land: { type: "boolean", default: true },
        count: { type: "integer", default: 3, minimum: 1, maximum: 100 },
      },
      required: ["input"],
    },
    example: { input: "index.home.ra", focus: "51.52,-0.19", count: 3 },
    cacheTtl: 86400,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 30,
    limits: W3W_LIMITS,
    async run(input) {
      const f = input.focus ? await resolvePoint(String(input.focus)) : null;
      const r = await w3w("autosuggest", {
        input: String(input.input).replace(/^\/+/, ""),
        focus: f ? `${r5(f.lat)},${r5(f.lon)}` : undefined,
        "clip-to-country": input.clip_country ? String(input.clip_country).replace(/\s+/g, "") : undefined,
        "clip-to-circle": f && input.clip_radius_km ? `${r5(f.lat)},${r5(f.lon)},${Number(input.clip_radius_km)}` : undefined,
        language: input.language ? String(input.language) : undefined,
        "prefer-land": input.prefer_land !== false,
        "n-results": Number(input.count) || 3,
      });
      if (r.error) throw new UpstreamError(`what3words: ${r.error.message}`);
      return {
        input: input.input,
        focus: f ? { latitude: f.lat, longitude: f.lon, place: f.label } : null,
        suggestions: (r.suggestions ?? []).map((s: L) => ({
          words: `///${s.words}`,
          nearest_place: s.nearestPlace,
          country: s.country,
          rank: s.rank,
          distance_to_focus_km: s.distanceToFocusKm ?? null,
          language: s.language,
        })),
      };
    },
  },
  {
    slug: "what3words.languages",
    name: "Supported what3words languages (what3words)",
    kind: "data",
    category: "geo",
    summary: "Languages (and locales) in which what3words addresses exist.",
    description: "what3words available-languages: code, English name and native name of every language, including locale variants (e.g. Mongolian Cyrillic/Latin).",
    upstream: "what3words",
    attribution: W3W_ATTR,
    requiresEnv: "W3W_API_KEY",
    inputSchema: { type: "object", properties: {} },
    example: {},
    cacheTtl: 86400,
    probe: { everyMinutes: 1440 },
    globalDailyLimit: 20,
    limits: W3W_LIMITS,
    async run() {
      const r = await w3w("available-languages", {});
      const langs = (r.languages ?? []).map((l: L) => ({
        code: l.code,
        name: l.name,
        native_name: l.nativeName,
        locales: l.locales ? l.locales.map((x: L) => ({ code: x.code, name: x.name, native_name: x.nativeName })) : undefined,
      }));
      return { count: langs.length, languages: langs.sort((a: L, b: L) => a.name.localeCompare(b.name)) };
    },
  },
];

// =====================================================================
// Transitland v2 REST
// =====================================================================

const TL_ATTR = "Transit data: Transitland (https://www.transit.land) by Interline Technologies, aggregated from public GTFS feeds; each feed's own license applies (see its onestop_id on transit.land).";
const TL_LIMITS =
  "Transitland free API key: rate and monthly limits per Interline's plan (non-commercial); the Transitland Routing API (journey planning) is a separate paid product and returns 404 for this key.";
const ROUTE_TYPES: Record<number, string> = {
  0: "tram",
  1: "metro",
  2: "rail",
  3: "bus",
  4: "ferry",
  5: "cable tram",
  6: "aerial lift",
  7: "funicular",
  11: "trolleybus",
  12: "monorail",
};
const routeMode = (t: number) => ROUTE_TYPES[t] ?? (t >= 100 && t < 200 ? "rail" : t >= 700 && t < 800 ? "bus" : t >= 900 && t < 1000 ? "tram" : t >= 400 && t < 500 ? "metro" : `type ${t}`);

async function transitland(path: string, params: Record<string, string | number | boolean | undefined>): Promise<L> {
  const key = need("TRANSITLAND_API_KEY");
  return keyed(key, () => getJson(`https://transit.land/api/v2/rest/${path}?${qs(params)}`, { headers: { apikey: key } }));
}

const tlStop = (s: L, from?: Pt) => ({
  onestop_id: s.onestop_id,
  id: s.id,
  stop_id: s.stop_id,
  name: s.stop_name,
  code: s.stop_code ?? null,
  latitude: s.geometry?.coordinates?.[1],
  longitude: s.geometry?.coordinates?.[0],
  distance_m: from && s.geometry ? Math.round(km(from, { lat: s.geometry.coordinates[1], lon: s.geometry.coordinates[0] }) * 1000) : undefined,
  type: ["stop/platform", "station", "entrance/exit", "generic node", "boarding area"][s.location_type ?? 0] ?? null,
  parent_station: s.parent ? (s.parent.stop_name ?? s.parent.onestop_id ?? null) : null,
  wheelchair_boarding: s.wheelchair_boarding === 1 ? true : s.wheelchair_boarding === 2 ? false : null,
  feed: s.feed_version?.feed?.onestop_id ?? null,
  timezone: s.stop_timezone ?? null,
  region: s.place ? [s.place.adm1_name, s.place.adm0_name].filter(Boolean).join(", ") : null,
  routes: s.route_stops ? s.route_stops.map((rs: L) => rs.route?.route_short_name || rs.route?.route_long_name).filter(Boolean) : undefined,
});

const TRANSITLAND_TOOLS: BuiltinTool[] = [
  {
    slug: "transitland.stops",
    name: "Public transport stops near a place (Transitland)",
    kind: "data",
    category: "geo",
    summary: "Bus, tram, metro, rail and ferry stops around a point or by name, worldwide, with ids for departures.",
    description:
      "Transitland stops from 2,500+ GTFS feeds: within a radius of a place/point (sorted by distance) or matching a name. Returns stop onestop_id (use with transitland.departures), name, type (platform/station), wheelchair boarding, feed and region.",
    upstream: "Transitland v2",
    attribution: TL_ATTR,
    requiresEnv: "TRANSITLAND_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        place,
        lat,
        lon,
        radius_m: { type: "integer", default: 400, minimum: 10, maximum: 2000 },
        search: { type: "string", description: "Stop name search (can be combined with a point)" },
        limit: { type: "integer", default: 15, minimum: 1, maximum: 100 },
      },
    },
    example: { place: "38.7107,-9.1366", radius_m: 300, limit: 5 },
    cacheTtl: 86400,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 300,
    limits: TL_LIMITS,
    async run(input) {
      const hasPt = (typeof input.lat === "number" && typeof input.lon === "number") || !!input.place;
      if (!hasPt && !input.search) throw new UpstreamError('give "place", "lat"/"lon" or "search"');
      const p = hasPt ? await pointFrom(input) : undefined;
      const r = await transitland("stops", {
        lat: p ? r5(p.lat) : undefined,
        lon: p ? r5(p.lon) : undefined,
        radius: p ? Number(input.radius_m) || 400 : undefined,
        search: input.search ? String(input.search) : undefined,
        limit: Math.min((Number(input.limit) || 15) * (p ? 3 : 1), 100),
      });
      const stops = ((r.stops ?? []) as L[]).map((s) => tlStop(s, p));
      if (p) stops.sort((a, b) => (a.distance_m ?? 0) - (b.distance_m ?? 0));
      return { center: p ? { latitude: p.lat, longitude: p.lon, place: p.label } : null, stops: stops.slice(0, Number(input.limit) || 15) };
    },
  },
  {
    slug: "transitland.departures",
    name: "Next departures from a stop, real-time where available (Transitland)",
    kind: "data",
    category: "geo",
    summary: "Upcoming departures from a stop or station: route, mode, headsign, scheduled and real-time estimated times, delay.",
    description:
      "Transitland departures for a stop onestop_id or numeric id (from transitland.stops). For stations, departures from all child platforms are merged. Times are ISO UTC; estimated_utc and delay appear when the agency publishes GTFS-Realtime, otherwise the schedule is shown (realtime=false).",
    upstream: "Transitland v2",
    attribution: TL_ATTR,
    requiresEnv: "TRANSITLAND_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        stop: { type: "string", description: 'Stop onestop_id (e.g. "s-eycs0p11gx-baixa~chiado") or numeric stop id' },
        next_minutes: { type: "integer", default: 60, minimum: 5, maximum: 1440 },
        limit: { type: "integer", default: 15, minimum: 1, maximum: 100 },
      },
      required: ["stop"],
    },
    example: { stop: "s-eycs0p11gx-baixa~chiado", next_minutes: 120, limit: 5 },
    cacheTtl: 60,
    probe: { everyMinutes: 360 },
    globalDailyLimit: 300,
    limits: TL_LIMITS,
    async run(input) {
      const limit = Number(input.limit) || 15;
      const r = await transitland(`stops/${q(String(input.stop).trim())}/departures`, { next: (Number(input.next_minutes) || 60) * 60, limit });
      const stops: L[] = r.stops ?? [];
      if (!stops.length) throw new UpstreamError("stop not found");
      const rows: L[] = [];
      const seen = new Set<string>();
      for (const s of stops) {
        // Child platforms first so a merged station departure keeps its platform name.
        for (const src of [...(s.children ?? []), s]) {
          for (const d of src.departures ?? []) {
            const t = d.departure ?? d.arrival ?? {};
            const route = d.trip?.route ?? {};
            const dedupe = `${d.trip?.id ?? ""}|${t.scheduled_utc ?? ""}|${route.id ?? ""}`;
            if (seen.has(dedupe)) continue;
            seen.add(dedupe);
            rows.push({
              route: route.route_short_name || route.route_long_name || null,
              route_name: route.route_long_name || null,
              mode: routeMode(route.route_type),
              agency: route.agency?.agency_name ?? null,
              headsign: d.trip?.trip_headsign || d.stop_headsign || null,
              platform: src === s ? null : src.stop_name,
              scheduled_utc: t.scheduled_utc ?? null,
              estimated_utc: t.estimated_utc ?? null,
              delay_s: t.delay ?? t.estimated_delay ?? null,
              realtime: t.estimated_utc != null || t.delay != null,
              status: d.schedule_relationship ?? null,
              service_date: d.service_date,
            });
          }
        }
      }
      rows.sort((a, b) => String(a.estimated_utc ?? a.scheduled_utc).localeCompare(String(b.estimated_utc ?? b.scheduled_utc)));
      const s = stops[0];
      return {
        stop: { onestop_id: s.onestop_id, name: s.stop_name, timezone: s.stop_timezone ?? null },
        count: Math.min(rows.length, limit),
        departures: rows.slice(0, limit),
        note: rows.length === 0 ? "no departures in that window (check the stop id, or widen next_minutes)" : undefined,
      };
    },
  },
  {
    slug: "transitland.operators",
    name: "Transit operators and agencies (Transitland)",
    kind: "data",
    category: "geo",
    summary: "Find public transport operators by name, near a place or in a country, with agencies, websites and feeds.",
    description: "Transitland operators: onestop_id, name, short name, website, the agencies they run (with time zone and served places) and their GTFS feed ids.",
    upstream: "Transitland v2",
    attribution: TL_ATTR,
    requiresEnv: "TRANSITLAND_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string", description: "Operator name search" },
        place,
        lat,
        lon,
        radius_m: { type: "integer", default: 2000, minimum: 100, maximum: 100000 },
        country: { type: "string", description: 'ISO alpha-2 country code, e.g. "PT"' },
        limit: { type: "integer", default: 10, minimum: 1, maximum: 50 },
      },
    },
    example: { place: "Lisbon", limit: 5 },
    cacheTtl: 86400,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 200,
    limits: TL_LIMITS,
    async run(input) {
      const hasPt = (typeof input.lat === "number" && typeof input.lon === "number") || !!input.place;
      const p = hasPt ? await pointFrom(input) : undefined;
      const r = await transitland("operators", {
        search: input.search ? String(input.search) : undefined,
        lat: p ? r5(p.lat) : undefined,
        lon: p ? r5(p.lon) : undefined,
        radius: p ? Number(input.radius_m) || 2000 : undefined,
        adm0_iso: input.country ? String(input.country).toUpperCase() : undefined,
        limit: Number(input.limit) || 10,
      });
      return {
        operators: ((r.operators ?? []) as L[]).map((o) => ({
          onestop_id: o.onestop_id,
          name: o.name,
          short_name: o.short_name ?? null,
          website: o.website ?? null,
          agencies: (o.agencies ?? []).map((a: L) => ({
            name: a.agency_name,
            url: a.agency_url ?? null,
            timezone: a.agency_timezone ?? null,
            places: (a.places ?? []).map((pl: L) => [pl.city_name, pl.adm1_name, pl.adm0_name].filter(Boolean).join(", ")).filter(Boolean).slice(0, 5),
          })),
          feeds: (o.feeds ?? []).map((f: L) => f.onestop_id),
        })),
      };
    },
  },
  {
    slug: "transitland.routes",
    name: "Transit routes and lines (Transitland)",
    kind: "data",
    category: "geo",
    summary: "Bus, tram, metro, rail and ferry routes run by an operator, near a place, or matching a name.",
    description: "Transitland routes: onestop_id, short and long names, mode, colour, agency and route URL. Filter by operator onestop_id (from transitland.operators), a point and radius, a name search and mode.",
    upstream: "Transitland v2",
    attribution: TL_ATTR,
    requiresEnv: "TRANSITLAND_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        operator: { type: "string", description: 'Operator onestop_id, e.g. "o-eyckr-metrodelisboa"' },
        search: { type: "string" },
        place,
        lat,
        lon,
        radius_m: { type: "integer", default: 500, minimum: 10, maximum: 5000 },
        mode: { type: "string", enum: ["tram", "metro", "rail", "bus", "ferry", "cable tram", "aerial lift", "funicular", "trolleybus", "monorail"] },
        limit: { type: "integer", default: 20, minimum: 1, maximum: 100 },
      },
    },
    example: { operator: "o-eyckr-metrodelisboa" },
    cacheTtl: 86400,
    probe: { everyMinutes: 720 },
    globalDailyLimit: 200,
    limits: TL_LIMITS,
    async run(input) {
      const hasPt = (typeof input.lat === "number" && typeof input.lon === "number") || !!input.place;
      const p = hasPt ? await pointFrom(input) : undefined;
      const type = input.mode ? Object.entries(ROUTE_TYPES).find(([, n]) => n === input.mode)?.[0] : undefined;
      const r = await transitland("routes", {
        operator_onestop_id: input.operator ? String(input.operator) : undefined,
        search: input.search ? String(input.search) : undefined,
        lat: p ? r5(p.lat) : undefined,
        lon: p ? r5(p.lon) : undefined,
        radius: p ? Number(input.radius_m) || 500 : undefined,
        route_type: type,
        limit: Number(input.limit) || 20,
        include_geometry: false,
      });
      return {
        routes: ((r.routes ?? []) as L[]).map((rt) => ({
          onestop_id: rt.onestop_id,
          short_name: rt.route_short_name || null,
          long_name: rt.route_long_name || null,
          mode: routeMode(rt.route_type),
          color: rt.route_color ? `#${rt.route_color}` : null,
          agency: rt.agency?.agency_name ?? null,
          url: rt.route_url ?? null,
          feed: rt.feed_version?.feed?.onestop_id ?? null,
        })),
      };
    },
  },
];

// =====================================================================
// Open Charge Map
// =====================================================================

const OCM_ATTR = "EV charger data: Open Charge Map (https://openchargemap.org), CC BY 4.0, plus each data provider's license (returned per charger).";
const OCM_LIMITS = "Open Charge Map: free with an API key; no published hard quota but heavy use is throttled. Status data is community/provider-sourced and may be stale (see last_verified).";

async function ocm(path: string, params: Record<string, string | number | boolean | undefined>): Promise<L> {
  const key = need("OCM_API_KEY");
  return keyed(key, () => getJson(`https://api.openchargemap.io/v3/${path}?${qs(params)}`, { headers: { "x-api-key": key }, timeoutMs: 20_000 }));
}

const OCM_REF: Record<string, string> = {
  connection_types: "ConnectionTypes",
  operators: "Operators",
  usage_types: "UsageTypes",
  status_types: "StatusTypes",
  current_types: "CurrentTypes",
  charger_levels: "ChargerTypes",
  countries: "Countries",
  data_providers: "DataProviders",
};

const OCM_TOOLS: BuiltinTool[] = [
  {
    slug: "ocm.chargers",
    name: "EV chargers near a place (Open Charge Map)",
    kind: "data",
    category: "geo",
    summary: "Public EV charging locations near a point with connectors, power, operator, access type and usage cost, worldwide.",
    description:
      "Open Charge Map POIs within a radius: title, address, distance, operator, usage type (public/membership/private), usage cost text, number of points, operational status, last verification date, and each connection (type, kW, AC/DC, level, quantity, status). Filter by minimum power, connection type ids, operator ids or country. Use ocm.reference for ids.",
    upstream: "Open Charge Map",
    attribution: OCM_ATTR,
    requiresEnv: "OCM_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        place,
        lat,
        lon,
        radius_km: { type: "number", default: 3, minimum: 0.1, maximum: 100 },
        min_power_kw: { type: "number", minimum: 0, maximum: 500 },
        connection_type_ids: { type: "string", description: "Comma list, e.g. 33 (CCS Type 2), 25 (Type 2 socket), 2 (CHAdeMO), 27 (Tesla)" },
        operator_ids: { type: "string", description: "Comma list of operator ids" },
        country_code: { type: "string", description: "ISO alpha-2 filter" },
        limit: { type: "integer", default: 10, minimum: 1, maximum: 100 },
      },
    },
    example: { place: "Berlin", radius_km: 2, limit: 3 },
    cacheTtl: 3600,
    probe: { everyMinutes: 120 },
    limits: OCM_LIMITS,
    async run(input) {
      const p = await pointFrom(input);
      const r: L[] = await ocm("poi", {
        latitude: r5(p.lat),
        longitude: r5(p.lon),
        distance: Number(input.radius_km) || 3,
        distanceunit: "km",
        maxresults: Number(input.limit) || 10,
        compact: false,
        verbose: false,
        minpowerkw: input.min_power_kw ? Number(input.min_power_kw) : undefined,
        connectiontypeid: input.connection_type_ids ? String(input.connection_type_ids).replace(/\s+/g, "") : undefined,
        operatorid: input.operator_ids ? String(input.operator_ids).replace(/\s+/g, "") : undefined,
        countrycode: input.country_code ? String(input.country_code).toUpperCase() : undefined,
      });
      return {
        center: { latitude: p.lat, longitude: p.lon, place: p.label },
        count: r.length,
        chargers: r.map((c) => {
          const a = c.AddressInfo ?? {};
          return {
            id: c.ID,
            title: a.Title,
            address: [a.AddressLine1, a.AddressLine2, a.Town, a.StateOrProvince, a.Postcode, a.Country?.ISOCode].filter(Boolean).join(", "),
            latitude: a.Latitude,
            longitude: a.Longitude,
            distance_km: r2(a.Distance),
            access_comments: a.AccessComments ?? null,
            operator: c.OperatorInfo?.Title ?? null,
            usage_type: c.UsageType?.Title ?? null,
            usage_cost: c.UsageCost ?? null,
            number_of_points: c.NumberOfPoints ?? null,
            status: c.StatusType?.Title ?? null,
            operational: c.StatusType?.IsOperational ?? null,
            last_verified: c.DateLastVerified ?? c.DateLastStatusUpdate ?? null,
            connections: (c.Connections ?? []).map((k: L) => ({
              type: k.ConnectionType?.Title ?? null,
              type_id: k.ConnectionTypeID,
              power_kw: k.PowerKW ?? null,
              current: k.CurrentType?.Title ?? null,
              level: k.Level?.Title ?? null,
              fast_charge: k.Level?.IsFastChargeCapable ?? null,
              quantity: k.Quantity ?? null,
              status: k.StatusType?.Title ?? null,
            })),
            data_provider: c.DataProvider?.Title ?? null,
            data_license: c.DataProvider?.License ?? null,
            url: `https://openchargemap.org/site/poi/details/${c.ID}`,
          };
        }),
      };
    },
  },
  {
    slug: "ocm.reference",
    name: "EV charging reference data: connector types, operators, usage types (Open Charge Map)",
    kind: "data",
    category: "geo",
    summary: "Ids and names for EV connector types, network operators, usage/access types, statuses, current types, charger levels, countries and data providers.",
    description: "Open Charge Map reference lists, for building ocm.chargers filters or decoding connector names. Optional name search.",
    upstream: "Open Charge Map",
    attribution: OCM_ATTR,
    requiresEnv: "OCM_API_KEY",
    inputSchema: {
      type: "object",
      properties: {
        list: { type: "string", enum: Object.keys(OCM_REF), default: "connection_types" },
        search: { type: "string", description: "Case-insensitive name filter" },
        limit: { type: "integer", default: 100, minimum: 1, maximum: 1000 },
      },
    },
    example: { list: "connection_types", search: "type 2" },
    cacheTtl: 86400,
    probe: { everyMinutes: 1440 },
    limits: OCM_LIMITS,
    async run(input) {
      const list = String(input.list ?? "connection_types");
      const r = await ocm("referencedata", {});
      const items: L[] = r[OCM_REF[list]] ?? [];
      const s = String(input.search ?? "").toLowerCase();
      const out = items
        .filter((i) => !s || String(i.Title ?? "").toLowerCase().includes(s) || String(i.FormalName ?? "").toLowerCase().includes(s))
        .map((i) => ({
          id: i.ID,
          title: i.Title,
          formal_name: i.FormalName ?? undefined,
          iso_code: i.ISOCode ?? undefined,
          website: i.WebsiteURL ?? undefined,
          is_operational: i.IsOperational ?? undefined,
          is_fast_charge: i.IsFastChargeCapable ?? undefined,
          is_pay_at_location: i.IsPayAtLocation ?? undefined,
          is_membership_required: i.IsMembershipRequired ?? undefined,
          is_discontinued: i.IsDiscontinued ?? undefined,
          license: list === "data_providers" ? (i.License ?? undefined) : undefined,
        }));
      return { list, total: out.length, items: out.slice(0, Number(input.limit) || 100) };
    },
  },
];

/** Inputs that may be a place name resolved with the shared Photon/OSM geocoder. */
const GEOCODED_INPUTS = ["place", "near", "from", "to", "focus", "locations", "origins", "destinations", "stops", "points", "start"];
const withGeocodeCredit = (t: BuiltinTool): BuiltinTool =>
  GEOCODED_INPUTS.some((k) => k in t.inputSchema.properties) ? { ...t, attribution: `${t.attribution} Place names: ${OSM_ATTRIBUTION}.` } : t;

export const GEO_KEYED_TOOLS: BuiltinTool[] = [
  ...WEATHERAPI_TOOLS,
  ...VISUALCROSSING_TOOLS,
  ...NOAA_TOOLS,
  ...WAQI_TOOLS,
  ...AIRNOW_TOOLS,
  ...OPENCAGE_TOOLS,
  ...ORS_TOOLS,
  ...TOMTOM_TOOLS,
  ...W3W_TOOLS,
  ...TRANSITLAND_TOOLS,
  ...OCM_TOOLS,
].map(withGeocodeCredit);
