# Run Tollvex yourself

## On your machine

```sh
npm install
npm run dev     # http://localhost:3000
```

On Windows PowerShell, use `npm.cmd` if `npm` is blocked.

No setup is needed. The database is a SQLite file, `./data/tollvex.db`, made on the first request.

## Settings

Every setting is optional and listed in [`.env.example`](../.env.example). Put your values in `.secrets.local`, which has the same format and is ignored by git. Do not use `.env*.local`: the Cloudflare adapter copies every `.env*` file into the Worker.

- **Upstream keys.** A tool that needs a key stays hidden until you set it.
- **AI models.** A model shows up when its provider's key is set, for example `ANTHROPIC_API_KEY` or `OPENROUTER_API_KEY`. The endpoint passes calls to a paid provider on your account, so set the limits below first.
- **Email.** Accounts are verified by email through Resend (`RESEND_API_KEY`).

| Limit | Default | Meaning |
|---|---|---|
| `FREE_DAILY_CALLS` | `1000` | Tool calls per user per day |
| `FREE_DAILY_AI_MICROS` | `300000` | AI usage per user per day, in millionths of a dollar ($0.30) |
| `FREE_DAILY_CLAUDE_GLOBAL_MICROS` | `1000000` | Claude usage per day for all users together ($1) |

The rates in `src/lib/models.ts` are the providers' list prices. Check them when a provider changes its prices.

The terms of each source apply to you too. Some allow personal use only, or forbid passing the data on, so read them before you open your copy to other people.

## Deploy to Cloudflare

Production is two Cloudflare Workers and a [Turso](https://turso.tech) database. Both fit in the free plans at the start.

1. Change the Worker names, the domain and `NEXT_PUBLIC_BASE_URL` in `wrangler.jsonc` and `edge/wrangler.jsonc`.
2. Set the Worker secrets `DATABASE_URL` and `DATABASE_AUTH_TOKEN`, plus any upstream keys, with `npx wrangler secret put NAME`.
3. Run `npm run cf:deploy`. It builds the site and deploys both Workers.

Pages are prerendered with the list of tools in them, and the build reads the names of the Worker's secrets, never the values, to know which tools are on. After you add or remove a secret, deploy again.

To try the Cloudflare runtime first, put `DATABASE_URL` and `DATABASE_AUTH_TOKEN` in `.dev.vars` and run `npm run cf:preview`. It serves the app on http://localhost:8787.

- On Windows, turn on Developer Mode. The build makes symlinks.
- Next.js is pinned to 16.4.6, because the adapter does not handle 16.5 yet.
