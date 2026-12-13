import "server-only";
import { bracket, issAt } from "../iss";
import { sunTimes } from "../sun";
import { findCountry, geocode, getJson, getText, imfSeries, OSM_ATTRIBUTION, q, searchPlaces, UpstreamError, type BuiltinTool } from "./shared";

const MET_ATTRIBUTION = "Weather: based on data from MET Norway (CC BY 4.0)";

type MetStep = {
  time: string;
  data: {
    instant: { details: Record<string, number> & { air_temperature: number; wind_speed: number } };
    next_1_hours?: { summary: { symbol_code: string }; details?: { precipitation_amount?: number } };
    next_6_hours?: { summary: { symbol_code: string }; details?: { precipitation_amount?: number } };
  };
};

/** MET Norway Locationforecast 2.0 (compact). Requires an identifying User-Agent, which getJson sends. */
const metForecast = (lat: number, lon: number) =>
  getJson<{ properties: { timeseries: MetStep[] } }>(`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`);

const city = { type: "string" as const, description: 'City or place name, e.g. "Lisbon"' };
const lat = { type: "number" as const, minimum: -90, maximum: 90 };
const lon = { type: "number" as const, minimum: -180, maximum: 180 };

let trajectory = { at: 0, oem: "" };

/** NASA's ISS trajectory file (about 700 KB, replaced every few days), kept for an hour per isolate. */
async function issTrajectory(): Promise<string> {
  if (Date.now() - trajectory.at > 3_600_000) {
    const url = "https://nasa-public-data.s3.amazonaws.com/iss-coords/current/ISS_OEM/ISS.OEM_J2K_EPH.txt";
    const oem = await getText(url, { timeoutMs: 8_000, cf: { cacheEverything: true, cacheTtl: 3600 } } as RequestInit & { timeoutMs: number });
    trajectory = { at: Date.now(), oem };
  }
  return trajectory.oem;
}

