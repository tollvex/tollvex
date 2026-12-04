import { createHash, timingSafeEqual } from "node:crypto";
import { runHealthSlice } from "@/lib/health";

/** Called by the cron trigger (see worker.ts) to probe the next slice of tools. Not public. */
export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const h = (s: string) => createHash("sha256").update(s).digest();
  if (!secret || !timingSafeEqual(h(secret), h(given))) return Response.json({ error: "forbidden" }, { status: 403 });
  return Response.json(await runHealthSlice());
}
