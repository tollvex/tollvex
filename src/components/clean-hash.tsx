"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

const target = (hash: string) => {
  const id = decodeURIComponent(hash.replace(/^#/, ""));
  return id ? document.getElementById(id) : null;
};

/** Drop "#section" from the address bar. */
const strip = () => history.replaceState(history.state, "", location.pathname + location.search);

/**
 * Section links still land on their section, but the address bar never shows "#section":
 * a page opened with a hash scrolls to it and then drops it, and a click on a link to a
 * section of the page it is on scrolls there without changing the URL.
 */
export function CleanHash() {
  const path = usePathname();

  useEffect(() => {
    if (!location.hash) return;
    // Let the page (and anything that reads the hash on load) settle first.
    const id = window.setTimeout(() => {
      target(location.hash)?.scrollIntoView();
      strip();
    }, 60);
    return () => window.clearTimeout(id);
  }, [path]);

  useEffect(() => {
    const click = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank") return;
      const url = new URL(a.href, location.href);
      if (!url.hash || url.origin !== location.origin || url.pathname !== location.pathname || url.search !== location.search) return;
      const el = target(url.hash);
      if (!el) return;
      e.preventDefault();
      el.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      if (location.hash) strip();
    };
    const changed = () => {
      if (location.hash) {
        target(location.hash)?.scrollIntoView();
        strip();
      }
    };
    document.addEventListener("click", click);
    window.addEventListener("hashchange", changed);
    return () => {
      document.removeEventListener("click", click);
      window.removeEventListener("hashchange", changed);
    };
  }, []);

  return null;
}
