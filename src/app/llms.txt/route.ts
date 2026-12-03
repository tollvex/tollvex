import { llmsTxt } from "@/lib/agent-docs";
import { baseUrlFromRequest } from "@/lib/base-url";

export async function GET(req: Request) {
  return new Response(await llmsTxt(baseUrlFromRequest(req)), {
    headers: { "content-type": "text/plain; charset=utf-8", "access-control-allow-origin": "*" },
  });
}
