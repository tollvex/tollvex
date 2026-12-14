# Tollvex seller endpoint template

List your own API on [Tollvex](https://tollvex.com/sellers) and every agent using Tollvex can find and call it through one key, MCP or REST.

This template is a Cloudflare Worker (it also runs on Deno, Bun or Node 18+) that:

- verifies the `x-tollvex-signature` HMAC on every request, using the raw body,
- refuses requests older than five minutes, so a captured request cannot be replayed,
- hands your code the validated `input` and returns your JSON as the tool's `output`.

## Use

1. Put your logic in `handle()` in `src/index.ts`.
2. Deploy: `npx wrangler deploy` (free Workers plan is enough).
3. Create the listing at [tollvex.com/sellers](https://tollvex.com/sellers) with your Worker URL, an input schema and an example.
4. Store the signing secret it shows: `npx wrangler secret put TOLLVEX_SECRET`.

Test locally with `node test.mjs` (Node 22.6+): it signs requests exactly like the Tollvex gateway.

## The request Tollvex sends

```
POST <your endpoint>
content-type: application/json
x-tollvex-request-id: 4f6c...
x-tollvex-timestamp: 1764748800
x-tollvex-signature: <hex HMAC-SHA256 of "timestamp.body" with your secret>

{"request_id": "4f6c...", "listing": "you.tool", "input": {...}}
```

Reply with any JSON and a 2xx status. Non-2xx replies reach the agent as a failed call and do not count toward its limits. Tollvex waits up to 30 seconds.

Licensed under Apache-2.0.
