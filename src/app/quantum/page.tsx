import type { Metadata } from "next";
import { baseUrl } from "@/lib/base-url";
import { listListings } from "@/lib/catalog";
import { CodeBlock } from "@/components/code";
import { ListingCard } from "@/components/listing-card";
import { ButtonLink, Card, Eyebrow } from "@/components/ui";

export const metadata: Metadata = {
  title: "Quantum",
  description:
    "Quantum tools for AI agents: run circuits on real IBM quantum computers, draw hardware quantum randomness, simulate circuits exactly and check post-quantum cryptography. Free, one API key.",
};

const PILLARS = [
  {
    tag: "Hardware",
    title: "Real quantum computers",
    body: "Submit circuits to IBM Quantum processors with 100+ qubits. Tollvex transpiles to the device, queues the job and returns measured counts when it finishes.",
  },
  {
    tag: "Hardware",
    title: "Quantum randomness",
    body: "Random numbers measured from vacuum fluctuations at the Australian National University. Integers, floats, bytes, dice, UUIDs.",
  },
  {
    tag: "Exact math",
    title: "Circuit simulator",
    body: "An ideal statevector simulator: exact amplitudes and probabilities, Bloch vectors, OpenQASM 2 or JSON gates. Ready-made Bell, GHZ, Grover, QFT, teleportation and more.",
  },
  {
    tag: "Classical, quantum-safe",
    title: "Post-quantum crypto",
    body: "Generate ML-KEM and ML-DSA keys (NIST FIPS 203/204) and check whether a server already negotiates hybrid post-quantum TLS.",
  },
];

const HONEST = [
  ["quantum.run", "Runs on IBM quantum hardware. Results include real device noise."],
  ["quantum.random", "Bits come from a physical quantum process at ANU."],
  ["quantum.simulate / algorithms / bb84", "Exact quantum math computed on classical servers. Ideal, noise-free, labelled as a simulator."],
  ["pqc.*", "Classical algorithms designed to resist quantum attacks. No quantum hardware involved."],
];

export default async function QuantumPage() {
  const base = await baseUrl();
  const tools = (await listListings()).filter((t) => t.category === "quantum");

  return (
    <>
      <section className="relative overflow-hidden border-b border-line">
        <div className="grid-bg pointer-events-none absolute inset-0 opacity-60" />
        <div className="relative mx-auto max-w-6xl px-6 pb-16 pt-20">
          <Eyebrow>Quantum</Eyebrow>
          <h1 className="mt-5 max-w-3xl text-4xl font-semibold leading-[1.05] tracking-tight sm:text-5xl md:text-6xl">
            Quantum-ready tools for <span className="text-toll">AI agents</span>.
          </h1>
          <p className="mt-6 max-w-2xl text-lg leading-relaxed text-muted">
            Give your agent a quantum computer, a quantum random source and an exact circuit simulator through the same
            free key it uses for everything else. MCP or REST.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <ButtonLink href="/signup">Get an API key</ButtonLink>
            <ButtonLink href="/market/quantum.simulate" variant="ghost">
              Simulate a circuit
            </ButtonLink>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-16">
        <div className="grid gap-px overflow-hidden rounded-xl border border-line bg-line md:grid-cols-2 lg:grid-cols-4">
          {PILLARS.map((p) => (
            <div key={p.title} className="bg-surface p-7">
              <span className="font-mono text-xs uppercase tracking-wider text-toll">{p.tag}</span>
              <h2 className="mt-3 text-lg font-semibold">{p.title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-muted">{p.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 pb-16">
        <Eyebrow>Try it</Eyebrow>
        <h2 className="mt-3 text-3xl font-semibold tracking-tight">A Bell pair in one call</h2>
        <div className="mt-8 grid gap-4 lg:grid-cols-2">
          <CodeBlock
            title="Simulate (exact, instant)"
            code={`curl ${base}/api/v1/tools/quantum.simulate/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"qasm":"OPENQASM 2.0; include \\"qelib1.inc\\"; qreg q[2]; creg c[2]; h q[0]; cx q[0],q[1]; measure q -> c;","shots":1000}}'`}
          />
          <CodeBlock
            title="Run on IBM quantum hardware (queued)"
            code={`curl ${base}/api/v1/tools/quantum.run/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"qasm":"OPENQASM 2.0; include \\"qelib1.inc\\"; qreg q[2]; creg c[2]; h q[0]; cx q[0],q[1]; measure q -> c;","shots":1000}}'

# then poll the job id it returns
curl ${base}/api/v1/tools/quantum.job/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"job_id":"..."}}'`}
          />
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 pb-16">
        <Eyebrow>All quantum tools</Eyebrow>
        <h2 className="mt-3 text-3xl font-semibold tracking-tight">{tools.length} tools</h2>
        <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {tools.map((l) => (
            <ListingCard key={l.slug} l={l} />
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6">
        <Card className="p-8">
          <Eyebrow>What is quantum here, and what is not</Eyebrow>
          <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted">
            Every result says where it came from. Hardware tools run on physical quantum devices; the simulator computes
            the same mathematics on classical servers; post-quantum cryptography is classical code built to resist future
            quantum computers. The rest of the Tollvex catalog is ordinary classical tooling.
          </p>
          <dl className="mt-6 divide-y divide-line border-y border-line text-sm">
            {HONEST.map(([k, v]) => (
              <div key={k} className="grid gap-2 py-3 md:grid-cols-[18rem_1fr]">
                <dt className="font-mono text-toll">{k}</dt>
                <dd className="text-muted">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-6 text-xs leading-relaxed text-dim">
            Quantum hardware and quantum randomness come from small free upstream quotas shared by all Tollvex users, so
            those tools have a daily cap. The simulator and post-quantum tools have no shared cap beyond your normal daily
            limit.
          </p>
        </Card>
      </section>
    </>
  );
}
