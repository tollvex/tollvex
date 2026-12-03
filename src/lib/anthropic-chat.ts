import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { ModelDef } from "./models";

/**
 * Serves OpenAI-style chat.completions requests from Claude through the
 * official Anthropic SDK. Text-only for now: tool calls and images are refused
 * with a clear error instead of being silently dropped.
 */

let client: Anthropic | null = null;
const anthropic = () => (client ??= new Anthropic());

export class ChatInputError extends Error {}

type OpenAIPart = { type: string; text?: string };
type OpenAIMessage = { role: string; content: string | OpenAIPart[] | null };

export type ChatUsage = { prompt_tokens: number; completion_tokens: number };

function textOf(content: OpenAIMessage["content"]): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  return content
    .map((p) => {
      if (p.type !== "text") throw new ChatInputError(`content part "${p.type}" is not supported on Claude routes yet`);
      return p.text ?? "";
    })
    .join("");
}

/** Rough pre-flight token estimate (~4 chars/token) used only to cap max_tokens by balance. */
export function estimatePromptTokens(body: Record<string, unknown>): number {
  return Math.ceil(JSON.stringify(body.messages ?? "").length / 4);
}

export function toAnthropicParams(
  model: ModelDef,
  body: Record<string, unknown>,
  maxTokens: number,
): Anthropic.MessageCreateParamsNonStreaming {
  if (body.tools || body.functions) throw new ChatInputError("tool calling is not supported on Claude routes yet");
  const raw = body.messages;
  if (!Array.isArray(raw) || raw.length === 0) throw new ChatInputError("messages must be a non-empty array");

  const system: string[] = [];
  const messages: Anthropic.MessageParam[] = [];
  for (const m of raw as OpenAIMessage[]) {
    if (m.role === "system" || m.role === "developer") system.push(textOf(m.content));
    else if (m.role === "user" || m.role === "assistant") messages.push({ role: m.role, content: textOf(m.content) });
    else throw new ChatInputError(`message role "${m.role}" is not supported on Claude routes yet`);
  }
  if (messages[0]?.role !== "user") throw new ChatInputError("the first non-system message must be from the user");

  const params: Anthropic.MessageCreateParamsNonStreaming = {
    model: model.upstreamId,
    max_tokens: maxTokens,
    messages,
  };
  if (system.length) params.system = system.join("\n\n");
  const stop = body.stop;
  if (typeof stop === "string") params.stop_sequences = [stop];
  else if (Array.isArray(stop)) params.stop_sequences = stop.map(String);
  const effort = body.reasoning_effort;
  if (effort === "low" || effort === "medium" || effort === "high") params.output_config = { effort };
  // temperature / top_p are intentionally not forwarded: current models reject them.
  return params;
}

const FINISH: Record<string, string> = {
  end_turn: "stop",
  stop_sequence: "stop",
  max_tokens: "length",
  refusal: "content_filter",
  tool_use: "tool_calls",
  pause_turn: "stop",
};

export function usageOf(msg: Anthropic.Message): ChatUsage {
  const u = msg.usage;
  return {
    prompt_tokens: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
    completion_tokens: u.output_tokens,
  };
}

const textFrom = (msg: Anthropic.Message) =>
  msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");

export async function completeChat(modelId: string, params: Anthropic.MessageCreateParamsNonStreaming) {
  const msg = await anthropic().messages.create(params);
  const usage = usageOf(msg);
  return {
    usage,
    body: {
      id: `chatcmpl-${msg.id}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: modelId,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: textFrom(msg) },
          finish_reason: FINISH[msg.stop_reason ?? "end_turn"] ?? "stop",
        },
      ],
      usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens },
    },
  };
}

/** OpenAI-style SSE stream. `onDone` gets final usage (or undefined if the stream failed before it). */
export function streamChat(
  modelId: string,
  params: Anthropic.MessageCreateParamsNonStreaming,
  onDone: (usage: ChatUsage | undefined) => Promise<unknown>,
): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const id = `chatcmpl-${crypto.randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const chunk = (delta: object, finish: string | null, extra: object = {}) =>
    enc.encode(
      `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model: modelId, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`,
    );

  return new ReadableStream({
    async start(controller) {
      let usage: ChatUsage | undefined;
      try {
        const stream = anthropic().messages.stream(params);
        controller.enqueue(chunk({ role: "assistant", content: "" }, null));
        for await (const event of stream) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            controller.enqueue(chunk({ content: event.delta.text }, null));
          }
        }
        const final = await stream.finalMessage();
        usage = usageOf(final);
        controller.enqueue(
          chunk({}, FINISH[final.stop_reason ?? "end_turn"] ?? "stop", {
            usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens },
          }),
        );
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
      } catch (e) {
        const message = e instanceof Anthropic.APIError ? `provider error ${e.status}` : "stream failed";
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ error: { code: "upstream_error", message } })}\n\n`));
      } finally {
        // Bill before closing: serverless runtimes (Workers) may stop the request once the body ends.
        try {
          await onDone(usage);
        } catch (e) {
          console.error("billing after stream failed", e);
        }
        controller.close();
      }
    },
  });
}
