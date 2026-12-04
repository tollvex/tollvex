import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { ModelDef } from "./models";

/**
 * Serves OpenAI-style chat.completions requests from Claude through the
 * official Anthropic SDK. Supports text, images (data: or https URLs), and
 * function calling (tools, tool_choice, assistant tool_calls, role "tool").
 */

let client: Anthropic | null = null;
const anthropic = () => (client ??= new Anthropic());

export class ChatInputError extends Error {}

type OpenAIPart = { type: string; text?: string; image_url?: { url: string } | string };
type OpenAIToolCall = { id: string; type?: string; function: { name: string; arguments?: string } };
type OpenAIMessage = {
  role: string;
  content: string | OpenAIPart[] | null;
  tool_calls?: OpenAIToolCall[];
  tool_call_id?: string;
};
type OpenAITool = { type: string; function?: { name: string; description?: string; parameters?: Record<string, unknown> } };

export type ChatUsage = { prompt_tokens: number; completion_tokens: number };

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

function imageBlock(p: OpenAIPart): Anthropic.ImageBlockParam {
  const url = typeof p.image_url === "string" ? p.image_url : p.image_url?.url;
  if (!url) throw new ChatInputError("image_url part needs a url");
  const m = url.match(/^data:([^;]+);base64,(.+)$/);
  if (m) {
    if (!IMAGE_TYPES.includes(m[1] as ImageType)) throw new ChatInputError(`image type ${m[1]} is not supported`);
    return { type: "image", source: { type: "base64", media_type: m[1] as ImageType, data: m[2] } };
  }
  if (!/^https:\/\//.test(url)) throw new ChatInputError("image_url must be an https URL or a base64 data URL");
  return { type: "image", source: { type: "url", url } };
}

function blocksOf(content: OpenAIMessage["content"]): Anthropic.ContentBlockParam[] {
  if (content == null) return [];
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  return content.flatMap((p): Anthropic.ContentBlockParam[] => {
    if (p.type === "text") return p.text ? [{ type: "text", text: p.text }] : [];
    if (p.type === "image_url") return [imageBlock(p)];
    throw new ChatInputError(`content part "${p.type}" is not supported on Claude routes`);
  });
}

function textOf(content: OpenAIMessage["content"]): string {
  return blocksOf(content)
    .map((b) => (b.type === "text" ? b.text : ""))
    .join("");
}

/** Rough pre-flight token estimate (~4 chars/token) used only to cap max_tokens by the free limit. */
export function estimatePromptTokens(body: Record<string, unknown>): number {
  return Math.ceil(JSON.stringify([body.messages ?? "", body.tools ?? ""]).length / 4);
}

function parseArgs(s: string | undefined): Record<string, unknown> {
  if (!s) return {};
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : { value: v };
  } catch {
    throw new ChatInputError("tool_calls[].function.arguments must be a JSON object string");
  }
}

function toolsOf(body: Record<string, unknown>): Anthropic.Tool[] | undefined {
  // Legacy `functions` is accepted as an alias.
  const legacy = Array.isArray(body.functions) ? (body.functions as OpenAITool["function"][]).map((f) => ({ type: "function", function: f })) : undefined;
  const list = (Array.isArray(body.tools) ? (body.tools as OpenAITool[]) : legacy) ?? [];
  if (!list.length) return undefined;
  return list.map((t) => {
    if (t.type !== "function" || !t.function?.name) throw new ChatInputError('only {"type":"function"} tools are supported');
    return {
      name: t.function.name,
      description: t.function.description,
      input_schema: (t.function.parameters ?? { type: "object", properties: {} }) as Anthropic.Tool.InputSchema,
    };
  });
}

function toolChoiceOf(v: unknown): Anthropic.ToolChoice | undefined {
  if (v === undefined || v === null || v === "auto") return undefined;
  if (v === "none") return { type: "none" };
  if (v === "required") return { type: "any" };
  const name = (v as { function?: { name?: string } })?.function?.name;
  if (name) return { type: "tool", name };
  throw new ChatInputError("unsupported tool_choice");
}

export function toAnthropicParams(
  model: ModelDef,
  body: Record<string, unknown>,
  maxTokens: number,
): Anthropic.MessageCreateParamsNonStreaming {
  const raw = body.messages;
  if (!Array.isArray(raw) || raw.length === 0) throw new ChatInputError("messages must be a non-empty array");

  const system: string[] = [];
  const messages: Anthropic.MessageParam[] = [];
  // Consecutive user/tool messages merge into one user turn, as the Messages API requires alternation.
  const push = (role: "user" | "assistant", blocks: Anthropic.ContentBlockParam[]) => {
    if (!blocks.length) return;
    const last = messages[messages.length - 1];
    if (last && last.role === role && Array.isArray(last.content)) last.content.push(...blocks);
    else messages.push({ role, content: blocks });
  };

  for (const m of raw as OpenAIMessage[]) {
    if (m.role === "system" || m.role === "developer") system.push(textOf(m.content));
    else if (m.role === "user") push("user", blocksOf(m.content));
    else if (m.role === "assistant") {
      const blocks = blocksOf(m.content);
      for (const c of m.tool_calls ?? []) blocks.push({ type: "tool_use", id: c.id, name: c.function.name, input: parseArgs(c.function.arguments) });
      push("assistant", blocks);
    } else if (m.role === "tool") {
      if (!m.tool_call_id) throw new ChatInputError('role "tool" messages need tool_call_id');
      push("user", [{ type: "tool_result", tool_use_id: m.tool_call_id, content: textOf(m.content) || "(empty)" }]);
    } else throw new ChatInputError(`message role "${m.role}" is not supported`);
  }
  if (messages[0]?.role !== "user") throw new ChatInputError("the first non-system message must be from the user");

  const params: Anthropic.MessageCreateParamsNonStreaming = { model: model.upstreamId, max_tokens: maxTokens, messages };
  if (system.length) params.system = system.join("\n\n");
  const tools = toolsOf(body);
  if (tools) {
    params.tools = tools;
    const choice = toolChoiceOf(body.tool_choice);
    if (choice) params.tool_choice = choice;
  }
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

function messageOf(msg: Anthropic.Message) {
  const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  const calls = msg.content
    .filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use")
    .map((b) => ({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input) } }));
  return { role: "assistant", content: text || (calls.length ? null : ""), ...(calls.length ? { tool_calls: calls } : {}) };
}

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
      choices: [{ index: 0, message: messageOf(msg), finish_reason: FINISH[msg.stop_reason ?? "end_turn"] ?? "stop" }],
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
        // Anthropic block index -> OpenAI tool_calls index.
        const toolIndex = new Map<number, number>();
        for await (const event of stream) {
          if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
            const i = toolIndex.size;
            toolIndex.set(event.index, i);
            controller.enqueue(
              chunk({ tool_calls: [{ index: i, id: event.content_block.id, type: "function", function: { name: event.content_block.name, arguments: "" } }] }, null),
            );
          } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            controller.enqueue(chunk({ content: event.delta.text }, null));
          } else if (event.type === "content_block_delta" && event.delta.type === "input_json_delta") {
            const i = toolIndex.get(event.index);
            if (i !== undefined) controller.enqueue(chunk({ tool_calls: [{ index: i, function: { arguments: event.delta.partial_json } }] }, null));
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
        // Count usage before closing: serverless runtimes (Workers) may stop the request once the body ends.
        try {
          await onDone(usage);
        } catch (e) {
          console.error("usage record after stream failed", e);
        }
        controller.close();
      }
    },
  });
}
