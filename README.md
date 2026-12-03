# Tollvex

The toll road for AI agents: one API key and one prepaid balance for many tools, billed per successful call. Agents connect over MCP or REST, or by reading `/SKILL.md`.

## Run locally

```powershell
npm.cmd install
npm.cmd run dev          # http://localhost:3000
```

No setup is needed. The database is a SQLite file created at `./data/tollvex.db` on first request. Optional settings are listed in `.env.example`. Put local values in `.secrets.local` (same format, gitignored). Do not use `.env*.local`: the Cloudflare adapter bundles every `.env*` file into the Worker.

Add credit to an account (payments are not live yet):

```powershell
npm.cmd run credit -- you@example.com 5
```

## What's inside

| Path | What it is |
|---|---|
| `/` `/market` `/market/[slug]` `/docs` `/sellers` | Public pages. A listing's page has a "Try it" box that runs the tool, billed. |
| `/signup` `/login` `/dashboard` | Accounts, API keys, usage, seller listings |
| `GET /api/v1/tools`, `POST /api/v1/tools/{slug}/run` | Tools REST API |
| `GET /api/v1/balance` | Balance and the last 20 calls |
| `POST /api/v1/chat/completions`, `GET /api/v1/models` | OpenAI-compatible model proxy. Enabled only when `ANTHROPIC_API_KEY` (Claude, via the official SDK, text only for now) or `OPENROUTER_API_KEY` is set. |
| `POST /mcp` | Stateless MCP server (Streamable HTTP) with `search_tools`, `run_tool`, `get_balance` |
| `/SKILL.md`, `/llms.txt` | Instructions for agents, generated live from the catalog |

Code map:

- `src/lib/gateway.ts`: auth, metering and billing.
- `src/lib/tools/`: first-party catalog, one file per area (search, dev, geo, finance, science, utility, skills, runs).
- `src/lib/catalog.ts`: merges first-party and seller listings.
- `src/lib/net.ts`: SSRF-guarded fetch.
- `src/app/actions.ts`: form actions.

Catalog kinds:

- **api**: one lookup or action.
- **data**: datasets and records.
- **skill**: an AI task done by Claude, sold at a fixed price with capped input and output.
- **run**: a multi-step report with a table and CSV.

Models are billed per token. Tools that need a free upstream key (`requiresEnv`) stay hidden until that key is set; see `.env.example`.

Run `node scripts/catalog-smoke.mjs` to exercise every resource with its example input.

Money is stored as integer micro-dollars (`1_000_000` = $1).

## Tests

```powershell
npm.cmd run build; $env:PORT="3100"; npm.cmd start          # terminal 1
node scripts/smoke.mjs                                       # terminal 2: pages, all tools, billing, SSRF, MCP
```

Other tests:

- `node scripts/seller-smoke.mjs`: the seller flow. Start the server with `$env:TOLLVEX_DEV_ALLOW_PRIVATE="1"` first.
- `node scripts/chat-smoke.mjs`: Claude models. This makes real calls and costs a fraction of a cent.
- `node scripts/auth-smoke.mjs`: the signup and login forms.

The tests create `@test.local` accounts. Remove them with `node scripts/cleanup-test-data.mjs`.

To test against the Cloudflare runtime instead of Node:

1. Put `DATABASE_URL`, `DATABASE_AUTH_TOKEN` and `ANTHROPIC_API_KEY` in `.dev.vars`.
2. Run `npm.cmd run cf:preview`. It serves the app on http://localhost:8787.
3. Run the same scripts with `BASE=http://localhost:8787`.

## Deploying (Cloudflare Workers + Turso)

Production runs on Cloudflare Workers through the OpenNext adapter (`wrangler.jsonc`, `open-next.config.ts`), with a Turso database. Next.js is pinned to 16.4.6 because the adapter does not yet handle 16.5.

1. Set these Worker secrets: `DATABASE_URL`, `DATABASE_AUTH_TOKEN`, `ANTHROPIC_API_KEY`. Use `npx wrangler secret put NAME` or the Cloudflare dashboard. `NEXT_PUBLIC_BASE_URL` is set in `wrangler.jsonc`.
2. Deploy with `npm.cmd run cf:deploy`, or connect the GitHub repo in Workers Builds. For Workers Builds, use build command `npx opennextjs-cloudflare build` and deploy command `npx opennextjs-cloudflare deploy`.

On Windows, a local `cf:build` needs Developer Mode turned on, because the build creates symlinks.

## Known gaps (MVP)

- No payments: top-ups are manual (`npm run credit`), and seller payouts only accrue.
- No email verification. Signup credit can be farmed with throwaway emails, so set `SIGNUP_CREDIT_MICROS=0` before going public, or add verification.
- No rate limiting.
- SSRF guard: it checks DNS before connecting, so DNS rebinding is not covered.
- Claude prices in `src/lib/models.ts` are Anthropic list price + 10%; recheck them when Anthropic changes pricing. Tool calls and images are not translated yet on Claude routes.
