import Anthropic from "@anthropic-ai/sdk";
import {
  ChatInputError,
  completeChat,
  estimatePromptTokens,
  streamChat,
  toAnthropicParams,
  type ChatUsage,
} from "@/lib/anthropic-chat";
import { ApiError, assertKeyLimit, assertModelScope, authenticate, CORS_HEADERS, errorResponse, recordFailure, recordUsage } from "@/lib/gateway";
import { aiBudget, resetsAt } from "@/lib/quota";
import { affordableOutputTokens, findModel, modelRoutes, PROVIDERS, providerKey, tokenCost, type ModelDef } from "@/lib/models";
import { workersAiChat, workersAiStream, WorkersAiError } from "@/lib/workers-ai";

/** Minimum free AI budget left to start a model call; actual cost is counted from reported usage. */
const MIN_BALANCE_MICROS = 1_000;
const DEFAULT_MAX_TOKENS = 16_000;

type Base = { userId: string; apiKeyId: string | null; resource: string; kind: "model" };

export async function POST(req: Request) {
  try {
    const caller = await authenticate(req);
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      throw new ApiError(400, "invalid_json", "Body must be an OpenAI chat.completions request");
    }
    const model = findModel(String(body.model ?? ""));
    if (!model) throw new ApiError(404, "model_not_found", `Unknown model "${body.model}". See GET /api/v1/models`);
    assertModelScope(caller);
    await assertKeyLimit(caller);
    // Free: the "balance" is what is left of today's AI limit (Claude also shares a global daily pool).
    const balance = await aiBudget(caller.user.id, model.provider === "anthropic");
    if (balance < MIN_BALANCE_MICROS) {
      throw new ApiError(429, "daily_limit_reached", `Free AI limit for today is used up. Resets at ${resetsAt()}.`);
    }

    const base: Base = { userId: caller.user.id, apiKeyId: caller.apiKeyId, resource: model.id, kind: "model" };
    const started = Date.now();
    const bill = (u: ChatUsage | undefined) => billTokens(model, base, u, Date.now() - started);

    if (model.provider === "anthropic") return await viaAnthropic(model, body, balance, base, started, bill);

    // Try the primary provider, then each fallback, when one is down, rate-limited or out of credit.
    const routes = modelRoutes(model);
    for (let i = 0; i < routes.length; i++) {
      const m: ModelDef = { ...model, provider: routes[i].provider, upstreamId: routes[i].upstreamId };
      try {
        const res = m.provider === "workers-ai" ? await viaWorkersAi(m, body, balance, base, started, bill) : await viaOpenAICompatible(m, body, base, started, bill);
        res.headers.set("x-tollvex-provider", PROVIDERS[m.provider].label);
        return res;
      } catch (e) {
        const retryable = e instanceof ApiError && ([402, 408, 429].includes(e.status) || e.status >= 500);
        if (!retryable || i === routes.length - 1) throw e;
      }
    }
    throw new ApiError(503, "no_provider", `No provider is configured for ${model.id}`);
  } catch (e) {
    return errorResponse(e);
  }
}

