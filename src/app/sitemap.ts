import type { MetadataRoute } from "next";
import { builtins } from "@/lib/catalog";
import { DOC_PAGES } from "@/lib/docs-nav";

const BASE = (process.env.NEXT_PUBLIC_BASE_URL ?? "https://tollvex.com").replace(/\/$/, "");

/** Every public page. Community listings are left out: they come and go, and the market links to them. */
export default function sitemap(): MetadataRoute.Sitemap {
  const pages = ["", "/base", "/quantum", "/market", "/playground", "/sellers", "/services", "/status", "/legal"];
  return [...pages, ...DOC_PAGES.map((p) => p.href), ...builtins().map((t) => `/market/${t.slug}`)].map((path) => ({ url: `${BASE}${path}` }));
}
