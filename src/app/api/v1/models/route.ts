import { CORS_HEADERS } from "@/lib/gateway";
import { availableModels, PROVIDERS } from "@/lib/models";

/** OpenAI-compatible model list. Free; the upstream rates below count against the daily AI limit. */
export function GET() {
  return Response.json(
    {
      object: "list",
      data: availableModels().map((m) => ({
        id: m.id,
        object: "model",
        owned_by: PROVIDERS[m.provider].label,
        name: m.name,
        context_window: m.contextWindow,
        free: true,
        limit_rates: {
          input_usd_micros_per_1m_tokens: m.inputMicrosPer1M,
          output_usd_micros_per_1m_tokens: m.outputMicrosPer1M,
        },
      })),
    },
    { headers: CORS_HEADERS },
  );
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
