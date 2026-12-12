import "server-only";
import { headers } from "next/headers";

function fromHeaders(h: Headers): string {
  if (process.env.NEXT_PUBLIC_BASE_URL) return process.env.NEXT_PUBLIC_BASE_URL.replace(/\/$/, "");
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

export const baseUrlFromRequest = (req: Request) => fromHeaders(req.headers);
export const baseUrl = async () => process.env.NEXT_PUBLIC_BASE_URL?.replace(/\/$/, "") || fromHeaders(await headers());
