import "server-only";

/**
 * LLM routes. A model is offered only when its provider's API key is set in env.
 * Tollvex is free; these per-1M-token rates are the upstream list prices, used to
 * count each user's daily free AI limit. Check https://platform.claude.com/docs/en/about-claude/pricing
 * before changing the Claude rates.
 */
export type ProviderId = "anthropic" | "openrouter" | "workers-ai" | "groq" | "cerebras" | "gemini";

type Provider = { keyEnv: string; label: string; baseUrl?: string };

export const PROVIDERS: Record<ProviderId, Provider> = {
  anthropic: { keyEnv: "ANTHROPIC_API_KEY", label: "Anthropic" },
  openrouter: { keyEnv: "OPENROUTER_API_KEY", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  // Workers AI uses the Worker binding; this var only switches the routes on (set in wrangler.jsonc).
  "workers-ai": { keyEnv: "WORKERS_AI_ENABLED", label: "Cloudflare Workers AI" },
  groq: { keyEnv: "GROQ_API_KEY", label: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  cerebras: { keyEnv: "CEREBRAS_API_KEY", label: "Cerebras", baseUrl: "https://api.cerebras.ai/v1" },
  gemini: { keyEnv: "GEMINI_API_KEY", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai" },
};

/** One place a model can be served from. */
export type Route = { provider: ProviderId; upstreamId: string };

const usd = (perMillion: number) => Math.round(perMillion * 1_000_000);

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
  /** Tried in order when the primary provider errors, rate-limits or runs out of credit. */
  fallbacks?: Route[];
};

export const MODELS: ModelDef[] = [
  // Rates for the daily free-limit count: OpenRouter list price for the same model (2026-12-11),
  // or the provider's own list price where it serves the model directly.
  {
    id: "gpt-oss-120b",
    name: "GPT-OSS 120B",
    provider: "groq",
    upstreamId: "openai/gpt-oss-120b",
    inputMicrosPer1M: usd(0.35),
    outputMicrosPer1M: usd(0.75),
    contextWindow: 128000,
    maxOutput: 32_768,
    summary: "OpenAI open-weight reasoning model. Served by Groq, with Cerebras and Cloudflare Workers AI as fallbacks.",
    fallbacks: [
      { provider: "cerebras", upstreamId: "gpt-oss-120b" },
      { provider: "workers-ai", upstreamId: "@cf/openai/gpt-oss-120b" },
    ],
  },
  {
    id: "qwen3.8-27b",
    name: "Qwen 3.8 27B",
    provider: "groq",
    upstreamId: "qwen/qwen3.8-27b",
    inputMicrosPer1M: usd(0.06),
    outputMicrosPer1M: usd(1.96),
    contextWindow: 131_072,
    maxOutput: 32_768,
    summary: "Alibaba Qwen 3.8 dense reasoning model, very fast. Served by Groq, with Cerebras as fallback.",
    fallbacks: [{ provider: "cerebras", upstreamId: "qwen-3.8-27b" }],
  },
  {
    id: "gemini-3.8-flash",
    name: "Gemini 3.8 Flash",
    provider: "gemini",
    upstreamId: "gemini-3.8-flash",
    inputMicrosPer1M: usd(0.825),
    outputMicrosPer1M: usd(4.125),
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    summary: "Google's newest Flash model with a 1M-token context. Falls back to Gemini 3.5 Flash.",
    fallbacks: [{ provider: "gemini", upstreamId: "gemini-3.5-flash" }],
  },
  {
    id: "gemini-3.5-flash",
    name: "Gemini 3.5 Flash",
    provider: "gemini",
    upstreamId: "gemini-3.5-flash",
    inputMicrosPer1M: usd(1.5),
    outputMicrosPer1M: usd(9),
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    summary: "Fast Google Gemini model with a 1M-token context.",
    fallbacks: [{ provider: "gemini", upstreamId: "gemini-flash-latest" }],
  },
  {
    id: "gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    provider: "openrouter",
    upstreamId: "openai/gpt-6.2-sol",
    inputMicrosPer1M: usd(2),
    outputMicrosPer1M: usd(10),
    contextWindow: 1_050_000,
    maxOutput: 128_000,
    summary: "OpenAI GPT-6.2 Sol via OpenRouter.",
  },
  {
    id: "gemini-4-neon",
    name: "Gemini 4 Neon",
    provider: "openrouter",
    upstreamId: "google/gemini-4-neon",
    inputMicrosPer1M: usd(3),
    outputMicrosPer1M: usd(15),
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    summary: "Google's Gemini 4 Neon via OpenRouter.",
  },
  {
    id: "qwen4-max",
    name: "Qwen 4 Max",
    provider: "openrouter",
    upstreamId: "qwen/qwen4-max",
    inputMicrosPer1M: usd(1.425),
    outputMicrosPer1M: usd(4.275),
    contextWindow: 1_000_000,
    maxOutput: 65_536,
    summary: "Alibaba's largest Qwen 4 model via OpenRouter.",
  },
  {
    id: "glm-5.4",
    name: "GLM 5.4",
    provider: "openrouter",
    upstreamId: "z-ai/glm-5.4",
    inputMicrosPer1M: usd(1.4),
    outputMicrosPer1M: usd(4.4),
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    summary: "Z.ai GLM 5.4 via OpenRouter, strong at agentic coding.",
  },
  {
    id: "kimi-k3.1-pro",
    name: "Kimi K3.1 Pro",
    provider: "openrouter",
    upstreamId: "moonshotai/kimi-k3.1-pro",
    inputMicrosPer1M: usd(0.253),
    outputMicrosPer1M: usd(8.1),
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    summary: "Moonshot Kimi K3.1 Pro via OpenRouter, long-context agent model.",
  },
  {
    id: "llama-3.3-70b",
    name: "Llama 3.3 70B",
    provider: "workers-ai",
    upstreamId: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    inputMicrosPer1M: usd(0.293),
    outputMicrosPer1M: usd(2.253),
    contextWindow: 24000,
    maxOutput: 8_192,
    summary: "Meta Llama 3.3 70B (fp8, fast), on Cloudflare Workers AI.",
  },
  {
    id: "gemma-4-26b",
    name: "Gemma 4 26B",
    provider: "workers-ai",
    upstreamId: "@cf/google/gemma-4-26b-a4b-it",
    inputMicrosPer1M: usd(0.1),
    outputMicrosPer1M: usd(0.3),
    contextWindow: 256000,
    maxOutput: 8_192,
    summary: "Google Gemma 4 MoE: cheapest general model here, on Cloudflare Workers AI.",
  },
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

export const providerKey = (m: Pick<ModelDef, "provider">) => process.env[PROVIDERS[m.provider].keyEnv];

/** Primary route then fallbacks, keeping only providers whose key is set. */
export const modelRoutes = (m: ModelDef): Route[] =>
  [{ provider: m.provider, upstreamId: m.upstreamId }, ...(m.fallbacks ?? [])].filter((r) => !!providerKey(r));

export const availableModels = () => MODELS.filter((m) => modelRoutes(m).length > 0);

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
