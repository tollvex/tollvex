import { baseUrl } from "@/lib/base-url";
import { CORS_HEADERS, errorResponse } from "@/lib/gateway";
import { listServices, serviceJson } from "@/lib/services";

/** Public list of services, newest first. */
export async function GET(req: Request) {
  try {
    const p = new URL(req.url).searchParams;
    const [base, all] = await Promise.all([baseUrl(), listServices({ q: p.get("q") ?? undefined, category: p.get("category") ?? undefined })]);
    return Response.json({ data: all.map((s) => serviceJson(s, base)) }, { headers: CORS_HEADERS });
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
