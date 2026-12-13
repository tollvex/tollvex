/**
 * ISS position from the trajectory file NASA's flight team publishes: state vectors in EME2000,
 * one every four minutes, about two weeks ahead. Pure math, no network.
 */

type Vec = [number, number, number];
export type StateVector = { t: number; r: Vec; v: Vec };

const DEG = Math.PI / 180;
const ARCSEC = DEG / 3600;
const EARTH_RADIUS_KM = 6378.137;
const E2 = 0.00669437999014;

/** The two state vectors around `at`, or null when the file does not cover that moment. */
export function bracket(oem: string, at: number): [StateVector, StateVector] | null {
  let before: StateVector | null = null;
  for (const line of oem.split("\n")) {
    if (!/^\d{4}-\d\d-\d\dT/.test(line)) continue;
    const f = line.trim().split(/\s+/);
    const t = Date.parse(`${f[0]}Z`);
    if (t <= at && at - t > 600_000) continue;
    const n = f.slice(1, 7).map(Number);
    if (n.length !== 6 || n.some(Number.isNaN) || Number.isNaN(t)) continue;
    const s: StateVector = { t, r: [n[0], n[1], n[2]], v: [n[3], n[4], n[5]] };
    if (t <= at) before = s;
    else return before ? [before, s] : null;
  }
  return null;
}

/** Cubic Hermite between two state vectors; well under a kilometre off over four minutes. */
function interpolate([a, b]: [StateVector, StateVector], at: number): { r: Vec; v: Vec } {
  const h = (b.t - a.t) / 1000;
  const s = (at - a.t) / (b.t - a.t);
  const r = [0, 1, 2].map(
    (i) =>
      (1 + 2 * s) * (1 - s) ** 2 * a.r[i] + s * (1 - s) ** 2 * h * a.v[i] + s * s * (3 - 2 * s) * b.r[i] + s * s * (s - 1) * h * b.v[i],
  ) as Vec;
  // The curve's own slope; a straight line between the two velocities would read about 1% slow.
  const v = [0, 1, 2].map(
    (i) => ((6 * s * s - 6 * s) * (a.r[i] - b.r[i])) / h + (1 - s) * (1 - 3 * s) * a.v[i] + s * (3 * s - 2) * b.v[i],
  ) as Vec;
  return { r, v };
}

const rotZ = ([x, y, z]: Vec, a: number): Vec => [Math.cos(a) * x + Math.sin(a) * y, -Math.sin(a) * x + Math.cos(a) * y, z];
const rotY = ([x, y, z]: Vec, a: number): Vec => [Math.cos(a) * x - Math.sin(a) * z, y, Math.sin(a) * x + Math.cos(a) * z];

/** Unit vector towards the Sun, equator of date (good to about 0.01 degree). */
function sunDirection(days: number): Vec {
  const g = (357.528 + 0.9856003 * days) * DEG;
  const lon = (280.46 + 0.9856474 * days + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * DEG;
  const eps = (23.439 - 4e-7 * days) * DEG;
  return [Math.cos(lon), Math.cos(eps) * Math.sin(lon), Math.sin(eps) * Math.sin(lon)];
}

export function issAt(pair: [StateVector, StateVector], at: number) {
  const { r, v } = interpolate(pair, at);
  const days = at / 86_400_000 + 2440587.5 - 2451545;
  const T = days / 36525;
  // IAU 1976 precession from J2000 to the equator of date, then Earth's rotation (GMST 1982).
  const zeta = (2306.2181 * T + 0.30188 * T * T) * ARCSEC;
  const z = (2306.2181 * T + 1.09468 * T * T) * ARCSEC;
  const theta = (2004.3109 * T - 0.42665 * T * T) * ARCSEC;
  const ofDate = rotZ(rotY(rotZ(r, -zeta), theta), -z);
  const gmst = (280.46061837 + 360.98564736629 * days + 0.000387933 * T * T) * DEG;
  const [x, y, zz] = rotZ(ofDate, gmst % (2 * Math.PI));

  const p = Math.hypot(x, y);
  let lat = Math.atan2(zz, p * (1 - E2));
  let N = EARTH_RADIUS_KM;
  for (let i = 0; i < 5; i++) {
    N = EARTH_RADIUS_KM / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
    lat = Math.atan2(zz + E2 * N * Math.sin(lat), p);
  }
  const altitude = p * Math.cos(lat) + zz * Math.sin(lat) - EARTH_RADIUS_KM * Math.sqrt(1 - E2 * Math.sin(lat) ** 2);

  // In Earth's shadow when it is behind the Earth and inside the shadow cylinder.
  const sun = sunDirection(days);
  const along = ofDate[0] * sun[0] + ofDate[1] * sun[1] + ofDate[2] * sun[2];
  const aside = Math.sqrt(Math.max(0, ofDate[0] ** 2 + ofDate[1] ** 2 + ofDate[2] ** 2 - along ** 2));

  return {
    latitude: Number((lat / DEG).toFixed(4)),
    longitude: Number((Math.atan2(y, x) / DEG).toFixed(4)),
    altitude_km: Number(altitude.toFixed(1)),
    velocity_kmh: Math.round(Math.hypot(...v) * 3600),
    visibility: along < 0 && aside < EARTH_RADIUS_KM ? "eclipsed" : "daylight",
  };
}
