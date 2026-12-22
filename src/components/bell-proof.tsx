import { CodeBlock } from "@/components/code";
import { endpoints } from "@/lib/endpoints";

/** A real job, kept as IBM returned it on 11 December 2026, next to quantum.simulate with the same circuit, 1,000 shots and seed 7. */
const JOB = {
  id: "dcdp510m0k8s738lfg90",
  facts: [
    ["Processor", "ibm_fez"],
    ["Qubits used", "58 and 71"],
    ["Shots", "1,000"],
    ["Started", "11 Dec 2026, 06:04:54 UTC"],
    ["Finished", "11 Dec 2026, 06:04:58 UTC"],
    ["Job id", "dcdp510m0k8s738lfg90"],
  ],
  counts: [
    { bits: "00", simulator: 486, hardware: 488 },
    { bits: "11", simulator: 514, hardware: 484 },
    { bits: "01", simulator: 0, hardware: 14 },
    { bits: "10", simulator: 0, hardware: 14 },
  ],
  qasm: `OPENQASM 3.0;
include "stdgates.inc";
bit[2] c;
rz(pi/2) $58;
sx $58;
rz(pi/2) $58;
rz(pi/2) $71;
sx $71;
rz(pi/2) $71;
cz $58, $71;
c[0] = measure $58;
rz(pi/2) $71;
sx $71;
rz(pi/2) $71;
c[1] = measure $71;`,
};

const MAX = Math.max(...JOB.counts.flatMap((c) => [c.simulator, c.hardware]));

const Bar = ({ value, color }: { value: number; color: string }) => (
  <div className="flex items-center gap-2.5">
    <div className="h-3.5 flex-1">
      <div className={`h-full rounded-r-[4px] ${color}`} style={{ width: `${(value / MAX) * 100}%` }} />
    </div>
    <span className="w-8 shrink-0 text-right font-mono text-[13px] tabular-nums">{value}</span>
  </div>
);

export function BellProof({ base }: { base: string }) {
  const { apiUrl } = endpoints(base);
  return (
    <div className="mt-8 grid gap-4 lg:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-4">
      <figure className="flex flex-1 flex-col rounded-xl border border-line bg-bg p-6">
        <figcaption>
          <p className="font-semibold">Times each result came up, out of 1,000 shots</p>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted">
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className="size-3 rounded-[3px] bg-line-strong" />
              Simulator
            </span>
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className="size-3 rounded-[3px] bg-toll" />
              IBM hardware
            </span>
          </div>
        </figcaption>
        <div className="mt-6 space-y-5">
          {JOB.counts.map((c) => (
            <div key={c.bits} className="grid grid-cols-[2rem_1fr] items-center gap-4" role="img" aria-label={`${c.bits}: simulator ${c.simulator}, IBM hardware ${c.hardware}`}>
              <span className="font-mono text-sm">{c.bits}</span>
              <div className="space-y-0.5 border-l border-line-strong">
                <Bar value={c.simulator} color="bg-line-strong" />
                <Bar value={c.hardware} color="bg-toll" />
              </div>
            </div>
          ))}
        </div>
        <p className="mt-6 text-sm leading-relaxed text-muted">
          On the simulator the two qubits always match. On the chip they matched 972 times. The other 28 are noise from the real device, which the simulator leaves out.
        </p>
      </figure>
        <CodeBlock
          title="Get this job yourself"
          code={`curl ${apiUrl}/tools/quantum.job/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"job_id":"${JOB.id}"}}'`}
        />
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <dl className="grid grid-cols-1 gap-x-6 gap-y-4 rounded-xl border border-line bg-bg p-6 text-sm sm:grid-cols-2">
          {JOB.facts.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-dim">{k}</dt>
              <dd className="mt-0.5 break-words font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        <CodeBlock title="What the chip ran (OpenQASM 3)" code={JOB.qasm} />
      </div>
    </div>
  );
}