async function viaAnthropic(
  model: ModelDef,
  body: Record<string, unknown>,
  balance: number,
  base: Base,
  started: number,
  bill: (u: ChatUsage | undefined) => Promise<number>,
) {
  // Cap output so a single call cannot go far beyond the remaining free limit.
  const requested = Number(body.max_completion_tokens ?? body.max_tokens ?? DEFAULT_MAX_TOKENS);
  const affordable = affordableOutputTokens(model, balance, estimatePromptTokens(body));
  if (affordable < 16) throw new ApiError(429, "daily_limit_reached", `Prompt too large for what is left of today's free AI limit. Resets at ${resetsAt()}.`);
  const maxTokens = Math.max(1, Math.min(requested || DEFAULT_MAX_TOKENS, affordable, model.maxOutput));

  let params;
  try {
    params = toAnthropicParams(model, body, maxTokens);
  } catch (e) {
    if (e instanceof ChatInputError) throw new ApiError(400, "invalid_request", e.message);
    throw e;
  }

  if (body.stream === true) {
    return new Response(streamChat(model.id, params, bill), {
      headers: { ...CORS_HEADERS, "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  }

  try {
    const { usage, body: out } = await completeChat(model.id, params);
    const cost = await bill(usage);
    return Response.json({ ...out, tollvex: { ai_cost_usd_micros: cost } }, { headers: CORS_HEADERS });
  } catch (e) {
    if (e instanceof Anthropic.APIError) {
      await recordFailure({ ...base, units: "0 tokens", error: `HTTP ${e.status}`, latencyMs: Date.now() - started });
      const status = e.status === 400 ? 400 : e.status === 429 ? 429 : 502;
      throw new ApiError(status, "upstream_error", `Model provider error ${e.status}`);
    }
    throw e;
  }
}

async function viaWorkersAi(
  model: ModelDef,
  body: Record<string, unknown>,
  balance: number,
  base: Base,
  started: number,
  bill: (u: ChatUsage | undefined) => Promise<number>,
) {
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
  if (body.functions) throw new ApiError(400, "invalid_request", "use `tools` instead of the legacy `functions` on Workers AI routes");
  // These models reason before answering; Gemma 4 sometimes spends 1k+ tokens thinking on a one-line answer.
  const MIN_REASONING_BUDGET = 2_048;
  const requested = Number(body.max_completion_tokens ?? body.max_tokens ?? 4_096);
  const affordable = affordableOutputTokens(model, balance, estimatePromptTokens(body));
  if (affordable < 16) throw new ApiError(429, "daily_limit_reached", `Prompt too large for what is left of today's free AI limit. Resets at ${resetsAt()}.`);
  const maxTokens = Math.max(1, Math.min(Math.max(requested || 4_096, MIN_REASONING_BUDGET), affordable, model.maxOutput));
  const fail = async (e: unknown): Promise<never> => {
    if (e instanceof WorkersAiError) {
      await recordFailure({ ...base, units: "0 tokens", error: e.message.slice(0, 300), latencyMs: Date.now() - started });
      throw new ApiError(502, "upstream_error", e.message);
    }
    throw e;
  };
  const sseHeaders = { ...CORS_HEADERS, "content-type": "text/event-stream", "cache-control": "no-cache" };

  // Real token streaming for plain chat. With tools, the answer is produced whole and re-sent as chunks.
  if (body.stream === true && !hasTools) {
    const stream = await workersAiStream(model, body, maxTokens, (u) => bill(u)).catch(fail);
    return new Response(stream, { headers: sseHeaders });
  }

  const r = await workersAiChat(model, body, maxTokens).catch(fail);
  if (!r.text.trim() && !r.toolCalls.length) {
    // The whole budget went to hidden reasoning: no answer, so it does not count against the limit.
    await recordFailure({ ...base, units: `${r.usage.completion_tokens} reasoning tokens`, error: "empty answer", latencyMs: Date.now() - started });
    throw new ApiError(502, "empty_answer", `${model.id} used its ${maxTokens}-token budget on reasoning and gave no answer. Retry, or raise max_tokens.`);
  }
  const cost = await bill(r.usage);
  const id = `chatcmpl-${crypto.randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const usage = { prompt_tokens: r.usage.prompt_tokens, completion_tokens: r.usage.completion_tokens, total_tokens: r.usage.prompt_tokens + r.usage.completion_tokens };
  const message = { role: "assistant", content: r.text || (r.toolCalls.length ? null : ""), ...(r.toolCalls.length ? { tool_calls: r.toolCalls } : {}) };

  if (body.stream === true) {
    const chunk = (delta: object, finish: string | null, extra = {}) =>
      `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: model.id, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`;
    const delta = { role: "assistant", content: r.text, ...(r.toolCalls.length ? { tool_calls: r.toolCalls.map((c, index) => ({ index, ...c })) } : {}) };
    return new Response(chunk(delta, null) + chunk({}, r.finish, { usage }) + "data: [DONE]\n\n", { headers: sseHeaders });
  }
  return Response.json(
    {
      id,
      object: "chat.completion",
      created,
      model: model.id,
      choices: [{ index: 0, message, finish_reason: r.finish }],
      usage,
      tollvex: { ai_cost_usd_micros: cost, usage_estimated: r.usage.estimated },
    },
    { headers: CORS_HEADERS },
  );
}

async function viaOpenAICompatible(
  model: ModelDef,
  body: Record<string, unknown>,
  base: Base,
  started: number,
  bill: (u: ChatUsage | undefined) => Promise<number>,
) {
  const stream = body.stream === true;
  const label = PROVIDERS[model.provider].label;
  let upstream: Response;
  try {
    upstream = await fetch(`${PROVIDERS[model.provider].baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${providerKey(model)}` },
      body: JSON.stringify({
        ...body,
        model: model.upstreamId,
        ...(stream ? { stream_options: { include_usage: true } } : {}),
      }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e) {
    await recordFailure({ ...base, units: "0 tokens", error: `${label}: ${String(e).slice(0, 200)}`, latencyMs: Date.now() - started });
    throw new ApiError(504, "upstream_error", `${label} did not answer in time`);
  }

  if (!upstream.ok) {
    const text = await upstream.text();
    await recordFailure({ ...base, units: "0 tokens", error: `${label} HTTP ${upstream.status}`, latencyMs: Date.now() - started });
    throw new ApiError(upstream.status >= 500 ? 502 : upstream.status, "upstream_error", `Model provider error (${label}): ${text.slice(0, 300)}`);
  }

  if (!stream) {
    const json = (await upstream.json()) as Record<string, unknown> & { usage?: ChatUsage };
    const cost = await bill(json.usage);
    return Response.json({ ...json, model: model.id, tollvex: { ai_cost_usd_micros: cost } }, { headers: CORS_HEADERS });
  }

  return new Response(upstream.body!.pipeThrough(usageTap(bill)), {
    headers: { ...CORS_HEADERS, "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

async function billTokens(model: ModelDef, base: Base, usage: ChatUsage | undefined, latencyMs: number): Promise<number> {
  const pt = usage?.prompt_tokens ?? 0;
  const ct = usage?.completion_tokens ?? 0;
  const cost = tokenCost(model, pt, ct);
  await recordUsage({ ...base, units: `${pt} in + ${ct} out tokens`, costMicros: cost, latencyMs });
  return cost;
}

/** Passes SSE bytes through untouched while picking the usage object out of the final chunk. */
function usageTap(onDone: (u: ChatUsage | undefined) => Promise<unknown>) {
  const decoder = new TextDecoder();
  let buffer = "";
  let usage: ChatUsage | undefined;
  const scan = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    try {
      const j = JSON.parse(data);
      if (j.usage) usage = j.usage;
    } catch {
      /* partial or non-JSON line */
    }
  };
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      lines.forEach(scan);
    },
    async flush() {
      scan(buffer);
      await onDone(usage);
    },
  });
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
