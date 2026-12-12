"use client";

import { useEffect, useRef, useState } from "react";
import { DotScene, reducedMotion } from "./dot-scene";

const SCENES = ["STEP_KEY", "STEP_PLUG", "STEP_GLOBE"] as const;
const SECONDS = 6;

function StepScene({ scene, on }: { scene: (typeof SCENES)[number]; on: boolean }) {
  return (
    <DotScene
      scene={scene}
      cell={5.5}
      base={0.06}
      reveal
      live
      onFrame={(f) => {
        const want = on ? 1 : 0;
        f.u[0] = reducedMotion() ? want : f.u[0] + (want - f.u[0]) * 0.09;
      }}
    />
  );
}

/** Three steps that play one after the other while they are on screen. */
export function Steps({ steps }: { steps: { title: string; body: string }[] }) {
  const [on, setOn] = useState(0);
  const [auto, setAuto] = useState(false);
  const ref = useRef<HTMLOListElement>(null);
  useEffect(() => {
    if (reducedMotion()) return;
    const io = new IntersectionObserver(([e]) => setAuto(e.isIntersecting), { threshold: 0.3 });
    io.observe(ref.current!);
    return () => io.disconnect();
  }, []);
  return (
    <ol ref={ref} className="grid gap-10 md:grid-cols-3 md:gap-6">
      {steps.map((s, i) => (
        <li key={s.title}>
          <button type="button" onClick={() => setOn(i)} aria-current={i === on ? "step" : undefined} className="block w-full cursor-pointer text-left">
            <span className="block aspect-[5/4] overflow-hidden rounded-3xl bg-raised">
              <StepScene scene={SCENES[i]} on={i === on} />
            </span>
            <span className="mt-6 block h-0.5 overflow-hidden rounded bg-line">
              <span
                key={`${on}-${auto}`}
                onAnimationEnd={() => setOn((on + 1) % steps.length)}
                className={`block h-full origin-left bg-toll ${i === on ? (auto ? "step-fill" : "") : "scale-x-0"}`}
                style={{ animationDuration: `${SECONDS}s` }}
              />
            </span>
            <span className={`mt-5 block text-2xl font-semibold tracking-tight transition-colors ${i === on ? "text-toll" : ""}`}>
              {i + 1}. {s.title}
            </span>
            <span className="mt-2 block max-w-sm leading-relaxed text-muted">{s.body}</span>
          </button>
        </li>
      ))}
    </ol>
  );
}
