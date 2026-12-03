import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { UpstreamError } from "./tools/shared";

/**
 * Claude calls made by first-party Skills. Skills are sold at a fixed price per
 * call, so inputs and outputs are capped to keep the worst case near that price.
 * The model is configurable; prices in skills.ts assume Claude Opus 5.5.
 */
export const SKILL_MODEL = process.env.SKILL_MODEL ?? "claude-opus-5-5";

let client: Anthropic | null = null;
const anthropic = () => (client ??= new Anthropic());

export async function claude(opts: {
  system: string;
  user: string;
  maxTokens: number;
  schema?: Record<string, unknown>;
}): Promise<string> {
  if (!process.env.ANTHROPIC_API_KEY) throw new UpstreamError("AI skills are not enabled on this deployment");
  let msg;
  try {
    msg = await anthropic().beta.messages.create({
      model: SKILL_MODEL,
      max_tokens: opts.maxTokens,
      betas: ["server-side-fallback-2026-07-01"],
      // On a policy decline, the API re-runs the request on a suitable fallback model.
      fallbacks: "default",
      system: opts.system,
      messages: [{ role: "user", content: opts.user }],
      output_config: { effort: "low", ...(opts.schema ? { format: { type: "json_schema", schema: opts.schema } } : {}) },
    });
  } catch (e) {
    if (e instanceof Anthropic.APIError) throw new UpstreamError(`model provider error ${e.status}`);
    throw e;
  }
  if (msg.stop_reason === "refusal") throw new UpstreamError("the model declined this request");
  const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
  if (!text) throw new UpstreamError(msg.stop_reason === "max_tokens" ? "output limit reached before an answer" : "empty answer");
  return text;
}

/** Keeps untrusted page/user text clearly delimited from instructions. */
export const fenced = (label: string, text: string) => `<${label}>\n${text}\n</${label}>`;
