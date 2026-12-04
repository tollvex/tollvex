import { listListings, toolJson } from "@/lib/catalog";
import { CORS_HEADERS, errorResponse } from "@/lib/gateway";

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const tools = await listListings({
      category: url.searchParams.get("category") ?? undefined,
      kind: url.searchParams.get("kind") ?? undefined,
      q: url.searchParams.get("q") ?? undefined,
    });
    return Response.json(
      {
        data: tools.map(toolJson),
      },
      { headers: CORS_HEADERS },
    );
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
