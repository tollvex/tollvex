import "server-only";

/**
 * LLM routes. A model is offered only when its provider's API key is set in env.
 * Prices are Tollvex resale prices per 1M tokens in micro-USD: Anthropic's list
 * price plus RESALE_MARKUP. Check https://platform.claude.com/docs/en/about-claude/pricing
 * before changing them.
 */
export type ProviderId = "anthropic" | "openrouter";

type Provider = { keyEnv: string; label: string; baseUrl?: string };

export const PROVIDERS: Record<ProviderId, Provider> = {
  anthropic: { keyEnv: "ANTHROPIC_API_KEY", label: "Anthropic" },
  openrouter: { keyEnv: "OPENROUTER_API_KEY", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
};

const RESALE_MARKUP = 1.1;
const usd = (perMillion: number) => Math.round(perMillion * RESALE_MARKUP * 1_000_000);

export type ModelDef = {
  id: string;
  name: string;
  provider: ProviderId;
  upstreamId: string;
  inputMicrosPer1M: number;
  outputMicrosPer1M: number;
  /** Higher rate tier for long prompts (input tokens above `threshold`). */
  longPrompt?: { threshold: number; inputMicrosPer1M: number; outputMicrosPer1M: number };
  contextWindow: number;
  maxOutput: number;
  summary: string;
};

export const MODELS: ModelDef[] = [
  {
    id: "claude-haiku-5-5",
    name: "Claude Haiku 5.5",
    provider: "anthropic",
    upstreamId: "claude-haiku-5-5",
    inputMicrosPer1M: usd(0.1),
    outputMicrosPer1M: usd(0.5),
    longPrompt: { threshold: 100_000, inputMicrosPer1M: usd(0.5), outputMicrosPer1M: usd(2.5) },
    contextWindow: 1_000_000,
    maxOutput: 128_000,
    summary: "Fastest and cheapest Claude. Good for high-volume, simple tasks.",
  },
  {
    id: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    provider: "anthropic",
    upstreamId: "claude-sonnet-5-5",
    inputMicrosPer1M: usd(2),
    outputMicrosPer1M: usd(10),
    contextWindow: 1_000_000,
    maxOutput: 128_000,
    summary: "Balanced speed and capability for everyday coding and agent work.",
  },
  {
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    provider: "anthropic",
    upstreamId: "claude-opus-5-5",
    inputMicrosPer1M: usd(4),
    outputMicrosPer1M: usd(20),
    contextWindow: 1_000_000,
    maxOutput: 128_000,
    summary: "Most capable Claude in the Opus line, for complex reasoning and agents.",
  },
];

export const providerKey = (m: ModelDef) => process.env[PROVIDERS[m.provider].keyEnv];

export const availableModels = () => MODELS.filter((m) => !!providerKey(m));

export const findModel = (id: string) => availableModels().find((m) => m.id === id) ?? null;

function rates(m: ModelDef, promptTokens: number) {
  return m.longPrompt && promptTokens > m.longPrompt.threshold ? m.longPrompt : m;
}

export function tokenCost(m: ModelDef, promptTokens: number, completionTokens: number): number {
  const r = rates(m, promptTokens);
  return Math.ceil((promptTokens * r.inputMicrosPer1M + completionTokens * r.outputMicrosPer1M) / 1_000_000);
}

/** Largest max_tokens the balance can pay for, assuming the cheapest-case input cost is already covered. */
export function affordableOutputTokens(m: ModelDef, balanceMicros: number, promptTokensEstimate: number): number {
  const r = rates(m, promptTokensEstimate);
  const left = balanceMicros - Math.ceil((promptTokensEstimate * r.inputMicrosPer1M) / 1_000_000);
  return Math.max(0, Math.floor((left * 1_000_000) / r.outputMicrosPer1M));
}
