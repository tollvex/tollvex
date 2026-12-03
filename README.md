# Tollvex

The toll road for AI agents: one API key and one prepaid balance for many tools, billed per successful call. Agents connect over MCP or REST, or by reading `/SKILL.md`.

## Run locally

```powershell
npm.cmd install
npm.cmd run dev          # http://localhost:3000
```

No setup is needed. The database is a SQLite file created at `./data/tollvex.db` on first request. Optional settings are in `.env.example` (copy it to `.env.local`).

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
| `POST /api/v1/chat/completions`, `GET /api/v1/models` | OpenAI-compatible model proxy. Enabled only when `GROQ_API_KEY` / `OPENROUTER_API_KEY` is set. |
| `POST /mcp` | Stateless MCP server (Streamable HTTP) with `search_tools`, `run_tool`, `get_balance` |
| `/SKILL.md`, `/llms.txt` | Instructions for agents, generated live from the catalog |

Code map: `src/lib/gateway.ts` (auth, metering, billing), `src/lib/builtin-tools.ts` (8 first-party tools on free public APIs), `src/lib/catalog.ts`, `src/lib/net.ts` (SSRF-guarded fetch), `src/app/actions.ts` (form actions).

Money is stored as integer micro-dollars (`1_000_000` = $1).

## Tests

```powershell
npm.cmd run build; $env:PORT="3100"; npm.cmd start          # terminal 1
node scripts/smoke.mjs                                       # terminal 2: pages, all tools, billing, SSRF, MCP
```

The seller-flow test needs the server started with `$env:TOLLVEX_DEV_ALLOW_PRIVATE="1"`. Then run `node scripts/seller-smoke.mjs`.

Both scripts insert test users into the local database.

## Deploying for free

1. Create a free Turso database. Set `DATABASE_URL` and `DATABASE_AUTH_TOKEN`.
2. Import the repo into Vercel (Hobby). Set the env vars above, plus `NEXT_PUBLIC_BASE_URL=https://<project>.vercel.app`.

A local SQLite file does not persist on Vercel, so Turso (or another hosted libSQL) is required there.

## Known gaps (MVP)

- No payments: top-ups are manual (`npm run credit`), and seller payouts only accrue.
- No email verification. Signup credit can be farmed with throwaway emails, so set `SIGNUP_CREDIT_MICROS=0` before going public, or add verification.
- No rate limiting.
- SSRF guard: it checks DNS before connecting, so DNS rebinding is not covered.
- Upstream model IDs in `src/lib/models.ts` must be checked against the providers' current lists. Reselling a provider's free tier usually breaks its terms; use paid keys for real traffic.
