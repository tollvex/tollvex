import { CORS_HEADERS } from "@/lib/gateway";
import { availableModels, modelRoutes, PROVIDERS } from "@/lib/models";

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
        summary: m.summary,
        /** Providers tried in order; the response header x-tollvex-provider says which one answered. */
        served_by: modelRoutes(m).map((r) => PROVIDERS[r.provider].label),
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
