import "server-only";
import { USER_AGENT } from "../net";
import type { FieldSchema } from "../schema";
import { geocode, getJson, q, stripTags, UpstreamError, type BuiltinTool } from "./shared";

/*
 * Keyed upstreams: US parks and recreation (NPS, RIDB), api.data.gov (NREL, OpenFEC, Congress.gov,
 * Smithsonian, College Scorecard), Pulsedive, RAWG, Discogs and Spoonacular.
 * Keys are read from process.env inside run() and never returned: errors are scrubbed of the key,
 * and upstream "next page" URLs (which embed keys) are never passed through.
 */

// Upstream JSON is large and loosely typed; every tool reshapes it field by field into its own output.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

/** NPS's firewall rejects user agents containing "Bot"; Discogs wants a descriptive one. */
const UA = USER_AGENT.replace("TollvexBot", "Tollvex");

/** getJson with the secret scrubbed from any error text. */
async function keyed<T = J>(url: string, secret: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  try {
    return await getJson<T>(url, init);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    throw new UpstreamError(secret ? msg.split(secret).join("***") : msg);
  }
}

/** Query string from an object, skipping empty values. */
function qs(p: Record<string, unknown>): string {
  return Object.entries(p)
    .filter(([, v]) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0))
    .map(([k, v]) => `${k}=${q(Array.isArray(v) ? v.join(",") : String(v))}`)
    .join("&");
}

const str = (v: unknown): string | undefined => {
  if (v === undefined || v === null) return undefined;
  const s = String(v).trim();
  return s ? s : undefined;
};
const num = (v: unknown): number | null => {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const yes = (v: unknown): boolean | null => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "boolean") return v;
  const s = String(v).toLowerCase();
  if (["true", "1", "yes", "y"].includes(s)) return true;
  if (["false", "0", "no", "n"].includes(s)) return false;
  return null;
};
/** HTML to plain text, whitespace collapsed, cut to `max` characters. */
const clip = (v: unknown, max = 600): string | null => {
  if (v === undefined || v === null) return null;
  const s = stripTags(String(v).replace(/<\/(p|li|h\d)>|<br\s*\/?>/gi, " ")).replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};
