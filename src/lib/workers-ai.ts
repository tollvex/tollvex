import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { ModelDef } from "./models";

/**
 * Cloudflare Workers AI through the Worker's `AI` binding (no API key).
 * Non-streaming only: a streaming request is answered as a single SSE chunk.
 * Output shapes differ between models, so both the classic `{response, usage}`
 * and the OpenAI-style `{choices, usage}` forms are read.
 */
type AiBinding = { run: (model: string, input: Record<string, unknown>) => Promise<unknown> };

export class WorkersAiError extends Error {}

function binding(): AiBinding {
  const env = getCloudflareContext().env as unknown as { AI?: AiBinding };
  if (!env.AI) throw new WorkersAiError("Workers AI binding is not available on this deployment");
  return env.AI;
}

type Msg = { role: string; content: unknown };

export async function workersAiChat(model: ModelDef, body: Record<string, unknown>, maxTokens: number) {
  const messages = (body.messages as Msg[] | undefined)?.map((m) => ({
    role: m.role === "developer" ? "system" : m.role,
    content: typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((p: { text?: string }) => p.text ?? "").join("") : "",
  }));
  if (!messages?.length) throw new WorkersAiError("messages must be a non-empty array");
  if (body.tools) throw new WorkersAiError("tool calling is not supported on Workers AI routes yet");

  let out: Record<string, unknown>;
  try {
    out = (await binding().run(model.upstreamId, { messages, max_tokens: maxTokens })) as Record<string, unknown>;
  } catch (e) {
    throw new WorkersAiError(`Workers AI error: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
  }
  const choices = out.choices as { message?: { content?: string; reasoning_content?: string }; finish_reason?: string }[] | undefined;
  const text = (typeof out.response === "string" ? out.response : choices?.[0]?.message?.content) ?? "";
  const u = (out.usage ?? {}) as { prompt_tokens?: number; completion_tokens?: number };
  // Fall back to a ~4 chars/token estimate when a model does not report usage.
  const prompt_tokens = u.prompt_tokens ?? Math.ceil(JSON.stringify(messages).length / 4);
  const completion_tokens = u.completion_tokens ?? Math.ceil(text.length / 4);
  return {
    text,
    finish: choices?.[0]?.finish_reason === "length" ? "length" : "stop",
    usage: { prompt_tokens, completion_tokens, estimated: u.prompt_tokens === undefined },
  };
}
