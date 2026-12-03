import "server-only";

/**
 * LLM routes. A model is only offered when its provider's API key is set in env.
 * Upstream model ids change often: check them against the provider's model list
 * before launch. Prices are Tollvex's resale prices per 1M tokens (micro-USD).
 */
type Provider = { baseUrl: string; keyEnv: string; label: string };

export const PROVIDERS: Record<string, Provider> = {
  groq: { baseUrl: "https://api.groq.com/openai/v1", keyEnv: "GROQ_API_KEY", label: "Groq" },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY", label: "OpenRouter" },
};

export type ModelDef = {
  id: string;
  name: string;
  provider: keyof typeof PROVIDERS;
  upstreamId: string;
  inputMicrosPer1M: number;
  outputMicrosPer1M: number;
  contextWindow: number;
  summary: string;
};

export const MODELS: ModelDef[] = [
  {
    id: "llama-3.3-70b",
    name: "Llama 3.3 70B",
    provider: "groq",
    upstreamId: "llama-3.3-70b-versatile",
    inputMicrosPer1M: 700_000,
    outputMicrosPer1M: 900_000,
    contextWindow: 131_072,
    summary: "General-purpose open model, fast inference.",
  },
  {
    id: "gpt-oss-120b",
    name: "GPT-OSS 120B",
    provider: "groq",
    upstreamId: "openai/gpt-oss-120b",
    inputMicrosPer1M: 200_000,
    outputMicrosPer1M: 700_000,
    contextWindow: 131_072,
    summary: "Open-weight reasoning model.",
  },
  {
    id: "openrouter-auto",
    name: "OpenRouter Auto",
    provider: "openrouter",
    upstreamId: "openrouter/auto",
    inputMicrosPer1M: 3_000_000,
    outputMicrosPer1M: 15_000_000,
    contextWindow: 128_000,
    summary: "Routed by OpenRouter to a suitable model. Priced conservatively.",
  },
];

export const providerKey = (m: ModelDef) => process.env[PROVIDERS[m.provider].keyEnv];

export const availableModels = () => MODELS.filter((m) => !!providerKey(m));

export const findModel = (id: string) => availableModels().find((m) => m.id === id) ?? null;

export function tokenCost(m: ModelDef, promptTokens: number, completionTokens: number): number {
  return Math.ceil((promptTokens * m.inputMicrosPer1M + completionTokens * m.outputMicrosPer1M) / 1_000_000);
}
