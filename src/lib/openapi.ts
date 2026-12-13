import "server-only";
import { listListings, type Listing } from "./catalog";
import { MAX_BATCH } from "./gateway";
import { availableModels } from "./models";
import { LIMITS } from "./quota";
import { SERVICE_CATEGORIES } from "./categories";
import { MESSAGE_MAX, MESSAGE_MIN } from "./services";

/**
 * OpenAPI 3.1 description of the Tollvex REST API, built from the live
 * catalog. Besides the generic run endpoint, every tool gets its own
 * operation with its input schema, so OpenAPI-based agent frameworks (GPT
 * actions, LangChain toolkits, code generators) see typed tools directly.
 */

const opId = (slug: string) => `run_${slug.replace(/[^a-zA-Z0-9]+/g, "_")}`;

const err = (description: string) => ({ description, content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } });

const ERRORS = {
  "400": err("Invalid input"),
  "401": err("Missing or invalid API key"),
  "403": err("The API key may not use this tool (scope_denied)"),
  "429": err("Daily limit reached (daily_limit_reached or key_limit_reached)"),
  "502": err("The upstream source failed; not counted"),
};

function toolOperation(t: Listing) {
  return {
    post: {
      operationId: opId(t.slug),
      summary: t.name,
      description: `${t.summary}${t.attribution ? `\n\nSource: ${t.attribution}` : ""}`,
      tags: [t.category],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: { type: "object", properties: { input: t.inputSchema }, required: ["input"] },
            example: { input: t.example },
          },
        },
      },
      responses: { "200": { description: "Tool result", content: { "application/json": { schema: { $ref: "#/components/schemas/RunResult" } } } }, ...ERRORS },
    },
  };
}

