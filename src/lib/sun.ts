/**
 * Sunrise, sunset, solar noon and twilight from the standard sunrise equation
 * (NOAA-style approximation, accurate to about a minute at mid latitudes).
 * Computed locally, so no third-party API or licence is involved.
 */
const RAD = Math.PI / 180;
const J2000 = 2451545.0;
const toJulian = (ms: number) => ms / 86_400_000 + 2440587.5;
const fromJulian = (j: number) => new Date((j - 2440587.5) * 86_400_000);

export type SunTimes = {
  date: string;
  solar_noon: string;
  sunrise: string | null;
  sunset: string | null;
  civil_twilight_begin: string | null;
  civil_twilight_end: string | null;
  day_length_hours: number;
  polar: "day" | "night" | null;
};

export function sunTimes(latitude: number, longitude: number, dateISO?: string): SunTimes {
  // Day number counted from 0h UTC of the requested date (the equation's convention).
  const day = dateISO ? new Date(`${dateISO}T00:00:00Z`) : new Date(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
  if (Number.isNaN(day.getTime())) throw new Error("date must be YYYY-MM-DD");
  const n = Math.ceil(toJulian(day.getTime()) - J2000 + 0.0008);
  const jStar = n - longitude / 360;
  const M = (357.5291 + 0.98560028 * jStar) % 360;
  const C = 1.9148 * Math.sin(M * RAD) + 0.02 * Math.sin(2 * M * RAD) + 0.0003 * Math.sin(3 * M * RAD);
  const lambda = (M + C + 180 + 102.9372) % 360;
  const jTransit = J2000 + jStar + 0.0053 * Math.sin(M * RAD) - 0.0069 * Math.sin(2 * lambda * RAD);
  const sinDecl = Math.sin(lambda * RAD) * Math.sin(23.4397 * RAD);
  const cosDecl = Math.cos(Math.asin(sinDecl));
  const iso = (j: number) => fromJulian(j).toISOString().replace(/\.\d{3}Z$/, "Z");
  /** Rise/set for the sun's centre at `elevationDeg`; cos(w) outside [-1, 1] means it never crosses that altitude. */
  const pair = (elevationDeg: number) => {
    const cosW = (Math.sin(elevationDeg * RAD) - Math.sin(latitude * RAD) * sinDecl) / (Math.cos(latitude * RAD) * cosDecl);
    if (cosW > 1) return { rise: null, set: null, polar: "night" as const, hours: 0 };
    if (cosW < -1) return { rise: null, set: null, polar: "day" as const, hours: 24 };
    const w = Math.acos(cosW) / RAD;
    return { rise: iso(jTransit - w / 360), set: iso(jTransit + w / 360), polar: null, hours: (2 * w) / 15 };
  };
  const sun = pair(-0.833);
  const civil = pair(-6);
  return {
    date: day.toISOString().slice(0, 10),
    solar_noon: iso(jTransit),
    sunrise: sun.rise,
    sunset: sun.set,
    civil_twilight_begin: civil.rise,
    civil_twilight_end: civil.set,
    day_length_hours: Number(sun.hours.toFixed(2)),
    polar: sun.polar,
  };
}
