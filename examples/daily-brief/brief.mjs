// Five sources, one request: the batch endpoint runs up to 10 calls in parallel. Node 18+, no dependencies.
//
//   TOLLVEX_API_KEY=tvx_... node brief.mjs "Lisbon"

const KEY = process.env.TOLLVEX_API_KEY;
const BASE = (process.env.TOLLVEX_BASE_URL ?? "https://tollvex.com").replace(/\/+$/, "");
const city = process.argv[2] ?? "Lisbon";

if (!KEY) {
  console.error("Set TOLLVEX_API_KEY (free at https://tollvex.com/signup)");
  process.exit(1);
}

// Each line says which tool to call and how to print its output.
const lines = [
  ["weather.current", { city }, (o) => `${o.place.name}: ${o.current.temperature_c}°C, ${o.current.conditions.replace(/_.*/, "")}`],
  ["fx.rates", { base: "EUR", symbols: ["USD", "JPY"] }, (o) => `1 EUR = ${o.rates.USD} USD = ${o.rates.JPY} JPY`],
  ["crypto.price", { symbols: ["BTC"] }, (o) => `Bitcoin: $${Math.round(o.prices[0].price).toLocaleString("en-US")}`],
  ["earthquakes.recent", { min_magnitude: "4.5", period: "day", limit: 100 }, (o) => `Earthquakes of magnitude 4.5 or more in the past day: ${o.count}`],
  ["iss.position", {}, (o) => `Space Station: ${o.altitude_km ? `${Math.round(o.altitude_km)} km up, ` : ""}at ${o.latitude.toFixed(1)}, ${o.longitude.toFixed(1)}`],
];

const res = await fetch(`${BASE}/api/v1/batch`, {
  method: "POST",
  headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
  body: JSON.stringify({ calls: lines.map(([tool, input]) => ({ tool, input })) }),
});
const json = await res.json();
if (!res.ok) {
  console.error(`${json.error?.code}: ${json.error?.message}`);
  process.exit(1);
}

const credits = new Set();
json.results.forEach((r, i) => {
  if (!r.ok) return console.log(`${lines[i][0]} failed: ${r.error?.message}`);
  console.log(lines[i][2](r.output));
  if (r.attribution) credits.add(r.attribution);
});
console.log(`\nSources\n${[...credits].map((c) => `- ${c}`).join("\n")}`);