/** "2026-11-24 00:00:00.0" -> "2026-11-24T00:00:00" (upstream gives no zone; kept as local time). */
const isoTime = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  return s.replace(" ", "T").replace(/\.\d+$/, "");
};
const list = (v: unknown): string[] =>
  String(v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

/** Resolves `latitude`/`longitude` or a `place` name (geocoded via Photon/OSM). */
async function point(input: Record<string, unknown>): Promise<{ lat: number; lon: number; place: string | null }> {
  const lat = num(input.latitude);
  const lon = num(input.longitude);
  if (lat !== null && lon !== null) return { lat, lon, place: null };
  const place = str(input.place);
  if (!place) throw new UpstreamError("give latitude and longitude, or a place name");
  const p = await geocode(place);
  return { lat: p.latitude, lon: p.longitude, place: [p.name, p.region, p.country].filter(Boolean).join(", ") };
}

const latLonFields: Record<string, FieldSchema> = {
  latitude: { type: "number", minimum: -90, maximum: 90 },
  longitude: { type: "number", minimum: -180, maximum: 180 },
  place: { type: "string", description: "Place name to geocode instead of latitude/longitude, e.g. 'Boulder, Colorado'" },
};

/* ======================================================================================
 * National Park Service Data API (public domain). 1,000 requests/hour per key.
 * ==================================================================================== */

const NPS = "https://developer.nps.gov/api/v1";
const NPS_ATTR = "Data: U.S. National Park Service, NPS Data API (public domain; photos keep their listed credits). Not endorsed by NPS.";
const NPS_LIMITS = "NPS key: 1,000 requests/hour. Read-only content; no reservations or live campsite availability (see ridb.* for Recreation.gov inventory).";

async function nps(path: string, params: Record<string, unknown>): Promise<J> {
  const key = process.env.NPS_API_KEY ?? "";
  return keyed(`${NPS}/${path}?${qs(params)}`, key, { headers: { "X-Api-Key": key, "user-agent": UA } });
}

const npsWhere: Record<string, FieldSchema> = {
  park_code: { type: "string", description: "NPS park code(s), comma separated, e.g. yose or yose,grca" },
  state: { type: "string", description: "Two-letter US state code(s), comma separated, e.g. UT" },
  query: { type: "string", description: "Keyword search" },
  limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
};
const npsParams = (i: Record<string, unknown>) => ({
  parkCode: str(i.park_code)?.toLowerCase(),
  stateCode: str(i.state)?.toUpperCase(),
  q: str(i.query),
  limit: Number(i.limit ?? 10),
});
function needWhere(i: Record<string, unknown>) {
  if (!str(i.park_code) && !str(i.state) && !str(i.query)) throw new UpstreamError("give park_code, state or query");
}

const npsImages = (imgs: J, n = 3) =>
  (Array.isArray(imgs) ? imgs : []).slice(0, n).map((m: J) => ({ url: m.url, title: m.title || m.altText || null, credit: m.credit || null }));
const npsHours = (h: J) =>
  (Array.isArray(h) ? h : []).map((x: J) => ({
    name: x.name || null,
    description: clip(x.description, 300),
    standard_hours: x.standardHours ?? null,
    exceptions: (x.exceptions ?? []).slice(0, 5).map((e: J) => ({ name: e.name, start: e.startDate, end: e.endDate, hours: e.exceptionHours })),
  }));
const npsContact = (c: J) => ({
  phone: c?.phoneNumbers?.find((p: J) => p.type === "Voice")?.phoneNumber ?? c?.phoneNumbers?.[0]?.phoneNumber ?? null,
  email: c?.emailAddresses?.[0]?.emailAddress ?? null,
});
const npsAddress = (a: J) => {
  const x = (Array.isArray(a) ? a : []).find((y: J) => y.type === "Physical") ?? a?.[0];
  if (!x) return null;
  return [x.line1, x.line2, x.line3, x.city, x.stateCode, x.postalCode].filter(Boolean).join(", ");
};
const npsParks = (rp: J) => (Array.isArray(rp) ? rp : []).map((p: J) => p.parkCode).filter(Boolean);
const names = (a: J) => (Array.isArray(a) ? a : []).map((x: J) => x.name ?? x).filter(Boolean);

const npsBase = { kind: "data" as const, category: "gov", upstream: "National Park Service Data API", attribution: NPS_ATTR, requiresEnv: "NPS_API_KEY", limits: NPS_LIMITS };

const NPS_TOOLS: BuiltinTool[] = [
  {
    ...npsBase,
    slug: "nps.parks",
    name: "US national parks",
    summary: "US National Park System units: description, activities, entrance fees, hours, contacts, weather, photos.",
    description:
      "Search the 470+ NPS units (parks, monuments, historic sites, seashores) by park code, state or keyword. Returns location, activities, topics, entrance fees and passes, operating hours, contacts, directions and photos.",
    inputSchema: { type: "object", properties: npsWhere },
    example: { park_code: "yose" },
    cacheTtl: 86400,
    async run(i) {
      needWhere(i);
      const r = await nps("parks", npsParams(i));
      return {
        total: num(r.total),
        parks: r.data.map((p: J) => ({
          park_code: p.parkCode,
          name: p.fullName,
          designation: p.designation || null,
          states: list(p.states),
          description: p.description,
          url: p.url,
          latitude: num(p.latitude),
          longitude: num(p.longitude),
          activities: names(p.activities),
          topics: names(p.topics),
          entrance_fees: (p.entranceFees ?? []).map((f: J) => ({ title: f.title, cost_usd: num(f.cost), description: clip(f.description, 300) })),
          entrance_passes: (p.entrancePasses ?? []).map((f: J) => ({ title: f.title, cost_usd: num(f.cost), description: clip(f.description, 300) })),
          operating_hours: npsHours(p.operatingHours),
          contact: npsContact(p.contacts),
          address: npsAddress(p.addresses),
          directions: clip(p.directionsInfo, 500),
          directions_url: p.directionsUrl || null,
          weather: clip(p.weatherInfo, 500),
          images: npsImages(p.images),
        })),
      };
    },
  },
  {
    ...npsBase,
    slug: "nps.alerts",
    name: "National park alerts",
    summary: "Current NPS alerts: closures, dangers, cautions and information notices for a park or state.",
    description: "Live alerts posted by park staff (road and trail closures, fire, weather, safety). Filter by park code, state or keyword.",
    inputSchema: { type: "object", properties: npsWhere },
    example: { park_code: "yose,grca", limit: 5 },
    cacheTtl: 1800,
    async run(i) {
      needWhere(i);
      const r = await nps("alerts", npsParams(i));
      return {
        total: num(r.total),
        alerts: r.data.map((a: J) => ({
          park_code: a.parkCode,
          category: a.category,
          title: a.title,
          description: clip(a.description, 800),
          url: a.url || null,
          updated: isoTime(a.lastIndexedDate),
        })),
      };
    },
  },
  {
    ...npsBase,
    slug: "nps.campgrounds",
    name: "National park campgrounds",
    summary: "Campgrounds in US national parks: site counts, RV limits, amenities, fees, reservation links, hours.",
    description:
      "NPS campground records with number of sites by type, reservable vs first-come, RV/trailer length limits, amenities (water, showers, dump station, cell signal), fees, reservation info and coordinates. No live availability.",
    inputSchema: { type: "object", properties: npsWhere },
    example: { park_code: "yose", limit: 3 },
    cacheTtl: 86400,
    async run(i) {
      needWhere(i);
      const r = await nps("campgrounds", npsParams(i));
      return {
        total: num(r.total),
        campgrounds: r.data.map((c: J) => ({
          id: c.id,
          name: c.name,
          park_code: c.parkCode,
          description: clip(c.description, 500),
          latitude: num(c.latitude),
          longitude: num(c.longitude),
          url: c.url || null,
          reservation_url: c.reservationUrl || null,
          reservation_info: clip(c.reservationInfo, 300),
          sites: {
            total: num(c.campsites?.totalSites),
            reservable: num(c.numberOfSitesReservable),
            first_come_first_served: num(c.numberOfSitesFirstComeFirstServe),
            tent_only: num(c.campsites?.tentOnly),
            rv_only: num(c.campsites?.rvOnly),
            electrical_hookups: num(c.campsites?.electricalHookups),
            group: num(c.campsites?.group),
            horse: num(c.campsites?.horse),
            walk_or_boat_to: num(c.campsites?.walkBoatTo),
          },
          rv: {
            allowed: yes(c.accessibility?.rvAllowed),
            max_length_ft: num(c.accessibility?.rvMaxLength) || null,
            trailer_allowed: yes(c.accessibility?.trailerAllowed),
            trailer_max_length_ft: num(c.accessibility?.trailerMaxLength) || null,
          },
          amenities: Object.fromEntries(
            Object.entries(c.amenities ?? {}).map(([k, v]) => [k.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`), Array.isArray(v) ? v.join("; ") : v]),
          ),
          fees: (c.fees ?? []).map((f: J) => ({ title: f.title, cost_usd: num(f.cost) })),
          operating_hours: npsHours(c.operatingHours),
          wheelchair_access: clip(c.accessibility?.wheelchairAccess, 300),
          regulations_url: c.regulationsurl || null,
          directions_url: c.directionsUrl || null,
          images: npsImages(c.images, 2),
        })),
      };
    },
  },
  {
    ...npsBase,
    slug: "nps.things_to_do",
    name: "National park things to do and tours",
    summary: "Things to do (hikes, programs, sights) and self-guided tours in US national parks.",
    description:
      "mode=things_to_do: activities with duration, season, time of day, fees, pets and reservation rules. mode=tours: NPS self-guided tours with duration and ordered stops.",
    inputSchema: {
      type: "object",
      properties: { mode: { type: "string", enum: ["things_to_do", "tours"], default: "things_to_do" }, ...npsWhere },
    },
    example: { mode: "things_to_do", park_code: "zion", limit: 3 },
    cacheTtl: 86400,
    async run(i) {
      needWhere(i);
      if (i.mode === "tours") {
        const r = await nps("tours", npsParams(i));
        return {
          total: num(r.total),
          tours: r.data.map((t: J) => ({
            id: t.id,
            title: t.title,
            park_code: t.park?.parkCode ?? null,
            type: t.type || null,
            description: clip(t.description, 600),
            duration: t.durationMin ? `${t.durationMin}${t.durationMax && t.durationMax !== t.durationMin ? `-${t.durationMax}` : ""} ${t.durationUnit === "m" ? "minutes" : t.durationUnit === "h" ? "hours" : t.durationUnit}` : null,
            activities: names(t.activities),
            topics: names(t.topics),
            stops: (t.stops ?? []).map((s: J) => ({ order: num(s.ordinal), name: s.assetName, type: s.assetType })),
            image: npsImages(t.images, 1)[0] ?? null,
          })),
        };
      }
      const r = await nps("thingstodo", npsParams(i));
      return {
        total: num(r.total),
        things_to_do: r.data.map((t: J) => ({
          id: t.id,
          title: t.title,
          parks: npsParks(t.relatedParks),
          description: clip(t.shortDescription || t.longDescription, 500),
          url: t.url || null,
          latitude: num(t.latitude),
          longitude: num(t.longitude),
          duration: t.duration || t.durationDescription || null,
          season: t.season?.length ? t.season : null,
          time_of_day: t.timeOfDay?.length ? t.timeOfDay : null,
          reservation_required: yes(t.isReservationRequired),
          fees_apply: yes(t.doFeesApply),
          pets_permitted: yes(t.arePetsPermitted),
          age: t.age || null,
          activities: names(t.activities),
          topics: names(t.topics),
          image: npsImages(t.images, 1)[0] ?? null,
        })),
      };
    },
  },
  {
    ...npsBase,
    slug: "nps.events",
    name: "National park events",
    summary: "Upcoming ranger programs, tours and events in US national parks, with dates, times and fees.",
    description: "NPS event calendar. Filter by park, state, keyword and date range (YYYY-MM-DD). Recurring events list their next dates.",
    inputSchema: {
      type: "object",
      properties: {
        ...npsWhere,
        date_start: { type: "string", description: "YYYY-MM-DD, default today" },
        date_end: { type: "string", description: "YYYY-MM-DD" },
      },
    },
    example: { park_code: "yose", limit: 3 },
    cacheTtl: 21600,
    async run(i) {
      needWhere(i);
      const p = npsParams(i);
      const r = await nps("events", {
        parkCode: p.parkCode,
        stateCode: p.stateCode,
        q: p.q,
        dateStart: str(i.date_start),
        dateEnd: str(i.date_end),
        pageSize: p.limit,
        pageNumber: 1,
      });
      return {
        total: num(r.total),
        events: (r.data ?? []).slice(0, p.limit).map((e: J) => ({
          id: e.id,
          title: e.title,
          park_code: e.sitecode || null,
          park: e.parkfullname || null,
          category: e.category || null,
          types: e.types ?? [],
          next_dates: (e.dates ?? []).slice(0, 10),
          date_start: e.datestart || null,
          date_end: e.dateend || null,
          times: (e.times ?? []).map((t: J) => ({ start: t.timestart, end: t.timeend })),
          all_day: yes(e.isallday),
          recurring: yes(e.isrecurring),
          location: e.location || null,
          latitude: num(e.latitude),
          longitude: num(e.longitude),
          free: yes(e.isfree),
          fee_info: clip(e.feeinfo, 200),
          registration_required: yes(e.isregresrequired),
          registration_url: e.regresurl || null,
          description: clip(e.description, 600),
          info_url: e.infourl || null,
          contact: e.contactname || e.contactemailaddress || e.contacttelephonenumber ? { name: e.contactname || null, email: e.contactemailaddress || null, phone: e.contacttelephonenumber || null } : null,
        })),
      };
    },
  },
  {
    ...npsBase,
    slug: "nps.visitor_centers",
    name: "National park visitor centers",
    summary: "NPS visitor centers: hours, location, contacts, amenities and passport stamp availability.",
    description: "Visitor center records with standard and exception hours, coordinates, phone, directions, amenities and whether a Passport To Your National Parks stamp is available.",
    inputSchema: { type: "object", properties: npsWhere },
    example: { park_code: "grca", limit: 3 },
    cacheTtl: 86400,
    async run(i) {
      needWhere(i);
      const r = await nps("visitorcenters", npsParams(i));
      return {
        total: num(r.total),
        visitor_centers: r.data.map((v: J) => ({
          id: v.id,
          name: v.name,
          park_code: v.parkCode,
          description: clip(v.description, 400),
          latitude: num(v.latitude),
          longitude: num(v.longitude),
          url: v.url || null,
          operating_hours: npsHours(v.operatingHours),
          contact: npsContact(v.contacts),
          address: npsAddress(v.addresses),
          directions: clip(v.directionsInfo, 300),
          amenities: v.amenities ?? [],
          passport_stamp: yes(v.isPassportStampLocation),
          image: npsImages(v.images, 1)[0] ?? null,
        })),
      };
    },
  },
  {
    ...npsBase,
    slug: "nps.webcams",
    name: "National park webcams",
    summary: "Webcams in US national parks: status, streaming flag, page link and location.",
    description: "Lists NPS webcams (scenic and air-quality cameras). Each has a viewer page URL; some are live streams.",
    inputSchema: { type: "object", properties: npsWhere },
    example: { park_code: "yell", limit: 5 },
    cacheTtl: 86400,
    async run(i) {
      needWhere(i);
      const r = await nps("webcams", npsParams(i));
      return {
        total: num(r.total),
        webcams: r.data.map((w: J) => ({
          id: w.id,
          title: w.title,
          parks: npsParks(w.relatedParks),
          description: clip(w.description, 300),
          status: w.status || null,
          status_message: w.statusMessage || null,
          streaming: w.isStreaming ?? null,
          url: w.url || null,
          latitude: num(w.latitude),
          longitude: num(w.longitude),
          image: npsImages(w.images, 1)[0] ?? null,
        })),
      };
    },
  },
  {
    ...npsBase,
    slug: "nps.fees",
    name: "National park fees and passes",
    summary: "Entrance fees, park passes, timed-entry and parking rules for US national parks, with purchase links.",
    description: "Fee and pass details per park: whether the park is free, cashless, accepts the Interagency (America the Beautiful) pass, every fee and pass with price, timed-entry reservation notes and purchase links.",
    inputSchema: { type: "object", properties: { park_code: npsWhere.park_code, state: npsWhere.state, limit: npsWhere.limit }, required: [] },
    example: { park_code: "arch" },
    cacheTtl: 86400,
    async run(i) {
      if (!str(i.park_code) && !str(i.state)) throw new UpstreamError("give park_code or state");
      const r = await nps("feespasses", npsParams(i));
      return {
        total: num(r.total),
        parks: r.data.map((p: J) => ({
          park_code: p.parkCode,
          fee_free_park: p.isFeeFreePark ?? null,
          interagency_pass_accepted: p.isInteragencyPassAccepted ?? null,
          cashless: p.cashless || null,
          entrance_fee_note: clip(p.entranceFeeDescription, 400),
          pass_note: clip(p.entrancePassDescription, 300),
          timed_entry: p.timedEntryHeading || p.timedEntryDescription ? { heading: p.timedEntryHeading || null, description: clip(p.timedEntryDescription, 500) } : null,
          paid_parking: p.paidParkingHeading || p.paidParkingDescription ? { heading: p.paidParkingHeading || null, description: clip(p.paidParkingDescription, 300) } : null,
          fees: (p.fees ?? []).map((f: J) => ({
            type: f.entranceFeeType,
            cost_usd: num(f.cost),
            description: clip(f.description, 300),
            purchase_url: f.recGovPurchaseUrl || f.payGovPurchaseUrl || f.npsGovPurchaseUrl || null,
          })),
          passes: (p.passes ?? []).map((f: J) => ({
            category: f.category,
            cost_usd: num(f.cost),
            description: clip(f.description, 300),
            purchase_url: f.recGovPurchaseUrl || f.payGovPurchaseUrl || f.npsGovPurchaseUrl || null,
          })),
        })),
      };
    },
  },
  {
    ...npsBase,
    slug: "nps.content",
    name: "National park articles, news and media",
    summary: "NPS articles, news releases, people, places, lesson plans, videos, audio and photo galleries.",
    description:
      "One search over NPS editorial content. mode: articles, news, people (historical figures), places (sites and buildings), lesson_plans, videos, audio, galleries. Filter by park, state or keyword.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["articles", "news", "people", "places", "lesson_plans", "videos", "audio", "galleries"], default: "articles" },
        ...npsWhere,
      },
    },
    example: { mode: "news", park_code: "yell", limit: 3 },
    cacheTtl: 21600,
    async run(i) {
      needWhere(i);
      const path = { articles: "articles", news: "newsreleases", people: "people", places: "places", lesson_plans: "lessonplans", videos: "multimedia/videos", audio: "multimedia/audio", galleries: "multimedia/galleries" }[String(i.mode)] ?? "articles";
      const r = await nps(path, npsParams(i));
      return {
        mode: i.mode,
        total: num(r.total),
        items: r.data.map((x: J) => ({
          id: x.id,
          title: x.title,
          summary: clip(x.listingDescription ?? x.abstract ?? x.description ?? x.questionObjective, 500),
          url: x.url || x.permalinkUrl || null,
          date: isoTime(x.releaseDate ?? x.date ?? null),
          parks: npsParks(x.relatedParks),
          latitude: num(x.latitude),
          longitude: num(x.longitude),
          duration_ms: num(x.durationMs),
          grade_level: x.gradeLevel || null,
          subject: x.subject || null,
          image: (x.listingImage?.url || x.image?.url || x.splashImage?.url || x.images?.[0]?.url) ?? null,
          tags: (x.tags ?? []).slice(0, 10),
        })),
      };
    },
  },
  {
    ...npsBase,
    slug: "nps.parking",
    name: "National park parking lots",
    summary: "Parking lots in US national parks: capacity, accessible spaces, fees, hours and live occupancy where reported.",
    description: "NPS parking lot records with total and ADA spaces, oversize vehicle spaces, fees, hours and a liveStatus block (occupancy / wait) where the park publishes it.",
    inputSchema: { type: "object", properties: npsWhere },
    example: { park_code: "acad", limit: 3 },
    cacheTtl: 3600,
    async run(i) {
      needWhere(i);
      const r = await nps("parkinglots", npsParams(i));
      return {
        total: num(r.total),
        parking_lots: r.data.map((l: J) => ({
          id: l.id,
          name: l.name,
          parks: npsParks(l.relatedParks),
          description: clip(l.description, 300),
          latitude: num(l.latitude),
          longitude: num(l.longitude),
          total_spaces: num(l.accessibility?.totalSpaces),
          ada_spaces: num(l.accessibility?.numberofAdaSpaces),
          oversize_vehicle_spaces: num(l.accessibility?.numberOfOversizeVehicleSpaces),
          fees: (l.fees ?? []).map((f: J) => ({ title: f.title, cost_usd: num(f.cost), description: f.description || null })),
          operating_hours: npsHours(l.operatingHours),
          live_status: l.liveStatus?.isActive
            ? { occupancy: l.liveStatus.occupancy || null, wait_minutes: num(l.liveStatus.estimatedWaitTimeInMinutes), note: l.liveStatus.description || null }
            : null,
          time_zone: l.timeZone || null,
        })),
      };
    },
  },
  {
    ...npsBase,
    slug: "nps.road_events",
    name: "National park road events",
    summary: "Road closures and incidents inside US national parks (WZDx feed): roads, impact, start and end dates.",
    description: "NPS road event feed for one or more parks: seasonal closures, construction and incidents with affected roads, direction, vehicle impact and dates.",
    inputSchema: { type: "object", properties: { park_code: { ...npsWhere.park_code }, limit: npsWhere.limit }, required: ["park_code"] },
    example: { park_code: "yose" },
    cacheTtl: 1800,
    async run(i) {
      const r = await nps("roadevents", { parkCode: str(i.park_code)?.toLowerCase() });
      const feats: J[] = r.features ?? [];
      return {
        total: feats.length,
        events: feats.slice(0, Number(i.limit ?? 10)).map((f: J) => {
          const p = f.properties ?? {};
          const coords: number[][] = f.geometry?.type === "LineString" ? f.geometry.coordinates : f.geometry?.type === "Point" ? [f.geometry.coordinates] : [];
          return {
            id: p.Id ?? p.id ?? null,
            name: p.core_details?.name ?? null,
            event_type: p.core_details?.event_type ?? null,
            roads: p.core_details?.road_names ?? [],
            direction: p.core_details?.direction ?? null,
            description: clip(p.core_details?.description, 500),
            vehicle_impact: p.vehicle_impact ?? null,
            incidents: (p.types_of_incident ?? []).map((t: J) => `${t.incident_category}/${t.incident_type}`),
            start: p.start_date ?? null,
            end: p.end_date ?? null,
            start_point: coords[0] ? { latitude: coords[0][1], longitude: coords[0][0] } : null,
            end_point: coords.length > 1 ? { latitude: coords[coords.length - 1][1], longitude: coords[coords.length - 1][0] } : null,
          };
        }),
      };
    },
  },
  {
    ...npsBase,
    slug: "nps.directory",
    name: "National parks by activity or topic",
    summary: "Which US national parks offer an activity (e.g. Climbing, Astronomy) or cover a topic (e.g. Volcanoes, Civil War).",
    description: "mode=activities (about 40 top-level ones such as Astronomy, Climbing, Paddling, Caving) or topics. Without `name`, lists every activity or topic name. With `name`, returns the parks linked to the best-matching activity or topic.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["activities", "topics"], default: "activities" },
        name: { type: "string", description: "Activity or topic name, e.g. Stargazing" },
        state: { type: "string", description: "Optional two-letter state code to keep only parks in that state" },
      },
    },
    example: { mode: "activities", name: "Astronomy", state: "UT" },
    cacheTtl: 86400,
    async run(i) {
      const mode = i.mode === "topics" ? "topics" : "activities";
      const name = str(i.name);
      if (!name) {
        const r = await nps(mode, { limit: 500 });
        return { mode, names: r.data.map((x: J) => x.name) };
      }
      const r = await nps(`${mode}/parks`, { q: name, limit: 50 });
      const low = name.toLowerCase();
      const hit: J = r.data.find((x: J) => x.name.toLowerCase() === low) ?? r.data.find((x: J) => x.name.toLowerCase().includes(low)) ?? r.data[0];
      if (!hit) {
        const all = await nps(mode, { limit: 500 });
        throw new UpstreamError(`no ${mode} match "${name}"; known: ${all.data.map((x: J) => x.name).join(", ")}`);
      }
      const st = str(i.state)?.toUpperCase();
      const parks = (hit.parks ?? []).filter((p: J) => !st || list(p.states).includes(st));
      return {
        mode,
        name: hit.name,
        park_count: parks.length,
        parks: parks.map((p: J) => ({ park_code: p.parkCode, name: p.fullName, designation: p.designation || null, states: list(p.states), url: p.url })),
      };
    },
  },
  {
    ...npsBase,
    slug: "nps.boundary",
    name: "National park boundary",
    summary: "Boundary of a US national park unit: bounding box, center and optionally the GeoJSON outline.",
    description: "Park boundary from NPS map data. Returns bbox and vertex count; set include_geometry to get the outline (thinned to at most max_points vertices per ring).",
    inputSchema: {
      type: "object",
      properties: {
        park_code: { type: "string", description: "NPS park code, e.g. zion" },
        include_geometry: { type: "boolean", default: false },
        max_points: { type: "integer", minimum: 20, maximum: 2000, default: 300 },
      },
      required: ["park_code"],
    },
    example: { park_code: "zion" },
    cacheTtl: 604800,
    async run(i) {
      const code = String(i.park_code).trim().toLowerCase();
      const r = await keyed<J>(`${NPS}/mapdata/parkboundaries/${q(code)}`, process.env.NPS_API_KEY ?? "", {
        headers: { "X-Api-Key": process.env.NPS_API_KEY ?? "", "user-agent": UA },
        timeoutMs: 25_000,
      });
      const feats: J[] = r.features ?? (r.geometry ? [r] : []);
      if (!feats.length) throw new UpstreamError(`no boundary for park code "${code}"`);
      const rings: number[][][] = [];
      for (const f of feats) {
        const g = f.geometry;
        if (g?.type === "Polygon") rings.push(...g.coordinates);
        else if (g?.type === "MultiPolygon") for (const poly of g.coordinates) rings.push(...poly);
      }
      let minLon = 180, minLat = 90, maxLon = -180, maxLat = -90, vertices = 0;
      for (const ring of rings)
        for (const [lon, lat] of ring) {
          vertices++;
          if (lon < minLon) minLon = lon;
          if (lon > maxLon) maxLon = lon;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
      const max = Number(i.max_points ?? 300);
      const thin = (ring: number[][]) => {
        if (ring.length <= max) return ring;
        const step = Math.ceil(ring.length / max);
        const out = ring.filter((_, k) => k % step === 0);
        out.push(ring[ring.length - 1]);
        return out;
      };
      return {
        park_code: code,
        bbox: { west: minLon, south: minLat, east: maxLon, north: maxLat },
        center: { latitude: (minLat + maxLat) / 2, longitude: (minLon + maxLon) / 2 },
        rings: rings.length,
        vertices,
        geometry: i.include_geometry ? { type: "MultiPolygon", coordinates: rings.map((ring) => [thin(ring)]) } : undefined,
      };
    },
  },
];

/* ======================================================================================
 * RIDB (Recreation Information Database, Recreation.gov). Public domain federal data.
 * ==================================================================================== */

const RIDB = "https://ridb.recreation.gov/api/v1";
const RIDB_ATTR = "Data: Recreation Information Database (RIDB), Recreation.gov / U.S. federal land agencies (public domain). Not endorsed by Recreation.gov.";
const RIDB_LIMITS = "RIDB key: about 50 requests/minute. Inventory only: no live campsite availability, prices or booking (those live on recreation.gov's private site API).";

async function ridb(path: string, params: Record<string, unknown> = {}): Promise<J> {
  const key = process.env.RIDB_API_KEY ?? "";
  const s = qs(params);
  return keyed(`${RIDB}/${path}${s ? `?${s}` : ""}`, key, { headers: { apikey: key } });
}

const recUrl = (type: string, id: string) => {
  const t = (type || "").toLowerCase();
  if (t.includes("campground")) return `https://www.recreation.gov/camping/campgrounds/${id}`;
  if (t.includes("permit")) return `https://www.recreation.gov/permits/${id}`;
  if (t.includes("ticket") || t.includes("tour")) return `https://www.recreation.gov/ticket/facility/${id}`;
  return null;
};
const ridbMedia = (m: J, n = 3) =>
  (Array.isArray(m) ? m : [])
    .filter((x: J) => x.MediaType === "Image" && x.URL)
    .slice(0, n)
    .map((x: J) => ({ url: x.URL, title: x.Title || null, credit: x.Credits || null }));
const ridbAddr = (a: J) =>
  (Array.isArray(a) ? a : []).slice(0, 1).map((x: J) =>
    [x.FacilityStreetAddress1 ?? x.RecAreaStreetAddress1, x.City, x.AddressStateCode, x.PostalCode].filter(Boolean).join(", "),
  )[0] || null;
const ridbAttrs = (a: J) => Object.fromEntries((Array.isArray(a) ? a : []).map((x: J) => [x.AttributeName, clip(x.AttributeValue, 300)]));

function ridbFacility(f: J, full = false) {
  return {
    id: f.FacilityID,
    name: f.FacilityName,
    type: f.FacilityTypeDescription || null,
    reservable: f.Reservable ?? null,
    latitude: num(f.FacilityLatitude) || null,
    longitude: num(f.FacilityLongitude) || null,
    description: clip(f.FacilityDescription, full ? 2000 : 400),
    activities: (f.ACTIVITY ?? []).map((a: J) => a.ActivityName),
    address: ridbAddr(f.FACILITYADDRESS),
    rec_area: f.RECAREA?.[0] ? { id: f.RECAREA[0].RecAreaID, name: f.RECAREA[0].RecAreaName } : null,
    agency: f.ORGANIZATION?.[0]?.OrgName ?? null,
    phone: f.FacilityPhone || null,
    email: f.FacilityEmail || null,
    url: recUrl(f.FacilityTypeDescription, f.FacilityID),
    updated: f.LastUpdatedDate || null,
    ...(full
      ? {
          directions: clip(f.FacilityDirections, 800),
          fee_description: clip(f.FacilityUseFeeDescription, 500),
          stay_limit: f.StayLimit || null,
          ada_access: f.FacilityAdaAccess || null,
          accessibility: clip(f.FacilityAccessibilityText, 500),
          keywords: list(f.Keywords),
          links: (f.LINK ?? []).map((l: J) => ({ title: l.Title || l.LinkType, url: l.URL })),
          images: ridbMedia(f.MEDIA, 5),
        }
      : { image: ridbMedia(f.MEDIA, 1)[0]?.url ?? null }),
  };
}
function ridbRecArea(r: J, full = false) {
  return {
    id: r.RecAreaID,
    name: r.RecAreaName,
    reservable: r.Reservable ?? null,
    latitude: num(r.RecAreaLatitude) || null,
    longitude: num(r.RecAreaLongitude) || null,
    description: clip(r.RecAreaDescription, full ? 2000 : 400),
    activities: (r.ACTIVITY ?? []).map((a: J) => a.ActivityName),
    address: ridbAddr(r.RECAREAADDRESS),
    agency: r.ORGANIZATION?.[0]?.OrgName ?? null,
    phone: r.RecAreaPhone || null,
    email: r.RecAreaEmail || null,
    updated: r.LastUpdatedDate || null,
    ...(full
      ? {
          directions: clip(r.RecAreaDirections, 800),
          fee_description: clip(r.RecAreaFeeDescription, 500),
          stay_limit: r.StayLimit || null,
          keywords: list(r.Keywords),
          links: (r.LINK ?? []).map((l: J) => ({ title: l.Title || l.LinkType, url: l.URL })),
          images: ridbMedia(r.MEDIA, 5),
          facilities: (r.FACILITY ?? []).map((x: J) => ({ id: x.FacilityID, name: x.FacilityName })),
        }
      : { image: ridbMedia(r.MEDIA, 1)[0]?.url ?? null }),
  };
}

const ridbBase = { kind: "data" as const, category: "gov", upstream: "RIDB / Recreation.gov", attribution: RIDB_ATTR, requiresEnv: "RIDB_API_KEY", limits: RIDB_LIMITS };
const ridbPage: Record<string, FieldSchema> = {
  limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
  offset: { type: "integer", minimum: 0, default: 0 },
};

const RIDB_TOOLS: BuiltinTool[] = [
  {
    ...ridbBase,
    slug: "ridb.search",
    name: "Recreation.gov facilities and areas search",
    summary: "Find US federal campgrounds, trailheads, day-use areas, permits and recreation areas by keyword, state, activity or near a point.",
    description:
      "kind=facilities (campgrounds, cabins, lookouts, tour sites, permit offices...) or kind=recareas (national forests, lakes, parks). Filter by keyword, state, activity names (e.g. CAMPING,HIKING) and radius around latitude/longitude or a place name. Covers NPS, Forest Service, BLM, Army Corps and other agencies.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["facilities", "recareas"], default: "facilities" },
        query: { type: "string" },
        state: { type: "string", description: "Two-letter state code(s), comma separated" },
        activity: { type: "string", description: "Activity names or ids, comma separated, e.g. CAMPING,FISHING" },
        ...latLonFields,
        radius: { type: "number", minimum: 0.1, maximum: 200, default: 25, description: "Miles around the point" },
        ...ridbPage,
      },
    },
    example: { kind: "facilities", activity: "CAMPING", place: "Moab, Utah", radius: 30, limit: 3 },
    cacheTtl: 86400,
    async run(i) {
      const near = i.place || (i.latitude !== undefined && i.longitude !== undefined) ? await point(i) : null;
      if (!near && !str(i.query) && !str(i.state) && !str(i.activity)) throw new UpstreamError("give query, state, activity or a location");
      const kind = i.kind === "recareas" ? "recareas" : "facilities";
      const r = await ridb(kind, {
        query: str(i.query),
        state: str(i.state)?.toUpperCase(),
        activity: str(i.activity)?.toUpperCase(),
        latitude: near?.lat,
        longitude: near?.lon,
        radius: near ? Number(i.radius ?? 25) : undefined,
        limit: Number(i.limit ?? 10),
        offset: Number(i.offset ?? 0),
        full: "true",
      });
      return {
        kind,
        total: r.METADATA?.RESULTS?.TOTAL_COUNT ?? null,
        near: near ? { latitude: near.lat, longitude: near.lon, place: near.place } : null,
        results: (r.RECDATA ?? []).map((x: J) => (kind === "facilities" ? ridbFacility(x) : ridbRecArea(x))),
      };
    },
  },
  {
    ...ridbBase,
    slug: "ridb.details",
    name: "Recreation.gov facility or area details",
    summary: "Full record of one Recreation.gov facility or recreation area: description, fees, directions, activities, links, photos.",
    description: "kind=facility returns the facility plus its campsite, permit entrance and tour counts. kind=recarea returns the area with its list of facilities.",
    inputSchema: {
      type: "object",
      properties: { kind: { type: "string", enum: ["facility", "recarea"], default: "facility" }, id: { type: "string", description: "RIDB FacilityID or RecAreaID" } },
      required: ["id"],
    },
    example: { kind: "facility", id: "232447" },
    cacheTtl: 86400,
    async run(i) {
      const id = String(i.id).trim();
      if (!/^\d+$/.test(id)) throw new UpstreamError("id must be numeric");
      if (i.kind === "recarea") {
        const r = await ridb(`recareas/${id}`, { full: "true" });
        return ridbRecArea(Array.isArray(r) ? r[0] : r, true);
      }
      const [f, sites, permits, tours] = await Promise.all([
        ridb(`facilities/${id}`, { full: "true" }),
        ridb(`facilities/${id}/campsites`, { limit: 1 }).catch(() => null),
        ridb(`facilities/${id}/permitentrances`, { limit: 1 }).catch(() => null),
        ridb(`facilities/${id}/tours`, { limit: 1 }).catch(() => null),
      ]);
      const fac = Array.isArray(f) ? f[0] : f;
      if (!fac?.FacilityID) throw new UpstreamError("not found");
      return {
        ...ridbFacility(fac, true),
        campsite_count: sites?.METADATA?.RESULTS?.TOTAL_COUNT ?? null,
        permit_entrance_count: permits?.METADATA?.RESULTS?.TOTAL_COUNT ?? null,
        tour_count: tours?.METADATA?.RESULTS?.TOTAL_COUNT ?? null,
      };
    },
  },
  {
    ...ridbBase,
    slug: "ridb.campsites",
    name: "Recreation.gov campsites",
    summary: "Individual campsites of a Recreation.gov campground: type, loop, max people and vehicle length, equipment, amenities.",
    description: "Site-level inventory (no availability): campsite type, loop, reservable, accessible, attributes such as max people, driveway length, shade, fire rings, hookups, and permitted equipment with max lengths.",
    inputSchema: {
      type: "object",
      properties: {
        facility_id: { type: "string", description: "RIDB FacilityID of a campground (see ridb.search)" },
        type: { type: "string", description: "Optional filter on campsite type text, e.g. TENT, RV, CABIN, GROUP" },
        ...ridbPage,
      },
      required: ["facility_id"],
    },
    example: { facility_id: "232447", limit: 3 },
    cacheTtl: 86400,
    async run(i) {
      const id = String(i.facility_id).trim();
      if (!/^\d+$/.test(id)) throw new UpstreamError("facility_id must be numeric");
      const want = str(i.type)?.toUpperCase();
      const r = await ridb(`facilities/${id}/campsites`, { limit: want ? 50 : Number(i.limit ?? 10), offset: Number(i.offset ?? 0) });
      const sites = (r.RECDATA ?? []).filter((c: J) => !want || String(c.CampsiteType).toUpperCase().includes(want)).slice(0, Number(i.limit ?? 10));
      return {
        facility_id: id,
        total: r.METADATA?.RESULTS?.TOTAL_COUNT ?? null,
        campsites: sites.map((c: J) => ({
          id: c.CampsiteID,
          site: c.CampsiteName,
          loop: c.Loop || null,
          type: c.CampsiteType || null,
          use: c.TypeOfUse || null,
          reservable: c.CampsiteReservable ?? null,
          accessible: c.CampsiteAccessible ?? null,
          latitude: num(c.CampsiteLatitude) || null,
          longitude: num(c.CampsiteLongitude) || null,
          attributes: ridbAttrs(c.ATTRIBUTES),
          permitted_equipment: (c.PERMITTEDEQUIPMENT ?? []).map((e: J) => ({ name: e.EquipmentName, max_length_ft: num(e.MaxLength) })),
          image: ridbMedia(c.ENTITYMEDIA, 1)[0]?.url ?? null,
          url: `https://www.recreation.gov/camping/campsites/${c.CampsiteID}`,
        })),
      };
    },
  },
  {
    ...ridbBase,
    slug: "ridb.permits",
    name: "Recreation.gov permit entrances",
    summary: "Wilderness and trail permit entry points (e.g. Mt. Whitney, Boundary Waters): description, district, location, rules.",
    description: "Search permit entrances by keyword or list those of one facility. Returns entry type, district, town, coordinates, description and attributes such as parking and important information.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, facility_id: { type: "string" }, ...ridbPage },
    },
    example: { query: "whitney", limit: 3 },
    cacheTtl: 86400,
    async run(i) {
      const fid = str(i.facility_id);
      if (!fid && !str(i.query)) throw new UpstreamError("give query or facility_id");
      const r = await ridb(fid ? `facilities/${q(fid)}/permitentrances` : "permitentrances", { query: str(i.query), limit: Number(i.limit ?? 10), offset: Number(i.offset ?? 0) });
      return {
        total: r.METADATA?.RESULTS?.TOTAL_COUNT ?? null,
        permit_entrances: (r.RECDATA ?? []).map((p: J) => ({
          id: p.PermitEntranceID,
          name: p.PermitEntranceName,
          type: p.PermitEntranceType || null,
          facility_id: p.FacilityID,
          district: p.District || null,
          town: p.Town || null,
          accessible: p.PermitEntranceAccessible ?? null,
          latitude: num(p.Latitude) || null,
          longitude: num(p.Longitude) || null,
          description: clip(p.PermitEntranceDescription, 600),
          attributes: ridbAttrs(p.ATTRIBUTES),
          zones: (p.ZONES ?? []).map((z: J) => z.Name ?? z.ZoneName ?? z).slice(0, 20),
          url: `https://www.recreation.gov/permits/${p.FacilityID}`,
        })),
      };
    },
  },
  {
    ...ridbBase,
    slug: "ridb.tours",
    name: "Recreation.gov tours",
    summary: "Guided tours on US federal lands (caves, historic sites, dams): type, duration, accessibility, description.",
    description: "Search ticketed tours by keyword or list those of one facility (e.g. cave tours, solstice tours, museum tours).",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, facility_id: { type: "string" }, ...ridbPage },
    },
    example: { query: "cave", limit: 3 },
    cacheTtl: 86400,
    async run(i) {
      const fid = str(i.facility_id);
      if (!fid && !str(i.query)) throw new UpstreamError("give query or facility_id");
      const r = await ridb(fid ? `facilities/${q(fid)}/tours` : "tours", { query: str(i.query), limit: Number(i.limit ?? 10), offset: Number(i.offset ?? 0) });
      return {
        total: r.METADATA?.RESULTS?.TOTAL_COUNT ?? null,
        tours: (r.RECDATA ?? []).map((t: J) => ({
          id: t.TourID,
          name: t.TourName,
          type: t.TourType || null,
          facility_id: t.FacilityID,
          duration_minutes: num(t.TourDuration),
          accessible: t.TourAccessible ?? null,
          description: clip(t.TourDescription, 600),
          attributes: ridbAttrs(t.ATTRIBUTES),
          image: ridbMedia(t.ENTITYMEDIA, 1)[0]?.url ?? null,
          url: `https://www.recreation.gov/ticket/facility/${t.FacilityID}`,
        })),
      };
    },
  },
];

/* ======================================================================================
 * api.data.gov key: NREL (now developer.nlr.gov), OpenFEC, Congress.gov, Smithsonian, College Scorecard.
 * One key, 1,000 requests/hour shared across all of them (OpenFEC additionally caps at 60 per window).
 * ==================================================================================== */

const DATAGOV_LIMITS = "api.data.gov key: 1,000 requests/hour shared by every NREL, OpenFEC, Congress.gov, Smithsonian and College Scorecard tool.";
const dg = <T = J>(url: string, init: RequestInit & { timeoutMs?: number } = {}) => {
  const key = process.env.DATAGOV_API_KEY ?? "";
  return keyed<T>(`${url}${url.includes("?") ? "&" : "?"}api_key=${q(key)}`, key, init);
};

/* ---------- NREL ---------- */

const NREL = "https://developer.nlr.gov/api";
const nrelBase = {
  kind: "data" as const,
  category: "science",
  upstream: "NREL Developer Network (U.S. Dept. of Energy)",
  attribution: "Data: National Renewable Energy Laboratory (NREL) / U.S. Department of Energy, Alternative Fuels Data Center. Public U.S. government data.",
  requiresEnv: "DATAGOV_API_KEY",
  probe: { everyMinutes: 60 },
};

const STATION_STATUS: Record<string, string> = { E: "available", P: "planned", T: "temporarily unavailable" };
function station(s: J) {
  const units = (s.ev_charging_units ?? []).map((u: J) => ({
    network: u.network ?? null,
    level: u.charging_level ?? null,
    ports: num(u.port_count),
    connectors: Object.fromEntries(
      Object.entries(u.connectors ?? {})
        .filter(([, c]) => num((c as J)?.port_count))
        .map(([k, c]) => [k, { ports: num((c as J).port_count), power_kw: num((c as J).power_kw) }]),
    ),
  }));
  return {
    id: s.id,
    name: s.station_name,
    fuel_type: s.fuel_type_code,
    status: STATION_STATUS[s.status_code] ?? s.status_code ?? null,
    access: s.access_code ?? null,
    access_hours: s.access_days_time ?? null,
    restricted_access: s.restricted_access ?? null,
    address: [s.street_address, s.city, s.state, s.zip].filter(Boolean).join(", "),
    country: s.country ?? null,
    latitude: s.latitude,
    longitude: s.longitude,
    distance_miles: s.distance === undefined ? undefined : num(s.distance),
    phone: s.station_phone || null,
    facility_type: s.facility_type ?? null,
    ev:
      s.fuel_type_code === "ELEC"
        ? {
            network: s.ev_network ?? null,
            connector_types: s.ev_connector_types ?? [],
            level1_ports: num(s.ev_level1_evse_num),
            level2_ports: num(s.ev_level2_evse_num),
            dc_fast_ports: num(s.ev_dc_fast_num),
            pricing: s.ev_pricing ?? null,
            charging_units: units,
          }
        : undefined,
    fuel_details:
      s.fuel_type_code === "ELEC"
        ? undefined
        : Object.fromEntries(
            Object.entries(s).filter(([k, v]) => /^(cng|lng|lpg|hy|bd|e85|rd|ng)_/.test(k) && v !== null && !k.endsWith("_fr")),
          ),
    cards_accepted: s.cards_accepted ?? null,
    open_date: s.open_date ?? null,
    expected_date: s.expected_date ?? null,
    last_confirmed: s.date_last_confirmed ?? null,
    updated_at: s.updated_at ?? null,
  };
}

const NREL_TOOLS: BuiltinTool[] = [
  {
    ...nrelBase,
    slug: "nrel.fuel_stations",
    name: "EV charging and alternative fuel stations",
    summary: "EV chargers and alt-fuel stations (hydrogen, CNG, LNG, propane, E85, biodiesel) near a point, along a route, or in a US state.",
    description:
      "US Dept. of Energy AFDC station locator (US and Canada). Near a latitude/longitude or place, along a route of lat,lon points, or by state/ZIP. Filter by fuel, EV connector, EV network, charging level, access. Returns ports, connector power, pricing and hours. Use id for one station.",
    inputSchema: {
      type: "object",
      properties: {
        ...latLonFields,
        radius: { type: "number", minimum: 0.1, maximum: 500, default: 5, description: "Miles (point search) or corridor width (route search)" },
        route: { type: "array", description: 'Route as ["lat,lon", "lat,lon", ...] (at least 2 points)' },
        state: { type: "string", description: "Two-letter state or province code (list mode)" },
        zip: { type: "string", description: "ZIP code (list mode)" },
        id: { type: "integer", description: "One station by id" },
        fuel_type: { type: "string", default: "ELEC", description: "Comma list: ELEC, HY, CNG, LNG, LPG, E85, BD, RD, or all" },
        ev_connector_type: { type: "string", description: "Comma list: J1772, J1772COMBO, CHADEMO, TESLA, NEMA515, NEMA520, NEMA1450" },
        ev_network: { type: "string", description: "e.g. Tesla, ChargePoint Network, Electrify America, EVgo" },
        ev_charging_level: { type: "string", enum: ["1", "2", "dc_fast", "all"], default: "all" },
        access: { type: "string", enum: ["public", "private", "all"], default: "public" },
        country: { type: "string", enum: ["US", "CA", "all"], default: "all" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    example: { place: "Denver, Colorado", fuel_type: "ELEC", ev_charging_level: "dc_fast", limit: 3 },
    cacheTtl: 3600,
    limits: `${DATAGOV_LIMITS} Address/location text search was retired by NREL; places are geocoded via OpenStreetMap instead.`,
    async run(i) {
      if (i.id !== undefined) {
        const r = await dg(`${NREL}/alt-fuel-stations/v1/${Number(i.id)}.json`);
        return { station: station(r.alt_fuel_station), url: `https://afdc.energy.gov/stations#/station/${Number(i.id)}` };
      }
      const filters = {
        fuel_type: str(i.fuel_type) ?? "ELEC",
        ev_connector_type: str(i.ev_connector_type),
        ev_network: str(i.ev_network),
        ev_charging_level: i.ev_charging_level === "all" ? undefined : str(i.ev_charging_level),
        access: i.access === "all" ? undefined : (str(i.access) ?? "public"),
        country: i.country === "all" ? "all" : str(i.country),
        status: "E",
        limit: Number(i.limit ?? 10),
      };
      let r: J;
      let mode: string;
      if (Array.isArray(i.route) && i.route.length) {
        const pts = i.route.map((p) => String(p).split(",").map((x) => Number(x.trim())));
        if (pts.length < 2 || pts.some((p) => p.length !== 2 || p.some((x) => !Number.isFinite(x)))) throw new UpstreamError('route must be at least 2 "lat,lon" strings');
        mode = "route";
        r = await dg(`${NREL}/alt-fuel-stations/v1/nearby-route.json?${qs({ ...filters, route: `LINESTRING(${pts.map(([la, lo]) => `${lo} ${la}`).join(", ")})`, distance: Number(i.radius ?? 5) })}`);
      } else if (str(i.state) || str(i.zip)) {
        mode = "area";
        r = await dg(`${NREL}/alt-fuel-stations/v1.json?${qs({ ...filters, state: str(i.state)?.toUpperCase(), zip: str(i.zip) })}`);
      } else {
        const p = await point(i);
        mode = "nearest";
        r = await dg(`${NREL}/alt-fuel-stations/v1/nearest.json?${qs({ ...filters, latitude: p.lat, longitude: p.lon, radius: Number(i.radius ?? 5) })}`);
        r.place = p.place;
      }
      return {
        mode,
        place: r.place ?? null,
        total: r.total_results ?? null,
        stations: (r.fuel_stations ?? []).map(station),
        station_locator: "https://afdc.energy.gov/stations",
      };
    },
  },
  {
    ...nrelBase,
    slug: "nrel.solar_resource",
    name: "Solar resource",
    summary: "Average solar irradiance (DNI, GHI, tilt-at-latitude) by month for a location, in kWh/m²/day.",
    description: "NREL solar resource data for a latitude/longitude or place: direct normal (DNI), global horizontal (GHI) and latitude-tilt irradiance, annual and monthly averages. Mainly US coverage.",
    inputSchema: { type: "object", properties: { ...latLonFields } },
    example: { place: "Phoenix, Arizona" },
    cacheTtl: 2592000,
    limits: DATAGOV_LIMITS,
    async run(i) {
      const p = await point(i);
      const r = await dg(`${NREL}/solar/solar_resource/v1.json?lat=${p.lat}&lon=${p.lon}`);
      if (r.errors?.length) throw new UpstreamError(r.errors.join("; "));
      const o = r.outputs ?? {};
      if (typeof o.avg_dni !== "object") throw new UpstreamError("no solar resource data for this location (coverage is mainly the US)");
      return {
        latitude: p.lat,
        longitude: p.lon,
        place: p.place,
        unit: "kWh/m2/day",
        dni: o.avg_dni,
        ghi: o.avg_ghi,
        lat_tilt: o.avg_lat_tilt,
        sources: r.metadata?.sources ?? [],
      };
    },
  },
  {
    ...nrelBase,
    slug: "nrel.pvwatts",
    name: "Solar panel production estimate (PVWatts)",
    summary: "Estimated yearly and monthly electricity output of a rooftop or ground solar PV system anywhere NREL has weather data.",
    description:
      "NREL PVWatts v8. Give a location and system specs (kW DC size, tilt, azimuth, array and module type, losses). Returns annual and monthly AC kWh, capacity factor and solar radiation, plus the weather station used.",
    inputSchema: {
      type: "object",
      properties: {
        ...latLonFields,
        system_capacity_kw: { type: "number", minimum: 0.05, maximum: 500000, default: 5 },
        tilt: { type: "number", minimum: 0, maximum: 90, default: 20 },
        azimuth: { type: "number", minimum: 0, maximum: 359.9, default: 180, description: "180 = facing south" },
        array_type: { type: "integer", enum: [0, 1, 2, 3, 4], default: 1, description: "0 fixed open rack, 1 fixed roof mount, 2 1-axis, 3 1-axis backtracking, 4 2-axis" },
        module_type: { type: "integer", enum: [0, 1, 2], default: 0, description: "0 standard, 1 premium, 2 thin film" },
        losses: { type: "number", minimum: -5, maximum: 99, default: 14, description: "System losses %" },
      },
    },
    example: { place: "Austin, Texas", system_capacity_kw: 6 },
    cacheTtl: 2592000,
    limits: DATAGOV_LIMITS,
    async run(i) {
      const p = await point(i);
      const r = await dg(
        `${NREL}/pvwatts/v8.json?${qs({ lat: p.lat, lon: p.lon, system_capacity: i.system_capacity_kw ?? 5, tilt: i.tilt ?? 20, azimuth: i.azimuth ?? 180, array_type: i.array_type ?? 1, module_type: i.module_type ?? 0, losses: i.losses ?? 14 })}`,
      );
      if (r.errors?.length) throw new UpstreamError(r.errors.join("; "));
      const o = r.outputs;
      const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
      return {
        latitude: p.lat,
        longitude: p.lon,
        place: p.place,
        inputs: r.inputs,
        ac_annual_kwh: Math.round(o.ac_annual),
        capacity_factor_pct: o.capacity_factor,
        solar_radiation_annual_kwh_m2_day: o.solrad_annual,
        monthly: months.map((m, k) => ({ month: m, ac_kwh: Math.round(o.ac_monthly[k]), solar_radiation_kwh_m2_day: o.solrad_monthly[k] })),
        weather_station: {
          city: r.station_info?.city || null,
          state: r.station_info?.state || null,
          country: r.station_info?.country || null,
          distance_m: r.station_info?.distance ?? null,
          source: r.station_info?.weather_data_source ?? null,
        },
        warnings: r.warnings ?? [],
      };
    },
  },
  {
    ...nrelBase,
    slug: "nrel.utility_rates",
    name: "US electric utility rates",
    summary: "Electric utility serving a US location and its average residential, commercial and industrial price per kWh.",
    description: "NREL utility rate lookup by latitude/longitude or place. Averages come from a dated EIA/Ventyx dataset (see source); use for estimates, not bills.",
    inputSchema: { type: "object", properties: { ...latLonFields } },
    example: { place: "Boulder, Colorado" },
    cacheTtl: 2592000,
    limits: `${DATAGOV_LIMITS} Rates are averages from an older dataset (source year returned).`,
    async run(i) {
      const p = await point(i);
      const r = await dg(`${NREL}/utility_rates/v3.json?lat=${p.lat}&lon=${p.lon}`);
      if (r.errors?.length) throw new UpstreamError(r.errors.join("; "));
      const o = r.outputs ?? {};
      if (!o.utility_name || o.utility_name === "no data") throw new UpstreamError("no utility data for this location (US only)");
      return {
        latitude: p.lat,
        longitude: p.lon,
        place: p.place,
        utility: o.utility_name,
        other_utilities: (o.utility_info ?? []).map((u: J) => u.utility_name).filter((n: string) => n !== o.utility_name),
        usd_per_kwh: { residential: num(o.residential), commercial: num(o.commercial), industrial: num(o.industrial) },
        source: r.metadata?.sources ?? [],
      };
    },
  },
  {
    ...nrelBase,
    slug: "nrel.ev_laws",
    name: "Clean vehicle incentives and laws",
    summary: "US federal and state incentives, tax credits, rebates and laws for EVs, hydrogen and alternative fuels.",
    description:
      "AFDC Laws and Incentives database. Filter by jurisdiction (US for federal, or a state code), technology (ELEC, HY, NG, LPG, ETH, BIOD, RD, HEV, PHEV...), incentive type (GNT grants, TAX tax incentives, LOANS, RBATE rebates, EXEM exemptions, TOU time-of-use, OTHER) and keyword.",
    inputSchema: {
      type: "object",
      properties: {
        jurisdiction: { type: "string", description: "US (federal) or a two-letter state code", default: "US" },
        technology: { type: "string", description: "Comma list, e.g. ELEC,PHEV" },
        incentive_type: { type: "string", description: "Comma list: GNT, TAX, LOANS, RBATE, EXEM, TOU, OTHER" },
        keyword: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    example: { jurisdiction: "CA", technology: "ELEC", incentive_type: "RBATE", limit: 3 },
    cacheTtl: 86400,
    limits: DATAGOV_LIMITS,
    async run(i) {
      const r = await dg(
        `${NREL}/transportation-incentives-laws/v1.json?${qs({ jurisdiction: str(i.jurisdiction)?.toUpperCase() ?? "US", technology: str(i.technology)?.toUpperCase(), incentive_type: str(i.incentive_type)?.toUpperCase(), keyword: str(i.keyword), limit: Number(i.limit ?? 10) })}`,
      );
      return {
        total: r.metadata?.total ?? null,
        laws: (r.result ?? []).map((l: J) => ({
          id: l.id,
          jurisdiction: l.state,
          title: l.title,
          type: l.type,
          status: l.status ?? null,
          technologies: l.technology_titles ?? [],
          categories: (l.categories ?? []).map((c: J) => c.title),
          enacted: l.enacted_date ? String(l.enacted_date).slice(0, 10) : null,
          amended: l.amended_date ? String(l.amended_date).slice(0, 10) : null,
          text: clip(l.plaintext ?? l.text, 900),
          references: (l.references ?? []).slice(0, 5).map((x: J) => ({ description: x.description, url: x.url })),
          url: `https://afdc.energy.gov/laws/${l.id}`,
        })),
      };
    },
  },
];

/* ---------- OpenFEC ---------- */

const FEC = "https://api.open.fec.gov/v1";
const fecBase = {
  kind: "data" as const,
  category: "gov",
  upstream: "OpenFEC (Federal Election Commission)",
  attribution: "Data: U.S. Federal Election Commission, OpenFEC API (public domain). FEC rules bar using individual contributor names for soliciting contributions or commercial purposes.",
  requiresEnv: "DATAGOV_API_KEY",
  probe: { everyMinutes: 60 },
  limits: `${DATAGOV_LIMITS} OpenFEC also reports a 60-request window per key. Itemized transactions return the first page only (keyset paging is not exposed).`,
};
const currentCycle = () => {
  const y = new Date().getUTCFullYear();
  return y % 2 === 0 ? y : y + 1;
};
const fecDate = (v: unknown) => (v ? String(v).slice(0, 10) : null);
const fecFields = {
  cycle: { type: "integer", minimum: 1980, maximum: 2030, description: "Two-year cycle (even year). Default: current cycle" } as FieldSchema,
  limit: { type: "integer", minimum: 1, maximum: 100, default: 10 } as FieldSchema,
};
const fecCandidate = (c: J) => ({
  candidate_id: c.candidate_id,
  name: c.name,
  party: c.party_full ?? c.party ?? null,
  office: c.office_full ?? c.office ?? null,
  state: c.state ?? null,
  district: c.district && c.district !== "00" ? c.district : null,
  incumbent_challenge: c.incumbent_challenge_full ?? null,
  status: c.candidate_status ?? null,
  election_years: c.election_years ?? [],
  active_through: c.active_through ?? null,
  first_file_date: fecDate(c.first_file_date),
  last_file_date: fecDate(c.last_file_date),
  url: `https://www.fec.gov/data/candidate/${c.candidate_id}/`,
});
const fecTotals = (t: J) => ({
  cycle: t.cycle ?? null,
  election_year: t.candidate_election_year ?? null,
  coverage: { start: fecDate(t.coverage_start_date), end: fecDate(t.coverage_end_date) },
  receipts: num(t.receipts),
  disbursements: num(t.disbursements),
  cash_on_hand_end: num(t.last_cash_on_hand_end_period ?? t.cash_on_hand_end_period),
  debts_owed: num(t.last_debts_owed_by_committee ?? t.debts_owed_by_committee),
  individual_contributions: num(t.individual_contributions),
  individual_itemized: num(t.individual_itemized_contributions),
  individual_unitemized: num(t.individual_unitemized_contributions),
  pac_contributions: num(t.other_political_committee_contributions),
  party_contributions: num(t.political_party_committee_contributions),
  candidate_contribution: num(t.candidate_contribution),
  loans: num(t.loans ?? t.loans_received),
  independent_expenditures: num(t.independent_expenditures),
  operating_expenditures: num(t.operating_expenditures),
});
async function fecCandidateId(v: string): Promise<string> {
  const s = v.trim().toUpperCase();
  if (/^[HSP][0-9A-Z]{8}$/.test(s)) return s;
  const r = await dg(`${FEC}/names/candidates/?q=${q(v.trim())}`);
  const hit = r.results?.[0];
  if (!hit) throw new UpstreamError(`no FEC candidate matches "${v}"`);
  return hit.id;
}
async function fecCommitteeId(v: string): Promise<string> {
  const s = v.trim().toUpperCase();
  if (/^C\d{8}$/.test(s)) return s;
  const r = await dg(`${FEC}/names/committees/?q=${q(v.trim())}`);
  const hit = r.results?.[0];
  if (!hit) throw new UpstreamError(`no FEC committee matches "${v}"`);
  return hit.id;
}

const FEC_TOOLS: BuiltinTool[] = [
  {
    ...fecBase,
    slug: "fec.candidates",
    name: "FEC candidate search",
    summary: "Find US federal candidates (President, Senate, House) by name, state, office, party or cycle; or rank them by money raised.",
    description:
      "Search FEC candidate records. With rank_by_receipts=true, returns candidates of one election year (and optional office/state) ordered by total receipts, with receipts, spending and cash on hand.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        state: { type: "string", description: "Two-letter state" },
        office: { type: "string", enum: ["H", "S", "P"], description: "H House, S Senate, P President" },
        party: { type: "string", description: "Party code, e.g. DEM, REP, LIB, GRE, IND" },
        cycle: fecFields.cycle,
        district: { type: "string", description: "House district, e.g. 14" },
        rank_by_receipts: { type: "boolean", default: false },
        limit: fecFields.limit,
      },
    },
    example: { office: "S", state: "VT", cycle: 2024, limit: 5 },
    cacheTtl: 21600,
    async run(i) {
      if (i.rank_by_receipts) {
        const r = await dg(
          `${FEC}/candidates/totals/?${qs({ election_year: i.cycle ?? currentCycle(), office: str(i.office), state: str(i.state)?.toUpperCase(), party: str(i.party)?.toUpperCase(), district: str(i.district), sort: "-receipts", per_page: Number(i.limit ?? 10), is_active_candidate: "true" })}`,
        );
        return {
          total: r.pagination?.count ?? null,
          candidates: (r.results ?? []).map((c: J) => ({
            ...fecCandidate(c),
            receipts: num(c.receipts),
            disbursements: num(c.disbursements),
            cash_on_hand_end: num(c.cash_on_hand_end_period),
            debts_owed: num(c.debts_owed_by_committee),
            coverage_end: fecDate(c.coverage_end_date),
          })),
        };
      }
      if (!str(i.name) && !str(i.state) && !str(i.office)) throw new UpstreamError("give name, state or office");
      const r = await dg(
        `${FEC}/candidates/search/?${qs({ q: str(i.name), state: str(i.state)?.toUpperCase(), office: str(i.office), party: str(i.party)?.toUpperCase(), cycle: i.cycle, district: str(i.district), per_page: Number(i.limit ?? 10), sort: "-first_file_date" })}`,
      );
      return { total: r.pagination?.count ?? null, candidates: (r.results ?? []).map(fecCandidate) };
    },
  },
  {
    ...fecBase,
    slug: "fec.candidate",
    name: "FEC candidate profile and money totals",
    summary: "One federal candidate: profile, campaign committees and per-cycle totals (raised, spent, cash on hand, debts, sources).",
    description: "Give an FEC candidate id (e.g. S4VT00033) or a name. Returns profile, principal and authorized committees, and financial totals for the latest cycles.",
    inputSchema: {
      type: "object",
      properties: { candidate: { type: "string", description: "FEC candidate id or name" }, cycles: { type: "integer", minimum: 1, maximum: 10, default: 3 } },
      required: ["candidate"],
    },
    example: { candidate: "S4VT00033", cycles: 2 },
    cacheTtl: 21600,
    async run(i) {
      const id = await fecCandidateId(String(i.candidate));
      const [c, t, cm] = await Promise.all([
        dg(`${FEC}/candidate/${id}/`),
        dg(`${FEC}/candidate/${id}/totals/?per_page=${Number(i.cycles ?? 3)}&sort=-cycle&election_full=false`),
        dg(`${FEC}/candidate/${id}/committees/?per_page=10`),
      ]);
      const p = c.results?.[0];
      if (!p) throw new UpstreamError("not found");
      return {
        ...fecCandidate(p),
        address: [p.address_city, p.address_state].filter(Boolean).join(", ") || null,
        committees: (cm.results ?? []).map((x: J) => ({ committee_id: x.committee_id, name: x.name, designation: x.designation_full, type: x.committee_type_full })),
        totals: (t.results ?? []).map(fecTotals),
      };
    },
  },
  {
    ...fecBase,
    slug: "fec.committees",
    name: "FEC committee search and profile",
    summary: "Find PACs, super PACs, party and campaign committees; or get one committee's profile and per-cycle money totals.",
    description:
      "Without committee: search by name, state, committee type (P presidential, H House, S Senate, N PAC, Q qualified PAC, O super PAC, V/W hybrid, X/Y party, I independent expenditor) and party. With committee (id or name): profile plus totals by cycle.",
    inputSchema: {
      type: "object",
      properties: {
        committee: { type: "string", description: "FEC committee id (C00...) or name, for one profile" },
        name: { type: "string", description: "Search text" },
        state: { type: "string" },
        committee_type: { type: "string" },
        party: { type: "string" },
        cycle: fecFields.cycle,
        limit: fecFields.limit,
      },
    },
    example: { committee: "C00401224" },
    cacheTtl: 21600,
    async run(i) {
      if (str(i.committee)) {
        const id = await fecCommitteeId(String(i.committee));
        const [c, t] = await Promise.all([dg(`${FEC}/committee/${id}/`), dg(`${FEC}/committee/${id}/totals/?per_page=3&sort=-cycle`)]);
        const p = c.results?.[0];
        if (!p) throw new UpstreamError("not found");
        return {
          committee_id: p.committee_id,
          name: p.name,
          type: p.committee_type_full,
          designation: p.designation_full,
          party: p.party_full ?? null,
          state: p.state ?? null,
          organization_type: p.organization_type_full ?? null,
          treasurer: p.treasurer_name ?? null,
          filing_frequency: p.filing_frequency ?? null,
          candidate_ids: p.candidate_ids ?? [],
          cycles: p.cycles ?? [],
          first_file_date: fecDate(p.first_file_date),
          last_file_date: fecDate(p.last_file_date),
          website: p.website ?? null,
          url: `https://www.fec.gov/data/committee/${p.committee_id}/`,
          totals: (t.results ?? []).map((x: J) => ({
            ...fecTotals(x),
            contributions_to_candidates: num(x.contributions_to_candidates ?? x.fed_candidate_contribution_refunds),
          })),
        };
      }
      if (!str(i.name) && !str(i.state) && !str(i.committee_type)) throw new UpstreamError("give committee, name, state or committee_type");
      const r = await dg(
        `${FEC}/committees/?${qs({ q: str(i.name), state: str(i.state)?.toUpperCase(), committee_type: str(i.committee_type)?.toUpperCase(), party: str(i.party)?.toUpperCase(), cycle: i.cycle, per_page: Number(i.limit ?? 10), sort: "-last_file_date" })}`,
      );
      return {
        total: r.pagination?.count ?? null,
        committees: (r.results ?? []).map((p: J) => ({
          committee_id: p.committee_id,
          name: p.name,
          type: p.committee_type_full,
          designation: p.designation_full,
          party: p.party_full ?? null,
          state: p.state ?? null,
          treasurer: p.treasurer_name ?? null,
          last_file_date: fecDate(p.last_file_date),
          url: `https://www.fec.gov/data/committee/${p.committee_id}/`,
        })),
      };
    },
  },
  {
    ...fecBase,
    slug: "fec.contributions",
    name: "FEC itemized contributions",
    summary: "Itemized contributions (Schedule A) to federal committees: who gave, employer, occupation, amount, date.",
    description:
      "Filter by recipient committee, contributor name, city, state, employer, occupation, amount range and dates within one two-year period. Newest or largest first. Use for research and journalism only (FEC rules ban using contributor names for solicitation).",
    inputSchema: {
      type: "object",
      properties: {
        committee: { type: "string", description: "Recipient committee id or name" },
        contributor_name: { type: "string" },
        contributor_city: { type: "string" },
        contributor_state: { type: "string" },
        contributor_employer: { type: "string" },
        contributor_occupation: { type: "string" },
        min_amount: { type: "number" },
        max_amount: { type: "number" },
        min_date: { type: "string", description: "YYYY-MM-DD" },
        max_date: { type: "string", description: "YYYY-MM-DD" },
        cycle: fecFields.cycle,
        sort: { type: "string", enum: ["newest", "largest"], default: "newest" },
        limit: fecFields.limit,
      },
    },
    example: { committee: "C00411330", min_amount: 1000, cycle: 2024, sort: "largest", limit: 3 },
    cacheTtl: 21600,
    async run(i) {
      const cid = str(i.committee) ? await fecCommitteeId(String(i.committee)) : undefined;
      if (!cid && !str(i.contributor_name) && !str(i.contributor_employer)) throw new UpstreamError("give committee, contributor_name or contributor_employer");
      const r = await dg(
        `${FEC}/schedules/schedule_a/?${qs({
          committee_id: cid,
          contributor_name: str(i.contributor_name),
          contributor_city: str(i.contributor_city),
          contributor_state: str(i.contributor_state)?.toUpperCase(),
          contributor_employer: str(i.contributor_employer),
          contributor_occupation: str(i.contributor_occupation),
          min_amount: i.min_amount,
          max_amount: i.max_amount,
          min_date: str(i.min_date),
          max_date: str(i.max_date),
          two_year_transaction_period: i.cycle ?? currentCycle(),
          sort: i.sort === "largest" ? "-contribution_receipt_amount" : "-contribution_receipt_date",
          per_page: Number(i.limit ?? 10),
          is_individual: cid ? undefined : "true",
        })}`,
        { timeoutMs: 25_000 },
      );
      return {
        total_estimate: r.pagination?.count ?? null,
        contributions: (r.results ?? []).map((x: J) => ({
          date: fecDate(x.contribution_receipt_date),
          amount: num(x.contribution_receipt_amount),
          contributor: x.contributor_name,
          entity_type: x.entity_type_desc ?? null,
          city: x.contributor_city ?? null,
          state: x.contributor_state ?? null,
          employer: x.contributor_employer ?? null,
          occupation: x.contributor_occupation ?? null,
          recipient: { committee_id: x.committee_id, name: x.committee?.name ?? null },
          receipt_type: x.receipt_type_full ?? null,
          memo: x.memo_text ?? null,
          aggregate_ytd: num(x.contributor_aggregate_ytd),
          filing_pdf: x.pdf_url ?? null,
        })),
      };
    },
  },
  {
    ...fecBase,
    slug: "fec.disbursements",
    name: "FEC itemized spending",
    summary: "Itemized disbursements (Schedule B) by federal committees: payee, purpose, amount, date.",
    description: "What campaigns and PACs spend money on. Filter by spending committee, recipient name or state, purpose text, amount and dates within one two-year period.",
    inputSchema: {
      type: "object",
      properties: {
        committee: { type: "string", description: "Spending committee id or name" },
        recipient_name: { type: "string" },
        recipient_state: { type: "string" },
        description: { type: "string", description: "Purpose text, e.g. advertising, polling" },
        min_amount: { type: "number" },
        min_date: { type: "string" },
        max_date: { type: "string" },
        cycle: fecFields.cycle,
        sort: { type: "string", enum: ["newest", "largest"], default: "newest" },
        limit: fecFields.limit,
      },
    },
    example: { committee: "C00411330", cycle: 2024, sort: "largest", limit: 3 },
    cacheTtl: 21600,
    async run(i) {
      const cid = str(i.committee) ? await fecCommitteeId(String(i.committee)) : undefined;
      if (!cid && !str(i.recipient_name)) throw new UpstreamError("give committee or recipient_name");
      const r = await dg(
        `${FEC}/schedules/schedule_b/?${qs({
          committee_id: cid,
          recipient_name: str(i.recipient_name),
          recipient_state: str(i.recipient_state)?.toUpperCase(),
          disbursement_description: str(i.description),
          min_amount: i.min_amount,
          min_date: str(i.min_date),
          max_date: str(i.max_date),
          two_year_transaction_period: i.cycle ?? currentCycle(),
          sort: i.sort === "largest" ? "-disbursement_amount" : "-disbursement_date",
          per_page: Number(i.limit ?? 10),
        })}`,
        { timeoutMs: 25_000 },
      );
      return {
        total_estimate: r.pagination?.count ?? null,
        disbursements: (r.results ?? []).map((x: J) => ({
          date: fecDate(x.disbursement_date),
          amount: num(x.disbursement_amount),
          recipient: x.recipient_name,
          recipient_city: x.recipient_city ?? null,
          recipient_state: x.recipient_state ?? null,
          purpose: x.disbursement_description ?? null,
          category: x.disbursement_purpose_category ?? null,
          committee: { committee_id: x.committee_id, name: x.committee?.name ?? null },
          memo: x.memo_text ?? null,
          filing_pdf: x.pdf_url ?? null,
        })),
      };
    },
  },
  {
    ...fecBase,
    slug: "fec.independent_expenditures",
    name: "FEC independent expenditures",
    summary: "Outside spending (Schedule E) for or against federal candidates by super PACs and other groups.",
    description: "Filter by candidate (id or name), spending committee, support or oppose, amount and cycle. Newest or largest first.",
    inputSchema: {
      type: "object",
      properties: {
        candidate: { type: "string", description: "Candidate id or name" },
        committee: { type: "string", description: "Spender committee id or name" },
        support_oppose: { type: "string", enum: ["S", "O"] },
        min_amount: { type: "number" },
        cycle: fecFields.cycle,
        sort: { type: "string", enum: ["newest", "largest"], default: "newest" },
        limit: fecFields.limit,
      },
    },
    example: { candidate: "S4OH00192", cycle: 2024, sort: "largest", limit: 3 },
    cacheTtl: 21600,
    async run(i) {
      const cand = str(i.candidate) ? await fecCandidateId(String(i.candidate)) : undefined;
      const cid = str(i.committee) ? await fecCommitteeId(String(i.committee)) : undefined;
      const r = await dg(
        `${FEC}/schedules/schedule_e/?${qs({
          candidate_id: cand,
          committee_id: cid,
          support_oppose_indicator: str(i.support_oppose),
          min_amount: i.min_amount,
          cycle: i.cycle ?? currentCycle(),
          sort: i.sort === "largest" ? "-expenditure_amount" : "-expenditure_date",
          per_page: Number(i.limit ?? 10),
        })}`,
        { timeoutMs: 25_000 },
      );
      return {
        total_estimate: r.pagination?.count ?? null,
        expenditures: (r.results ?? []).map((x: J) => ({
          date: fecDate(x.expenditure_date ?? x.dissemination_date),
          amount: num(x.expenditure_amount),
          support_oppose: x.support_oppose_indicator === "S" ? "support" : x.support_oppose_indicator === "O" ? "oppose" : null,
          candidate: x.candidate_name ?? null,
          candidate_id: x.candidate_id ?? null,
          candidate_office: x.candidate_office ?? null,
          candidate_party: x.candidate_party ?? null,
          spender: { committee_id: x.committee_id, name: x.committee?.name ?? null },
          payee: x.payee_name ?? null,
          purpose: x.expenditure_description ?? null,
          filing_pdf: x.pdf_url ?? null,
        })),
      };
    },
  },
  {
    ...fecBase,
    slug: "fec.receipts_breakdown",
    name: "FEC fundraising breakdown",
    summary: "Where a candidate's or committee's itemized money comes from: by state, by donation size, by employer or occupation.",
    description: "by=state or size work for a candidate or committee; by=employer or occupation need a committee (use the candidate's principal campaign committee). Totals for one two-year cycle.",
    inputSchema: {
      type: "object",
      properties: {
        by: { type: "string", enum: ["state", "size", "employer", "occupation"], default: "state" },
        candidate: { type: "string", description: "Candidate id or name" },
        committee: { type: "string", description: "Committee id or name" },
        cycle: fecFields.cycle,
        limit: { type: "integer", minimum: 1, maximum: 60, default: 20 },
      },
    },
    example: { by: "size", candidate: "S4VT00033", cycle: 2024 },
    cacheTtl: 86400,
    async run(i) {
      const by = String(i.by ?? "state");
      const cycle = i.cycle ?? currentCycle();
      const per = Number(i.limit ?? 20);
      let r: J;
      if (str(i.candidate) && (by === "state" || by === "size")) {
        const id = await fecCandidateId(String(i.candidate));
        r = await dg(`${FEC}/schedules/schedule_a/by_${by}/by_candidate/?${qs({ candidate_id: id, cycle, per_page: by === "state" ? 100 : per, election_full: "false" })}`);
      } else {
        if (!str(i.committee)) throw new UpstreamError(by === "employer" || by === "occupation" ? "by=employer/occupation needs committee" : "give candidate or committee");
        const id = await fecCommitteeId(String(i.committee));
        r = await dg(`${FEC}/schedules/schedule_a/by_${by}/?${qs({ committee_id: id, cycle, per_page: by === "state" ? 100 : per, sort: by === "size" ? undefined : "-total" })}`, { timeoutMs: 25_000 });
      }
      const SIZE: Record<string, string> = { "0": "$200 and under", "200": "$200.01-$499.99", "500": "$500-$999.99", "1000": "$1,000-$1,999.99", "2000": "$2,000 and over" };
      let rows = (r.results ?? []).map((x: J) => ({
        key: by === "size" ? (SIZE[String(x.size)] ?? String(x.size)) : by === "state" ? (x.state_full ?? x.state) : (x[by] ?? null),
        total: num(x.total),
        count: num(x.count),
      }));
      if (by === "state") rows = rows.sort((a: J, b: J) => (b.total ?? 0) - (a.total ?? 0)).slice(0, per);
      return { by, cycle, note: by === "size" ? "The $200-and-under bucket includes unitemized money, so its count is null." : undefined, rows };
    },
  },
  {
    ...fecBase,
    slug: "fec.elections",
    name: "FEC election races and dates",
    summary: "Money race for one federal election (candidates with raised, spent, cash) or upcoming federal election dates.",
    description: "mode=race: give office (house/senate/president), cycle and state (+ district for House). mode=dates: upcoming primaries, generals and runoffs, optionally for one state.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["race", "dates"], default: "race" },
        office: { type: "string", enum: ["house", "senate", "president"], default: "senate" },
        state: { type: "string" },
        district: { type: "string" },
        cycle: fecFields.cycle,
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    example: { mode: "race", office: "senate", state: "VT", cycle: 2024 },
    cacheTtl: 21600,
    async run(i) {
      if (i.mode === "dates") {
        const today = new Date().toISOString().slice(0, 10);
        const r = await dg(`${FEC}/election-dates/?${qs({ election_state: str(i.state)?.toUpperCase(), min_election_date: today, sort: "election_date", per_page: Number(i.limit ?? 10) })}`);
        return {
          dates: (r.results ?? []).map((d: J) => ({
            date: d.election_date,
            state: d.election_state,
            office: { H: "House", S: "Senate", P: "President" }[String(d.office_sought)] ?? d.office_sought,
            type: d.election_type_full,
            district: str(d.election_district) ?? null,
            party: d.election_party ?? null,
            notes: d.election_notes ?? null,
          })),
        };
      }
      const office = String(i.office ?? "senate");
      if (office !== "president" && !str(i.state)) throw new UpstreamError("give state for house/senate races");
      const r = await dg(
        `${FEC}/elections/?${qs({ office, state: office === "president" ? undefined : str(i.state)?.toUpperCase(), district: office === "house" ? (str(i.district) ?? "00").padStart(2, "0") : undefined, cycle: i.cycle ?? currentCycle(), per_page: Number(i.limit ?? 10), sort: "-total_receipts", election_full: "true" })}`,
      );
      return {
        office,
        state: str(i.state)?.toUpperCase() ?? null,
        cycle: i.cycle ?? currentCycle(),
        candidates: (r.results ?? []).map((c: J) => ({
          candidate_id: c.candidate_id,
          name: c.candidate_name,
          party: c.party_full ?? null,
          incumbent_challenge: c.incumbent_challenge_full ?? null,
          receipts: num(c.total_receipts),
          disbursements: num(c.total_disbursements),
          cash_on_hand_end: num(c.cash_on_hand_end_period),
          coverage_end: fecDate(c.coverage_end_date),
          campaign_committee: c.candidate_pcc_id ? { committee_id: c.candidate_pcc_id, name: c.candidate_pcc_name } : null,
        })),
      };
    },
  },
  {
    ...fecBase,
    slug: "fec.filings",
    name: "FEC filings",
    summary: "Reports filed with the FEC by a committee or candidate (F3 quarterly, F3X monthly, F24 IE notices...) with totals and PDF links.",
    description: "Newest first. Give a committee or candidate (id or name); optionally filter by form type such as F3, F3X, F3P, F24, F1.",
    inputSchema: {
      type: "object",
      properties: {
        committee: { type: "string" },
        candidate: { type: "string" },
        form_type: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    example: { committee: "C00411330", form_type: "F3", limit: 3 },
    cacheTtl: 21600,
    async run(i) {
      const cid = str(i.committee) ? await fecCommitteeId(String(i.committee)) : undefined;
      const cand = !cid && str(i.candidate) ? await fecCandidateId(String(i.candidate)) : undefined;
      if (!cid && !cand) throw new UpstreamError("give committee or candidate");
      const r = await dg(`${FEC}/filings/?${qs({ committee_id: cid, candidate_id: cand, form_type: str(i.form_type)?.toUpperCase(), sort: "-receipt_date", per_page: Number(i.limit ?? 10) })}`);
      return {
        total: r.pagination?.count ?? null,
        filings: (r.results ?? []).map((f: J) => ({
          form: f.form_type,
          description: f.document_description ?? null,
          received: fecDate(f.receipt_date),
          coverage: { start: fecDate(f.coverage_start_date), end: fecDate(f.coverage_end_date) },
          amendment: f.amendment_indicator ?? null,
          committee: f.committee_name ?? f.committee_id ?? null,
          receipts: num(f.total_receipts),
          disbursements: num(f.total_disbursements),
          cash_on_hand_end: num(f.cash_on_hand_end_period),
          debts_owed: num(f.debts_owed_by_committee),
          pdf: f.pdf_url ?? null,
          fec_url: f.fec_url ?? null,
        })),
      };
    },
  },
];

/* ---------- Congress.gov ---------- */

const CONGRESS = "https://api.congress.gov/v3";
const cg = (path: string, params: Record<string, unknown> = {}) => {
  const s = qs({ ...params, format: "json" });
  return dg(`${CONGRESS}/${path}?${s}`, { timeoutMs: 20_000 });
};
const congressNow = () => Math.floor((new Date().getUTCFullYear() - 1789) / 2) + 1;
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
const BILL_PATH: Record<string, string> = {
  hr: "house-bill",
  s: "senate-bill",
  hjres: "house-joint-resolution",
  sjres: "senate-joint-resolution",
  hconres: "house-concurrent-resolution",
  sconres: "senate-concurrent-resolution",
  hres: "house-resolution",
  sres: "senate-resolution",
};
const billWeb = (congress: number | string, type: string, number: number | string) =>
  `https://www.congress.gov/bill/${ordinal(Number(congress))}-congress/${BILL_PATH[String(type).toLowerCase()] ?? String(type).toLowerCase()}/${number}`;
const billRow = (b: J) => ({
  congress: b.congress,
  type: b.type,
  number: b.number,
  bill: `${b.type} ${b.number}`,
  title: b.title,
  origin_chamber: b.originChamber ?? null,
  introduced: b.introducedDate ?? null,
  latest_action: b.latestAction ? { date: b.latestAction.actionDate, text: b.latestAction.text } : null,
  laws: (b.laws ?? []).map((l: J) => `${l.type} ${l.number}`),
  updated: b.updateDateIncludingText ?? b.updateDate ?? null,
  url: billWeb(b.congress, b.type, b.number),
});
const cgBase = {
  kind: "data" as const,
  category: "gov",
  upstream: "Congress.gov API (Library of Congress)",
  attribution: "Data: Congress.gov API, Library of Congress (public domain).",
  requiresEnv: "DATAGOV_API_KEY",
  probe: { everyMinutes: 60 },
  limits: `${DATAGOV_LIMITS} Congress.gov has no keyword/full-text bill search in its API and no Senate roll-call votes (House votes only, 118th Congress onward).`,
};
const cgFields: Record<string, FieldSchema> = {
  congress: { type: "integer", minimum: 1, maximum: 130, description: "Congress number, default the current one" },
  limit: { type: "integer", minimum: 1, maximum: 100, default: 10 },
  offset: { type: "integer", minimum: 0, default: 0 },
};

const CONGRESS_TOOLS: BuiltinTool[] = [
  {
    ...cgBase,
    slug: "congress.bills",
    name: "Congress bills feed",
    summary: "Latest US bills and resolutions by update date, newly enacted public laws, or newest CRS bill summaries.",
    description:
      "mode=recent: bills by latest update (optionally one congress and bill type, date window). mode=laws: bills that became public law in a congress. mode=summaries: newest Congressional Research Service bill summaries. title_contains filters the fetched page client-side (the API has no keyword search).",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["recent", "laws", "summaries"], default: "recent" },
        congress: cgFields.congress,
        type: { type: "string", enum: Object.keys(BILL_PATH), description: "Bill type" },
        from_date: { type: "string", description: "YYYY-MM-DD, updated on/after" },
        to_date: { type: "string", description: "YYYY-MM-DD" },
        title_contains: { type: "string" },
        limit: cgFields.limit,
        offset: cgFields.offset,
      },
    },
    example: { mode: "laws", limit: 5 },
    cacheTtl: 3600,
    async run(i) {
      const congress = Number(i.congress ?? (i.mode === "recent" && !i.type ? 0 : congressNow())) || undefined;
      const want = str(i.title_contains)?.toLowerCase();
      const lim = want ? 250 : Number(i.limit ?? 10);
      const dates = {
        fromDateTime: str(i.from_date) ? `${str(i.from_date)}T00:00:00Z` : undefined,
        toDateTime: str(i.to_date) ? `${str(i.to_date)}T23:59:59Z` : undefined,
      };
      const keep = <T extends { title?: string }>(rows: T[]) => (want ? rows.filter((r) => String(r.title ?? "").toLowerCase().includes(want)) : rows).slice(0, Number(i.limit ?? 10));
      if (i.mode === "laws") {
        const r = await cg(`law/${congress ?? congressNow()}/pub`, { limit: lim, offset: i.offset });
        return { mode: "laws", congress: congress ?? congressNow(), total: r.pagination?.count ?? null, bills: keep((r.bills ?? []).map(billRow)) };
      }
      if (i.mode === "summaries") {
        const path = ["summaries", congress, str(i.type)?.toLowerCase()].filter(Boolean).join("/");
        const r = await cg(path, { limit: lim, offset: i.offset, sort: "updateDate+desc", ...dates });
        return {
          mode: "summaries",
          total: r.pagination?.count ?? null,
          summaries: keep(
            (r.summaries ?? []).map((s: J) => ({
              bill: `${s.bill?.type} ${s.bill?.number}`,
              congress: s.bill?.congress,
              title: s.bill?.title,
              action: { date: s.actionDate, description: s.actionDesc },
              version: s.versionCode ?? null,
              summary: clip(s.text, 1500),
              updated: s.updateDate ?? null,
              url: s.bill ? billWeb(s.bill.congress, s.bill.type, s.bill.number) : null,
            })),
          ),
        };
      }
      const path = ["bill", congress, str(i.type)?.toLowerCase()].filter(Boolean).join("/");
      const r = await cg(path, { limit: lim, offset: i.offset, sort: "updateDate+desc", ...dates });
      return { mode: "recent", total: r.pagination?.count ?? null, bills: keep((r.bills ?? []).map(billRow)) };
    },
  },
  {
    ...cgBase,
    slug: "congress.bill",
    name: "Congress bill details",
    summary: "One US bill: sponsor, status, policy area, CBO estimates, plus actions, summaries, text links, cosponsors, subjects, committees.",
    description:
      "Give congress, type (hr, s, hjres...) and number. include adds up to 4 sub-lists: actions, summaries, text, cosponsors, subjects, committees, related, amendments.",
    inputSchema: {
      type: "object",
      properties: {
        congress: cgFields.congress,
        type: { type: "string", enum: Object.keys(BILL_PATH) },
        number: { type: "integer", minimum: 1 },
        include: { type: "array", description: 'Any of "actions","summaries","text","cosponsors","subjects","committees","related","amendments" (max 4)', default: ["actions", "summaries", "text"] },
      },
      required: ["type", "number"],
    },
    example: { congress: 119, type: "hr", number: 1, include: ["actions", "text"] },
    cacheTtl: 21600,
    async run(i) {
      const congress = Number(i.congress ?? congressNow());
      const base = `bill/${congress}/${String(i.type).toLowerCase()}/${Number(i.number)}`;
      const inc = (Array.isArray(i.include) ? i.include : []).map(String).slice(0, 4);
      const sub: Record<string, string> = { actions: "actions", summaries: "summaries", text: "text", cosponsors: "cosponsors", subjects: "subjects", committees: "committees", related: "relatedbills", amendments: "amendments" };
      const [b, ...extra] = await Promise.all([cg(base), ...inc.map((k) => (sub[k] ? cg(`${base}/${sub[k]}`, { limit: 50 }).catch(() => null) : Promise.resolve(null)))]);
      const bill = b.bill;
      const out: Record<string, unknown> = {
        ...billRow(bill),
        policy_area: bill.policyArea?.name ?? null,
        sponsors: (bill.sponsors ?? []).map((s: J) => ({ bioguide_id: s.bioguideId, name: s.fullName, party: s.party, state: s.state })),
        cosponsor_count: bill.cosponsors?.count ?? 0,
        cbo_cost_estimates: (bill.cboCostEstimates ?? []).map((c: J) => ({ title: c.title, date: c.pubDate, url: c.url })),
        committee_reports: (bill.committeeReports ?? []).map((c: J) => c.citation),
        counts: { actions: bill.actions?.count ?? 0, amendments: bill.amendments?.count ?? 0, summaries: bill.summaries?.count ?? 0, text_versions: bill.textVersions?.count ?? 0, related_bills: bill.relatedBills?.count ?? 0 },
      };
      inc.forEach((k, n) => {
        const x: J = extra[n];
        if (!x) return;
        if (k === "actions") out.actions = (x.actions ?? []).map((a: J) => ({ date: a.actionDate, text: a.text, type: a.type ?? null, chamber: a.sourceSystem?.name ?? null }));
        if (k === "summaries") out.summaries = (x.summaries ?? []).slice(-2).map((s: J) => ({ date: s.actionDate, description: s.actionDesc, text: clip(s.text, 3000) }));
        if (k === "text")
          out.text_versions = (x.textVersions ?? []).map((t: J) => ({ type: t.type, date: t.date, formats: Object.fromEntries((t.formats ?? []).map((f: J) => [f.type, f.url])) }));
        if (k === "cosponsors") out.cosponsors = (x.cosponsors ?? []).map((c: J) => ({ bioguide_id: c.bioguideId, name: c.fullName, party: c.party, state: c.state, date: c.sponsorshipDate, original: c.isOriginalCosponsor }));
        if (k === "subjects") out.subjects = { policy_area: x.subjects?.policyArea?.name ?? null, terms: (x.subjects?.legislativeSubjects ?? []).map((s: J) => s.name) };
        if (k === "committees") out.committees = (x.committees ?? []).map((c: J) => ({ name: c.name, chamber: c.chamber, code: c.systemCode, activities: (c.activities ?? []).map((a: J) => `${a.name} ${String(a.date ?? "").slice(0, 10)}`) }));
        if (k === "related") out.related_bills = (x.relatedBills ?? []).map((r: J) => ({ bill: `${r.type} ${r.number}`, congress: r.congress, title: r.title, relationship: r.relationshipDetails?.map((d: J) => d.type) ?? [] }));
        if (k === "amendments") out.amendments = (x.amendments ?? []).map((a: J) => ({ amendment: `${a.type} ${a.number}`, description: a.description ?? a.purpose ?? null, latest_action: a.latestAction?.text ?? null }));
      });
      return out;
    },
  },
  {
    ...cgBase,
    slug: "congress.members",
    name: "Members of Congress",
    summary: "Current or past members of the US House and Senate by state and district, or one member's profile and bills.",
    description:
      "Without bioguide_id: list members (current by default) for a state (and House district). With bioguide_id: profile with terms, party history, office address, website, photo, and optionally their latest sponsored or cosponsored legislation.",
    inputSchema: {
      type: "object",
      properties: {
        state: { type: "string", description: "Two-letter state code" },
        district: { type: "integer", minimum: 0, maximum: 60 },
        current_only: { type: "boolean", default: true },
        bioguide_id: { type: "string", description: "e.g. S000033" },
        legislation: { type: "string", enum: ["none", "sponsored", "cosponsored"], default: "none" },
        limit: cgFields.limit,
      },
    },
    example: { state: "VT" },
    cacheTtl: 86400,
    async run(i) {
      const id = str(i.bioguide_id)?.toUpperCase();
      if (id) {
        const leg = i.legislation === "sponsored" ? "sponsored-legislation" : i.legislation === "cosponsored" ? "cosponsored-legislation" : null;
        const [m, l] = await Promise.all([cg(`member/${q(id)}`), leg ? cg(`member/${q(id)}/${leg}`, { limit: Number(i.limit ?? 10) }) : Promise.resolve(null)]);
        const x = m.member;
        const terms = x.terms ?? [];
        return {
          bioguide_id: x.bioguideId,
          name: x.directOrderName,
          party: x.partyHistory?.at(-1)?.partyName ?? null,
          state: x.state,
          district: x.district ?? terms.at(-1)?.district ?? null,
          current: x.currentMember ?? null,
          birth_year: x.birthYear ? Number(x.birthYear) : null,
          website: x.officialWebsiteUrl ?? null,
          office: x.addressInformation ? { address: x.addressInformation.officeAddress, phone: x.addressInformation.phoneNumber } : null,
          photo: x.depiction?.imageUrl ?? null,
          terms: terms.map((t: J) => ({ chamber: t.chamber, congress: t.congress, start: t.startYear, end: t.endYear ?? null, state: t.stateCode, district: t.district ?? null, party: t.partyName ?? null })),
          party_history: (x.partyHistory ?? []).map((p: J) => ({ party: p.partyName, since: p.startYear, until: p.endYear ?? null })),
          sponsored_count: x.sponsoredLegislation?.count ?? null,
          cosponsored_count: x.cosponsoredLegislation?.count ?? null,
          legislation: l
            ? (l.sponsoredLegislation ?? l.cosponsoredLegislation ?? []).map((b: J) => ({
                bill: b.type ? `${b.type} ${b.number}` : (b.amendmentNumber ? `amendment ${b.amendmentNumber}` : null),
                congress: b.congress,
                title: b.title ?? null,
                introduced: b.introducedDate ?? null,
                latest_action: b.latestAction?.text ?? null,
                url: b.type ? billWeb(b.congress, b.type, b.number) : null,
              }))
            : undefined,
          url: `https://www.congress.gov/member/${String(x.directOrderName ?? "").toLowerCase().replace(/[^a-z]+/g, "-")}/${x.bioguideId}`,
        };
      }
      const st = str(i.state)?.toUpperCase();
      const path = st ? (i.district !== undefined ? `member/${st}/${Number(i.district)}` : `member/${st}`) : "member";
      const r = await cg(path, { currentMember: i.current_only === false ? undefined : "true", limit: Number(i.limit ?? 10) * (st ? 3 : 1) });
      return {
        total: r.pagination?.count ?? null,
        members: (r.members ?? []).slice(0, st ? 60 : Number(i.limit ?? 10)).map((m: J) => {
          const t = m.terms?.item ?? [];
          return {
            bioguide_id: m.bioguideId,
            name: m.name,
            party: m.partyName,
            state: m.state,
            district: m.district ?? null,
            chamber: t.at(-1)?.chamber ?? null,
            since: t[0]?.startYear ?? null,
            photo: m.depiction?.imageUrl ?? null,
          };
        }),
      };
    },
  },
  {
    ...cgBase,
    slug: "congress.house_votes",
    name: "House roll-call votes",
    summary: "US House roll-call votes: result, question, bill, party tallies, and how each member voted.",
    description: "Without roll_call: latest votes of a congress/session. With roll_call: party totals and, if members=true, each member's vote (filter by state or party).",
    inputSchema: {
      type: "object",
      properties: {
        congress: cgFields.congress,
        session: { type: "integer", enum: [1, 2], description: "Default: current session" },
        roll_call: { type: "integer", minimum: 1 },
        members: { type: "boolean", default: false },
        state: { type: "string", description: "Filter member votes by state" },
        party: { type: "string", enum: ["R", "D", "I"] },
        limit: cgFields.limit,
      },
    },
    example: { congress: 119, session: 1, roll_call: 17 },
    cacheTtl: 21600,
    async run(i) {
      const congress = Number(i.congress ?? congressNow());
      const session = Number(i.session ?? (new Date().getUTCFullYear() % 2 === 1 ? 1 : 2));
      if (!i.roll_call) {
        const r = await cg(`house-vote/${congress}/${session}`, { limit: Number(i.limit ?? 10), sort: "updateDate+desc" });
        return {
          congress,
          session,
          votes: (r.houseRollCallVotes ?? []).map((v: J) => ({
            roll_call: v.rollCallNumber,
            date: v.startDate,
            result: v.result,
            vote_type: v.voteType,
            legislation: v.legislationType ? `${v.legislationType} ${v.legislationNumber}` : null,
            legislation_url: v.legislationUrl ?? null,
            source: v.sourceDataURL ?? null,
          })),
        };
      }
      const n = Number(i.roll_call);
      const [v, m] = await Promise.all([
        cg(`house-vote/${congress}/${session}/${n}`),
        i.members ? cg(`house-vote/${congress}/${session}/${n}/members`, { limit: 500 }) : Promise.resolve(null),
      ]);
      const x = v.houseRollCallVote;
      const st = str(i.state)?.toUpperCase();
      const pty = str(i.party)?.toUpperCase();
      return {
        congress,
        session,
        roll_call: x.rollCallNumber,
        date: x.startDate,
        question: x.voteQuestion,
        vote_type: x.voteType,
        result: x.result,
        legislation: x.legislationType ? `${x.legislationType} ${x.legislationNumber}` : null,
        legislation_url: x.legislationUrl ?? null,
        party_totals: (x.votePartyTotal ?? []).map((p: J) => ({ party: p.party?.name ?? p.voteParty, yea: p.yeaTotal, nay: p.nayTotal, present: p.presentTotal, not_voting: p.notVotingTotal })),
        member_votes: m
          ? (m.houseRollCallVoteMemberVotes?.results ?? [])
              .filter((r: J) => (!st || r.voteState === st) && (!pty || r.voteParty === pty))
              .map((r: J) => ({ bioguide_id: r.bioguideID, name: `${r.firstName} ${r.lastName}`, party: r.voteParty, state: r.voteState, vote: r.voteCast }))
          : undefined,
        source: x.sourceDataURL ?? null,
      };
    },
  },
  {
    ...cgBase,
    slug: "congress.committees",
    name: "Congressional committees",
    summary: "House, Senate and joint committees with subcommittees, or one committee's history and counts of bills and reports.",
    description: "Without code: list committees of a chamber. With code (system code like hsag00, ssfi00): details, subcommittees, history, website and counts.",
    inputSchema: {
      type: "object",
      properties: {
        chamber: { type: "string", enum: ["house", "senate", "joint"], default: "senate" },
        code: { type: "string", description: "Committee system code, e.g. ssfi00" },
        limit: { type: "integer", minimum: 1, maximum: 250, default: 50 },
      },
    },
    example: { chamber: "senate", code: "ssfi00" },
    cacheTtl: 86400,
    async run(i) {
      const chamber = String(i.chamber ?? "senate");
      const code = str(i.code)?.toLowerCase();
      if (code) {
        const r = await cg(`committee/${chamber}/${q(code)}`);
        const c = r.committee;
        return {
          code: c.systemCode,
          name: c.history?.[0]?.officialName ?? c.history?.[0]?.libraryOfCongressName ?? null,
          chamber,
          type: c.type ?? null,
          current: c.isCurrent ?? null,
          website: c.committeeWebsiteUrl ?? null,
          parent: c.parent ? { code: c.parent.systemCode, name: c.parent.name } : null,
          subcommittees: (c.subcommittees ?? []).map((s: J) => ({ code: s.systemCode, name: s.name })),
          history: (c.history ?? []).map((h: J) => ({ name: h.officialName ?? h.libraryOfCongressName, start: h.startDate ?? null, end: h.endDate ?? null })),
          counts: { bills: c.bills?.count ?? null, reports: c.reports?.count ?? null, nominations: c.nominations?.count ?? null, communications: c.communications?.count ?? null },
        };
      }
      const r = await cg(`committee/${chamber}`, { limit: Number(i.limit ?? 50) });
      return {
        chamber,
        committees: (r.committees ?? [])
          .filter((c: J) => !c.parent)
          .map((c: J) => ({ code: c.systemCode, name: c.name, type: c.committeeTypeCode, subcommittees: (c.subcommittees ?? []).map((s: J) => ({ code: s.systemCode, name: s.name })) })),
      };
    },
  },
  {
    ...cgBase,
    slug: "congress.nominations",
    name: "Presidential nominations and treaties",
    summary: "Presidential nominations sent to the Senate (judges, ambassadors, officers) and treaties, with status and actions.",
    description: "kind=nominations or treaties. Without number: newest of a congress. With number: details (nominees, positions, committee, latest actions; treaty parties and topic).",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["nominations", "treaties"], default: "nominations" },
        congress: cgFields.congress,
        number: { type: "integer", minimum: 1 },
        limit: cgFields.limit,
      },
    },
    example: { kind: "nominations", limit: 3 },
    cacheTtl: 21600,
    async run(i) {
      const congress = Number(i.congress ?? congressNow());
      if (i.kind === "treaties") {
        if (i.number) {
          const r = await cg(`treaty/${congress}/${Number(i.number)}`);
          const t = (Array.isArray(r.treaty) ? r.treaty[0] : r.treaty) ?? {};
          return {
            congress_received: t.congressReceived,
            number: t.number,
            topic: t.topic ?? null,
            title: t.titles?.find((x: J) => /formal/i.test(x.titleType))?.title ?? t.titles?.[0]?.title ?? null,
            short_title: t.titles?.find((x: J) => /short/i.test(x.titleType))?.title ?? null,
            parties: (t.countriesParties ?? []).map((c: J) => c.name),
            transmitted: t.transmittedDate ?? null,
            in_force: t.inForceDate ?? null,
            resolution_text: clip(t.resolutionText, 1500),
            index_terms: (t.indexTerms ?? []).map((x: J) => x.name),
            url: `https://www.congress.gov/treaty-document/${ordinal(t.congressReceived)}-congress/${t.number}`,
          };
        }
        const r = await cg(`treaty/${congress}`, { limit: Number(i.limit ?? 10) });
        return {
          total: r.pagination?.count ?? null,
          treaties: (r.treaties ?? []).map((t: J) => ({ congress_received: t.congressReceived, number: t.number, topic: t.topic ?? null, transmitted: t.transmittedDate ?? null, parties: (t.countriesParties ?? []).map((c: J) => c.name) })),
        };
      }
      if (i.number) {
        const [r, a] = await Promise.all([cg(`nomination/${congress}/${Number(i.number)}`), cg(`nomination/${congress}/${Number(i.number)}/actions`, { limit: 20 }).catch(() => null)]);
        const n = r.nomination;
        return {
          citation: n.citation,
          congress: n.congress,
          description: n.description ?? null,
          organization: n.organization ?? null,
          received: n.receivedDate ?? null,
          civilian: n.nominationType?.isCivilian ?? null,
          nominees: (n.nominees ?? []).map((x: J) => ({ position: x.positionTitle ?? null, count: x.nomineeCount ?? null, organization: x.organization ?? null })),
          committees: (n.committees?.item ?? []).map((c: J) => c.name),
          latest_action: n.latestAction ? { date: n.latestAction.actionDate, text: n.latestAction.text } : null,
          actions: (a?.actions ?? []).map((x: J) => ({ date: x.actionDate, text: x.text })),
          url: `https://www.congress.gov/nomination/${ordinal(n.congress)}-congress/${n.number}`,
        };
      }
      const r = await cg(`nomination/${congress}`, { limit: Number(i.limit ?? 10), sort: "updateDate+desc" });
      return {
        total: r.pagination?.count ?? null,
        nominations: (r.nominations ?? []).map((n: J) => ({
          citation: n.citation,
          number: n.number,
          description: n.description ?? null,
          organization: n.organization ?? null,
          received: n.receivedDate ?? null,
          latest_action: n.latestAction ? { date: n.latestAction.actionDate, text: n.latestAction.text } : null,
        })),
      };
    },
  },
  {
    ...cgBase,
    slug: "congress.crs_reports",
    name: "CRS reports",
    summary: "Congressional Research Service reports: newest list, or one report with authors, summary, topics and PDF/HTML links.",
    description: "Non-partisan policy research for Congress. Without id: latest updated reports. With id (e.g. R41153): full metadata and links to the text.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Report id, e.g. R41153, IF10244" }, limit: cgFields.limit, offset: cgFields.offset },
    },
    example: { id: "R41153" },
    cacheTtl: 86400,
    async run(i) {
      const id = str(i.id)?.toUpperCase();
      if (id) {
        const r = await cg(`crsreport/${q(id)}`);
        const x = r.CRSReport;
        return {
          id: x.id,
          title: x.title,
          type: x.contentType ?? null,
          status: x.status ?? null,
          version: x.currentVersion ?? null,
          published: x.publishDate ?? null,
          updated: x.updateDate ?? null,
          authors: [...new Set((x.authors ?? []).map((a: J) => a.author))],
          topics: (x.topics ?? []).map((t: J) => t.topic ?? t),
          summary: clip(x.summary, 2000),
          formats: Object.fromEntries((x.formats ?? []).map((f: J) => [f.format, f.url])),
          related_laws: [...new Set((x.relatedMaterials ?? []).filter((m: J) => m.type === "PUB").map((m: J) => `P.L. ${m.number}`))],
          url: `https://www.congress.gov/crs-product/${x.id}`,
        };
      }
      const r = await cg("crsreport", { limit: Number(i.limit ?? 10), offset: i.offset });
      return {
        total: r.pagination?.count ?? null,
        reports: (r.CRSReports ?? []).map((x: J) => ({ id: x.id, title: x.title, type: x.contentType, status: x.status, published: x.publishDate, updated: x.updateDate, version: x.version ?? null, url: `https://www.congress.gov/crs-product/${x.id}` })),
      };
    },
  },
];

/* ---------- Smithsonian Open Access ---------- */

const SI = "https://api.si.edu/openaccess/api/v1.0";
const siBase = {
  kind: "data" as const,
  category: "media",
  upstream: "Smithsonian Open Access API",
  attribution: "Data and media: Smithsonian Institution Open Access (CC0 where marked). Credit the Smithsonian unit named in each record.",
  requiresEnv: "DATAGOV_API_KEY",
  probe: { everyMinutes: 60 },
  limits: `${DATAGOV_LIMITS} Search rows max 100 per call; some term lists (object_type) are refused by the upstream firewall.`,
};
function siRow(x: J, full = false) {
  const c = x.content ?? {};
  const d = c.descriptiveNonRepeating ?? {};
  const f = c.freetext ?? {};
  const s = c.indexedStructured ?? {};
  const media: J[] = d.online_media?.media ?? [];
  const img = media.find((m) => m.type === "Images");
  const res = (m: J, label: RegExp) => m?.resources?.find((r: J) => label.test(r.label))?.url ?? null;
  const base = {
    id: x.url ?? d.record_ID ?? x.id,
    title: x.title ?? d.title?.content ?? null,
    unit: d.unit_code ?? x.unitCode ?? null,
    data_source: d.data_source ?? null,
    object_type: s.object_type ?? [],
    date: (f.date ?? []).map((v: J) => v.content).slice(0, 3),
    creators: (f.name ?? []).slice(0, 5).map((n: J) => ({ role: n.label, name: n.content })),
    place: s.place ?? [],
    topic: (s.topic ?? []).slice(0, 10),
    usage: d.metadata_usage?.access ?? img?.usage?.access ?? null,
    thumbnail: img?.thumbnail ?? null,
    image: img ? (res(img, /screen/i) ?? img.content) : null,
    media_count: media.length,
    record_link: d.record_link ?? d.guid ?? null,
  };
  if (!full) return base;
  return {
    ...base,
    guid: d.guid ?? null,
    culture: s.culture ?? [],
    on_exhibit: s.onPhysicalExhibit?.[0] === "Yes",
    notes: (f.notes ?? []).map((n: J) => ({ label: n.label, text: clip(n.content, 1500) })),
    physical_description: (f.physicalDescription ?? []).map((n: J) => `${n.label}: ${n.content}`),
    credit_line: f.creditLine?.[0]?.content ?? null,
    identifiers: (f.identifier ?? []).map((n: J) => `${n.label}: ${n.content}`),
    rights: f.objectRights?.[0]?.content ?? null,
    set_name: (f.setName ?? []).map((n: J) => n.content),
    media: media.slice(0, 10).map((m) => ({
      type: m.type,
      usage: m.usage?.access ?? null,
      thumbnail: m.thumbnail ?? null,
      screen: res(m, /screen/i),
      high_res_jpeg: res(m, /high-resolution jpeg/i),
      alt_text: m.altTextAccessibility ?? null,
      width: m.width ?? null,
      height: m.height ?? null,
    })),
  };
}

const SI_TOOLS: BuiltinTool[] = [
  {
    ...siBase,
    slug: "si.search",
    name: "Smithsonian collections search",
    summary: "Search 5M+ Smithsonian Open Access records (art, history, natural history, air and space) with CC0 images.",
    description:
      "Keyword search across Smithsonian museums. Narrow by category (art_design, history_culture, science_technology), unit code (NASM, SAAM, NMNH..., see si.terms), and images_only. Supports field syntax such as topic:Aeronautics.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        category: { type: "string", enum: ["all", "art_design", "history_culture", "science_technology"], default: "all" },
        unit: { type: "string", description: "Smithsonian unit code, e.g. NASM" },
        images_only: { type: "boolean", default: false },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 10 },
        start: { type: "integer", minimum: 0, default: 0 },
      },
      required: ["query"],
    },
    example: { query: "wright flyer", unit: "NASM", images_only: true, limit: 3 },
    cacheTtl: 86400,
    async run(i) {
      const parts = [String(i.query).trim()];
      if (str(i.unit)) parts.push(`unit_code:${String(i.unit).trim().toUpperCase()}`);
      if (i.images_only) parts.push("online_media_type:Images");
      const path = i.category && i.category !== "all" ? `category/${i.category}/search` : "search";
      const r = await dg(`${SI}/${path}?${qs({ q: parts.join(" AND "), rows: Number(i.limit ?? 10), start: Number(i.start ?? 0) })}`);
      return { total: r.response?.rowCount ?? null, results: (r.response?.rows ?? []).map((x: J) => siRow(x)) };
    },
  },
  {
    ...siBase,
    slug: "si.object",
    name: "Smithsonian object record",
    summary: "Full Smithsonian Open Access record: descriptions, physical details, credit line, rights and all image sizes.",
    description: "Give the record id from si.search (e.g. edanmdm:nasm_A19610048000). Returns notes, dimensions, identifiers, exhibit status and media with thumbnail, screen and high-resolution JPEG links.",
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    example: { id: "edanmdm:nasm_A19610048000" },
    cacheTtl: 604800,
    async run(i) {
      const r = await dg(`${SI}/content/${q(String(i.id).trim())}`);
      if (!r.response) throw new UpstreamError("not found");
      return siRow(r.response, true);
    },
  },
  {
    ...siBase,
    slug: "si.terms",
    name: "Smithsonian vocabularies and unit stats",
    summary: "Smithsonian search vocabularies (cultures, places, topics, dates, media types, unit codes) or per-museum record counts.",
    description: "kind=stats lists each Smithsonian unit with record and CC0 media counts. Other kinds return matching vocabulary terms to use in si.search (filter with contains).",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["stats", "unit_code", "culture", "place", "topic", "date", "online_media_type"], default: "stats" },
        contains: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 500, default: 50 },
      },
    },
    example: { kind: "stats", limit: 5 },
    cacheTtl: 604800,
    async run(i) {
      const lim = Number(i.limit ?? 50);
      if (!i.kind || i.kind === "stats") {
        const r = await dg(`${SI}/stats`);
        const units = (r.response?.units ?? [])
          .map((u: J) => ({ unit: u.unit, name: u.data_source, records: num(u.total_objects), cc0_records: num(u.metrics?.CC0_records), cc0_records_with_media: num(u.metrics?.CC0_records_with_CC0_media) }))
          .sort((a: J, b: J) => (b.records ?? 0) - (a.records ?? 0));
        return { month: r.response?.time ?? null, total_records: units.reduce((s: number, u: J) => s + (u.records ?? 0), 0), units: units.slice(0, lim) };
      }
      const want = str(i.contains)?.toLowerCase();
      const r = await dg(`${SI}/terms/${i.kind}`, { timeoutMs: 25_000 });
      const terms: string[] = (r.response?.terms ?? []).filter((t: string) => t.trim() && (!want || t.toLowerCase().includes(want)));
      return { kind: i.kind, matches: terms.length, terms: terms.slice(0, lim) };
    },
  },
];

