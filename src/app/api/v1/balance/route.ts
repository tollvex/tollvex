import { db } from "@/lib/db";
import { authenticate, CORS_HEADERS, errorResponse, getBalance } from "@/lib/gateway";

export async function GET(req: Request) {
  try {
    const { user } = await authenticate(req);
    const c = await db();
    const r = await c.execute({
      sql: `SELECT id, resource, kind, units, cost_micros, status, error, latency_ms, created_at
            FROM usage WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`,
      args: [user.id],
    });
    return Response.json(
      {
        balance_usd_micros: await getBalance(user.id),
        recent_usage: r.rows.map((u) => ({
          request_id: u.id,
          resource: u.resource,
          kind: u.kind,
          units: u.units,
          cost_usd_micros: u.cost_micros,
          status: u.status,
          error: u.error,
          latency_ms: u.latency_ms,
          created_at: new Date(Number(u.created_at)).toISOString(),
        })),
      },
      { headers: CORS_HEADERS },
    );
  } catch (e) {
    return errorResponse(e);
  }
}

export const OPTIONS = () => new Response(null, { status: 204, headers: CORS_HEADERS });
