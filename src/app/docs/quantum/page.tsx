import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { CodeTabs } from "@/components/docs/code-tabs";
import { Doc, docMeta, H, Note, Table } from "@/components/docs/parts";
import { baseUrl } from "@/lib/base-url";
import { builtins } from "@/lib/catalog";
import { endpoints } from "@/lib/endpoints";

export const metadata = docMeta("/docs/quantum");

export default async function Quantum() {
  const base = await baseUrl();
  const { apiUrl } = endpoints(base);
  const tools = builtins().filter((t) => t.category === "quantum");
  const runs = tools.find((t) => t.slug === "quantum.run")?.globalDailyLimit;
  return (
    <Doc href="/docs/quantum">
      <p>
        This guide entangles two qubits, the &ldquo;hello world&rdquo; of quantum computing. On its own, each qubit gives 0 or 1 at random. Yet when you compare the two, they always
        agree. You will see that first in a simulation, then in the noise of a real machine.
      </p>

      <H id="simulate">Simulate a circuit</H>
      <p>
        <code>quantum.simulate</code> computes the exact, noise-free result on ordinary servers. It answers at once and is the place to design and debug.
      </p>
      <CodeBlock
        title="curl"
        code={`curl -X POST ${apiUrl}/tools/quantum.simulate/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{
  "input": {
    "circuit": [
      { "gate": "h", "qubits": [0] },
      { "gate": "cx", "qubits": [0, 1] }
    ],
    "shots": 1000,
    "seed": 7
  }
}'`}
      />
      <CodeBlock
        title="output (shortened)"
        code={`{
  "source": "simulator (classical computation, not quantum hardware)",
  "shots": 1000,
  "counts": { "11": 514, "00": 486 },
  "probabilities": { "11": 0.5, "00": 0.5 },
  "depth": 2
}`}
      />
      <p>
        <code>01</code> and <code>10</code> never appear: the two qubits always agree. The same <code>seed</code> gives the same counts, which is handy in tests.
      </p>

      <H id="hardware">Run it on hardware</H>
      <p>
        <code>quantum.run</code> sends the same circuit to an IBM quantum processor. It translates the circuit to the gates that machine has, places it on qubits with low error rates,
        and returns a job id without waiting.
      </p>
      <CodeBlock
        title="curl"
        code={`curl -X POST ${apiUrl}/tools/quantum.run/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{
  "input": {
    "circuit": [
      { "gate": "h", "qubits": [0] },
      { "gate": "cx", "qubits": [0, 1] }
    ],
    "shots": 1000
  }
}'`}
      />
      <Note title="Hardware time is scarce">
        Everyone on Tollvex shares {runs} hardware runs a day. Get your circuit right on the simulator first. When the runs are used up you get <code>429 upstream_quota_reached</code>
        , and they come back at 00:00 UTC.
      </Note>

      <H id="results">Read the results</H>
      <p>
        Machines have queues, so a job can take anything from seconds to hours. Ask <code>quantum.job</code> with the job id until <code>status</code> is <code>Completed</code>, and wait
        a minute or so between tries.
      </p>
      <CodeBlock
        title="curl"
        code={`curl -X POST ${apiUrl}/tools/quantum.job/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"job_id":"dcdp510m0k8s738lfg90"}}'`}
      />
      <p>That id is a real job you can look up. It ran this circuit on the IBM processor ibm_fez on 11 December 2026:</p>
      <CodeBlock
        title="output (shortened)"
        code={`{
  "source": "quantum hardware (IBM Quantum processor)",
  "job_id": "dcdp510m0k8s738lfg90",
  "status": "Completed",
  "backend": "ibm_fez",
  "results": [
    { "shots": 1000, "counts": { "00": 488, "11": 484, "10": 14, "01": 14 } }
  ],
  "quantum_seconds_charged": 2
}`}
      />
      <p>
        The two qubits agreed in 972 of 1,000 shots. The other 28 are noise: real qubits are disturbed by their surroundings, which the simulator leaves out.
      </p>

      <H id="formats">Circuit formats</H>
      <p>Both tools take a list of gates or OpenQASM source. These describe the same circuit:</p>
      <CodeTabs
        label="Format"
        tabs={[
          {
            label: "JSON gates",
            title: "input",
            code: `{
  "circuit": [
    { "gate": "h", "qubits": [0] },
    { "gate": "cx", "qubits": [0, 1] }
  ]
}`,
            note: 'Angles go in "params", as numbers or text such as "pi/4".',
          },
          {
            label: "OpenQASM 3",
            title: "input",
            code: `{
  "qasm": "OPENQASM 3.0; include \\"stdgates.inc\\"; qubit[2] q; bit[2] c; h q[0]; cx q[0], q[1]; c = measure q;"
}`,
            note: "OpenQASM 2 works too. Qiskit can export a circuit in either version.",
          },
        ]}
      />
      <p>
        If a circuit has no measurement, all qubits are measured at the end. Results read from right to left, as in Qiskit: qubit 0 is the last character.
      </p>

      <H id="limits">Hardware limits</H>
      <Table
        head={["", "Simulator", "IBM hardware"]}
        rows={[
          ["Qubits", "12", "10"],
          ["Shots", "100,000", "4,000"],
          ["Size", "About 150 gates at 12 qubits, more with fewer", "100 two-qubit gates after translation"],
          ["Runs a day", "Your normal tool calls", `${runs}, shared by everyone`],
          ["Answer", "Right away", "Through a job id"],
          ["Noise", "None", "Real"],
        ]}
      />

      <H id="tools">All quantum tools</H>
      <Table
        head={["Tool", "What it does"]}
        rows={tools.map((t) => [
          <Link key={t.slug} href={`/market/${t.slug}`}>
            <code>{t.slug}</code>
          </Link>,
          t.summary,
        ])}
      />
      <p>
        The <code>pqc.*</code> tools run post-quantum cryptography on Tollvex&apos;s servers. Use them to learn and to test, and generate keys that protect real secrets on your own
        machine.
      </p>
    </Doc>
  );
}
