"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { runCurrent } from "./current";
import { reducedMotion } from "./dot-scene";

/** The particles behind every page. Decorative, and absent when motion is reduced. */
export function CurrentField() {
  const ref = useRef<HTMLCanvasElement>(null);
  const field = useRef<ReturnType<typeof runCurrent>>(null);
  const path = usePathname();
  useEffect(() => {
    if (reducedMotion()) return;
    // the hero opens with its own flight, so the current waits for it to land
    const flight = document.querySelector("[data-flight]") && window.scrollY < window.innerHeight / 2;
    field.current = runCurrent(ref.current!, flight ? 2.4 : 0.2);
    return () => {
      field.current?.stop();
      field.current = null;
    };
  }, []);
  useEffect(() => field.current?.measure(), [path]);
  return <canvas ref={ref} aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-0 -z-10 block h-lvh w-full" />;
}
