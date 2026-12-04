import "server-only";
import { db } from "./db";

/**
 * Tollvex is free. Usage is limited per UTC day instead of billed:
 * - tool calls per user,
 * - AI spend per user (Claude skills and models, Workers AI models), measured
 *   in upstream cost micro-USD,
 * - total Claude spend across all users, because Tollvex's own Anthropic key pays for it.
 * All limits can be changed with env vars without a code change.
 */
const num = (v: string | undefined, d: number) => (v && Number.isFinite(Number(v)) ? Number(v) : d);

export const LIMITS = {
  toolCallsPerDay: num(process.env.FREE_DAILY_CALLS, 1_000),
  aiMicrosPerUserDay: num(process.env.FREE_DAILY_AI_MICROS, 300_000),
  claudeMicrosGlobalDay: num(process.env.FREE_DAILY_CLAUDE_GLOBAL_MICROS, 1_000_000),
};

/** Rows whose cost is paid with Tollvex's Anthropic key. */
const CLAUDE_ROWS = "(resource LIKE 'claude-%' OR resource LIKE 'skill.%')";

export const startOfUtcDay = (t = Date.now()) => t - (t % 86_400_000);
export const resetsAt = () => new Date(startOfUtcDay() + 86_400_000).toISOString();

export class QuotaError extends Error {}

export type QuotaStatus = {
  tool_calls: { used: number; limit: number };
  ai_usd_micros: { used: number; limit: number };
  claude_pool_usd_micros: { used: number; limit: number };
  resets_at: string;
};

export async function quotaStatus(userId: string): Promise<QuotaStatus> {
  const c = await db();
  const day = startOfUtcDay();
  // One round trip: on Workers every database request counts toward the per-invocation subrequest limit.
  const [mine, pool] = await c.batch(
    [
      {
        sql: `SELECT
                COALESCE(SUM(CASE WHEN kind = 'tool' AND cost_micros = 0 THEN 1 ELSE 0 END), 0) AS calls,
                COALESCE(SUM(cost_micros), 0) AS ai
              FROM usage WHERE user_id = ? AND created_at >= ? AND status = 'ok'`,
        args: [userId, day],
      },
      {
        sql: `SELECT COALESCE(SUM(cost_micros), 0) AS spent FROM usage WHERE created_at >= ? AND status = 'ok' AND ${CLAUDE_ROWS}`,
        args: [day],
      },
    ],
    "read",
  );
  return {
    tool_calls: { used: Number(mine.rows[0].calls), limit: LIMITS.toolCallsPerDay },
    ai_usd_micros: { used: Number(mine.rows[0].ai), limit: LIMITS.aiMicrosPerUserDay },
    claude_pool_usd_micros: { used: Number(pool.rows[0].spent), limit: LIMITS.claudeMicrosGlobalDay },
    resets_at: resetsAt(),
  };
}

/** Throws QuotaError when a plain tool call would go over the daily call limit. */
export async function assertToolCall(userId: string) {
  const q = await quotaStatus(userId);
  if (q.tool_calls.used >= q.tool_calls.limit) {
    throw new QuotaError(`Daily limit of ${q.tool_calls.limit} free tool calls reached. Resets at ${q.resets_at}.`);
  }
}

/**
 * AI budget left for this user right now, in micro-USD. Claude calls are also
 * capped by the shared daily Claude pool.
 */
export async function aiBudget(userId: string, claude: boolean): Promise<number> {
  const q = await quotaStatus(userId);
  const own = q.ai_usd_micros.limit - q.ai_usd_micros.used;
  const pool = q.claude_pool_usd_micros.limit - q.claude_pool_usd_micros.used;
  return Math.max(0, claude ? Math.min(own, pool) : own);
}

export async function assertAiBudget(userId: string, claude: boolean, needMicros: number) {
  const left = await aiBudget(userId, claude);
  if (left < needMicros) {
    throw new QuotaError(
      claude
        ? `Free AI limit for today is used up (yours or the shared Claude pool). Resets at ${resetsAt()}.`
        : `Your free AI limit for today is used up. Resets at ${resetsAt()}.`,
    );
  }
}
