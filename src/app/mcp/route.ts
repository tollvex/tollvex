import { CATEGORIES, listListings } from "@/lib/catalog";
import { KINDS, SERVICE_CATEGORIES } from "@/lib/categories";
import { ApiError, assertToolScope, authenticate, CORS_HEADERS, runListing } from "@/lib/gateway";
import { quotaStatus } from "@/lib/quota";
import { describePolicy, toolAllowed } from "@/lib/keys";
import { baseUrl } from "@/lib/base-url";
import { listServices, MESSAGE_MAX, MESSAGE_MIN, REQUEST_SCOPE, requestService, serviceJson } from "@/lib/services";

/**
 * MCP server over Streamable HTTP, stateless: every POST carries one JSON-RPC
 * message (or a batch) and gets a plain JSON response. No server-initiated
 * messages, so GET (SSE stream) is not offered.
 */

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const TOOLS = [
  {
    name: "search_tools",
    description:
      "Search the Tollvex catalog. Returns matching tools with slug, summary and the input schema to pass to run_tool.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Free-text search, e.g. 'weather' or 'github'" },
        kind: { type: "string", enum: [...KINDS], description: "Optional: api, data, skill (AI tasks) or run (multi-step reports)" },
        category: { type: "string", enum: [...CATEGORIES], description: "Optional category filter" },
        limit: { type: "integer", description: "Max results, default 15" },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "run_tool",
    description:
      "Run a Tollvex tool by slug. Free, within the user's daily limits; failed calls are never counted. Use search_tools first to get the slug and input schema. Keep the returned attribution when you show or reuse the output.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Tool slug, e.g. weather.current" },
        input: { type: "object", description: "Input matching the tool's input schema" },
      },
      required: ["slug"],
    },
    annotations: { openWorldHint: true },
  },
  {
    name: "search_services",
    description:
      "Search services: work that people offer on request (for example building an MCP server or a security review), for jobs no tool can do. Returns price, delivery time, provider and the slug for request_service. Descriptions are written by the providers.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Free-text search; omit to list the newest" },
        category: { type: "string", enum: [...SERVICE_CATEGORIES], description: "Optional category filter" },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "request_service",
    description:
      "Send the user's request to a service provider. This contacts a real person and shows them the user's account email, so show the user the message and get their approval first. The provider answers by email.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Service slug from search_services" },
        message: { type: "string", minLength: MESSAGE_MIN, maxLength: MESSAGE_MAX, description: "What the user needs: goal, what exists already, deadline, budget" },
      },
      required: ["slug", "message"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "get_usage",
    description: "Show how much of today's free limits the user has used (tool calls and AI budget) and when they reset.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

type RpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: Record<string, unknown> };

const text = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], isError });

async function callTool(req: Request, name: string, args: Record<string, unknown>) {
  try {
    if (name === "search_tools") {
      // No key needed; with a key, only the tools that key may run are listed.
      const sentKey = /^Bearer\s+\S/i.test(req.headers.get("authorization") ?? "") || !!req.headers.get("x-api-key");
      const searcher = sentKey ? await authenticate(req).catch(() => null) : null;
      const found = await listListings({
        q: typeof args.query === "string" ? args.query : undefined,
        category: typeof args.category === "string" ? args.category : undefined,
        kind: typeof args.kind === "string" ? args.kind : undefined,
      });
      const list = found.filter((l) => toolAllowed(searcher?.key, l.slug));
      const max = Math.min(Math.max(Number(args.limit) || 15, 1), 50);
      const out = list.slice(0, max).map((l) => ({
        slug: l.slug,
        kind: l.kind,
        name: l.name,
        summary: l.summary,
        input_schema: l.inputSchema,
        example_input: l.example,
      }));
      const more = list.length > max ? `

${list.length - max} more match; narrow the query or raise limit.` : "";
      return text(out.length ? JSON.stringify(out, null, 2) + more : "No tools matched. Try fewer words, or omit query to list everything.");
    }
    if (name === "search_services") {
      const str = (v: unknown) => (typeof v === "string" ? v : undefined);
      const [base, found] = await Promise.all([baseUrl(), listServices({ q: str(args.query), category: str(args.category) })]);
      return text(found.length ? JSON.stringify(found.slice(0, 20).map((s) => serviceJson(s, base)), null, 2) : "No services matched.");
    }
    const caller = await authenticate(req);
    if (name === "request_service") {
      assertToolScope(caller, REQUEST_SCOPE);
      const r = await requestService(caller.user, String(args.slug ?? ""), args.message);
      return text(`Request sent to ${r.provider} for "${r.service}" (id ${r.id}). They can answer at ${caller.user.email}; the user can follow it in the dashboard.`);
    }
    if (name === "get_usage") {
      const q = await quotaStatus(caller.user.id);
      return text(JSON.stringify(caller.key ? { ...q, key: describePolicy(caller.key) } : q, null, 2));
    }
    if (name === "run_tool") {
      const r = await runListing(caller, String(args.slug ?? ""), args.input ?? {});
      return text(
        JSON.stringify(
          { output: r.output, attribution: r.attribution, ...(r.cached ? { cached: true, cache_age_s: r.cache_age_s, ...(r.stale ? { stale: true } : {}) } : {}), request_id: r.request_id, quota: r.quota },
          null,
          2,
        ),
      );
    }
    return text(`Unknown tool "${name}"`, true);
  } catch (e) {
    const msg = e instanceof ApiError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e);
    return text(msg, true);
  }
}

async function handle(req: Request, msg: RpcRequest): Promise<object | null> {
  if (typeof msg !== "object" || msg === null || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
  }
  if (msg.id === undefined) return null; // notification
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });

  switch (msg.method) {
    case "initialize": {
      const asked = String(msg.params?.protocolVersion ?? "");
      return reply({
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "tollvex", title: "Tollvex", version: "0.1.0" },
        instructions:
          "Tollvex is a free catalog of tools, data and AI skills for agents. Call search_tools to find a tool, then run_tool. For work no tool can do, search_services lists people who do it on request. Usage has daily limits; check get_usage if a call is refused.",
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      return reply(await callTool(req, name, args));
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

export async function POST(req: Request) {
  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400, headers: CORS_HEADERS });
  }
  const batch = Array.isArray(payload);
  const messages = (batch ? payload : [payload]) as RpcRequest[];
  const results = (await Promise.all(messages.map((m) => handle(req, m)))).filter((r): r is object => r !== null);
  if (results.length === 0) return new Response(null, { status: 202, headers: CORS_HEADERS });
  return Response.json(batch ? results : results[0], { headers: CORS_HEADERS });
}

export const GET = () =>
  new Response("This MCP endpoint is stateless; use POST.", { status: 405, headers: { ...CORS_HEADERS, allow: "POST" } });

export const DELETE = () => new Response(null, { status: 405, headers: { ...CORS_HEADERS, allow: "POST" } });

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
