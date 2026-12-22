import type { Metadata } from "next";
import { baseUrl } from "@/lib/base-url";
import { builtins } from "@/lib/catalog";
import { Divide } from "@/components/landing/dot-scene";
import { BellProof } from "@/components/bell-proof";
import { CodeBlock } from "@/components/code";
import { ListingCard } from "@/components/listing-card";
import { KeyButton, Lead, PageHead, SectionTitle } from "@/components/page-head";
import { ButtonLink } from "@/components/ui";
import { endpoints } from "@/lib/endpoints";

export const metadata: Metadata = {
  title: "Quantum",
  description:
    "Run circuits on real IBM quantum computers, draw true random numbers, simulate circuits exactly and check post-quantum crypto. Free, on one key.",
};

const PILLARS = [
  {
    tag: "Hardware",
    title: "Real quantum computers",
    body: "Send a circuit to an IBM processor with 100+ qubits. Tollvex adapts it to the chip, queues it and returns the counts.",
  },
  {
    tag: "Hardware",
    title: "Quantum randomness",
    body: "Numbers measured from vacuum noise at the Australian National University, as integers, floats, bytes, dice or UUIDs.",
  },
  {
    tag: "Simulator",
    title: "Circuit simulator",
    body: "Exact amplitudes, probabilities and Bloch vectors. Write OpenQASM 2 or JSON gates, or start from Bell, GHZ, Grover, QFT or teleportation.",
  },
  {
    tag: "Classical",
    title: "Post-quantum crypto",
    body: "Make ML-KEM and ML-DSA keys (NIST FIPS 203 and 204), and check whether a server already speaks hybrid post-quantum TLS.",
  },
];

const HONEST = [
  ["quantum.run", "Runs on IBM quantum hardware. Results include the noise of the real device."],
  ["quantum.random", "Bits come from a physical quantum process at the Australian National University."],
  ["quantum.simulate / algorithms / bb84", "Exact quantum math on classical servers. No noise, and labelled as a simulator."],
  ["pqc.*", "Classical algorithms built to resist quantum attacks. No quantum hardware involved."],
];

export default async function QuantumPage() {
  const base = await baseUrl();
  const { apiUrl } = endpoints(base);
  const tools = builtins().filter((t) => t.category === "quantum");

  return (
    <>
      <section className="mx-auto max-w-6xl px-6 pt-14 lg:pt-8">
        <PageHead title="A quantum computer for your agent" scene="FRIDGE">
          <Lead>Run circuits on IBM hardware, draw true random numbers and simulate circuits exactly. All on the same free key.</Lead>
          <div className="mt-8 flex flex-wrap gap-3">
            <KeyButton />
            <ButtonLink href="/market/quantum.simulate" variant="ghost">
              Simulate a circuit
            </ButtonLink>
          </div>
        </PageHead>
      </section>

      <Divide kind={0} />
      <section className="mx-auto max-w-6xl px-6">
        <div className="grid gap-x-8 gap-y-10 md:grid-cols-2 lg:grid-cols-4">
          {PILLARS.map((p) => (
            <div key={p.title} className="min-w-0">
              <span className="text-sm text-toll">{p.tag}</span>
              <h2 className="mt-2 text-xl font-semibold tracking-tight">{p.title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-muted">{p.body}</p>
            </div>
          ))}
        </div>
      </section>

      <Divide kind={1} />
      <section id="proof" className="mx-auto max-w-6xl scroll-mt-28 px-6">
        <SectionTitle>The same circuit, simulated and real</SectionTitle>
        <p className="mt-4 max-w-2xl leading-relaxed text-muted">
          This job entangled two qubits on an IBM quantum processor, sent through Tollvex. These are the counts IBM returned, unchanged.
        </p>
        <BellProof base={base} />
      </section>

      <Divide kind={2} />
      <section className="mx-auto max-w-6xl px-6">
        <SectionTitle>A Bell pair in one call</SectionTitle>
        <div className="mt-8 grid gap-4 lg:grid-cols-2">
          <CodeBlock
            title="Simulate (exact, instant)"
            code={`curl ${apiUrl}/tools/quantum.simulate/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"qasm":"OPENQASM 2.0; include \\"qelib1.inc\\"; qreg q[2]; creg c[2]; h q[0]; cx q[0],q[1]; measure q -> c;","shots":1000}}'`}
          />
          <CodeBlock
            title="Run on IBM quantum hardware (queued)"
            code={`curl ${apiUrl}/tools/quantum.run/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"qasm":"OPENQASM 2.0; include \\"qelib1.inc\\"; qreg q[2]; creg c[2]; h q[0]; cx q[0],q[1]; measure q -> c;","shots":1000}}'

# then poll the job id it returns
curl ${apiUrl}/tools/quantum.job/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"job_id":"..."}}'`}
          />
        </div>
      </section>

      <Divide kind={0} />
      <section className="mx-auto max-w-6xl px-6">
        <SectionTitle>All {tools.length} quantum tools</SectionTitle>
        <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {tools.map((l) => (
            <ListingCard key={l.slug} l={l} />
          ))}
        </div>
      </section>

      <Divide kind={1} />
      <section className="mx-auto max-w-6xl px-6">
          <SectionTitle>What is quantum, and what is not</SectionTitle>
          <p className="mt-4 max-w-2xl leading-relaxed text-muted">
            Every result says where it came from. Everything else in the Tollvex catalog is ordinary classical software.
          </p>
          <dl className="mt-8 divide-y divide-line border-y border-line text-sm">
            {HONEST.map(([k, v]) => (
              <div key={k} className="grid gap-2 py-3 md:grid-cols-[18rem_1fr]">
                <dt className="font-mono text-toll">{k}</dt>
                <dd className="text-muted">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-6 max-w-2xl text-sm leading-relaxed text-dim">
            Hardware and randomness run on small free quotas shared by everyone, so they have a daily cap. The simulator and the post-quantum
            tools only use your own daily limit.
          </p>
      </section>
    </>
  );
}
