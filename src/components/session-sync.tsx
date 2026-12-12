"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/** Keeps <html data-in> right after a sign-in or sign-out, which navigate without a full page load. */
export function SessionSync() {
  const path = usePathname();
  useEffect(() => {
    const el = document.documentElement;
    if (/(^|; )tvx_in=1/.test(document.cookie)) el.dataset.in = "1";
    else delete el.dataset.in;
  }, [path]);
  return null;
}
