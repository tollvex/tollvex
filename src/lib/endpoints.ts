/**
 * Public addresses for agents. On tollvex.com they are the short hosts mcp.tollvex.com and
 * api.tollvex.com/v1 (served by edge/worker.ts); anywhere else (local dev, a fork) they fall back to
 * the long paths on the same origin, which always work. Client-safe.
 */
export function endpoints(base: string) {
  const site = base === "https://tollvex.com";
  return {
    mcpUrl: site ? "https://mcp.tollvex.com" : `${base}/mcp`,
    apiUrl: site ? "https://api.tollvex.com/v1" : `${base}/api/v1`,
  };
}
