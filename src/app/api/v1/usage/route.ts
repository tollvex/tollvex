import { db } from "@/lib/db";
import { authenticate, CORS_HEADERS, errorResponse } from "@/lib/gateway";
import { describePolicy } from "@/lib/keys";
import { startOfUtcDay } from "@/lib/quota";
import { quotaStatus } from "@/lib/quota";

export async function GET(req: Request) {
  try {
    const { user, apiKeyId, key } = await authenticate(req);
    const c = await db();
    const [r, keyToday] = await Promise.all([
      c.execute({
        sql: `SELECT id, resource, kind, units, cost_micros, status, error, latency_ms, created_at
              FROM usage WHERE user_id = ? ORDER BY created_at DESC LIMIT 20`,
        args: [user.id],
      }),
      apiKeyId
        ? c.execute({ sql: "SELECT COUNT(*) AS n FROM usage WHERE api_key_id = ? AND created_at >= ? AND status = 'ok'", args: [apiKeyId, startOfUtcDay()] })
        : null,
    ]);
    return Response.json(
      {
        quota: await quotaStatus(user.id),
        // The key used for this request: what it may do and how much of its own limit is used today.
        ...(key ? { key: { ...describePolicy(key), calls_today: Number(keyToday?.rows[0].n ?? 0) } } : {}),
        recent_usage: r.rows.map((u) => ({
          request_id: u.id,
          resource: u.resource,
          kind: u.kind,
          units: u.units,
          ai_cost_usd_micros: u.cost_micros,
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
