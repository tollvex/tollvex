# Contributing to Tollvex

Thank you for helping. Bug reports, new tools, better docs and small fixes are all welcome.

## Set up

You need Node 22 or newer.

```sh
git clone https://github.com/tollvex/tollvex.git
cd tollvex
npm install
npm run dev     # http://localhost:3000
```

The database is a local file made on the first request. Put upstream keys in `.secrets.local`, which git ignores. Never use `.env.local` here: the Cloudflare build copies every `.env*` file into the Worker.

Before you open a pull request, run:

```sh
npm run typecheck
npm run lint
```

## Add a tool

A tool is one object in a file under [`src/lib/tools/`](src/lib/tools). Pick the file that fits the area and add yours to its list:

```ts
{
  slug: "postcode.lookup",
  name: "UK postcode lookup",
  kind: "data",
  category: "geo",
  summary: "Find the district, region and coordinates of a UK postcode.",
  description: "postcodes.io, built on open data from Ordnance Survey and the ONS.",
  upstream: "postcodes.io",
  inputSchema: {
    type: "object",
    properties: { postcode: { type: "string", description: "For example SW1A 1AA" } },
    required: ["postcode"],
  },
  example: { postcode: "SW1A 1AA" },
  async run({ postcode }) {
    const r = await getJson<{ result: Record<string, unknown> }>(`https://api.postcodes.io/postcodes/${q(String(postcode))}`);
    return r.result;
  },
},
```

Then add its credit to [`attributions.ts`](src/lib/tools/attributions.ts). The catalog, the docs, the MCP server and the OpenAPI file pick the tool up by themselves.

A good tool:

- **Uses a source whose terms allow it.** Tollvex passes the data on to other people, so read the terms for redistribution, caching and commercial use, and link them in your pull request. This is the most common reason to turn a tool down.
- **Is free to run.** If it needs a key, set `requiresEnv`, and the tool stays hidden until the key is there. If the free quota is small, set `globalDailyLimit`.
- **Returns a small, flat answer.** Agents pay for every token. Keep what matters, and put the unit in the name, like `temperature_c`.
- **Fails clearly.** Throw an error that tells the agent what to fix. Failed calls are never counted.
- **Is honest.** Say in the description where the data comes from, how old it can be and what is missing.

Helpers such as `getJson` are in [`shared.ts`](src/lib/tools/shared.ts). They handle timeouts, one retry and readable errors. Fetch any address that a user gives you through [`net.ts`](src/lib/net.ts), which blocks private networks.

## Pull requests

- One change per pull request.
- Say what it does and how you tested it. For a tool, paste one real call and its answer, without your key.
- Write text for people who are new to this: short sentences and plain words.

By contributing you agree that your work is under the [Apache License 2.0](LICENSE).

## Be kind

Talk about the work, not the person. Harassment of any kind gets you removed.
