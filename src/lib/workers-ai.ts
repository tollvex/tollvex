import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { ModelDef } from "./models";

/**
 * Cloudflare Workers AI through the Worker's `AI` binding (no API key).
 * Output shapes differ between models, so both the classic `{response, tool_calls, usage}`
 * and the OpenAI-style `{choices, usage}` forms are read, for whole answers and stream events.
 */
type AiBinding = { run: (model: string, input: Record<string, unknown>) => Promise<unknown> };

export class WorkersAiError extends Error {}

function binding(): AiBinding {
  const env = getCloudflareContext().env as unknown as { AI?: AiBinding };
  if (!env.AI) throw new WorkersAiError("Workers AI binding is not available on this deployment");
  return env.AI;
}

type Msg = { role: string; content: unknown; tool_calls?: unknown; tool_call_id?: string; name?: string };
export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type Usage = { prompt_tokens: number; completion_tokens: number; estimated: boolean };

const flatText = (c: unknown) =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? "").join("") : "";

function inputOf(body: Record<string, unknown>, maxTokens: number, stream: boolean) {
  const messages = (body.messages as Msg[] | undefined)?.map((m) => ({
    role: m.role === "developer" ? "system" : m.role,
    content: flatText(m.content),
    ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
    ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
    ...(m.name ? { name: m.name } : {}),
  }));
  if (!messages?.length) throw new WorkersAiError("messages must be a non-empty array");
  const input: Record<string, unknown> = { messages, max_tokens: maxTokens };
  if (Array.isArray(body.tools) && body.tools.length) input.tools = body.tools;
  if (body.tool_choice !== undefined) input.tool_choice = body.tool_choice;
  if (stream) input.stream = true;
  return { input, messages };
}

/** Normalises tool calls from either output shape to OpenAI's. */
function toolCallsOf(out: Record<string, unknown>): ToolCall[] {
  const choices = out.choices as { message?: { tool_calls?: unknown[] } }[] | undefined;
  const raw = (choices?.[0]?.message?.tool_calls ?? out.tool_calls ?? []) as Record<string, unknown>[];
  return raw
    .map((c, i) => {
      const fn = (c.function as Record<string, unknown> | undefined) ?? c;
      return {
        id: typeof c.id === "string" ? c.id : `call_${crypto.randomUUID().slice(0, 12)}_${i}`,
        type: "function" as const,
        function: { name: String(fn.name ?? ""), arguments: argsJson(fn.arguments) },
      };
    })
    .filter((c) => c.function.name);
}

/**
 * Arguments as a JSON object string. Some models emit broken JSON, and Workers AI
 * rejects the whole conversation if such a call is sent back, so it becomes "{}".
 */
function argsJson(args: unknown): string {
  if (typeof args !== "string") return JSON.stringify(args && typeof args === "object" ? args : {});
  try {
    const v = JSON.parse(args || "{}");
    return JSON.stringify(v && typeof v === "object" ? v : {});
  } catch {
    return "{}";
  }
}

function usageOf(u: unknown, promptChars: number, text: string): Usage {
  const x = (u ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
  // Fall back to a ~4 chars/token estimate when a model does not report usage.
  return {
    prompt_tokens: x.prompt_tokens ?? Math.ceil(promptChars / 4),
    completion_tokens: x.completion_tokens ?? Math.ceil(text.length / 4),
    estimated: x.prompt_tokens === undefined,
  };
}

export async function workersAiChat(model: ModelDef, body: Record<string, unknown>, maxTokens: number) {
  const { input, messages } = inputOf(body, maxTokens, false);
  let out: Record<string, unknown>;
  try {
    out = (await binding().run(model.upstreamId, input)) as Record<string, unknown>;
  } catch (e) {
    throw new WorkersAiError(`Workers AI error: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
  }
  const choices = out.choices as { message?: { content?: string | null }; finish_reason?: string }[] | undefined;
  const text = (typeof out.response === "string" ? out.response : choices?.[0]?.message?.content) ?? "";
  const toolCalls = toolCallsOf(out);
  const finish = toolCalls.length ? "tool_calls" : choices?.[0]?.finish_reason === "length" ? "length" : "stop";
  return { text, toolCalls, finish, usage: usageOf(out.usage, JSON.stringify(messages).length, text) };
}

/**
 * Real token streaming, re-emitted as OpenAI chat.completion.chunk events.
 * `onDone` gets usage before the stream closes (Workers stop work when the body ends).
 */
export async function workersAiStream(
  model: ModelDef,
  body: Record<string, unknown>,
  maxTokens: number,
  onDone: (u: Usage) => Promise<unknown>,
): Promise<ReadableStream<Uint8Array>> {
  const { input, messages } = inputOf(body, maxTokens, true);
  let upstream: ReadableStream<Uint8Array>;
  try {
    upstream = (await binding().run(model.upstreamId, input)) as ReadableStream<Uint8Array>;
  } catch (e) {
    throw new WorkersAiError(`Workers AI error: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
  }
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const id = `chatcmpl-${crypto.randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const chunk = (delta: object, finish: string | null, extra: object = {}) =>
    enc.encode(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: model.id, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`);

  return new ReadableStream({
    async start(controller) {
      let text = "";
      let usage: unknown;
      let finish = "stop";
      let buffer = "";
      const handle = (line: string) => {
        if (!line.startsWith("data:")) return;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") return;
        let ev: Record<string, unknown>;
        try {
          ev = JSON.parse(data);
        } catch {
          return;
        }
        if (ev.usage) usage = ev.usage;
        const choice = (ev.choices as { delta?: { content?: string | null }; finish_reason?: string | null }[] | undefined)?.[0];
        const piece = typeof ev.response === "string" ? ev.response : (choice?.delta?.content ?? "");
        if (choice?.finish_reason === "length") finish = "length";
        if (piece) {
          text += piece;
          controller.enqueue(chunk({ content: piece }, null));
        }
      };
      try {
        controller.enqueue(chunk({ role: "assistant", content: "" }, null));
        const reader = upstream.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += dec.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          lines.forEach(handle);
        }
        handle(buffer);
        const u = usageOf(usage, JSON.stringify(messages).length, text);
        controller.enqueue(chunk({}, finish, { usage: { prompt_tokens: u.prompt_tokens, completion_tokens: u.completion_tokens, total_tokens: u.prompt_tokens + u.completion_tokens } }));
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        await onDone(u).catch((e) => console.error("usage record after stream failed", e));
      } catch {
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ error: { code: "upstream_error", message: "stream failed" } })}\n\n`));
        await onDone(usageOf(usage, JSON.stringify(messages).length, text)).catch(() => {});
      } finally {
        controller.close();
      }
    },
  });
}
