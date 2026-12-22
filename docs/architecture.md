# Architecture

How a call travels through the code, and where to look when you want to change something.

![How Tollvex works](../media/how-it-works.png)

## The path of one call

1. A request arrives over REST (`POST /api/v1/tools/{slug}/run`), as part of a batch (`POST /api/v1/batch`, up to 10 calls in parallel) or over MCP (`POST /mcp`).
2. [`src/lib/auth.ts`](../src/lib/auth.ts) finds the account from a hash of the key.
3. [`src/lib/gateway.ts`](../src/lib/gateway.ts) checks what the key may do, checks the input against the tool's schema and checks the daily limits in [`src/lib/quota.ts`](../src/lib/quota.ts).
4. If the same call was answered a moment ago and the source allows it, [`src/lib/cache.ts`](../src/lib/cache.ts) returns that answer.
5. Otherwise the tool's `run` function calls the source.
6. The result goes back with its `attribution` and the caller's `quota`. A failed call is recorded for the status page and never counted.

## Entry points

| Path | What it is |
|---|---|
| `/` `/market` `/market/[slug]` `/docs` `/base` `/quantum` `/sellers` | Public pages. A tool's page has a form that runs it. `/legal` lists terms, sources and licenses |
| `/signup` `/login` `/dashboard` | Accounts, API keys, usage and listings |
| `GET /api/v1/tools`, `POST /api/v1/tools/{slug}/run`, `POST /api/v1/batch` | Tools over REST |
| `GET /api/v1/usage` | Today's limits and the last 20 calls |
| `POST /api/v1/chat/completions`, `GET /api/v1/models` | AI models, in the OpenAI format |
| `POST /mcp` | Stateless MCP server over Streamable HTTP |
| `/SKILL.md`, `/llms.txt`, `/openapi.json` | Instructions for agents, made live from the catalog |

## Code map

| File or folder | What it does |
|---|---|
| `src/lib/tools/` | The built-in tools, one file per area |
| `src/lib/tools/attributions.ts` | The credit returned with every result |
| `src/lib/tools/base-native.ts`, `base-onchain.ts` | The Base tools: Basenames, gas, contracts, swap quotes, Alchemy and Codex, all pinned to chain id 8453 |
| `src/lib/quantum/` | Circuit simulator, OpenQASM parser, transpiler and the IBM and ANU clients |
| `src/lib/catalog.ts` | Joins built-in tools and listings from other people |
| `src/lib/models.ts` | The AI models, with their providers and fallbacks |
| `src/lib/net.ts` | Fetch that refuses private networks |
| `src/app/actions.ts` | Form actions of the site |
| `src/components/landing/` | The dot shader and the flowing background |

## Kinds of tools

| Kind | Meaning |
|---|---|
| `api` | One lookup or action |
| `data` | Datasets and records |
| `skill` | A task done by an AI model, with capped input and output. Its worst-case cost counts against the AI limit |
| `run` | A report made of several steps, with a table and CSV |

## Two Workers

- `tollvex-edge` ([`edge/`](../edge)) owns the domain, runs in the data center nearest to the visitor and answers prerendered pages and static files by itself.
- `tollvex` ([`wrangler.jsonc`](../wrangler.jsonc), built with the OpenNext adapter) runs next to the database and handles the rest: API, MCP, dashboard and forms.

Public pages are prerendered, so they must not read cookies or the database. The HTML holds both the signed-in and the signed-out version, and CSS picks one (`src/components/session-sync.tsx`). Live parts come from `/api/site/*`.

## Known gaps

- Limits are per account per day. There is no per-second limit yet.
- The check for private networks looks up DNS before connecting. In production the Workers runtime also refuses non-public addresses (`global_fetch_strictly_public`). If you host it elsewhere, add your own outbound rules.
- Tool calls and images are not translated yet on the Claude routes.
