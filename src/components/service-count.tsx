"use client";

import { useEffect, useState } from "react";

/** The live number of services for the (prerendered) home page. With none listed yet it says "Open" instead. */
export function ServiceCount() {
  const [n, setN] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/site/market", { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && setN(j.services.length))
      .catch(() => {});
    return () => ac.abort();
  }, []);
  return <>{n || "Open"}</>;
}
