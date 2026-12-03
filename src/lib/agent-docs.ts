import "server-only";
import { listListings, type Listing } from "./catalog";
import { KIND_LABEL, KINDS } from "./categories";
import { formatUsd } from "./money";

function catalogTables(tools: Listing[]): string {
  return KINDS.map((k) => {
    const rows = tools.filter((t) => t.kind === k);
    if (rows.length === 0) return "";
    const lines = rows.map((t) => `| \`${t.slug}\` | ${formatUsd(t.priceMicros)} | ${t.summary} |`).join("\n");
    return `### ${KIND_LABEL[k]}\n\n| slug | price/call | what it does |\n|---|---|---|\n${lines}\n`;
  })
    .filter(Boolean)
    .join("\n");
}
import { availableModels } from "./models";

/** The SKILL.md an agent reads to connect itself. Generated live so prices stay current. */
export async function skillMarkdown(base: string): Promise<string> {
  const tools = await listListings();
  const models = availableModels();
  return `---
name: tollvex
description: Pay-per-call marketplace of tools, data APIs and models for AI agents. Use it when a task needs live data (weather, search, prices, web pages, GitHub, and seller-listed APIs) and the user has a Tollvex API key.
---

# Tollvex

Tollvex gives you one API key for many tools. Each successful call debits the user's prepaid balance by the listed price. Failed calls are not charged.

## Rules

- Ask the user for their API key; never invent one. Keys start with \`tvx_\`. Store it as the env var \`TOLLVEX_API_KEY\`.
- Before running a tool that costs more than $0.01 per call, or before more than 20 calls in one task, tell the user the expected cost.
- Never top up or pay with x402 unless the user explicitly approved that amount. If you get \`insufficient_balance\`, tell the user to top up at ${base}/dashboard.

## Step 1: get a key

The user signs up at ${base}/signup, verifies their email with the 6-digit code Tollvex sends, then creates a key at ${base}/dashboard.

## Step 2: connect (pick one)

**MCP (preferred).** Streamable HTTP endpoint: \`${base}/mcp\` with header \`Authorization: Bearer $TOLLVEX_API_KEY\`.

Claude Code:
\`\`\`
claude mcp add --transport http tollvex ${base}/mcp --header "Authorization: Bearer $TOLLVEX_API_KEY"
\`\`\`

Cursor / other clients (\`mcp.json\`):
\`\`\`json
{ "mcpServers": { "tollvex": { "url": "${base}/mcp", "headers": { "Authorization": "Bearer tvx_..." } } } }
\`\`\`

MCP tools: \`search_tools\` (free), \`run_tool\` (paid per call), \`get_balance\` (free).

**REST.**
\`\`\`
GET  ${base}/api/v1/tools                 # catalog, free, no key
POST ${base}/api/v1/tools/{slug}/run      # body: {"input": {...}}
GET  ${base}/api/v1/balance               # balance + last 20 calls
\`\`\`

\`\`\`
curl -X POST ${base}/api/v1/tools/weather.current/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" -H "content-type: application/json" \\
  -d '{"input":{"city":"Lisbon"}}'
\`\`\`
${
  models.length
    ? `
**Models (OpenAI-compatible).** Base URL \`${base}/api/v1\`, same key. Models: ${models.map((m) => `\`${m.id}\``).join(", ")}.
`
    : ""
}
## Paying with USDC (x402)

No account needed for single calls: \`POST /api/v1/tools/{slug}/run\` without a key answers **HTTP 402** with x402 v2 payment requirements (\`PAYMENT-REQUIRED\` header, same JSON in the body). Pay with any x402 client (exact scheme, USDC via EIP-3009) by resending the request with a \`PAYMENT-SIGNATURE\` header. The payment settles only if the tool succeeds. Per-call x402 charges are at least $0.001.

Top up a key's balance: \`POST /api/v1/topup?amount=5\` with your API key, then pay the 402 the same way. Networks and limits: \`GET /api/v1/topup\`.

## Step 3: verify

Call \`get_balance\` (MCP) or \`GET /api/v1/balance\`. A JSON balance means you are connected.

## Current catalog (${tools.length} resources)

Kinds: **api** (one lookup or action), **data** (datasets and records), **skill** (an AI task done by Claude), **run** (a multi-step report with a table and CSV). All are called the same way, with \`run_tool\` or \`POST /api/v1/tools/{slug}/run\`.

${catalogTables(tools)}
Input schemas: \`GET ${base}/api/v1/tools/{slug}\`.
`;
}

export async function llmsTxt(base: string): Promise<string> {
  const tools = await listListings();
  return `# Tollvex

> Pay-per-call marketplace of tools and data APIs for AI agents. One API key, one prepaid balance, MCP + REST.

## Connect
- [SKILL.md](${base}/SKILL.md): setup instructions written for agents
- [Docs](${base}/docs): REST, MCP, models, sellers
- MCP endpoint: ${base}/mcp (Streamable HTTP, Bearer auth)

## Tools
${tools.map((t) => `- [${t.name}](${base}/market/${t.slug}): ${t.summary} ${formatUsd(t.priceMicros)}/call`).join("\n")}
`;
}