/* ---------- College Scorecard ---------- */

const SCORECARD = "https://api.data.gov/ed/collegescorecard/v1/schools";
const scBase = {
  kind: "data" as const,
  category: "gov",
  upstream: "College Scorecard (U.S. Department of Education)",
  attribution: "Data: U.S. Department of Education, College Scorecard (public domain).",
  requiresEnv: "DATAGOV_API_KEY",
  probe: { everyMinutes: 60 },
  limits: `${DATAGOV_LIMITS} Up to 100 schools per page.`,
};
const SC_SUMMARY = [
  "id",
  "school.name",
  "school.city",
  "school.state",
  "school.school_url",
  "school.ownership",
  "school.degrees_awarded.predominant",
  "location.lat",
  "location.lon",
  "latest.student.size",
  "latest.admissions.admission_rate.overall",
  "latest.admissions.sat_scores.average.overall",
  "latest.cost.tuition.in_state",
  "latest.cost.tuition.out_of_state",
  "latest.cost.avg_net_price.overall",
  "latest.completion.completion_rate_4yr_150nt",
  "latest.earnings.10_yrs_after_entry.median",
  "latest.aid.median_debt.completers.overall",
];
const OWNERSHIP: Record<number, string> = { 1: "public", 2: "private nonprofit", 3: "private for-profit" };
const DEGREE: Record<number, string> = { 0: "not classified", 1: "certificate", 2: "associate", 3: "bachelor", 4: "graduate" };
const INCOME = ["0-30000", "30001-48000", "48001-75000", "75001-110000", "110001-plus"];
const RACE = ["white", "black", "hispanic", "asian", "aian", "nhpi", "two_or_more", "non_resident_alien", "unknown"];
const pct = (v: unknown) => (num(v) === null ? null : Math.round(Number(v) * 1000) / 10);
const scSummary = (s: J) => ({
  id: s.id,
  name: s["school.name"],
  city: s["school.city"],
  state: s["school.state"],
  website: s["school.school_url"] ? (String(s["school.school_url"]).startsWith("http") ? s["school.school_url"] : `https://${s["school.school_url"]}`) : null,
  ownership: OWNERSHIP[s["school.ownership"]] ?? null,
  predominant_degree: DEGREE[s["school.degrees_awarded.predominant"]] ?? null,
  latitude: num(s["location.lat"]),
  longitude: num(s["location.lon"]),
  undergrad_students: num(s["latest.student.size"]),
  admission_rate_pct: pct(s["latest.admissions.admission_rate.overall"]),
  sat_average: num(s["latest.admissions.sat_scores.average.overall"]),
  tuition_in_state_usd: num(s["latest.cost.tuition.in_state"]),
  tuition_out_of_state_usd: num(s["latest.cost.tuition.out_of_state"]),
  avg_net_price_usd: num(s["latest.cost.avg_net_price.overall"]),
  completion_rate_pct: pct(s["latest.completion.completion_rate_4yr_150nt"]),
  median_earnings_10yr_usd: num(s["latest.earnings.10_yrs_after_entry.median"]),
  median_debt_usd: num(s["latest.aid.median_debt.completers.overall"]),
  scorecard_url: `https://collegescorecard.ed.gov/school/?${s.id}`,
});

