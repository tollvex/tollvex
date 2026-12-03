import "server-only";
import { findCountry, geocode, getJson, imfSeries, PRICE, q, UpstreamError, type BuiltinTool } from "./shared";

const city = { type: "string" as const, description: 'City or place name, e.g. "Lisbon"' };
const lat = { type: "number" as const, minimum: -90, maximum: 90 };
const lon = { type: "number" as const, minimum: -180, maximum: 180 };

export const GEO_TOOLS: BuiltinTool[] = [
  {
    slug: "weather.current",
    name: "Current weather",
    kind: "api",
    category: "geo",
    summary: "Current conditions and a 3-day forecast for any city.",
    description: "Geocodes a place name, then returns temperature, wind, precipitation and a short daily forecast. Units are metric.",
    priceMicros: PRICE.basic,
    upstream: "Open-Meteo",
    inputSchema: { type: "object", properties: { city }, required: ["city"] },
    example: { city: "Lisbon" },
    async run({ city }) {
      const place = await geocode(String(city));
      const wx = await getJson<Record<string, unknown>>(
        `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}` +
          `&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,precipitation,weather_code` +
          `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&forecast_days=3&timezone=auto`,
      );
      return {
        place: { name: place.name, country: place.country, latitude: place.latitude, longitude: place.longitude },
        current: wx.current,
        current_units: wx.current_units,
        daily: wx.daily,
      };
    },
  },
  {
    slug: "weather.forecast",
    name: "16-day weather forecast",
    kind: "data",
    category: "geo",
    summary: "Daily forecast up to 16 days: temperature range, rain, wind, UV, sunrise/sunset.",
    description: "Open-Meteo daily forecast for a city.",
    priceMicros: PRICE.basic,
    upstream: "Open-Meteo",
    inputSchema: {
      type: "object",
      properties: { city, days: { type: "integer", default: 7, minimum: 1, maximum: 16 } },
      required: ["city"],
    },
    example: { city: "Tokyo", days: 5 },
    async run({ city, days }) {
      const place = await geocode(String(city));
      const wx = await getJson<{ daily: Record<string, unknown[]>; daily_units: Record<string, string> }>(
        `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&timezone=auto&forecast_days=${days}` +
          `&daily=temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,uv_index_max,sunrise,sunset`,
      );
      const d = wx.daily;
      const rows = (d.time as string[]).map((date, i) => Object.fromEntries(Object.keys(d).map((k) => [k === "time" ? "date" : k, k === "time" ? date : d[k][i]])));
      return { place: { name: place.name, country: place.country, timezone: place.timezone }, units: wx.daily_units, days: rows };
    },
  },
  {
    slug: "air.quality",
    name: "Air quality",
    kind: "api",
    category: "geo",
    summary: "Current US/EU AQI, PM2.5, PM10, ozone and NO2 for a city.",
    description: "Open-Meteo Air Quality API (CAMS data).",
    priceMicros: PRICE.basic,
    upstream: "Open-Meteo",
    inputSchema: { type: "object", properties: { city }, required: ["city"] },
    example: { city: "Delhi" },
    async run({ city }) {
      const place = await geocode(String(city));
      const r = await getJson<{ current: Record<string, unknown>; current_units: Record<string, string> }>(
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${place.latitude}&longitude=${place.longitude}` +
          `&current=us_aqi,european_aqi,pm2_5,pm10,ozone,nitrogen_dioxide,carbon_monoxide&timezone=auto`,
      );
      return { place: { name: place.name, country: place.country }, current: r.current, units: r.current_units };
    },
  },
  {
    slug: "geo.search",
    name: "Place search (geocoding)",
    kind: "api",
    category: "geo",
    summary: "Coordinates, country, region, timezone and population for place names.",
    description: "Open-Meteo geocoding over GeoNames data. Returns several candidates for ambiguous names.",
    priceMicros: PRICE.basic,
    upstream: "Open-Meteo / GeoNames",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, limit: { type: "integer", default: 5, minimum: 1, maximum: 20 } },
      required: ["name"],
    },
    example: { name: "Springfield", limit: 3 },
    async run({ name, limit }) {
      const r = await getJson<{ results?: Record<string, unknown>[] }>(
        `https://geocoding-api.open-meteo.com/v1/search?name=${q(String(name))}&count=${limit}&format=json`,
      );
      return (r.results ?? []).map((p) => ({
        name: p.name,
        country: p.country,
        country_code: p.country_code,
        region: p.admin1 ?? null,
        latitude: p.latitude,
        longitude: p.longitude,
        timezone: p.timezone,
        population: p.population ?? null,
      }));
    },
  },
  {
    slug: "geo.reverse",
    name: "Reverse geocoding",
    kind: "api",
    category: "geo",
    summary: "Turn latitude/longitude into the nearest address, city, region and country.",
    description: "Photon (komoot) reverse geocoder over OpenStreetMap data (ODbL).",
    priceMicros: PRICE.basic,
    upstream: "Photon / OpenStreetMap",
    inputSchema: { type: "object", properties: { latitude: lat, longitude: lon }, required: ["latitude", "longitude"] },
    example: { latitude: 48.8584, longitude: 2.2945 },
    async run({ latitude, longitude }) {
      const r = await getJson<{ features: { properties: Record<string, string> }[] }>(
        `https://photon.komoot.io/reverse?lat=${latitude}&lon=${longitude}&limit=1&lang=en`,
      );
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
    priceMicros: PRICE.basic,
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
    priceMicros: PRICE.basic,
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
    priceMicros: PRICE.basic,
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
    summary: "Sunrise, sunset, solar noon, day length and twilight times for a city and date.",
    description: "sunrise-sunset.org API. Times are UTC ISO-8601.",
    priceMicros: PRICE.basic,
    upstream: "sunrise-sunset.org",
    inputSchema: {
      type: "object",
      properties: { city, date: { type: "string", description: "YYYY-MM-DD, default today" } },
      required: ["city"],
    },
    example: { city: "Reykjavik" },
    async run({ city, date }) {
      const place = await geocode(String(city));
      const r = await getJson<{ status: string; results: Record<string, string | number> }>(
        `https://api.sunrise-sunset.org/json?lat=${place.latitude}&lng=${place.longitude}&formatted=0${date ? `&date=${q(String(date))}` : ""}`,
      );
      if (r.status !== "OK") throw new UpstreamError(r.status);
      return { place: { name: place.name, country: place.country, timezone: place.timezone }, ...r.results, day_length_hours: Number((Number(r.results.day_length) / 3600).toFixed(2)) };
    },
  },
  {
    slug: "zip.lookup",
    name: "Postal code lookup",
    kind: "data",
    category: "geo",
    summary: "Places and coordinates for a postal code in 60+ countries.",
    description: "Zippopotam.us API.",
    priceMicros: PRICE.basic,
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
    description: "wheretheiss.at API.",
    priceMicros: PRICE.basic,
    upstream: "wheretheiss.at",
    inputSchema: { type: "object", properties: {} },
    example: {},
    async run() {
      const r = await getJson<{ latitude: number; longitude: number; altitude: number; velocity: number; visibility: string; timestamp: number }>(
        "https://api.wheretheiss.at/v1/satellites/25544",
      );
      return {
        latitude: r.latitude,
        longitude: r.longitude,
        altitude_km: Number(r.altitude.toFixed(1)),
        velocity_kmh: Math.round(r.velocity),
        visibility: r.visibility,
        at: new Date(r.timestamp * 1000).toISOString(),
      };
    },
  },
  {
    slug: "elevation",
    name: "Elevation",
    kind: "api",
    category: "geo",
    summary: "Ground elevation in metres for one or more coordinates.",
    description: "Open-Meteo elevation API (Copernicus DEM, 90 m resolution).",
    priceMicros: PRICE.basic,
    upstream: "Open-Meteo",
    inputSchema: { type: "object", properties: { latitude: lat, longitude: lon }, required: ["latitude", "longitude"] },
    example: { latitude: 27.9881, longitude: 86.925 },
    async run({ latitude, longitude }) {
      const r = await getJson<{ elevation: number[] }>(`https://api.open-meteo.com/v1/elevation?latitude=${latitude}&longitude=${longitude}`);
      return { latitude, longitude, elevation_m: r.elevation[0] };
    },
  },
];
