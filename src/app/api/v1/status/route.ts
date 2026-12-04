import { CORS_HEADERS, errorResponse } from "@/lib/gateway";
import { statusSummary } from "@/lib/health";

/** Public tool health: probe results for the last 24 hours and 7 days. No key needed. */
export async function GET() {
  try {
    return Response.json(await statusSummary(), { headers: { ...CORS_HEADERS, "cache-control": "public, max-age=60" } });
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
