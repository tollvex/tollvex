# Tollvex

**[tollvex.com](https://tollvex.com)** · [Docs](https://tollvex.com/docs) · [Market](https://tollvex.com/market) · [Status](https://tollvex.com/status) · [X](https://x.com/tollvex)

Quantum-ready tools for AI agents: run circuits on real IBM quantum computers, draw true quantum randomness, simulate circuits exactly and check post-quantum crypto, next to hundreds of free tools, data APIs, AI skills and models. One free API key, within daily limits. Agents connect over MCP or REST, or by reading `/SKILL.md`.

## Run locally

```powershell
npm.cmd install
npm.cmd run dev          # http://localhost:3000
```

No setup is needed. The database is a SQLite file created at `./data/tollvex.db` on first request. Optional settings are listed in `.env.example`. Put local values in `.secrets.local` (same format, gitignored). Do not use `.env*.local`: the Cloudflare adapter bundles every `.env*` file into the Worker.

## What's inside

| Path | What it is |
|---|---|
| `/` `/market` `/market/[slug]` `/docs` `/sellers` | Public pages. A listing's page has a "Try it" box that runs the tool. `/legal` lists terms, sources and licenses. |
| `/signup` `/login` `/dashboard` | Accounts, API keys, usage, seller listings |
| `GET /api/v1/tools`, `POST /api/v1/tools/{slug}/run`, `POST /api/v1/batch` | Tools REST API (batch: up to 10 calls in parallel) |
| `GET /api/v1/usage` | Today's free limits and the last 20 calls |
| `POST /api/v1/chat/completions`, `GET /api/v1/models` | OpenAI-compatible model proxy. Enabled only when `ANTHROPIC_API_KEY` (Claude, via the official SDK, text only for now) or `OPENROUTER_API_KEY` is set. |
| `POST /mcp` | Stateless MCP server (Streamable HTTP) with `search_tools`, `run_tool`, `get_usage` |
| `/SKILL.md`, `/llms.txt` | Instructions for agents, generated live from the catalog |

Code map:

- `src/lib/gateway.ts`: auth and running listings.
- `src/lib/quota.ts`: free daily limits (tool calls, per-user AI budget, shared Claude pool).
- `src/lib/tools/attributions.ts`: source credit returned with every result.
- `src/lib/tools/`: first-party catalog, one file per area (search, dev, geo, finance, science, utility, skills, runs).
- `src/lib/catalog.ts`: merges first-party and seller listings.
- `src/lib/net.ts`: SSRF-guarded fetch.
- `src/app/actions.ts`: form actions.

Catalog kinds:

- **api**: one lookup or action.
- **data**: datasets and records.
- **skill**: an AI task done by Claude with capped input and output; `aiCostMicros` is its worst-case cost, counted against the AI limit.
- **run**: a multi-step report with a table and CSV.

Model tokens count against the daily AI limit at the provider's list rate. Tools that need a free upstream key (`requiresEnv`) stay hidden until that key is set; see `.env.example`.

Tollvex is free. AI cost tracking uses integer micro-dollars (`1_000_000` = $1).

Limits (env vars, defaults): `FREE_DAILY_CALLS` (1000 tool calls per user), `FREE_DAILY_AI_MICROS` (300000 = $0.30 per user), `FREE_DAILY_CLAUDE_GLOBAL_MICROS` (1000000 = $1 per day for all users together, paid by the Anthropic key).

## Preview on the Cloudflare runtime

1. Put `DATABASE_URL`, `DATABASE_AUTH_TOKEN` and `ANTHROPIC_API_KEY` in `.dev.vars`.
2. Run `npm.cmd run cf:preview`. It serves the app on http://localhost:8787.

## Deploying (Cloudflare Workers + Turso)

Production is two Cloudflare Workers and a Turso database:

- `tollvex-edge` (`edge/`) owns the domain, runs in the data center nearest to the visitor and answers the prerendered pages and static files itself.
- `tollvex` (`wrangler.jsonc`, built with the OpenNext adapter) runs next to the database and handles everything else: API, MCP, dashboard, forms.

Public pages are prerendered, so they must not read cookies or the database. Signed-in and signed-out variants are both in the HTML and picked by CSS (`src/components/session-sync.tsx`); live parts are fetched from `/api/site/*`. Next.js is pinned to 16.4.6 because the adapter does not yet handle 16.5.

1. Set these Worker secrets: `DATABASE_URL`, `DATABASE_AUTH_TOKEN`, `ANTHROPIC_API_KEY`. Use `npx wrangler secret put NAME` or the Cloudflare dashboard. `NEXT_PUBLIC_BASE_URL` is set in `wrangler.jsonc`.
2. Deploy with `npm.cmd run cf:deploy`. It builds with the names (never the values) of the Worker's secrets, so prerendered pages list the same tools as production, then deploys both Workers. After adding or removing a secret, deploy again.

On Windows, a local `cf:build` needs Developer Mode turned on, because the build creates symlinks.

## Known gaps (MVP)

- Limits are per account per day; there is no per-second rate limit yet.
- Every result carries its source and license. Some sources restrict redistribution, so check the terms before you republish their data.
- The SSRF guard checks DNS before connecting. In production the Workers runtime also refuses non-public addresses (`global_fetch_strictly_public`); if you host it elsewhere, add your own egress rules.
- Claude rates in `src/lib/models.ts` are Anthropic list prices, used for the AI limit; recheck them when Anthropic changes pricing. Tool calls and images are not translated yet on Claude routes.