const SCORECARD_TOOLS: BuiltinTool[] = [
  {
    ...scBase,
    slug: "scorecard.schools",
    name: "US college search (College Scorecard)",
    summary: "Search US colleges by name, state, city, ZIP radius, degree level or ownership, with cost, admission rate, graduation and earnings.",
    description:
      "Department of Education College Scorecard. Sort by size, admission rate, net price, earnings or name; filter by max net price and admission-rate range. Each row has tuition, average net price, SAT average, completion rate, median debt and median earnings 10 years after entry.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        state: { type: "string", description: "Two-letter state code(s), comma separated" },
        city: { type: "string" },
        zip: { type: "string" },
        distance_miles: { type: "integer", minimum: 1, maximum: 500, default: 25 },
        degree: { type: "string", enum: ["certificate", "associate", "bachelor", "graduate"] },
        ownership: { type: "string", enum: ["public", "private_nonprofit", "private_for_profit"] },
        max_net_price: { type: "integer", minimum: 0 },
        min_admission_rate: { type: "number", minimum: 0, maximum: 1 },
        max_admission_rate: { type: "number", minimum: 0, maximum: 1 },
        sort: { type: "string", enum: ["size", "admission_rate", "net_price", "earnings", "name"], default: "size" },
        limit: { type: "integer", minimum: 1, maximum: 100, default: 10 },
        page: { type: "integer", minimum: 0, default: 0 },
      },
    },
    example: { state: "OR", degree: "bachelor", sort: "earnings", limit: 3 },
    cacheTtl: 604800,
    async run(i) {
      const sortField = { size: "latest.student.size:desc", admission_rate: "latest.admissions.admission_rate.overall:asc", net_price: "latest.cost.avg_net_price.overall:asc", earnings: "latest.earnings.10_yrs_after_entry.median:desc", name: "school.name:asc" }[String(i.sort ?? "size")];
      const lo = num(i.min_admission_rate);
      const hi = num(i.max_admission_rate);
      const params: Record<string, unknown> = {
        "school.name": str(i.name),
        "school.state": str(i.state)?.toUpperCase(),
        "school.city": str(i.city),
        zip: str(i.zip),
        distance: str(i.zip) ? `${Number(i.distance_miles ?? 25)}mi` : undefined,
        "school.degrees_awarded.predominant": i.degree ? { certificate: 1, associate: 2, bachelor: 3, graduate: 4 }[String(i.degree)] : undefined,
        "school.ownership": i.ownership ? { public: 1, private_nonprofit: 2, private_for_profit: 3 }[String(i.ownership)] : undefined,
        "latest.cost.avg_net_price.overall__range": i.max_net_price !== undefined ? `0..${Number(i.max_net_price)}` : undefined,
        "latest.admissions.admission_rate.overall__range": lo !== null || hi !== null || i.sort === "admission_rate" ? `${lo ?? 0.0001}..${hi ?? 1}` : undefined,
        "latest.earnings.10_yrs_after_entry.median__range": i.sort === "earnings" ? "1.." : undefined,
        "school.operating": 1,
        fields: SC_SUMMARY.join(","),
        sort: sortField,
        per_page: Number(i.limit ?? 10),
        page: Number(i.page ?? 0),
      };
      if (i.sort === "net_price" && params["latest.cost.avg_net_price.overall__range"] === undefined) params["latest.cost.avg_net_price.overall__range"] = "1..";
      const r = await dg(`${SCORECARD}?${qs(params)}`);
      return { total: r.metadata?.total ?? null, page: r.metadata?.page ?? 0, schools: (r.results ?? []).map(scSummary) };
    },
  },
  {
    ...scBase,
    slug: "scorecard.school",
    name: "US college profile (College Scorecard)",
    summary: "One US college in depth: net price by family income, admissions test scores, aid, debt, repayment, graduation, earnings and top programs.",
    description: "Give the Scorecard id (from scorecard.schools) or a school name. Programs list fields of study with credential level and median earnings where reported.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, name: { type: "string" }, programs: { type: "integer", minimum: 0, maximum: 100, default: 15 } },
    },
    example: { name: "Reed College", programs: 5 },
    cacheTtl: 604800,
    async run(i) {
      const fields = [
        ...SC_SUMMARY,
        "school.price_calculator_url",
        "school.locale",
        "school.carnegie_basic",
        "latest.student.grad_students",
        "latest.student.retention_rate.four_year.full_time",
        ...RACE.map((k) => `latest.student.demographics.race_ethnicity.${k}`),
        "latest.student.share_firstgeneration",
        ...["25th", "75th"].flatMap((p) => ["math", "critical_reading"].map((s) => `latest.admissions.sat_scores.${p}_percentile.${s}`)),
        "latest.admissions.act_scores.midpoint.cumulative",
        "latest.cost.attendance.academic_year",
        ...["public", "private"].flatMap((o) => INCOME.map((b) => `latest.cost.net_price.${o}.by_income_level.${b}`)),
        "latest.aid.pell_grant_rate",
        "latest.aid.federal_loan_rate",
        "latest.repayment.3_yr_repayment.overall",
        "latest.earnings.6_yrs_after_entry.median",
        "latest.completion.consumer_rate",
        "latest.programs.cip_4_digit",
      ];
      const where = i.id !== undefined ? { id: Number(i.id) } : str(i.name) ? { "school.name": str(i.name), sort: "latest.student.size:desc" } : null;
      if (!where) throw new UpstreamError("give id or name");
      const r = await dg(`${SCORECARD}?${qs({ ...where, fields: fields.join(","), per_page: 1 })}`, { timeoutMs: 25_000 });
      const s = r.results?.[0];
      if (!s) throw new UpstreamError("no school found");
      const own = s["school.ownership"] === 1 ? "public" : "private";
      const progs: J[] = (s["latest.programs.cip_4_digit"] ?? []).sort((a: J, b: J) => (num(b.counts?.ipeds_awards2) ?? 0) - (num(a.counts?.ipeds_awards2) ?? 0));
      const sat = (p: string, k: string) => num(s[`latest.admissions.sat_scores.${p}_percentile.${k}`]);
      return {
        ...scSummary(s),
        price_calculator: s["school.price_calculator_url"] || null,
        cost_of_attendance_usd: num(s["latest.cost.attendance.academic_year"]),
        net_price_by_family_income_usd: Object.fromEntries(INCOME.map((b) => [b, num(s[`latest.cost.net_price.${own}.by_income_level.${b}`])])),
        grad_students: num(s["latest.student.grad_students"]),
        retention_rate_pct: pct(s["latest.student.retention_rate.four_year.full_time"]),
        first_generation_pct: pct(s["latest.student.share_firstgeneration"]),
        demographics_pct: Object.fromEntries(RACE.map((k) => [k, pct(s[`latest.student.demographics.race_ethnicity.${k}`])])),
        sat_25th: { math: sat("25th", "math"), reading: sat("25th", "critical_reading") },
        sat_75th: { math: sat("75th", "math"), reading: sat("75th", "critical_reading") },
        act_midpoint: num(s["latest.admissions.act_scores.midpoint.cumulative"]),
        pell_grant_rate_pct: pct(s["latest.aid.pell_grant_rate"]),
        federal_loan_rate_pct: pct(s["latest.aid.federal_loan_rate"]),
        median_earnings_6yr_usd: num(s["latest.earnings.6_yrs_after_entry.median"]),
        programs_total: progs.length,
        programs: progs.slice(0, Number(i.programs ?? 15)).map((p: J) => ({
          cip: p.code,
          title: String(p.title ?? "").replace(/\.$/, ""),
          credential: p.credential?.title ?? null,
          graduates: num(p.counts?.ipeds_awards2),
          median_earnings_1yr_usd: num(p.earnings?.["1_yr"]?.overall_median_earnings),
          median_earnings_4yr_usd: num(p.earnings?.["4_yr"]?.overall_median_earnings),
          median_earnings_5yr_usd: num(p.earnings?.["5_yr"]?.overall_median_earnings),
        })),
      };
    },
  },
];