export async function openApiSpec(base: string) {
  const tools = await listListings();
  const models = availableModels();
  const toolPaths = Object.fromEntries(tools.map((t) => [`/api/v1/tools/${t.slug}/run`, toolOperation(t)]));

  return {
    openapi: "3.1.0",
    info: {
      title: "Tollvex API",
      version: "1.0.0",
      summary: "One free key for hundreds of tools, AI models and a real quantum computer.",
      description: `Free, with daily limits per account: ${LIMITS.toolCallsPerDay} tool calls and an AI budget for skills and models. Every tool result carries an \`attribution\` naming its source and license; keep it when you show the output.`,
      contact: { url: `${base}/docs` },
      termsOfService: `${base}/legal`,
    },
    servers: [{ url: base }],
    security: [{ bearer: [] }],
    tags: [...new Set(tools.map((t) => t.category))].sort().map((name) => ({ name })),
    paths: {
      "/api/v1/tools": {
        get: {
          operationId: "list_tools",
          summary: "List or search tools",
          security: [],
          parameters: [
            { name: "q", in: "query", schema: { type: "string" }, description: "Search words" },
            { name: "category", in: "query", schema: { type: "string" } },
            { name: "kind", in: "query", schema: { type: "string", enum: ["api", "data", "skill", "run"] } },
          ],
          responses: {
            "200": {
              description: "Tools",
              content: { "application/json": { schema: { type: "object", properties: { data: { type: "array", items: { $ref: "#/components/schemas/Tool" } } } } } },
            },
          },
        },
      },
      "/api/v1/tools/{slug}": {
        get: {
          operationId: "get_tool",
          summary: "Get one tool",
          security: [],
          parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Tool", content: { "application/json": { schema: { type: "object", properties: { data: { $ref: "#/components/schemas/Tool" } } } } } }, "404": err("No such tool") },
        },
      },
      "/api/v1/tools/{slug}/reviews": {
        get: {
          operationId: "get_tool_reviews",
          summary: "Rating, star breakdown and latest reviews of a tool",
          security: [],
          parameters: [
            { name: "slug", in: "path", required: true, schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
          ],
          responses: { "200": { description: "Reviews", content: { "application/json": { schema: { type: "object" } } } }, "404": err("No such tool") },
        },
      },
      "/api/v1/tools/{slug}/run": {
        post: {
          operationId: "run_tool",
          summary: "Run any tool by slug",
          parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" }, example: "weather.current" }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object", properties: { input: { type: "object" } }, required: ["input"] }, example: { input: { city: "Lisbon" } } } },
          },
          responses: { "200": { description: "Tool result", content: { "application/json": { schema: { $ref: "#/components/schemas/RunResult" } } } }, "404": err("No such tool"), ...ERRORS },
        },
      },
      ...toolPaths,
      "/api/v1/batch": {
        post: {
          operationId: "run_batch",
          summary: `Run up to ${MAX_BATCH} tools in parallel`,
          description: "The batch must fit in the remaining daily limits; then each call succeeds or fails on its own.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["calls"],
                  properties: {
                    calls: {
                      type: "array",
                      minItems: 1,
                      maxItems: MAX_BATCH,
                      items: { type: "object", required: ["tool"], properties: { tool: { type: "string" }, input: { type: "object" } } },
                    },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description: "Results in call order",
              content: {
                "application/json": {
                  schema: { type: "object", properties: { results: { type: "array", items: { $ref: "#/components/schemas/BatchItem" } }, quota: { $ref: "#/components/schemas/Quota" } } },
                },
              },
            },
            ...ERRORS,
          },
        },
      },
      "/api/v1/services": {
        get: {
          operationId: "list_services",
          summary: "List or search services: work that people do on request",
          security: [],
          parameters: [
            { name: "q", in: "query", schema: { type: "string" }, description: "Search words" },
            { name: "category", in: "query", schema: { type: "string", enum: [...SERVICE_CATEGORIES] } },
          ],
          responses: {
            "200": { description: "Services", content: { "application/json": { schema: { type: "object", properties: { data: { type: "array", items: { $ref: "#/components/schemas/Service" } } } } } } },
          },
        },
      },
      "/api/v1/services/{slug}": {
        get: {
          operationId: "get_service",
          summary: "Get one service",
          security: [],
          parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Service", content: { "application/json": { schema: { type: "object", properties: { data: { $ref: "#/components/schemas/Service" } } } } } }, "404": err("No such service") },
        },
      },
      "/api/v1/services/{slug}/requests": {
        post: {
          operationId: "request_service",
          summary: "Send a request to a service provider",
          description: "Contacts a real person and shows them your account email; they answer by email. Get the user's approval first.",
          parameters: [{ name: "slug", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object", required: ["message"], properties: { message: { type: "string", minLength: MESSAGE_MIN, maxLength: MESSAGE_MAX } } } } },
          },
          responses: {
            "201": { description: "Request sent", content: { "application/json": { schema: { type: "object" } } } },
            "400": ERRORS["400"],
            "401": ERRORS["401"],
            "403": err("The key may not send requests (scope_denied) or the email is not verified"),
            "404": err("No such service"),
            "409": err("You already have an open request for this service"),
            "429": err("Daily request limit reached"),
          },
        },
      },
      "/api/v1/usage": {
        get: {
          operationId: "get_usage",
          summary: "Today's limits, the calling key's policy and recent calls",
          responses: { "200": { description: "Usage", content: { "application/json": { schema: { type: "object", properties: { quota: { $ref: "#/components/schemas/Quota" }, key: { type: "object" }, recent_usage: { type: "array", items: { type: "object" } } } } } } }, "401": ERRORS["401"] },
        },
      },
      "/api/v1/status": {
        get: { operationId: "get_status", summary: "Health of every tool", security: [], responses: { "200": { description: "Status", content: { "application/json": { schema: { type: "object" } } } } } },
      },
      ...(models.length
        ? {
            "/api/v1/models": {
              get: { operationId: "list_models", summary: "OpenAI-compatible model list", security: [], responses: { "200": { description: "Models", content: { "application/json": { schema: { type: "object" } } } } } },
            },
            "/api/v1/chat/completions": {
              post: {
                operationId: "create_chat_completion",
                summary: "OpenAI-compatible chat completions (tools and streaming supported)",
                description: `Models: ${models.map((m) => m.id).join(", ")}. Token cost counts against the daily AI budget.`,
                requestBody: {
                  required: true,
                  content: {
                    "application/json": {
                      schema: {
                        type: "object",
                        required: ["model", "messages"],
                        properties: {
                          model: { type: "string", enum: models.map((m) => m.id) },
                          messages: { type: "array", items: { type: "object" } },
                          tools: { type: "array", items: { type: "object" } },
                          stream: { type: "boolean" },
                          max_tokens: { type: "integer" },
                        },
                      },
                    },
                  },
                },
                responses: { "200": { description: "chat.completion (or an SSE stream of chunks)", content: { "application/json": { schema: { type: "object" } } } }, ...ERRORS },
              },
            },
          }
        : {}),
    },
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer", description: "Your Tollvex API key (tvx_...). Create one free at " + `${base}/signup` } },
      schemas: {
        Service: {
          type: "object",
          properties: {
            slug: { type: "string" },
            name: { type: "string" },
            provider: { type: "string" },
            category: { type: "string" },
            summary: { type: "string" },
            description: { type: "string" },
            price: { type: "string", description: "In the provider's words" },
            turnaround: { type: "string" },
            url: { type: ["string", "null"] },
            completed: { type: "integer", description: "Requests the provider marked as done" },
            page: { type: "string" },
          },
        },
        Error: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } }, required: ["code", "message"] } } },
        Tool: {
          type: "object",
          properties: {
            slug: { type: "string" },
            name: { type: "string" },
            kind: { type: "string" },
            category: { type: "string" },
            summary: { type: "string" },
            attribution: { type: "string" },
            upstream_limits: { type: "string", description: "What the upstream's free plan allows or cannot do" },
            shared_daily_cap: { type: "integer", description: "Fresh upstream calls per UTC day shared by all users (small upstream quotas such as quantum hardware)" },
            user_daily_cap: { type: "integer", description: "The part of shared_daily_cap one user may take per UTC day" },
            rating: { type: ["object", "null"], properties: { average: { type: "number" }, count: { type: "integer" } } },
            verified: { type: "boolean", description: "User listings only: seller email verified and 20+ calls in 7 days with 95%+ success" },
            input_schema: { type: "object" },
            example_input: { type: "object" },
          },
        },
        Quota: {
          type: "object",
          properties: {
            tool_calls: { $ref: "#/components/schemas/Used" },
            ai_usd_micros: { $ref: "#/components/schemas/Used" },
            claude_pool_usd_micros: { $ref: "#/components/schemas/Used" },
            resets_at: { type: "string", format: "date-time" },
          },
        },
        Used: { type: "object", properties: { used: { type: "integer" }, limit: { type: "integer" } } },
        RunResult: {
          type: "object",
          properties: {
            request_id: { type: "string" },
            resource: { type: "string" },
            output: {},
            attribution: { type: "string", description: "Source and license; keep it when you show the output" },
            cached: { type: "boolean" },
            cache_age_s: { type: "integer" },
            stale: { type: "boolean", description: "The source is refusing or down; this is the last good result, cache_age_s seconds old" },
            latency_ms: { type: "integer" },
            quota: { $ref: "#/components/schemas/Quota" },
          },
          required: ["request_id", "resource", "output", "latency_ms"],
        },
        BatchItem: {
          type: "object",
          properties: {
            index: { type: "integer" },
            tool: { type: "string" },
            ok: { type: "boolean" },
            output: {},
            attribution: { type: "string" },
            error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } } },
            latency_ms: { type: "integer" },
          },
          required: ["index", "tool", "ok"],
        },
      },
    },
  };
}
