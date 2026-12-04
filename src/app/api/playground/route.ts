import { runAgent } from "@/lib/agent";
import { ApiError, authenticate, errorResponse } from "@/lib/gateway";

/**
 * Playground agent loop for the web page. Signed-in users only (session cookie +
 * `x-tollvex-client: web`). Streams one JSON event per line (NDJSON).
 */
export async function POST(req: Request) {
  try {
    const caller = await authenticate(req);
    if (!caller.user.email_verified_at) throw new ApiError(403, "email_not_verified", "Verify your email to use the playground");
    let body: { model?: string; messages?: { role: string; content: string }[] };
    try {
      body = await req.json();
    } catch {
      throw new ApiError(400, "invalid_json", "Body must be JSON");
    }
    const history = (body.messages ?? [])
      .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string" && m.content.trim())
      .map((m) => ({ role: m.role as "user" | "assistant", content: m.content.slice(0, 4_000) }));
    if (history.at(-1)?.role !== "user") throw new ApiError(400, "invalid_request", "The last message must be from the user");

    const events = runAgent(caller, String(body.model ?? ""), history);
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const ev of events) controller.enqueue(enc.encode(JSON.stringify(ev) + "\n"));
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          controller.enqueue(enc.encode(JSON.stringify({ type: "error", message }) + "\n"));
        } finally {
          controller.close();
        }
      },
    });
    return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-cache" } });
  } catch (e) {
    return errorResponse(e);
  }
}