/* ======================================================================================
 * Pulsedive (threat intelligence). Free plan verified: 50 requests/day, 500/month, 1/second.
 * Per-tool daily caps below keep the total near 16/day so the month lasts.
 * ==================================================================================== */

const PD = "https://pulsedive.com/api";
const pdBase = {
  kind: "data" as const,
  category: "security",
  upstream: "Pulsedive",
  attribution: "Threat intelligence: Pulsedive (pulsedive.com). Community data; verify before blocking.",
  requiresEnv: "PULSEDIVE_API_KEY",
  limits: "Pulsedive free plan: 50 requests/day and 500/month per key, 1 request/second (shared by all pulsedive.* tools; Tollvex caps each tool daily). Bulk export, feeds download, and higher limits need a paid plan.",
};
const pd = (path: string, params: Record<string, unknown>) => {
  const key = process.env.PULSEDIVE_API_KEY ?? "";
  return keyed(`${PD}/${path}?${qs({ ...params, pretty: 0 })}&key=${q(key)}`, key);
};
const pdTime = (v: unknown) => (v ? `${String(v).replace(" ", "T")}Z` : null);
function pdIndicator(x: J) {
  const p = x.properties ?? {};
  const w = p.whois ?? {};
  return {
    iid: x.iid,
    indicator: x.indicator,
    type: x.type,
    risk: x.risk,
    risk_recommended: x.risk_recommended ?? null,
    retired: x.retired ?? null,
    risk_factors: (x.riskfactors ?? []).map((r: J) => ({ description: r.description, risk: r.risk })),
    threats: (x.threats ?? []).map((t: J) => ({ name: t.name, category: t.category, risk: t.risk, linked: pdTime(t.stamp_linked) })),
    feeds: (x.feeds ?? []).map((f: J) => ({ name: f.name, category: f.category ?? null, organization: f.organization ?? null, linked: pdTime(f.stamp_linked) })),
    attributes: x.attributes ?? {},
    geo: p.geo ? { country: p.geo.country ?? null, country_code: p.geo.countrycode ?? null, region: p.geo.region ?? null, org: p.geo.org ?? null, asn: p.geo.asn ?? null } : null,
    whois: Object.keys(w).length
      ? { registrar: w["++registrar"] ?? w.registrar ?? null, created: w["++registered"] ?? w["creation date"] ?? null, expires: w["++expires"] ?? null, registrant_org: w["registrant organization"] ?? null, registrant_country: w["registrant country"] ?? null }
      : null,
    dns: p.dns ? { a: p.dns.a ?? null, mx: p.dns.mx ?? null, ns: p.dns.ns ?? null, ptr: p.dns.ptr ?? null, txt: p.dns.txt ?? null } : null,
    ssl: p.ssl ? { issuer: p.ssl.issuer ?? null, valid_from: p.ssl.valid ?? null, expires: p.ssl.expires ?? null, domains: p.ssl.domain ?? null } : null,
    http: p.http ? { status: p.http["++code"] ?? null, content_type: p.http["++content-type"] ?? null, server: p.http.server ?? null } : null,
    redirects: { from: (x.redirects?.from ?? []).map((r: J) => r.indicator), to: (x.redirects?.to ?? []).map((r: J) => r.indicator) },
    umbrella_rank: x.umbrella_rank ?? null,
    submissions: x.submissions ?? null,
    first_seen: pdTime(x.stamp_added),
    last_seen: pdTime(x.stamp_seen),
    last_scanned: pdTime(x.stamp_probed),
    url: x.iid ? `https://pulsedive.com/indicator/?iid=${x.iid}` : null,
  };
}

