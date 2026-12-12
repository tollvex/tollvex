"use client";

import { useEffect, useRef } from "react";
import { runDots, type Frame } from "./dots";
import * as scenes from "./scenes";

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const ease = (x: number) => 1 - (1 - x) ** 3;

/** A halftone scene on a canvas. Decorative: the text next to it carries the meaning. */
export function DotScene({
  scene,
  cell = 6,
  base = 0,
  reveal = false,
  live = false,
  onFrame,
  className = "",
}: {
  scene: keyof typeof scenes;
  cell?: number;
  base?: number;
  /** Build the picture up from the bottom when it first comes into view. */
  reveal?: boolean;
  /** Keep drawing when motion is reduced, for scenes that react to a click. The caller then keeps them still. */
  live?: boolean;
  onFrame?: (f: Frame) => void;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const cb = useRef(onFrame);
  useEffect(() => {
    cb.current = onFrame;
  }, [onFrame]);
  useEffect(() => {
    const calm = reducedMotion();
    let stop: (() => void) | undefined;
    // Compiling a scene costs time, so it waits until the canvas is close to the screen.
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        io.disconnect();
        stop = runDots(ref.current!, {
          scene: scenes[scene],
          cell: window.innerWidth < 640 ? Math.max(4, cell - 1.5) : cell,
          base,
          still: calm && !live,
          onFrame: (f) => {
            if (reveal && !calm) f.reveal = ease(Math.min(1, f.t / 1.3));
            cb.current?.(f);
          },
        });
      },
      { rootMargin: "500px" },
    );
    io.observe(ref.current!);
    return () => {
      io.disconnect();
      stop?.();
    };
  }, [scene, cell, base, reveal, live]);
  return <canvas ref={ref} aria-hidden="true" className={`block h-full w-full ${className}`} />;
}

/** The opening: a flight through the gates that lands behind the headline. */
export function HeroScene() {
  return (
    <DotScene
      scene="HERO"
      cell={6}
      onFrame={(f) => {
        f.u[0] = reducedMotion() ? 10 : f.t;
        f.u[1] = Math.min(1, window.scrollY / window.innerHeight);
      }}
    />
  );
}

/**
 * The line between two sections. The current draws it: 0 entangled strands, 1 crossing swells, 2 a wave packet.
 * Without the current it is a plain line.
 */
export function Divide({ kind, className = "h-40 md:h-52" }: { kind: 0 | 1 | 2; className?: string }) {
  return (
    <div aria-hidden="true" data-gate={kind} className={`flex items-center ${className}`}>
      <div className="gate-line mx-auto h-px w-full max-w-6xl bg-line" />
    </div>
  );
}

/** An object at the top of a page, in the brand blue. */
export function HeadScene({ scene }: { scene: "FRIDGE" | "STEP_PLUG" | "STEP_GLOBE" }) {
  return <DotScene scene={scene} cell={5.5} reveal onFrame={(f) => void (f.u[0] = 1)} />;
}
