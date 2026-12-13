import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  const base = (process.env.NEXT_PUBLIC_BASE_URL ?? "https://tollvex.com").replace(/\/$/, "");
  return { rules: { userAgent: "*", allow: "/", disallow: ["/dashboard", "/verify"] }, sitemap: `${base}/sitemap.xml` };
}