const PULSEDIVE_TOOLS: BuiltinTool[] = [
  {
    ...pdBase,
    slug: "pulsedive.indicator",
    name: "Pulsedive indicator risk",
    summary: "Risk verdict for a domain, IP or URL: risk factors, linked threats and feeds, geo, WHOIS, DNS, SSL, redirects.",
    description:
      "Looks up an indicator of compromise in Pulsedive's community threat-intelligence database. Returns its risk level with reasons, any malware or threat-actor links, blocklist feeds it appears on, and passive DNS/WHOIS/SSL/HTTP properties. Unknown indicators return not found; use pulsedive.scan for those.",
    inputSchema: { type: "object", properties: { indicator: { type: "string", description: "Domain, IP address or URL" } }, required: ["indicator"] },
    example: { indicator: "pulsedive.com" },
    cacheTtl: 21600,
    globalDailyLimit: 6,
    probe: { everyMinutes: 1440 },
    async run(i) {
      const r = await pd("info.php", { indicator: String(i.indicator).trim() });
      if (r.error) throw new UpstreamError(String(r.error));
      return pdIndicator(r);
    },
  },
  {
    ...pdBase,
    slug: "pulsedive.threat",
    name: "Pulsedive threat profile",
    summary: "Profile of a malware family, threat actor or campaign (e.g. Emotet, Zeus, APT28): aliases, risk, summary, news, indicator counts.",
    description: "Pulsedive threat record: category, aliases, risk, wiki summary, industries and technologies targeted, recent news links and counts of linked indicators by attribute.",
    inputSchema: { type: "object", properties: { threat: { type: "string", description: "Threat name, e.g. Emotet" } }, required: ["threat"] },
    example: { threat: "Zeus" },
    cacheTtl: 86400,
    globalDailyLimit: 3,
    probe: { everyMinutes: 1440 },
    async run(i) {
      const t = await pd("info.php", { threat: String(i.threat).trim() });
      if (t.error) throw new UpstreamError(String(t.error));
      const proto = t.summary?.attributes ?? {};
      return {
        tid: t.tid,
        name: t.threat,
        category: t.category,
        aliases: t.othernames ?? [],
        risk: t.risk,
        description: clip(t.description || t.wikisummary, 1500),
        wikipedia: t.wikireference || null,
        targets: t.attributes ?? {},
        ttps: t.ttps ?? [],
        first_seen: pdTime(t.stamp_added),
        last_seen: pdTime(t.stamp_seen),
        linked_indicators_by_attribute: Object.fromEntries(
          Object.entries(proto).map(([group, vals]) => [group, Object.fromEntries(Object.entries(vals as J).map(([k, v]) => [k, (v as J).indicators ?? null]).slice(0, 15))]),
        ),
        risk_summary: t.summary?.risk ?? null,
        news: (t.news ?? []).slice(0, 8).map((n: J) => ({ title: n.title, source: n.channel ?? null, url: n.link, date: pdTime(n.stamp) })),
        url: `https://pulsedive.com/threat/?tid=${t.tid}`,
      };
    },
  },
  {
    ...pdBase,
    slug: "pulsedive.explore",
    name: "Pulsedive explore query",
    summary: "Query Pulsedive's threat database: e.g. all indicators linked to a threat, high-risk domains in a country, IPs with a port open.",
    description:
      'Pulsedive Explore query language, e.g. threat=Emotet, risk=high and type=domain, country=RU and risk>=medium, port=3389, feed="Zeus Bad Domains". Returns matching indicators with risk and last-seen time.',
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "Explore query, e.g. threat=Zeus" }, limit: { type: "integer", minimum: 1, maximum: 50, default: 10 } },
      required: ["query"],
    },
    example: { query: "threat=zeus", limit: 3 },
    cacheTtl: 21600,
    globalDailyLimit: 3,
    probe: { everyMinutes: 1440 },
    async run(i) {
      const r = await pd("explore.php", { q: String(i.query).trim(), limit: Number(i.limit ?? 10) });
      if (r.error) throw new UpstreamError(String(r.error));
      return {
        query: r.query ?? i.query,
        results: (r.results ?? []).map((x: J) => ({
          iid: x.iid,
          indicator: x.indicator,
          type: x.type,
          risk: x.risk,
          country: x.summary?.properties?.geo?.country ?? null,
          org: x.summary?.properties?.geo?.org ?? null,
          first_seen: pdTime(x.stamp_added),
          last_seen: pdTime(x.stamp_seen),
          url: `https://pulsedive.com/indicator/?iid=${x.iid}`,
        })),
      };
    },
  },
  {
    ...pdBase,
    slug: "pulsedive.scan",
    name: "Pulsedive scan",
    summary: "Have Pulsedive analyze a domain, IP or URL now (passive by default) and return its fresh risk verdict.",
    description:
      "Queues an analysis and waits up to about 20 seconds for the result. A slower scan returns status processing and a qid; call again with that qid to collect it. passive (default) uses DNS/WHOIS/feeds only; active also has Pulsedive's scanner visit the target. Costs 2-4 of the 50 daily Pulsedive requests, so it is capped tightly.",
    inputSchema: {
      type: "object",
      properties: {
        indicator: { type: "string", description: "Domain, IP or URL to scan" },
        mode: { type: "string", enum: ["passive", "active"], default: "passive" },
        qid: { type: "integer", description: "Collect a scan that was still processing, instead of starting one" },
      },
    },
    example: { indicator: "example.com" },
    globalDailyLimit: 5,
    probe: false,
    async run(i) {
      const key = process.env.PULSEDIVE_API_KEY ?? "";
      if (!i.qid && !i.indicator) throw new UpstreamError("give indicator, or the qid of a running scan");
      const sub: J = i.qid ? { qid: Number(i.qid) } : await keyed<J>(`${PD}/analyze.php`, key, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: qs({ value: String(i.indicator).trim(), probe: i.mode === "active" ? 1 : 0, pretty: 0, key }),
      });
      if (!sub.qid) throw new UpstreamError(String(sub.error ?? "scan was not queued"));
      for (const wait of i.qid ? [0] : [6000, 6000, 7000]) {
        await new Promise((r) => setTimeout(r, wait));
        const r = await pd("analyze.php", { qid: sub.qid });
        if (r.data) return { qid: sub.qid, mode: i.mode ?? "passive", ...pdIndicator(r.data) };
        if (r.status && r.status !== "processing") throw new UpstreamError(String(r.error ?? r.status));
      }
      return { qid: sub.qid, status: "processing", note: "The scan is still running at Pulsedive. Call pulsedive.scan again with this qid in a minute." };
    },
  },
];

