/**
 * Tollvex client: one free API key for the tools, data and models an AI agent needs.
 * Docs: https://tollvex.com/docs
 */

export type Kind = "api" | "data" | "skill" | "run";

export interface Tool {
  slug: string;
  name: string;
  kind: Kind;
  category: string;
  summary: string;
  description: string;
  seller: string;
  attribution?: string;
  input_schema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  example_input: Record<string, unknown>;
}

export interface Used {
  used: number;
  limit: number;
}

export interface Quota {
  tool_calls: Used;
  ai_usd_micros: Used;
  claude_pool_usd_micros: Used;
  resets_at: string;
}

export interface RunResult<T = unknown> {
  request_id: string;
  resource: string;
  output: T;
  /** Source and license of the data. Keep it when you show or reuse the output. */
  attribution?: string;
  /** Set when the result came from Tollvex's short-lived result cache. */
  cached?: boolean;
  cache_age_s?: number;
  latency_ms: number;
  quota?: Quota;
}

export type BatchCall = { tool: string; input?: Record<string, unknown> };

export type BatchItem<T = unknown> =
  | { index: number; tool: string; ok: true; request_id: string; output: T; attribution?: string; cached?: boolean; cache_age_s?: number; latency_ms: number }
  | { index: number; tool: string; ok: false; error: { code: string; message: string }; latency_ms: number };

export interface Usage {
  quota: Quota;
  key?: { tools: string[] | "all"; models: boolean; daily_limit: number | null; calls_today: number };
  recent_usage: Record<string, unknown>[];
}

export interface ToolHealth {
  slug: string;
  state: "up" | "degraded" | "down" | "unknown";
  uptime_24h: number | null;
  p50_latency_ms: number | null;
  last_checked_at: number | null;
  last_error: string | null;
}

export interface Status {
  overall: "up" | "degraded" | "down";
  up: number;
  total: number;
  tools: ToolHealth[];
}

/** An error returned by the Tollvex API, with its HTTP status and error code. */
export class TollvexError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TollvexError";
  }
}

export interface TollvexOptions {
  /** Defaults to the TOLLVEX_API_KEY environment variable. Not needed for list/get/status. */
  apiKey?: string;
  /** Defaults to https://tollvex.com */
  baseUrl?: string;
  /** Per-request timeout in milliseconds. Default 60000. */
  timeoutMs?: number;
  /** Custom fetch, e.g. for tests or proxies. */
  fetch?: typeof fetch;
}

const env = (name: string): string | undefined =>
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name];

export class Tollvex {
  readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: TollvexOptions = {}) {
    this.apiKey = options.apiKey ?? env("TOLLVEX_API_KEY");
    this.baseUrl = (options.baseUrl ?? env("TOLLVEX_BASE_URL") ?? "https://tollvex.com").replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown, auth = true): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json", "user-agent": "tollvex-js/0.1.0" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (auth) {
      if (!this.apiKey) throw new TollvexError(401, "missing_api_key", "Set TOLLVEX_API_KEY or pass { apiKey }. Get a free key at https://tollvex.com/signup");
      headers.authorization = `Bearer ${this.apiKey}`;
    } else if (this.apiKey) {
      // Optional on public endpoints; MCP search uses it to list only what the key may run.
      headers.authorization = `Bearer ${this.apiKey}`;
    }
    const res = await this.fetchImpl(this.baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      throw new TollvexError(res.status, "invalid_response", `Expected JSON from ${path}, got: ${text.slice(0, 200)}`);
    }
    if (!res.ok) {
      const e = (json as { error?: { code?: string; message?: string } } | undefined)?.error;
      throw new TollvexError(res.status, e?.code ?? "http_error", e?.message ?? `HTTP ${res.status}`);
    }
    return json as T;
  }

  /** List or search tools. No key needed. */
  async listTools(filter: { q?: string; category?: string; kind?: Kind } = {}): Promise<Tool[]> {
    const qs = new URLSearchParams(Object.entries(filter).filter(([, v]) => v) as [string, string][]).toString();
    const r = await this.request<{ data: Tool[] }>("GET", `/api/v1/tools${qs ? `?${qs}` : ""}`, undefined, false);
    return r.data;
  }

  /** One tool with its input schema. No key needed. */
  async getTool(slug: string): Promise<Tool> {
    const r = await this.request<{ data: Tool }>("GET", `/api/v1/tools/${encodeURIComponent(slug)}`, undefined, false);
    return r.data;
  }

  /** Run a tool. Throws TollvexError on 4xx/5xx (failed calls are not counted). */
  run<T = unknown>(slug: string, input: Record<string, unknown> = {}): Promise<RunResult<T>> {
    return this.request<RunResult<T>>("POST", `/api/v1/tools/${encodeURIComponent(slug)}/run`, { input });
  }

  /** Run up to 10 tools in parallel. Each item has `ok`; one failure does not fail the rest. */
  batch<T = unknown>(calls: BatchCall[]): Promise<{ results: BatchItem<T>[]; quota: Quota }> {
    return this.request("POST", "/api/v1/batch", { calls });
  }

  /** Today's limits, this key's policy and the last calls. */
  usage(): Promise<Usage> {
    return this.request<Usage>("GET", "/api/v1/usage");
  }

  /** Health of every tool. No key needed. */
  status(): Promise<Status> {
    return this.request<Status>("GET", "/api/v1/status", undefined, false);
  }

  /**
   * OpenAI-compatible base URL for the models API. Use it with any OpenAI client:
   * `new OpenAI({ baseURL: tollvex.openaiBaseUrl, apiKey: process.env.TOLLVEX_API_KEY })`.
   */
  get openaiBaseUrl(): string {
    return `${this.baseUrl}/api/v1`;
  }
}

export default Tollvex;
