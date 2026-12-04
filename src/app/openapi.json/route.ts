import { baseUrlFromRequest } from "@/lib/base-url";
import { CORS_HEADERS, errorResponse } from "@/lib/gateway";
import { openApiSpec } from "@/lib/openapi";

/** OpenAPI 3.1 spec for the REST API, with one typed operation per tool. */
export async function GET(req: Request) {
  try {
    return Response.json(await openApiSpec(baseUrlFromRequest(req)), { headers: { ...CORS_HEADERS, "cache-control": "public, max-age=300" } });
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