/* ======================================================================================
 * RAWG video game database. Free key: 20,000 requests/month; attribution + link required.
 * ==================================================================================== */

const RAWG = "https://api.rawg.io/api";
const rawgBase = {
  kind: "data" as const,
  category: "media",
  upstream: "RAWG Video Games Database",
  attribution: "Game data: RAWG (https://rawg.io). RAWG's terms require crediting RAWG with an active link to rawg.io wherever this data is shown.",
  requiresEnv: "RAWG_API_KEY",
  probe: { everyMinutes: 180 },
  limits: "RAWG free key: 20,000 requests/month, non-commercial use with attribution. Suggested (similar) games, Twitch and YouTube endpoints return 401 on the free key.",
};
const rawg = (path: string, params: Record<string, unknown> = {}) => {
  const key = process.env.RAWG_API_KEY ?? "";
  return keyed(`${RAWG}/${path}?${qs(params)}&key=${q(key)}`, key);
};
const rawgGame = (g: J) => ({
  id: g.id,
  slug: g.slug,
  name: g.name,
  released: g.released ?? null,
  tba: g.tba ?? false,
  rating: g.rating ?? null,
  ratings_count: g.ratings_count ?? null,
  metacritic: g.metacritic ?? null,
  playtime_hours: g.playtime ?? null,
  platforms: (g.platforms ?? []).map((p: J) => p.platform?.name),
  genres: (g.genres ?? []).map((x: J) => x.name),
  stores: (g.stores ?? []).map((s: J) => s.store?.name),
  tags: (g.tags ?? []).filter((t: J) => t.language === "eng").slice(0, 8).map((t: J) => t.name),
  esrb: g.esrb_rating?.name ?? null,
  image: g.background_image ?? null,
  url: `https://rawg.io/games/${g.slug}`,
});
const pageFields: Record<string, FieldSchema> = {
  page: { type: "integer", minimum: 1, default: 1 },
  page_size: { type: "integer", minimum: 1, maximum: 40, default: 10 },
};

const RAWG_TOOLS: BuiltinTool[] = [
  {
    ...rawgBase,
    slug: "rawg.games",
    name: "Video game search",
    summary: "Search and browse 900k+ video games by name, genre, platform, tag, developer, release dates or Metacritic score; upcoming and top lists.",
    description:
      "preset=upcoming (next 12 months, most anticipated), new (last 30 days), top_rated (all time by Metacritic) or none. Filters take RAWG slugs/ids from rawg.catalog: genres (action,indie), platforms (4=PC, 187=PS5, 186=Xbox Series, 7=Switch), tags, developers, publishers. dates as YYYY-MM-DD,YYYY-MM-DD; metacritic as 80,100.",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string" },
        preset: { type: "string", enum: ["none", "upcoming", "new", "top_rated"], default: "none" },
        genres: { type: "string" },
        platforms: { type: "string", description: "Platform ids, comma separated" },
        tags: { type: "string" },
        developers: { type: "string" },
        publishers: { type: "string" },
        dates: { type: "string" },
        metacritic: { type: "string" },
        ordering: { type: "string", enum: ["relevance", "-rating", "-metacritic", "-released", "released", "-added", "name"], default: "relevance" },
        ...pageFields,
      },
    },
    example: { preset: "upcoming", page_size: 3 },
    cacheTtl: 21600,
    async run(i) {
      const day = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
      const preset = String(i.preset ?? "none");
      const presetParams: Record<string, unknown> =
        preset === "upcoming"
          ? { dates: `${day(1)},${day(365)}`, ordering: "-added" }
          : preset === "new"
            ? { dates: `${day(-30)},${day(0)}`, ordering: "-added" }
            : preset === "top_rated"
              ? { metacritic: "90,100", ordering: "-metacritic" }
              : {};
      if (preset === "none" && !["search", "genres", "platforms", "tags", "developers", "publishers", "dates", "metacritic"].some((k) => str(i[k])))
        throw new UpstreamError("give search, a filter, or a preset");
      const r = await rawg("games", {
        search: str(i.search),
        genres: str(i.genres)?.toLowerCase(),
        platforms: str(i.platforms),
        tags: str(i.tags)?.toLowerCase(),
        developers: str(i.developers)?.toLowerCase(),
        publishers: str(i.publishers)?.toLowerCase(),
        dates: str(i.dates),
        metacritic: str(i.metacritic),
        ...presetParams,
        ordering: i.ordering && i.ordering !== "relevance" ? i.ordering : presetParams.ordering,
        page: i.page,
        page_size: i.page_size,
        search_precise: str(i.search) ? "true" : undefined,
      });
      return { total: r.count ?? null, games: (r.results ?? []).map(rawgGame) };
    },
  },
  {
    ...rawgBase,
    slug: "rawg.game",
    name: "Video game details",
    summary: "One video game in depth: description, release, ratings breakdown, Metacritic, platforms with PC requirements, developers, publishers, store links.",
    description: "Give a RAWG slug (portal-2) or id. Includes store purchase links, ESRB rating, player status counts and counts of screenshots, achievements, DLC and series entries (see rawg.game_extras).",
    inputSchema: { type: "object", properties: { game: { type: "string", description: "RAWG slug or numeric id" } }, required: ["game"] },
    example: { game: "portal-2" },
    cacheTtl: 86400,
    async run(i) {
      const id = String(i.game).trim().toLowerCase().replace(/\s+/g, "-");
      const [g, s] = await Promise.all([rawg(`games/${q(id)}`), rawg(`games/${q(id)}/stores`).catch(() => ({ results: [] }))]);
      if (g.redirect && g.slug) return { redirect_to: g.slug };
      const storeName = Object.fromEntries((g.stores ?? []).map((x: J) => [x.store?.id, x.store?.name]));
      const pc = (g.platforms ?? []).find((p: J) => p.platform?.slug === "pc")?.requirements_en ?? null;
      return {
        ...rawgGame(g),
        name_original: g.name_original ?? null,
        alternative_names: g.alternative_names ?? [],
        description: clip(g.description_raw ?? g.description, 2500),
        updated: g.updated ?? null,
        website: g.website || null,
        ratings: (g.ratings ?? []).map((r: J) => ({ title: r.title, percent: r.percent, count: r.count })),
        player_status: g.added_by_status ?? null,
        metacritic_platforms: (g.metacritic_platforms ?? []).map((m: J) => ({ platform: m.platform?.name, score: m.metascore, url: m.url })),
        developers: (g.developers ?? []).map((d: J) => d.name),
        publishers: (g.publishers ?? []).map((d: J) => d.name),
        pc_requirements: pc ? { minimum: clip(pc.minimum, 800), recommended: clip(pc.recommended, 800) } : null,
        store_links: (s.results ?? []).map((x: J) => ({ store: storeName[x.store_id] ?? x.store_id, url: x.url })),
        reddit: g.reddit_url || null,
        counts: { screenshots: g.screenshots_count, achievements: g.achievements_count, dlc_and_editions: g.additions_count, series: g.game_series_count, creators: g.creators_count, reviews: g.reviews_count },
      };
    },
  },
  {
    ...rawgBase,
    slug: "rawg.game_extras",
    name: "Video game extras",
    summary: "Screenshots, achievements, DLC/editions, series entries, parent games, development team or Reddit posts for one video game.",
    description: "kind=screenshots | achievements | additions (DLC, editions) | series | parents | team (development team with roles) | reddit (latest posts from the game's subreddit) | trailers.",
    inputSchema: {
      type: "object",
      properties: {
        game: { type: "string", description: "RAWG slug or id" },
        kind: { type: "string", enum: ["screenshots", "achievements", "additions", "series", "parents", "team", "reddit", "trailers"], default: "screenshots" },
        ...pageFields,
      },
      required: ["game"],
    },
    example: { game: "portal-2", kind: "achievements", page_size: 3 },
    cacheTtl: 86400,
    async run(i) {
      const kind = String(i.kind ?? "screenshots");
      const path = { screenshots: "screenshots", achievements: "achievements", additions: "additions", series: "game-series", parents: "parent-games", team: "development-team", reddit: "reddit", trailers: "movies" }[kind] ?? "screenshots";
      const id = String(i.game).trim().toLowerCase().replace(/\s+/g, "-");
      const r = await rawg(`games/${q(id)}/${path}`, { page: i.page, page_size: i.page_size });
      const rows = (r.results ?? []).map((x: J) => {
        if (kind === "screenshots") return { image: x.image, width: x.width, height: x.height };
        if (kind === "achievements") return { name: x.name, description: x.description, percent_players: num(x.percent), image: x.image };
        if (kind === "team") return { name: x.name, slug: x.slug, roles: (x.positions ?? []).map((p: J) => p.name), games_count: x.games_count, url: `https://rawg.io/creators/${x.slug}` };
        if (kind === "reddit") return { title: x.name, text: clip(x.text, 300), url: x.url, username: x.username, created: x.created, image: x.image || null };
        if (kind === "trailers") return { name: x.name, preview: x.preview, video_480: x.data?.["480"] ?? null, video_max: x.data?.max ?? null };
        return rawgGame(x);
      });
      return { game: id, kind, total: r.count ?? rows.length, items: rows };
    },
  },
  {
    ...rawgBase,
    slug: "rawg.catalog",
    name: "Video game catalog lists",
    summary: "RAWG genres, platforms, stores, tags, developers, publishers and creators, or one entry's description and top games.",
    description: "kind picks the list; search filters developers, publishers, creators and tags; slug returns one entry with description. Use the slugs/ids as filters in rawg.games.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["genres", "platforms", "stores", "tags", "developers", "publishers", "creators"], default: "genres" },
        slug: { type: "string", description: "One entry, e.g. hideo-kojima or valve-software" },
        search: { type: "string" },
        ...pageFields,
      },
    },
    example: { kind: "creators", slug: "hideo-kojima" },
    cacheTtl: 604800,
    async run(i) {
      const kind = String(i.kind ?? "genres");
      if (str(i.slug)) {
        const x = await rawg(`${kind}/${q(String(i.slug).trim().toLowerCase())}`);
        return {
          kind,
          id: x.id,
          slug: x.slug,
          name: x.name,
          games_count: x.games_count ?? null,
          description: clip(x.description, 1500),
          roles: x.positions ? x.positions.map((p: J) => p.name) : undefined,
          rating: x.rating ?? undefined,
          year_start: x.year_start ?? undefined,
          year_end: x.year_end ?? undefined,
          domain: x.domain ?? undefined,
          image: x.image ?? x.image_background ?? null,
          url: `https://rawg.io/${kind === "creators" ? "creators" : kind}/${x.slug}`,
        };
      }
      const r = await rawg(kind, { search: str(i.search), page: i.page, page_size: i.page_size });
      return {
        kind,
        total: r.count ?? null,
        items: (r.results ?? []).map((x: J) => ({
          id: x.id,
          slug: x.slug,
          name: x.name,
          games_count: x.games_count ?? null,
          top_games: (x.games ?? []).slice(0, 3).map((g: J) => g.name),
          roles: x.positions ? x.positions.map((p: J) => p.name) : undefined,
        })),
      };
    },
  },
];

/* ======================================================================================
 * Discogs music database. Personal token: 60 requests/minute.
 * ==================================================================================== */

const DISCOGS = "https://api.discogs.com";
const discogsBase = {
  kind: "data" as const,
  category: "media",
  upstream: "Discogs",
  attribution: "Data provided by Discogs (https://www.discogs.com). Discogs API Terms require crediting Discogs and linking back to the Discogs page of each item.",
  requiresEnv: "DISCOGS_TOKEN",
  limits: "Discogs personal token: 60 requests/minute. Discogs also throttles shared Cloudflare egress IPs, so calls can return 429 even when the token has quota left (verified Dec 2026: same token works from other IPs). Marketplace price suggestions need a seller account (refused); buying, selling, collections and wantlists of other users need OAuth and are not offered.",
};
const discogs = (path: string, params: Record<string, unknown> = {}) => {
  const token = process.env.DISCOGS_TOKEN ?? "";
  const s = qs(params);
  return keyed(`${DISCOGS}/${path}${s ? `?${s}` : ""}`, token, { headers: { Authorization: `Discogs token=${token}`, "user-agent": UA } });
};
const dgWeb = (uri: unknown) => (uri ? (String(uri).startsWith("http") ? String(uri) : `https://www.discogs.com${uri}`) : null);
const dgArtists = (a: J) => (Array.isArray(a) ? a : []).map((x: J) => ({ id: x.id, name: x.anv || x.name, role: x.role || undefined, join: x.join || undefined }));
const dgId = (v: unknown, what: string) => {
  const n = Number(String(v ?? "").trim().replace(/^\D+/, ""));
  if (!Number.isInteger(n) || n <= 0) throw new UpstreamError(`${what} must be a numeric Discogs id`);
  return n;
};

const DISCOGS_TOOLS: BuiltinTool[] = [
  {
    ...discogsBase,
    slug: "discogs.search",
    name: "Discogs music database search",
    summary: "Search Discogs' 18M+ releases, masters, artists and labels by text, artist, title, label, genre, style, year, format, country, catalog number or barcode.",
    description: "type=release (a specific pressing), master (an album across all pressings), artist or label. Returns ids for discogs.release / master / artist / label, cover art and community have/want counts.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        type: { type: "string", enum: ["release", "master", "artist", "label"], default: "master" },
        artist: { type: "string" },
        title: { type: "string" },
        label: { type: "string" },
        genre: { type: "string" },
        style: { type: "string" },
        country: { type: "string" },
        year: { type: "string", description: "e.g. 1991 or 1990-1995" },
        format: { type: "string", description: "e.g. Vinyl, CD, Cassette" },
        catno: { type: "string" },
        barcode: { type: "string" },
        page: { type: "integer", minimum: 1, default: 1 },
        per_page: { type: "integer", minimum: 1, maximum: 50, default: 10 },
      },
    },
    example: { query: "nevermind", artist: "Nirvana", type: "master", per_page: 3 },
    cacheTtl: 86400,
    async run(i) {
      const r = await discogs("database/search", {
        q: str(i.query),
        type: i.type ?? "master",
        artist: str(i.artist),
        release_title: str(i.title),
        label: str(i.label),
        genre: str(i.genre),
        style: str(i.style),
        country: str(i.country),
        year: str(i.year),
        format: str(i.format),
        catno: str(i.catno),
        barcode: str(i.barcode),
        page: i.page,
        per_page: i.per_page,
      });
      return {
        total: r.pagination?.items ?? null,
        results: (r.results ?? []).map((x: J) => ({
          id: x.id,
          type: x.type,
          title: x.title,
          year: num(x.year),
          country: x.country ?? null,
          formats: x.format ?? undefined,
          labels: x.label ? [...new Set(x.label as string[])].slice(0, 5) : undefined,
          catno: x.catno ?? undefined,
          genres: x.genre ?? undefined,
          styles: x.style ?? undefined,
          master_id: x.master_id || undefined,
          have: x.community?.have ?? undefined,
          want: x.community?.want ?? undefined,
          cover: x.cover_image ?? x.thumb ?? null,
          url: dgWeb(x.uri),
        })),
      };
    },
  },
  {
    ...discogsBase,
    slug: "discogs.release",
    name: "Discogs release",
    summary: "One record release: tracklist with durations and credits, formats, labels and catalog numbers, identifiers, community rating, and marketplace lowest price.",
    description: "Give a Discogs release id. Includes have/want counts, average rating, number for sale and lowest listed price in the chosen currency.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, currency: { type: "string", enum: ["USD", "EUR", "GBP", "JPY", "CAD", "AUD", "CHF", "SEK", "NZD", "ZAR", "MXN", "BRL"], default: "USD" } },
      required: ["id"],
    },
    example: { id: 367104 },
    cacheTtl: 86400,
    async run(i) {
      const id = dgId(i.id, "id");
      const [x, m] = await Promise.all([discogs(`releases/${id}`), discogs(`marketplace/stats/${id}`, { curr_abbr: i.currency ?? "USD" }).catch(() => null)]);
      return {
        id: x.id,
        title: x.title,
        artists: dgArtists(x.artists),
        year: x.year || null,
        released: x.released || null,
        country: x.country || null,
        genres: x.genres ?? [],
        styles: x.styles ?? [],
        formats: (x.formats ?? []).map((f: J) => [f.qty !== "1" ? `${f.qty}x` : "", f.name, ...(f.descriptions ?? []), f.text].filter(Boolean).join(", ")),
        labels: (x.labels ?? []).map((l: J) => ({ id: l.id, name: l.name, catno: l.catno })),
        companies: (x.companies ?? []).slice(0, 10).map((c: J) => ({ name: c.name, role: c.entity_type_name })),
        tracklist: (x.tracklist ?? []).map((t: J) => ({ position: t.position || null, title: t.title, duration: t.duration || null, type: t.type_ !== "track" ? t.type_ : undefined, artists: t.artists ? dgArtists(t.artists) : undefined })),
        credits: (x.extraartists ?? []).slice(0, 40).map((a: J) => ({ name: a.anv || a.name, role: a.role, tracks: a.tracks || undefined })),
        identifiers: (x.identifiers ?? []).slice(0, 20).map((d: J) => ({ type: d.type, value: String(d.value).trim(), description: d.description ?? undefined })),
        notes: clip(x.notes, 1200),
        community: { have: x.community?.have ?? null, want: x.community?.want ?? null, rating: x.community?.rating?.average ?? null, rating_count: x.community?.rating?.count ?? null },
        marketplace: m ? { for_sale: m.num_for_sale ?? null, lowest_price: m.lowest_price?.value ?? null, currency: m.lowest_price?.currency ?? null, blocked_from_sale: m.blocked_from_sale ?? null } : null,
        master_id: x.master_id ?? null,
        videos: (x.videos ?? []).slice(0, 5).map((v: J) => ({ title: v.title, url: v.uri })),
        cover: x.images?.[0]?.uri ?? null,
        url: x.uri,
      };
    },
  },
  {
    ...discogsBase,
    slug: "discogs.master",
    name: "Discogs master release and versions",
    summary: "An album across all its pressings: canonical tracklist, year, genres, and the list of versions (country, format, label, year) with marketplace counts.",
    description: "Give a Discogs master id. versions can be filtered by format (Vinyl, CD...) and country, and sorted by release year.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        format: { type: "string" },
        country: { type: "string" },
        versions: { type: "integer", minimum: 0, maximum: 100, default: 10 },
      },
      required: ["id"],
    },
    example: { id: 13814, format: "Vinyl", versions: 3 },
    cacheTtl: 86400,
    async run(i) {
      const id = dgId(i.id, "id");
      const n = Number(i.versions ?? 10);
      const [x, v] = await Promise.all([
        discogs(`masters/${id}`),
        n ? discogs(`masters/${id}/versions`, { format: str(i.format), country: str(i.country), per_page: n, sort: "released", sort_order: "asc" }) : Promise.resolve(null),
      ]);
      return {
        id: x.id,
        title: x.title,
        artists: dgArtists(x.artists),
        year: x.year || null,
        genres: x.genres ?? [],
        styles: x.styles ?? [],
        tracklist: (x.tracklist ?? []).map((t: J) => ({ position: t.position || null, title: t.title, duration: t.duration || null })),
        main_release: x.main_release ?? null,
        most_recent_release: x.most_recent_release ?? null,
        for_sale: x.num_for_sale ?? null,
        lowest_price: x.lowest_price ?? null,
        versions_total: v?.pagination?.items ?? null,
        versions: (v?.versions ?? []).map((r: J) => ({ id: r.id, title: r.title, format: r.format, label: r.label, catno: r.catno, country: r.country, released: r.released, have: r.stats?.community?.in_collection ?? undefined, want: r.stats?.community?.in_wantlist ?? undefined })),
        videos: (x.videos ?? []).slice(0, 5).map((y: J) => ({ title: y.title, url: y.uri })),
        cover: x.images?.[0]?.uri ?? null,
        url: x.uri,
      };
    },
  },
  {
    ...discogsBase,
    slug: "discogs.artist",
    name: "Discogs artist",
    summary: "Artist or band profile: biography, real name, aliases, members or groups, links, and their discography sorted by year.",
    description: "Give a Discogs artist id (from discogs.search type=artist). discography lists masters and releases with role (Main, Appearance, TrackAppearance, Remix...).",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        discography: { type: "integer", minimum: 0, maximum: 100, default: 15 },
        sort: { type: "string", enum: ["year", "title", "format"], default: "year" },
        order: { type: "string", enum: ["asc", "desc"], default: "asc" },
      },
      required: ["id"],
    },
    example: { id: 125246, discography: 5 },
    cacheTtl: 86400,
    async run(i) {
      const id = dgId(i.id, "id");
      const n = Number(i.discography ?? 15);
      const [x, rel] = await Promise.all([discogs(`artists/${id}`), n ? discogs(`artists/${id}/releases`, { per_page: n, sort: i.sort ?? "year", sort_order: i.order ?? "asc" }) : Promise.resolve(null)]);
      return {
        id: x.id,
        name: x.name,
        real_name: x.realname ?? null,
        profile: clip(String(x.profile ?? "").replace(/\[[a-z]=?([^\]]*)\]/gi, "$1"), 1500),
        name_variations: (x.namevariations ?? []).slice(0, 10),
        aliases: (x.aliases ?? []).map((a: J) => ({ id: a.id, name: a.name })),
        members: (x.members ?? []).map((a: J) => ({ id: a.id, name: a.name, active: a.active })),
        groups: (x.groups ?? []).map((a: J) => ({ id: a.id, name: a.name, active: a.active })),
        links: x.urls ?? [],
        image: x.images?.[0]?.uri ?? null,
        discography_total: rel?.pagination?.items ?? null,
        discography: (rel?.releases ?? []).map((r: J) => ({ id: r.id, type: r.type, title: r.title, year: r.year ?? null, role: r.role, format: r.format ?? undefined, label: r.label ?? undefined, artist: r.artist })),
        url: x.uri,
      };
    },
  },
  {
    ...discogsBase,
    slug: "discogs.label",
    name: "Discogs record label",
    summary: "Record label profile (history, parent label, sublabels, contact, links) and its catalog of releases with catalog numbers.",
    description: "Give a Discogs label id (from discogs.search type=label).",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, releases: { type: "integer", minimum: 0, maximum: 100, default: 15 } },
      required: ["id"],
    },
    example: { id: 1, releases: 5 },
    cacheTtl: 86400,
    async run(i) {
      const id = dgId(i.id, "id");
      const n = Number(i.releases ?? 15);
      const [x, rel] = await Promise.all([discogs(`labels/${id}`), n ? discogs(`labels/${id}/releases`, { per_page: n }) : Promise.resolve(null)]);
      return {
        id: x.id,
        name: x.name,
        profile: clip(String(x.profile ?? "").replace(/\[[a-z]=?([^\]]*)\]/gi, "$1"), 1500),
        contact: clip(x.contact_info, 300),
        parent_label: x.parent_label ? { id: x.parent_label.id, name: x.parent_label.name } : null,
        sublabels: (x.sublabels ?? []).slice(0, 30).map((s: J) => ({ id: s.id, name: s.name })),
        links: x.urls ?? [],
        image: x.images?.[0]?.uri ?? null,
        releases_total: rel?.pagination?.items ?? null,
        releases: (rel?.releases ?? []).map((r: J) => ({ id: r.id, title: r.title, artist: r.artist, catno: r.catno, year: r.year || null, format: r.format })),
        url: x.uri,
      };
    },
  },
];

