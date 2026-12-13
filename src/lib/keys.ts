/**
 * Per-key policy. A key can be limited to some tools (exact slugs, "prefix.*"
 * or "*"), barred from the models API, and given its own daily call limit on
 * top of the account limit. A key with no policy can do everything the
 * account can.
 */

export type KeyPolicy = {
  /** Allowed tool patterns; null means every tool. */
  tools: string[] | null;
  models: boolean;
  /** Successful calls per UTC day through this key (tools and models); null means only the account limit. */
  dailyLimit: number | null;
};

export const OPEN_POLICY: KeyPolicy = { tools: null, models: true, dailyLimit: null };
export const MAX_PATTERNS = 30;
/** Active keys per account. */
export const MAX_KEYS = 10;
const PATTERN = /^(\*|[a-z0-9][a-z0-9-]*\.\*|[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9_-]*)$/;

export function toolAllowed(policy: KeyPolicy | undefined, slug: string): boolean {
  if (!policy?.tools) return true;
  return policy.tools.some((p) => p === "*" || p === slug || (p.endsWith(".*") && slug.startsWith(p.slice(0, -1))));
}

/** Parses the "allowed tools" field: patterns separated by commas, spaces or new lines. Empty means all. */
export function parsePatterns(text: string): { tools: string[] | null } | { error: string } {
  const list = [...new Set(text.toLowerCase().split(/[\s,]+/).filter(Boolean))];
  if (!list.length || list.includes("*")) return { tools: null };
  if (list.length > MAX_PATTERNS) return { error: `At most ${MAX_PATTERNS} tool patterns per key.` };
  const bad = list.find((p) => !PATTERN.test(p));
  if (bad) return { error: `"${bad}" is not a tool slug or pattern. Use e.g. weather.current or weather.*` };
  return { tools: list };
}

export function parseDailyLimit(text: string): { dailyLimit: number | null } | { error: string } {
  const t = text.trim();
  if (!t) return { dailyLimit: null };
  const n = Number(t);
  if (!Number.isInteger(n) || n < 1 || n > 1_000_000) return { error: "Daily limit must be a whole number from 1, or empty for none." };
  return { dailyLimit: n };
}

export function policyFromRow(r: { scopes?: unknown; daily_limit?: unknown; allow_models?: unknown }): KeyPolicy {
  let tools: string[] | null = null;
  if (typeof r.scopes === "string" && r.scopes) {
    try {
      const v = JSON.parse(r.scopes);
      if (Array.isArray(v)) tools = v.map(String);
    } catch {
      /* malformed scopes deny every tool rather than allow all */
      tools = [];
    }
  }
  return {
    tools,
    models: r.allow_models === null || r.allow_models === undefined ? true : Number(r.allow_models) === 1,
    dailyLimit: r.daily_limit === null || r.daily_limit === undefined ? null : Number(r.daily_limit),
  };
}

export const describePolicy = (p: KeyPolicy) => ({
  tools: p.tools ?? "all",
  models: p.models,
  daily_limit: p.dailyLimit,
});
