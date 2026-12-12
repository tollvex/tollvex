"use client";

import { useEffect, useRef, useState } from "react";
import { reducedMotion } from "./dot-scene";

/** A number whose digits roll into place when it first scrolls into view. Without JavaScript it is just the number. */
export function Odometer({ value }: { value: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [armed, setArmed] = useState(false);
  const [rolled, setRolled] = useState(true);
  useEffect(() => {
    if (reducedMotion()) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (e.isIntersecting) {
          setArmed(true);
          setRolled(true);
          io.disconnect();
        } else setRolled(false);
      },
      { threshold: 0.6 },
    );
    io.observe(ref.current!);
    return () => io.disconnect();
  }, []);
  return (
    <span ref={ref} data-solid="" className="inline-flex tabular-nums text-toll">
      <span className="sr-only">{value}</span>
      {String(value)
        .split("")
        .map((d, i) => (
          <span key={i} aria-hidden="true" className="inline-block h-[1.1em] overflow-hidden leading-[1.1]">
            <span
              className="block"
              style={{
                transform: `translateY(-${rolled ? Number(d) * 1.1 : 0}em)`,
                transition: armed ? `transform ${1.1 + i * 0.35}s cubic-bezier(.16,1,.3,1)` : "none",
              }}
            >
              {Array.from({ length: 10 }, (_, n) => (
                <span key={n} className="block h-[1.1em]">
                  {n}
                </span>
              ))}
            </span>
          </span>
        ))}
    </span>
  );
}