/* ======================================================================================
 * Spoonacular. Free plan verified at 50 points/day (X-API-Quota headers), not 150.
 * Terms allow caching for at most 1 hour, so cacheTtl is 3600 and daily caps are tight.
 * ==================================================================================== */

const SPOON = "https://api.spoonacular.com";
const spBase = {
  kind: "data" as const,
  category: "other",
  upstream: "spoonacular food API",
  attribution: "Powered by spoonacular (https://spoonacular.com/food-api). Recipes belong to their original sources: credit the source named in each recipe (sourceName/creditsText, license).",
  requiresEnv: "SPOONACULAR_API_KEY",
  cacheTtl: 3600,
  probe: { everyMinutes: 1440 },
};
const SP_LIMITS = "spoonacular free plan: 50 points/day for the whole key (each call costs about 1 point plus ~0.01-0.05 per result); Tollvex caps each spoonacular tool per day. Results may be cached 1 hour at most (spoonacular terms).";
const spoon = (path: string, params: Record<string, unknown> = {}) => {
  const key = process.env.SPOONACULAR_API_KEY ?? "";
  return keyed(`${SPOON}/${path}?${qs(params)}&apiKey=${q(key)}`, key);
};
const NUTR = ["Calories", "Protein", "Fat", "Saturated Fat", "Carbohydrates", "Net Carbohydrates", "Sugar", "Fiber", "Sodium", "Cholesterol"];
const nutrients = (list: J, all = false) =>
  Object.fromEntries(
    (Array.isArray(list) ? list : [])
      .filter((n: J) => all || NUTR.includes(n.name))
      .map((n: J) => [n.name.toLowerCase().replace(/\s+/g, "_"), { amount: n.amount, unit: n.unit, daily_pct: n.percentOfDailyNeeds ?? undefined }]),
  );
const spRecipe = (r: J) => ({
  id: r.id,
  title: r.title,
  ready_in_minutes: r.readyInMinutes ?? null,
  servings: r.servings ?? null,
  health_score: r.healthScore ?? null,
  price_per_serving_usd: r.pricePerServing !== undefined ? Math.round(r.pricePerServing) / 100 : null,
  diets: r.diets ?? [],
  cuisines: r.cuisines ?? [],
  dish_types: r.dishTypes ?? [],
  flags: r.vegetarian === undefined ? undefined : { vegetarian: r.vegetarian, vegan: r.vegan, gluten_free: r.glutenFree, dairy_free: r.dairyFree, very_healthy: r.veryHealthy, cheap: r.cheap },
  nutrition_per_serving: r.nutrition?.nutrients ? nutrients(r.nutrition.nutrients) : undefined,
  image: r.image ?? null,
  source: r.sourceName || r.creditsText || null,
  source_url: r.sourceUrl ?? null,
  license: r.license ?? null,
  url: r.spoonacularSourceUrl ?? `https://spoonacular.com/recipes/-${r.id}`,
});

const SPOONACULAR_TOOLS: BuiltinTool[] = [
  {
    ...spBase,
    slug: "spoonacular.recipes",
    name: "Recipe search",
    summary: "Search 5,000+ recipes by dish, cuisine, diet, intolerances, ingredients to include or exclude, time and calorie/macro limits; nutrition included.",
    description:
      "spoonacular complex recipe search. diet: vegetarian, vegan, gluten free, ketogenic, paleo, pescetarian, whole30... intolerances: dairy, egg, gluten, peanut, seafood, shellfish, soy, tree nut, wheat... type: main course, dessert, breakfast, salad, soup... Each result has time, servings, price per serving, diet flags and key nutrients per serving.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        cuisine: { type: "string", description: "e.g. italian, mexican, thai (comma list)" },
        diet: { type: "string" },
        intolerances: { type: "string" },
        include_ingredients: { type: "string", description: "Comma list" },
        exclude_ingredients: { type: "string", description: "Comma list" },
        type: { type: "string" },
        max_ready_time: { type: "integer", minimum: 1 },
        max_calories: { type: "integer", minimum: 1 },
        min_protein: { type: "integer", minimum: 0 },
        max_carbs: { type: "integer", minimum: 0 },
        sort: { type: "string", enum: ["popularity", "healthiness", "time", "price", "calories", "random"], default: "popularity" },
        number: { type: "integer", minimum: 1, maximum: 10, default: 5 },
        offset: { type: "integer", minimum: 0, maximum: 900, default: 0 },
      },
    },
    example: { query: "pasta", diet: "vegetarian", max_ready_time: 30, number: 2 },
    globalDailyLimit: 6,
    limits: SP_LIMITS,
    async run(i) {
      const r = await spoon("recipes/complexSearch", {
        query: str(i.query),
        cuisine: str(i.cuisine),
        diet: str(i.diet),
        intolerances: str(i.intolerances),
        includeIngredients: str(i.include_ingredients),
        excludeIngredients: str(i.exclude_ingredients),
        type: str(i.type),
        maxReadyTime: i.max_ready_time,
        maxCalories: i.max_calories,
        minProtein: i.min_protein,
        maxCarbs: i.max_carbs,
        sort: i.sort ?? "popularity",
        sortDirection: i.sort === "time" || i.sort === "price" || i.sort === "calories" ? "asc" : "desc",
        number: Number(i.number ?? 5),
        offset: i.offset,
        addRecipeInformation: "true",
        addRecipeNutrition: "true",
      });
      return { total: r.totalResults ?? null, recipes: (r.results ?? []).map(spRecipe) };
    },
  },
  {
    ...spBase,
    slug: "spoonacular.recipe",
    name: "Recipe details and nutrition",
    summary: "Full recipe: ingredients with amounts, step-by-step instructions with equipment, nutrition per serving, caloric breakdown, wine pairing, price.",
    description: "Give a spoonacular recipe id (from spoonacular.recipes or by_ingredients). all_nutrients=true returns every micronutrient instead of the main ten.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, all_nutrients: { type: "boolean", default: false } },
      required: ["id"],
    },
    example: { id: 716429 },
    globalDailyLimit: 6,
    limits: SP_LIMITS,
    async run(i) {
      const r = await spoon(`recipes/${Number(i.id)}/information`, { includeNutrition: "true" });
      const n = r.nutrition ?? {};
      return {
        ...spRecipe({ ...r, nutrition: undefined }),
        summary: clip(r.summary, 800),
        ingredients: (r.extendedIngredients ?? []).map((x: J) => ({ name: x.nameClean || x.name, amount: x.amount, unit: x.unit, original: x.original, aisle: x.aisle ?? null })),
        steps: (r.analyzedInstructions ?? []).flatMap((block: J) =>
          (block.steps ?? []).map((s: J) => ({ section: block.name || undefined, number: s.number, step: s.step, equipment: (s.equipment ?? []).map((e: J) => e.name), minutes: s.length?.unit === "minutes" ? s.length.number : undefined })),
        ),
        instructions_text: (r.analyzedInstructions ?? []).length ? undefined : clip(r.instructions, 3000),
        nutrition_per_serving: nutrients(n.nutrients, Boolean(i.all_nutrients)),
        caloric_breakdown_pct: n.caloricBreakdown ? { protein: n.caloricBreakdown.percentProtein, fat: n.caloricBreakdown.percentFat, carbs: n.caloricBreakdown.percentCarbs } : null,
        weight_per_serving_g: n.weightPerServing?.amount ?? null,
        wine_pairing: r.winePairing?.pairedWines?.length ? { wines: r.winePairing.pairedWines, note: r.winePairing.pairingText } : null,
      };
    },
  },
  {
    ...spBase,
    slug: "spoonacular.by_ingredients",
    name: "Recipes from what you have",
    summary: "Recipes you can make from ingredients on hand, with which ingredients are used and which are missing.",
    description: "ranking=maximize_used favors recipes using most of your ingredients; minimize_missing favors recipes needing the fewest extra items. Pantry staples (water, salt, flour) are ignored by default.",
    inputSchema: {
      type: "object",
      properties: {
        ingredients: { type: "string", description: "Comma list, e.g. chicken, rice, broccoli" },
        ranking: { type: "string", enum: ["maximize_used", "minimize_missing"], default: "minimize_missing" },
        ignore_pantry: { type: "boolean", default: true },
        number: { type: "integer", minimum: 1, maximum: 10, default: 5 },
      },
      required: ["ingredients"],
    },
    example: { ingredients: "chicken, rice, broccoli", number: 2 },
    globalDailyLimit: 4,
    limits: SP_LIMITS,
    async run(i) {
      const r = await spoon("recipes/findByIngredients", {
        ingredients: String(i.ingredients),
        ranking: i.ranking === "maximize_used" ? 1 : 2,
        ignorePantry: i.ignore_pantry === false ? "false" : "true",
        number: Number(i.number ?? 5),
      });
      return {
        recipes: (Array.isArray(r) ? r : []).map((x: J) => ({
          id: x.id,
          title: x.title,
          used_count: x.usedIngredientCount,
          missing_count: x.missedIngredientCount,
          used: (x.usedIngredients ?? []).map((g: J) => g.original ?? g.name),
          missing: (x.missedIngredients ?? []).map((g: J) => g.original ?? g.name),
          likes: x.likes ?? null,
          image: x.image ?? null,
          url: `https://spoonacular.com/recipes/-${x.id}`,
        })),
      };
    },
  },
  {
    ...spBase,
    slug: "spoonacular.ingredient",
    name: "Ingredient nutrition, substitutes and unit conversion",
    summary: "Nutrition and cost of an ingredient amount, substitutes for an ingredient, or ingredient-aware unit conversion (2 cups flour in grams).",
    description:
      "mode=info: finds the ingredient and returns nutrition for amount+unit, estimated cost, aisle and categories (2 calls). mode=substitutes: common replacements. mode=convert: converts amount between units using the ingredient's density (cups to grams, etc.).",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["info", "substitutes", "convert"], default: "info" },
        name: { type: "string", description: "Ingredient, e.g. butter" },
        amount: { type: "number", minimum: 0, default: 100 },
        unit: { type: "string", default: "grams", description: "Unit of amount (info and convert source unit)" },
        target_unit: { type: "string", description: "convert only, e.g. grams" },
      },
      required: ["name"],
    },
    example: { mode: "convert", name: "flour", amount: 2, unit: "cups", target_unit: "grams" },
    globalDailyLimit: 3,
    limits: SP_LIMITS,
    async run(i) {
      const name = String(i.name).trim();
      if (i.mode === "substitutes") {
        const r = await spoon("food/ingredients/substitutes", { ingredientName: name });
        if (r.status === "failure") throw new UpstreamError(r.message ?? "no substitutes found");
        return { ingredient: r.ingredient ?? name, substitutes: r.substitutes ?? [], note: r.message ?? null };
      }
      if (i.mode === "convert") {
        if (!str(i.target_unit)) throw new UpstreamError("give target_unit");
        const r = await spoon("recipes/convert", { ingredientName: name, sourceAmount: i.amount ?? 100, sourceUnit: str(i.unit) ?? "grams", targetUnit: str(i.target_unit) });
        return { ingredient: name, source: { amount: r.sourceAmount, unit: r.sourceUnit }, target: { amount: r.targetAmount, unit: r.targetUnit }, answer: r.answer ?? null };
      }
      const s = await spoon("food/ingredients/search", { query: name, number: 1 });
      const hit = s.results?.[0];
      if (!hit) throw new UpstreamError(`no ingredient matches "${name}"`);
      const r = await spoon(`food/ingredients/${hit.id}/information`, { amount: i.amount ?? 100, unit: str(i.unit) ?? "grams" });
      return {
        id: r.id,
        name: r.name,
        amount: r.amount,
        unit: r.unit,
        aisle: r.aisle ?? null,
        categories: r.categoryPath ?? [],
        estimated_cost: r.estimatedCost ? { value: r.estimatedCost.value, unit: r.estimatedCost.unit } : null,
        possible_units: r.possibleUnits ?? [],
        nutrition: nutrients(r.nutrition?.nutrients, true),
        caloric_breakdown_pct: r.nutrition?.caloricBreakdown ? { protein: r.nutrition.caloricBreakdown.percentProtein, fat: r.nutrition.caloricBreakdown.percentFat, carbs: r.nutrition.caloricBreakdown.percentCarbs } : null,
        image: r.image ? `https://img.spoonacular.com/ingredients_250x250/${r.image}` : null,
      };
    },
  },
  {
    ...spBase,
    slug: "spoonacular.meal_plan",
    name: "Meal plan generator",
    summary: "Generate a one-day or one-week meal plan hitting a calorie target, for a diet and excluding ingredients, with daily nutrient totals.",
    description: "spoonacular meal planner. Returns breakfast, lunch and dinner recipes (ids usable with spoonacular.recipe) plus calories, protein, fat and carbs per day.",
    inputSchema: {
      type: "object",
      properties: {
        time_frame: { type: "string", enum: ["day", "week"], default: "day" },
        target_calories: { type: "integer", minimum: 500, maximum: 8000, default: 2000 },
        diet: { type: "string" },
        exclude: { type: "string", description: "Comma list of ingredients or allergens to exclude" },
      },
    },
    example: { time_frame: "day", target_calories: 2000, diet: "vegetarian" },
    globalDailyLimit: 2,
    limits: SP_LIMITS,
    async run(i) {
      const r = await spoon("mealplanner/generate", { timeFrame: i.time_frame ?? "day", targetCalories: i.target_calories ?? 2000, diet: str(i.diet), exclude: str(i.exclude) });
      const meal = (m: J) => ({ id: m.id, title: m.title, ready_in_minutes: m.readyInMinutes, servings: m.servings, source_url: m.sourceUrl ?? null, url: `https://spoonacular.com/recipes/-${m.id}` });
      const totals = (n: J) => (n ? { calories: n.calories, protein_g: n.protein, fat_g: n.fat, carbs_g: n.carbohydrates } : null);
      if (r.week) {
        return {
          time_frame: "week",
          days: Object.entries(r.week).map(([day, d]) => ({ day, meals: ((d as J).meals ?? []).map(meal), nutrients: totals((d as J).nutrients) })),
        };
      }
      return { time_frame: "day", meals: (r.meals ?? []).map(meal), nutrients: totals(r.nutrients) };
    },
  },
  {
    ...spBase,
    slug: "spoonacular.wine",
    name: "Wine pairing",
    summary: "Wines that pair with a dish or cuisine, dishes that pair with a wine, a wine's description, or bottle recommendations with price and rating.",
    description: "mode=pairing (food: steak, salmon, curry, italian...), dishes (wine: merlot), description (wine: riesling), recommendation (wine: malbec, optional max_price USD, min_rating 0-1).",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["pairing", "dishes", "description", "recommendation"], default: "pairing" },
        food: { type: "string" },
        wine: { type: "string" },
        max_price: { type: "number", minimum: 1 },
        min_rating: { type: "number", minimum: 0, maximum: 1 },
        number: { type: "integer", minimum: 1, maximum: 10, default: 3 },
      },
    },
    example: { mode: "pairing", food: "steak" },
    globalDailyLimit: 3,
    limits: SP_LIMITS,
    async run(i) {
      const mode = String(i.mode ?? "pairing");
      if (mode === "pairing") {
        if (!str(i.food)) throw new UpstreamError("give food");
        const r = await spoon("food/wine/pairing", { food: str(i.food), maxPrice: i.max_price });
        if (r.status === "failure") throw new UpstreamError(r.message ?? "no pairing found");
        return {
          food: i.food,
          wines: r.pairedWines ?? [],
          note: r.pairingText || null,
          bottles: (r.productMatches ?? []).map((p: J) => ({ title: p.title, price: p.price, rating: p.averageRating, reviews: p.ratingCount, description: clip(p.description, 300), link: p.link })),
        };
      }
      if (!str(i.wine)) throw new UpstreamError("give wine");
      if (mode === "dishes") {
        const r = await spoon("food/wine/dishes", { wine: str(i.wine) });
        if (r.status === "failure") throw new UpstreamError(r.message ?? "no dishes found");
        return { wine: i.wine, dishes: r.pairings ?? [], note: r.text ?? null };
      }
      if (mode === "description") {
        const r = await spoon("food/wine/description", { wine: str(i.wine) });
        if (r.status === "failure") throw new UpstreamError(r.message ?? "unknown wine");
        return { wine: i.wine, description: r.wineDescription ?? null };
      }
      const r = await spoon("food/wine/recommendation", { wine: str(i.wine), maxPrice: i.max_price, minRating: i.min_rating, number: Number(i.number ?? 3) });
      if (r.status === "failure") throw new UpstreamError(r.message ?? "no recommendations");
      return {
        wine: i.wine,
        total_found: r.totalFound ?? null,
        bottles: (r.recommendedWines ?? []).map((p: J) => ({ title: p.title, price: p.price, rating: p.averageRating, reviews: p.ratingCount, description: clip(p.description, 300), link: p.link, image: p.imageUrl ?? null })),
      };
    },
  },
  {
    ...spBase,
    slug: "spoonacular.products",
    name: "Grocery product lookup",
    summary: "Search 600,000+ US packaged grocery products, or get one product's nutrition, ingredients, badges and serving size.",
    description: "Without id: search by text. With id: product details (brand, badges like gluten_free, ingredient list, nutrition per serving, serving size, spoonacular score).",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" }, id: { type: "integer" }, number: { type: "integer", minimum: 1, maximum: 10, default: 5 } },
    },
    example: { query: "greek yogurt", number: 3 },
    globalDailyLimit: 3,
    limits: SP_LIMITS,
    async run(i) {
      if (i.id !== undefined) {
        const p = await spoon(`food/products/${Number(i.id)}`);
        return {
          id: p.id,
          title: p.title,
          brand: p.brand ?? null,
          badges: p.badges ?? [],
          important_badges: p.importantBadges ?? [],
          ingredients: p.ingredientList ? clip(p.ingredientList, 1500) : null,
          serving: p.servings ? { size: p.servings.size, unit: p.servings.unit, raw: p.servings.raw ?? null } : null,
          nutrition: nutrients(p.nutrition?.nutrients),
          score: p.spoonacularScore ?? null,
          price: p.price ?? null,
          image: p.image ?? null,
        };
      }
      if (!str(i.query)) throw new UpstreamError("give query or id");
      const r = await spoon("food/products/search", { query: str(i.query), number: Number(i.number ?? 5) });
      return { total: r.totalProducts ?? null, products: (r.products ?? []).map((p: J) => ({ id: p.id, title: p.title, image: p.image ?? null })) };
    },
  },
];

export const MISC_KEYED_TOOLS: BuiltinTool[] = [
  ...NPS_TOOLS,
  ...RIDB_TOOLS,
  ...NREL_TOOLS,
  ...FEC_TOOLS,
  ...CONGRESS_TOOLS,
  ...SI_TOOLS,
  ...SCORECARD_TOOLS,
  ...PULSEDIVE_TOOLS,
  ...RAWG_TOOLS,
  ...DISCOGS_TOOLS,
  ...SPOONACULAR_TOOLS,
];
