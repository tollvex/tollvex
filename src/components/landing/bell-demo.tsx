"use client";

import { useRef, useState } from "react";
import { Button, ButtonLink } from "@/components/ui";
import { DotScene, reducedMotion } from "./dot-scene";

const SPIN = 1.5;
const SETTLE = 1.5;

/** An ideal Bell pair: each coin is a fair toss on its own, and the two always agree. Simulated here, in the browser. */
export function BellDemo() {
  const sim = useRef({ angle: 0.6, last: 0, from: 0, to: 0, at: -1, done: false });
  const [tally, setTally] = useState([0, 0]);
  const [bit, setBit] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const shots = tally[0] + tally[1];

  const measure = () => {
    const b = crypto.getRandomValues(new Uint8Array(1))[0] & 1;
    const s = sim.current;
    s.from = s.angle;
    // an even number of half turns shows 0, an odd number shows 1
    let half = Math.ceil(s.angle / Math.PI) + 8;
    if (half % 2 !== b) half++;
    s.to = half * Math.PI;
    s.at = reducedMotion() ? -SETTLE : s.last;
    s.done = true;
    setBusy(true);
    setTimeout(
      () => {
        setBit(b);
        setTally((t) => (b ? [t[0], t[1] + 1] : [t[0] + 1, t[1]]));
        setBusy(false);
      },
      reducedMotion() ? 0 : SETTLE * 1000,
    );
  };

  return (
    <div>
      <div data-solid="round" className="h-[260px] sm:h-[360px]">
        <DotScene
          scene="COINS"
          cell={5}
          live
          onFrame={(f) => {
            const s = sim.current;
            const dt = f.t - s.last;
            s.last = f.t;
            if (s.done) {
              const k = Math.min(1, (f.t - s.at) / SETTLE);
              s.angle = s.from + (s.to - s.from) * (1 - (1 - k) ** 3);
              f.u[2] = Math.max(0, k * 4 - 3);
            } else {
              if (!reducedMotion()) s.angle += dt * SPIN;
              f.u[2] = 0;
            }
            f.u[0] = s.angle;
            f.u[1] = Math.abs(Math.round(s.angle / Math.PI)) % 2;
          }}
        />
      </div>
      <div className="rounded-3xl bg-raised">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-5 p-6">
        <Button onClick={measure} disabled={busy}>
          {shots ? "Measure again" : "Measure the pair"}
        </Button>
        <p role="status" className="min-w-40 text-sm text-muted">
          {busy ? "Measuring…" : bit === null ? "Neither coin has a value yet." : `Both coins read ${bit}.`}
        </p>
        <dl className="flex gap-6 font-mono text-sm tabular-nums sm:ml-auto">
          {[
            ["00", tally[0]],
            ["11", tally[1]],
            ["01 or 10", 0],
          ].map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-dim">{k}</dt>
              <dd className="text-lg">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-line p-6">
        <p className="max-w-md text-sm text-muted">This picture is an ideal simulation in your browser. The same circuit runs on an IBM quantum computer with one call.</p>
        <ButtonLink href="/market/quantum.run" variant="ghost">
          Open quantum.run
        </ButtonLink>
      </div>
      </div>
    </div>
  );
}
