import { skillMarkdown } from "@/lib/agent-docs";
import { baseUrlFromRequest } from "@/lib/base-url";

export async function GET(req: Request) {
  return new Response(await skillMarkdown(baseUrlFromRequest(req)), {
    headers: { "content-type": "text/markdown; charset=utf-8", "access-control-allow-origin": "*" },
  });
}
