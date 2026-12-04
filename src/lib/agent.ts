import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { completeChat, toAnthropicParams } from "./anthropic-chat";
import { filterListings, listListings, type Listing } from "./catalog";
import { ApiError, recordUsage, runListing, type Caller } from "./gateway";
import { findModel, tokenCost, type ModelDef } from "./models";
import { aiBudget, resetsAt } from "./quota";
import { workersAiChat } from "./workers-ai";

/**
 * Playground agent: a model that can search and run Tollvex tools, looping
 * until it answers. Events are yielded as they happen so the page can show
 * each tool call live. Tool runs and model tokens count against the caller's
 * free limits exactly like API calls.
 */

export type AgentEvent =
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; ok: boolean; output: unknown; attribution?: string }
  | { type: "answer"; text: string }
  | { type: "error"; message: string }
  | { type: "done"; steps: number; ai_cost_usd_micros: number };

type Msg = Record<string, unknown>;

const MAX_STEPS = 6;
const STEP_TOKENS = 2_048;

// Built per request: on Workers, time read at module load is not the real time.
const system = () => `You are the Tollvex playground agent. You answer with live data by calling Tollvex tools.
- Call search_tools first to find the right tool slug and its input schema, then call run_tool.
- Use several tools when the question needs them. Never invent data you could look up.
- Keep the final answer short and concrete. Mention the data source (from the tool's attribution) in one short line at the end.
Today is ${new Date().toISOString().slice(0, 10)} (UTC).`;

const META_TOOLS = [
  {
    type: "function",
    function: {
      name: "search_tools",
      description: "Search the Tollvex catalog. Returns tool slugs, summaries and input schemas.",
      parameters: { type: "object", properties: { query: { type: "string", description: "e.g. 'weather', 'exchange rate', 'npm'" } }, required: ["query"] },
    },
  },
  {
    type: "function",
    function: {
      name: "run_tool",
      description: "Run a Tollvex tool by slug with input that matches its schema.",
      parameters: {
        type: "object",
        properties: { slug: { type: "string" }, input: { type: "object", description: "Input matching the tool's input schema" } },
        required: ["slug", "input"],
      },
    },
  },
];

/** One model turn in OpenAI shape, whatever the provider. Without tools the model must answer. */
async function modelTurn(model: ModelDef, messages: Msg[], withTools: boolean) {
  const body: Msg = withTools ? { messages, tools: META_TOOLS } : { messages };
  if (model.provider === "anthropic") {
    // Claude needs the tool definitions whenever the history has tool calls; "none" forces a text answer.
    if (!withTools) Object.assign(body, { tools: META_TOOLS, tool_choice: "none" });
    const { usage, body: out } = await completeChat(model.id, toAnthropicParams(model, body, STEP_TOKENS));
    const m = out.choices[0].message as { content: string | null; tool_calls?: { id: string; function: { name: string; arguments: string } }[] };
    return { text: m.content ?? "", toolCalls: m.tool_calls ?? [], usage };
  }
  if (model.provider === "workers-ai") {
    const r = await workersAiChat(model, body, STEP_TOKENS);
    return { text: r.text, toolCalls: r.toolCalls, usage: r.usage };
  }
  throw new ApiError(400, "invalid_request", `${model.id} is not available in the playground`);
}

async function runMeta(caller: Caller, catalog: Listing[], name: string, args: Record<string, unknown>) {
  if (name === "search_tools") {
    const hits = filterListings(catalog, { q: String(args.query ?? "") });
    return {
      ok: hits.length > 0,
      output: hits.length
        ? hits.slice(0, 6).map((l) => ({ slug: l.slug, summary: l.summary, input_schema: l.inputSchema, example_input: l.example }))
        : { error: "no tools matched; try a shorter or different query" },
    };
  }
  if (name === "run_tool") {
    const slug = String(args.slug ?? "");
    try {
      const r = await runListing(caller, slug, args.input ?? {}, { quota: false });
      return { ok: true, output: r.output, attribution: r.attribution };
    } catch (e) {
      return { ok: false, output: { error: e instanceof Error ? e.message : String(e) } };
    }
  }
  return { ok: false, output: { error: `unknown tool ${name}` } };
}

/** Trims large tool outputs before they go back into the model's context. */
const forModel = (v: unknown) => {
  const s = JSON.stringify(v);
  return s.length > 6_000 ? s.slice(0, 6_000) + "…(truncated)" : s;
};

export async function* runAgent(caller: Caller, modelId: string, history: { role: "user" | "assistant"; content: string }[]): AsyncGenerator<AgentEvent> {
  const model = findModel(modelId);
  if (!model) throw new ApiError(404, "model_not_found", `Unknown model "${modelId}"`);
  const claude = model.provider === "anthropic";

  // Read the budget and catalog once: Workers on the free plan allow ~50 subrequests per request,
  // and every database read is one.
  const [budget, catalog] = await Promise.all([aiBudget(caller.user.id, claude), listListings()]);
  const messages: Msg[] = [{ role: "system", content: system() }, ...history.slice(-10)];
  const seen = new Set<string>();
  let spent = 0;
  for (let step = 1; step <= MAX_STEPS; step++) {
    const done = (): AgentEvent => ({ type: "done", steps: step, ai_cost_usd_micros: spent });
    if (budget - spent < 2_000) {
      yield { type: "error", message: `Free AI limit for today is used up. Resets at ${resetsAt()}.` };
      yield done();
      return;
    }
    const started = Date.now();
    let turn;
    try {
      // The last step offers no tools, so the model has to answer with what it has.
      turn = await modelTurn(model, messages, step < MAX_STEPS);
    } catch (e) {
      const msg = e instanceof Anthropic.APIError ? `model provider error ${e.status}` : e instanceof Error ? e.message : String(e);
      yield { type: "error", message: msg };
      yield done();
      return;
    }
    const cost = tokenCost(model, turn.usage.prompt_tokens, turn.usage.completion_tokens);
    spent += cost;
    await recordUsage({
      userId: caller.user.id,
      apiKeyId: caller.apiKeyId,
      resource: model.id,
      kind: "model",
      units: `${turn.usage.prompt_tokens} in + ${turn.usage.completion_tokens} out tokens (playground)`,
      costMicros: cost,
      latencyMs: Date.now() - started,
    });

    if (!turn.toolCalls.length) {
      yield turn.text.trim() ? { type: "answer", text: turn.text } : { type: "error", message: "The model gave an empty answer. Try again or pick another model." };
      yield done();
      return;
    }

    messages.push({ role: "assistant", content: turn.text || null, tool_calls: turn.toolCalls });
    for (const call of turn.toolCalls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {
        /* leave empty; the tool reports the bad input */
      }
      const key = `${call.function.name}:${JSON.stringify(args)}`;
      if (seen.has(key)) {
        // Some models repeat an identical call instead of answering; do not run it again.
        messages.push({ role: "tool", tool_call_id: call.id, content: forModel({ note: "You already made this exact call; its result is above. Do not repeat it. Answer the user now." }) });
        continue;
      }
      seen.add(key);
      yield { type: "tool_call", id: call.id, name: call.function.name, input: args };
      const res = await runMeta(caller, catalog, call.function.name, args);
      yield { type: "tool_result", id: call.id, ok: res.ok, output: res.output, attribution: res.attribution };
      messages.push({ role: "tool", tool_call_id: call.id, content: forModel(res.attribution ? { output: res.output, attribution: res.attribution } : res.output) });
    }
  }
}
