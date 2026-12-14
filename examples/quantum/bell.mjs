// Entangle qubits on an exact simulator, then on a real IBM quantum computer. Node 18+, no dependencies.
//
//   TOLLVEX_API_KEY=tvx_... node bell.mjs                 simulator only
//   TOLLVEX_API_KEY=tvx_... node bell.mjs --real          also send it to IBM hardware
//   TOLLVEX_API_KEY=tvx_... node bell.mjs --job <job_id>  read a job you sent earlier
//
// Real runs are limited to a few per day, shared by everyone, so use the simulator while you build.

const KEY = process.env.TOLLVEX_API_KEY;
const BASE = (process.env.TOLLVEX_BASE_URL ?? "https://tollvex.com").replace(/\/+$/, "");
const QUBITS = 3;
const SHOTS = 1000;

if (!KEY) {
  console.error("Set TOLLVEX_API_KEY (free at https://tollvex.com/signup)");
  process.exit(1);
}

async function run(slug, input) {
  const res = await fetch(`${BASE}/api/v1/tools/${slug}/run`, {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ input }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${slug}: ${json.error?.code}: ${json.error?.message}`);
  return json.output;
}

// H on the first qubit, then a chain of CNOTs: every run should read all zeros or all ones.
const circuit = [{ gate: "h", qubits: [0] }];
for (let q = 0; q < QUBITS - 1; q++) circuit.push({ gate: "cx", qubits: [q, q + 1] });
for (let q = 0; q < QUBITS; q++) circuit.push({ gate: "measure", qubits: [q], clbits: [q] });

function print(title, counts) {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log(`\n${title}`);
  for (const [bits, n] of Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 12)) {
    console.log(`  ${bits}  ${"#".repeat(Math.ceil((40 * n) / total))} ${n}`);
  }
}

async function waitFor(jobId) {
  for (let i = 0; i < 30; i++) {
    const job = await run("quantum.job", { job_id: jobId });
    if (job.status === "Completed") return print(`Real quantum computer (${job.backend})`, job.results[0].counts);
    if (!["Queued", "Running"].includes(job.status)) throw new Error(`job ${job.status}: ${job.reason ?? "no reason given"}`);
    console.log(`  ${job.status}...`);
    await new Promise((r) => setTimeout(r, 10_000));
  }
  console.log(`Still in the queue. Read it later with: node bell.mjs --job ${jobId}`);
}

try {
  const jobAt = process.argv.indexOf("--job");
  if (jobAt > 0) {
    await waitFor(process.argv[jobAt + 1]);
  } else {
    const sim = await run("quantum.simulate", { circuit, shots: SHOTS });
    print("Perfect simulator", sim.counts);
    if (process.argv.includes("--real")) {
      const job = await run("quantum.run", { circuit, shots: SHOTS });
      console.log(`\nSent to ${job.backend}, job ${job.job_id}`);
      await waitFor(job.job_id);
    }
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
