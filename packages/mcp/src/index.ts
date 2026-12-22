#!/usr/bin/env node
/**
 * tollvex-mcp: a local stdio MCP server for Tollvex.
 *
 * MCP clients that launch servers as a command (stdio transport) can use
 * Tollvex through this bridge. Each JSON-RPC message read from stdin is sent to
 * the remote Streamable HTTP endpoint (https://mcp.tollvex.com) with your API
 * key, and the reply is written to stdout. Logs go to stderr only, because
 * stdout carries the protocol.
 *
 * Env: TOLLVEX_API_KEY (needed to run tools), TOLLVEX_BASE_URL (unset: https://mcp.tollvex.com;
 * set it, e.g. http://localhost:3000, to use <base>/mcp instead).
 */

import { createInterface } from "node:readline";

const VERSION = "0.1.0";
const base = (process.env.TOLLVEX_BASE_URL ?? "https://tollvex.com").replace(/\/+$/, "");
const endpoint = process.env.TOLLVEX_BASE_URL ? `${base}/mcp` : "https://mcp.tollvex.com";
const apiKey = process.env.TOLLVEX_API_KEY?.trim();
const TIMEOUT_MS = Number(process.env.TOLLVEX_TIMEOUT_MS) || 120_000;

type Rpc = { jsonrpc: "2.0"; id?: string | number | null; method?: string; params?: unknown };

const log = (msg: string) => process.stderr.write(`[tollvex-mcp] ${msg}\n`);
const send = (msg: unknown): void => {
  process.stdout.write(JSON.stringify(msg) + "\n");
};
const rpcError = (id: Rpc["id"], code: number, message: string): void => send({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

let protocolVersion: string | undefined;
let sessionId: string | undefined;

async function forward(msg: Rpc): Promise<void> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "user-agent": `tollvex-mcp/${VERSION}`,
  };
  if (apiKey) headers.authorization = `Bearer ${apiKey}`;
  if (protocolVersion) headers["mcp-protocol-version"] = protocolVersion;
  if (sessionId) headers["mcp-session-id"] = sessionId;

  const res = await fetch(endpoint, { method: "POST", headers, body: JSON.stringify(msg), signal: AbortSignal.timeout(TIMEOUT_MS) });
  const sid = res.headers.get("mcp-session-id");
  if (sid) sessionId = sid;
  if (res.status === 202 || msg.id === undefined) return; // notification or response: nothing to send back

  const type = res.headers.get("content-type") ?? "";
  const text = await res.text();
  if (type.includes("text/event-stream")) {
    // One or more SSE events, each carrying a JSON-RPC message.
    for (const line of text.split(/\r?\n/)) if (line.startsWith("data:")) send(JSON.parse(line.slice(5).trim()));
    return;
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return rpcError(msg.id, -32603, `Tollvex returned HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  const reply = body as { result?: { protocolVersion?: string } };
  if (msg.method === "initialize" && reply.result?.protocolVersion) protocolVersion = reply.result.protocolVersion;
  send(body);
}

async function handle(line: string) {
  if (!line.trim()) return;
  let msg: Rpc;
  try {
    msg = JSON.parse(line);
  } catch {
    return rpcError(null, -32700, "Parse error");
  }
  try {
    await forward(msg);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    log(`request failed: ${reason}`);
    if (msg.id !== undefined) rpcError(msg.id, -32603, `Could not reach Tollvex (${endpoint}): ${reason}`);
  }
}

if (process.argv.includes("--version")) {
  console.log(VERSION);
  process.exit(0);
}
if (process.argv.includes("--help")) {
  console.log(`tollvex-mcp ${VERSION}: local stdio MCP server for Tollvex (${endpoint}).

Claude Desktop / Cursor / any stdio MCP client config:
  {
    "mcpServers": {
      "tollvex": {
        "command": "npx",
        "args": ["-y", "tollvex-mcp"],
        "env": { "TOLLVEX_API_KEY": "tvx_..." }
      }
    }
  }

Get a free key at ${base}/signup.`);
  process.exit(0);
}
if (!apiKey) log(`TOLLVEX_API_KEY is not set: search_tools works, other tools need a key (free at ${base}/signup).`);

// Requests are handled concurrently, so a slow tool does not block the rest; the
// client matches replies by id. Exit only once every pending request is answered.
const pending = new Set<Promise<void>>();
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const p = handle(line).finally(() => pending.delete(p));
  pending.add(p);
});
rl.on("close", async () => {
  await Promise.allSettled([...pending]);
  process.exit(0);
});