export const GEO_TOOLS: BuiltinTool[] = [
  {
    slug: "weather.current",
    name: "Current weather",
    kind: "api",
    category: "geo",
    summary: "Current conditions and the next hours' outlook for any city.",
    description: "Geocodes a place name (OpenStreetMap via Photon), then reads MET Norway's Locationforecast: temperature, wind, humidity, pressure, cloud cover and precipitation. Metric units, times in UTC.",
    upstream: "MET Norway, Photon/OSM",
    inputSchema: { type: "object", properties: { city }, required: ["city"] },
    example: { city: "Lisbon" },
    async run({ city }) {
      const place = await geocode(String(city));
      const f = await metForecast(place.latitude, place.longitude);
      const now = f.properties.timeseries[0];
      const d = now.data.instant.details;
      return {
        place: { name: place.name, country: place.country, latitude: place.latitude, longitude: place.longitude },
        observed_for: now.time,
        current: {
          temperature_c: d.air_temperature,
          humidity_pct: d.relative_humidity,
          wind_speed_ms: d.wind_speed,
          wind_from_deg: d.wind_from_direction,
          pressure_hpa: d.air_pressure_at_sea_level,
          cloud_cover_pct: d.cloud_area_fraction,
          conditions: now.data.next_1_hours?.summary.symbol_code ?? now.data.next_6_hours?.summary.symbol_code ?? null,
          precipitation_next_hour_mm: now.data.next_1_hours?.details?.precipitation_amount ?? null,
        },
        next_hours: f.properties.timeseries.slice(1, 7).map((t) => ({
          time: t.time,
          temperature_c: t.data.instant.details.air_temperature,
          conditions: t.data.next_1_hours?.summary.symbol_code ?? null,
          precipitation_mm: t.data.next_1_hours?.details?.precipitation_amount ?? null,
        })),
        attribution: [MET_ATTRIBUTION, OSM_ATTRIBUTION],
      };
    },
  },
  {
    slug: "weather.forecast",
    name: "Daily weather forecast",
    kind: "data",
    category: "geo",
    summary: "Daily min/max temperature, precipitation, max wind and conditions for up to 9 days.",
    description: "MET Norway Locationforecast aggregated into UTC days: temperature range, precipitation total, strongest wind and the midday condition symbol.",
    upstream: "MET Norway, Photon/OSM",
    inputSchema: {
      type: "object",
      properties: { city, days: { type: "integer", default: 7, minimum: 1, maximum: 9 } },
      required: ["city"],
    },
    example: { city: "Tokyo", days: 5 },
    async run({ city, days }) {
      const place = await geocode(String(city));
      const f = await metForecast(place.latitude, place.longitude);
      const byDay = new Map<string, { temps: number[]; precip: number; wind: number; midday?: string; first?: string }>();
      for (const t of f.properties.timeseries) {
        const date = t.time.slice(0, 10);
        const e = byDay.get(date) ?? { temps: [], precip: 0, wind: 0 };
        e.temps.push(t.data.instant.details.air_temperature);
        e.wind = Math.max(e.wind, t.data.instant.details.wind_speed);
        const p1 = t.data.next_1_hours?.details?.precipitation_amount;
        const p6 = t.data.next_6_hours?.details?.precipitation_amount;
        // Hourly steps carry 1h totals; later 6-hourly steps carry 6h totals.
        e.precip += p1 ?? (t.time.slice(11, 13) in { "00": 1, "06": 1, "12": 1, "18": 1 } ? (p6 ?? 0) : 0);
        const sym = t.data.next_6_hours?.summary.symbol_code ?? t.data.next_1_hours?.summary.symbol_code;
        e.first ??= sym;
        if (t.time.slice(11, 13) === "12") e.midday = sym;
        byDay.set(date, e);
      }
      const rows = [...byDay].slice(0, Number(days)).map(([date, e]) => ({
        date,
        temp_min_c: Math.min(...e.temps),
        temp_max_c: Math.max(...e.temps),
        precipitation_mm: Number(e.precip.toFixed(1)),
        wind_max_ms: e.wind,
        conditions: e.midday ?? e.first ?? null,
      }));
      return { place: { name: place.name, country: place.country }, timezone: "UTC", days: rows, attribution: [MET_ATTRIBUTION, OSM_ATTRIBUTION] };
    },
  },
  {
    slug: "air.quality",
    name: "Air quality",
    kind: "api",
    category: "geo",
    summary: "Current air quality index plus PM2.5, PM10, O3, NO2 and CO for a city.",
    description: "OpenWeather Air Pollution API. AQI is OpenWeather's 1 (good) to 5 (very poor) scale; concentrations in μg/m³.",
    upstream: "OpenWeather, Photon/OSM",
    requiresEnv: "OPENWEATHER_API_KEY",
    inputSchema: { type: "object", properties: { city }, required: ["city"] },
    example: { city: "Delhi" },
    async run({ city }) {
      const place = await geocode(String(city));
      const r = await getJson<{ list: { main: { aqi: number }; components: Record<string, number>; dt: number }[] }>(
        `https://api.openweathermap.org/data/2.5/air_pollution?lat=${place.latitude}&lon=${place.longitude}&appid=${q(process.env.OPENWEATHER_API_KEY ?? "")}`,
      );
      const a = r.list[0];
      const labels = ["", "good", "fair", "moderate", "poor", "very poor"];
      return {
        place: { name: place.name, country: place.country },
        at: new Date(a.dt * 1000).toISOString(),
        aqi: a.main.aqi,
        aqi_label: labels[a.main.aqi] ?? null,
        components_ugm3: a.components,
        attribution: ["Air quality: OpenWeather", OSM_ATTRIBUTION],
      };
    },
  },
  {
    slug: "geo.search",
    name: "Place search (geocoding)",
    kind: "api",
    category: "geo",
    summary: "Coordinates, country and region for place names, with several candidates for ambiguous names.",
    description: "Photon geocoder over OpenStreetMap. Set places_only=false to also match streets, buildings and points of interest.",
    upstream: "Photon / OpenStreetMap",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        limit: { type: "integer", default: 5, minimum: 1, maximum: 20 },
        places_only: { type: "boolean", default: true },
      },
      required: ["name"],
    },
    example: { name: "Springfield", limit: 3 },
    async run({ name, limit, places_only }) {
      return { results: await searchPlaces(String(name), Number(limit), places_only !== false), attribution: OSM_ATTRIBUTION };
    },
  },
  {
    slug: "geo.reverse",
    name: "Reverse geocoding",
    kind: "api",
    category: "geo",
    summary: "Turn latitude/longitude into the nearest address, city, region and country.",
    description: "Photon (komoot) reverse geocoder over OpenStreetMap data (ODbL), with Nominatim when Photon is down.",
    upstream: "Photon / Nominatim / OpenStreetMap",
    inputSchema: { type: "object", properties: { latitude: lat, longitude: lon }, required: ["latitude", "longitude"] },
    example: { latitude: 48.8584, longitude: 2.2945 },
    async run({ latitude, longitude }) {
      const r = await getJson<{ features: { properties: Record<string, string> }[] }>(
        `https://photon.komoot.io/reverse?lat=${latitude}&lon=${longitude}&limit=1&lang=en`,
        { timeoutMs: 8_000 },
      ).catch(() => null);
      if (!r) {
        const n = await getJson<{ error?: string; name?: string; osm_type?: string; osm_id?: number; address?: Record<string, string> }>(
          `https://nominatim.openstreetmap.org/reverse?lat=${latitude}&lon=${longitude}&format=jsonv2&accept-language=en`,
        );
        const a = n.address;
        if (!a) throw new UpstreamError("nothing found near these coordinates");
        return {
          latitude,
          longitude,
          name: n.name || null,
          street: [a.house_number, a.road].filter(Boolean).join(" ") || null,
          locality: a.suburb ?? a.neighbourhood ?? a.city_district ?? null,
          city: a.city ?? a.town ?? a.village ?? null,
          postcode: a.postcode ?? null,
          region: a.state ?? null,
          country: a.country ?? null,
          country_code: a.country_code?.toUpperCase() ?? null,
          osm: n.osm_type && n.osm_id ? `https://www.openstreetmap.org/${n.osm_type}/${n.osm_id}` : null,
        };
      }
      const p = r.features[0]?.properties;
      if (!p) throw new UpstreamError("nothing found near these coordinates");
      return {
        latitude,
        longitude,
        name: p.name ?? null,
        street: [p.housenumber, p.street].filter(Boolean).join(" ") || null,
        locality: p.locality ?? p.district ?? null,
        city: p.city ?? null,
        postcode: p.postcode ?? null,
        region: p.state ?? null,
        country: p.country ?? null,
        country_code: p.countrycode ?? null,
        osm: p.osm_type && p.osm_id ? `https://www.openstreetmap.org/${{ N: "node", W: "way", R: "relation" }[p.osm_type] ?? "node"}/${p.osm_id}` : null,
      };
    },
  },
  {
    slug: "country.info",
    name: "Country facts",
    kind: "data",
    category: "geo",
    summary: "Capital, population, area, languages, currencies, borders and calling code of a country.",
    description: "Country data from the mledoze/countries dataset (ODbL); population is the IMF estimate for the current year. Accepts a name or ISO code.",
    upstream: "mledoze/countries, IMF",
    inputSchema: { type: "object", properties: { country: { type: "string", description: "Name or ISO 3166 code" } }, required: ["country"] },
    example: { country: "Japan" },
    async run({ country }) {
      const c = await findCountry(String(country));
      const year = String(new Date().getUTCFullYear());
      let population: number | null = null;
      try {
        const lp = await imfSeries("LP", c.cca3);
        const v = lp.values[year] ?? lp.values[String(Number(year) - 1)];
        population = v === undefined ? null : Math.round(v * 1_000_000);
      } catch {
        /* IMF has no series for some territories */
      }
      return {
        name: c.name.common,
        official_name: c.name.official,
        iso2: c.cca2,
        iso3: c.cca3,
        capital: c.capital[0] ?? null,
        region: c.region,
        subregion: c.subregion || null,
        population_estimate: population,
        area_km2: c.area,
        languages: Object.values(c.languages ?? {}),
        currencies: Object.entries(c.currencies ?? {}).map(([code, v]) => ({ code, ...v })),
        borders: c.borders,
        calling_codes: c.callingCodes,
        tld: c.tld,
        landlocked: c.landlocked,
        un_member: c.unMember,
        flag_png: `https://flagcdn.com/w320/${c.cca2.toLowerCase()}.png`,
      };
    },
  },
  {
    slug: "holidays.list",
    name: "Public holidays",
    kind: "data",
    category: "geo",
    summary: "Public holidays for 100+ countries for any year.",
    description: "Nager.Date API. Country is an ISO 3166 alpha-2 code.",
    upstream: "Nager.Date",
    inputSchema: {
      type: "object",
      properties: { country: { type: "string", description: "ISO alpha-2, e.g. US, DE, ID" }, year: { type: "integer", minimum: 1975, maximum: 2075 } },
      required: ["country"],
    },
    example: { country: "DE", year: 2027 },
    async run({ country, year }) {
      const y = year ?? new Date().getUTCFullYear();
      const r = await getJson<{ date: string; localName: string; name: string; global: boolean; types: string[] }[]>(
        `https://date.nager.at/api/v3/PublicHolidays/${y}/${q(String(country).toUpperCase())}`,
      );
      return { country: String(country).toUpperCase(), year: y, holidays: r.map((h) => ({ date: h.date, name: h.name, local_name: h.localName, nationwide: h.global, types: h.types })) };
    },
  },
  {
    slug: "earthquakes.recent",
    name: "Recent earthquakes",
    kind: "data",
    category: "geo",
    summary: "Earthquakes worldwide from the USGS live feed, by magnitude and period.",
    description: "USGS GeoJSON summary feeds.",
    upstream: "USGS",
    inputSchema: {
      type: "object",
      properties: {
        min_magnitude: { type: "string", enum: ["significant", "4.5", "2.5", "1.0", "all"], default: "4.5" },
        period: { type: "string", enum: ["hour", "day", "week", "month"], default: "day" },
        limit: { type: "integer", default: 20, minimum: 1, maximum: 100 },
      },
    },
    example: { min_magnitude: "4.5", period: "week", limit: 5 },
    async run({ min_magnitude, period, limit }) {
      const r = await getJson<{ features: { id: string; properties: { mag: number; place: string; time: number; tsunami: number; url: string; alert: string | null }; geometry: { coordinates: number[] } }[] }>(
        `https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/${min_magnitude}_${period}.geojson`,
      );
      return {
        count: r.features.length,
        quakes: r.features.slice(0, Number(limit)).map((f) => ({
          magnitude: f.properties.mag,
          place: f.properties.place,
          time: new Date(f.properties.time).toISOString(),
          depth_km: f.geometry.coordinates[2],
          latitude: f.geometry.coordinates[1],
          longitude: f.geometry.coordinates[0],
          tsunami_flag: f.properties.tsunami === 1,
          alert: f.properties.alert,
          url: f.properties.url,
        })),
      };
    },
  },
  {
    slug: "sun.times",
    name: "Sunrise & sunset",
    kind: "api",
    category: "geo",
    summary: "Sunrise, sunset, solar noon, day length and civil twilight for a city and date.",
    description: "Computed with the standard sunrise equation (about a minute of accuracy at mid latitudes); polar day and night are reported. Times in UTC.",
    upstream: "Computed, Photon/OSM",
    inputSchema: {
      type: "object",
      properties: { city, date: { type: "string", description: "YYYY-MM-DD, default today (UTC)" } },
      required: ["city"],
    },
    example: { city: "Reykjavik" },
    async run({ city, date }) {
      const place = await geocode(String(city));
      try {
        return { place: { name: place.name, country: place.country, latitude: place.latitude, longitude: place.longitude }, ...sunTimes(place.latitude, place.longitude, date ? String(date) : undefined) };
      } catch (e) {
        throw new UpstreamError((e as Error).message);
      }
    },
  },
  {
    slug: "zip.lookup",
    name: "Postal code lookup",
    kind: "data",
    category: "geo",
    summary: "Places and coordinates for a postal code in 60+ countries.",
    description: "Zippopotam.us API.",
    upstream: "Zippopotam.us",
    inputSchema: {
      type: "object",
      properties: { country: { type: "string", description: "ISO alpha-2, e.g. us, de, fr" }, code: { type: "string" } },
      required: ["country", "code"],
    },
    example: { country: "us", code: "94103" },
    async run({ country, code }) {
      const r = await getJson<{ "post code": string; country: string; places: { "place name": string; state: string; latitude: string; longitude: string }[] }>(
        `https://api.zippopotam.us/${q(String(country).toLowerCase())}/${q(String(code))}`,
      );
      return {
        code: r["post code"],
        country: r.country,
        places: r.places.map((p) => ({ name: p["place name"], state: p.state, latitude: Number(p.latitude), longitude: Number(p.longitude) })),
      };
    },
  },
  {
    slug: "iss.position",
    name: "ISS live position",
    kind: "data",
    category: "science",
    summary: "Where the International Space Station is right now: coordinates, altitude, speed.",
    description: "Worked out from the trajectory NASA's flight team publishes every few days, for the moment of the call: latitude, longitude, altitude, orbital speed, and whether the station is in daylight or in Earth's shadow. If that file cannot be read, Open Notify answers with the coordinates only (altitude, speed and visibility are null).",
    upstream: "NASA ISS trajectory data (Open Notify as fallback)",
    inputSchema: { type: "object", properties: {} },
    example: {},
    async run() {
      const pair = await issTrajectory().then((oem) => bracket(oem, Date.now()), () => null);
      if (pair) {
        const at = Date.now();
        return { ...issAt(pair, at), at: new Date(at).toISOString(), source: "nasa.gov" };
      }
      const o = await getJson<{ iss_position: { latitude: string; longitude: string }; timestamp: number }>("http://api.open-notify.org/iss-now.json");
      return {
        latitude: Number(o.iss_position.latitude),
        longitude: Number(o.iss_position.longitude),
        altitude_km: null,
        velocity_kmh: null,
        visibility: null,
        at: new Date(o.timestamp * 1000).toISOString(),
        source: "open-notify.org",
      };
    },
  },
];
