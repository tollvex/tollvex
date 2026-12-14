# tollvex

Official JavaScript/TypeScript client and CLI for [Tollvex](https://tollvex.com), quantum-ready tools for AI agents: real quantum hardware, quantum randomness and a circuit simulator, plus 300+ tools, data sources and models behind one free API key. Zero dependencies, Node 18+.

## Install

```sh
npm install tollvex
```

Get a free key at [tollvex.com/signup](https://tollvex.com/signup) and set it as `TOLLVEX_API_KEY`.

## Use

```ts
import { Tollvex } from "tollvex";

const tv = new Tollvex(); // reads TOLLVEX_API_KEY

const r = await tv.run("weather.current", { city: "Lisbon" });
console.log(r.output, r.attribution);

// Up to 10 calls in parallel; each result has `ok`.
const { results } = await tv.batch([
  { tool: "fx.rates", input: { base: "EUR", symbols: ["USD"] } },
  { tool: "crypto.price", input: { symbols: ["BTC"] } },
]);

const tools = await tv.listTools({ q: "npm" }); // no key needed
const usage = await tv.usage(); // today's limits and this key's policy
```

Errors throw `TollvexError` with `status` and `code` (`invalid_input`, `scope_denied`, `daily_limit_reached`, ...). Failed calls do not count toward your limits.

Models are OpenAI-compatible; use any OpenAI client with `baseURL: tv.openaiBaseUrl` and your Tollvex key.

Keep the `attribution` field when you show or republish a result: it names the data source and its license.

## CLI

```sh
npx tollvex search weather
npx tollvex info weather.current
npx tollvex run weather.current city=Lisbon
npx tollvex run fx.rates '{"base":"EUR","symbols":["USD","JPY"]}'
npx tollvex usage
npx tollvex status
```

Add `--json` for the raw response.

## License

Apache-2.0. Data returned by tools stays under its source's license; see [tollvex.com/legal](https://tollvex.com/legal).
