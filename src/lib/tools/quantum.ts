import "server-only";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { assertPublicUrl } from "../net";
import * as alg from "../quantum/algorithms";
import { ensureBits, poolFetchedAt, poolRemainingBits, takeBits, uniform } from "../quantum/anu";
import {
  backendConfig, backendProps, decodeSamplerResults, ibm, instanceUsage, listDevices, summariseProps, usageSummary,
  type IbmDevice,
} from "../quantum/ibm";
import { parseJsonOps, parseQasm, toJsonOps, toQasm2, toQasm3 } from "../quantum/qasm";
import { LIMITS, State, bitstring, depth, matrix1, prng, run, simulate, validateCircuit, type Circuit } from "../quantum/sim";
import { checkPq } from "../quantum/tls-pq";
import { transpile } from "../quantum/transpile";
import { getText, q, UpstreamError, xmlTag, type BuiltinTool } from "./shared";

/*
 * Quantum tools. Every output says where it came from:
 *  - "simulator": Tollvex's own ideal statevector simulator (classical computation),
 *  - "quantum hardware": IBM Quantum processors or ANU's quantum random number source,
 *  - "classical": post-quantum cryptography and TLS checks (classical algorithms that resist quantum attacks).
 */

const base = { category: "quantum" };
const computed = { ...base, kind: "api" as const, upstream: "Computed" };

/* ---------------- circuit input ---------------- */

const circuitFields = {
  circuit: {
    type: "array" as const,
    description:
      'JSON gate list, e.g. [{"gate":"h","qubits":[0]},{"gate":"cx","qubits":[0,1]},{"gate":"rz","qubits":[1],"params":[0.5]},{"gate":"measure","qubits":[0],"clbits":[0]}]. Params may be numbers or strings like "pi/4". Give this or qasm.',
  },
  qasm: { type: "string" as const, description: "OpenQASM 2.0 (qelib1.inc) or OpenQASM 3 (stdgates.inc) source. Give this or circuit." },
  num_qubits: { type: "integer" as const, minimum: 1, maximum: 12, description: "Qubit count for a JSON circuit (default: highest qubit index + 1)" },
};

function readCircuit(input: Record<string, unknown>, maxQubits: number): Circuit {
  const hasQasm = typeof input.qasm === "string" && input.qasm.trim() !== "";
  const hasJson = Array.isArray(input.circuit) && input.circuit.length > 0;
  if (hasQasm === hasJson) throw new Error("give exactly one of `circuit` (JSON gate list) or `qasm` (OpenQASM text)");
  const c = hasQasm ? parseQasm(String(input.qasm), maxQubits) : parseJsonOps(input.circuit, input.num_qubits as number | undefined);
  validateCircuit(c, maxQubits);
  return c;
}

const SUPPORTED_GATES =
  "id, x, y, z, h, s, sdg, t, tdg, sx, sxdg, rx, ry, rz, p (u1), u2, u (u3), cx, cy, cz, ch, csx, swap, iswap, crx, cry, crz, cp (cu1), cu3, cu, rxx, ryy, rzz, ccx (toffoli), cswap (fredkin), c3x, c4x, measure, reset, barrier; OpenQASM 2 `if(creg==n)` conditions";

/* ---------------- BB84 ---------------- */

function bb84(n: number, eve: number, seed: number, sampleN: number) {
  const rand = prng(seed);
  const bit = () => (rand() < 0.5 ? 1 : 0);
  const H = matrix1("h")!, X = matrix1("x")!;
  /** Prepares |b> in basis z (0) or x (1) on a 1-qubit simulator. */
  const prepare = (b: number, basis: number) => {
    const s = new State(1);
    if (b) s.apply1(0, X);
    if (basis) s.apply1(0, H);
    return s;
  };
  /** Measures in basis z or x: rotate, sample from the exact probability, collapse. */
  const measure = (s: State, basis: number) => {
    if (basis) s.apply1(0, H);
    const p1 = s.prob1(0);
    return rand() < p1 ? 1 : 0;
  };
  const rows: { alice_bit: number; alice_basis: string; eve: string | null; bob_basis: string; bob_bit: number; kept: boolean }[] = [];
  const sifted: { a: number; b: number }[] = [];
  let intercepted = 0;
  for (let i = 0; i < n; i++) {
    const a = bit(), ab = bit(), bb = bit();
    let s = prepare(a, ab);
    let eveNote: string | null = null;
    if (eve > 0 && rand() < eve) {
      intercepted++;
      const eb = bit();
      const e = measure(s, eb);
      s = prepare(e, eb); // intercept-resend in Eve's basis
      eveNote = `${eb ? "x" : "z"}:${e}`;
    }
    const b = measure(s, bb);
    const kept = ab === bb;
    if (kept) sifted.push({ a, b });
    if (rows.length < sampleN) rows.push({ alice_bit: a, alice_basis: ab ? "x" : "z", eve: eveNote, bob_basis: bb ? "x" : "z", bob_bit: b, kept });
  }
  // Publicly compare a random half of the sifted bits to estimate the error rate; the rest is the key.
  const test: typeof sifted = [], keep: typeof sifted = [];
  for (const s of sifted) (rand() < 0.5 ? test : keep).push(s);
  const errors = test.filter((s) => s.a !== s.b).length;
  const qber = test.length ? errors / test.length : 0;
  const key = keep.map((s) => s.a);
  const keyMismatches = keep.filter((s) => s.a !== s.b).length;
  return { sifted, test, key, errors, qber, rows, intercepted, keyMismatches };
}

/* ---------------- quantum.random helpers ---------------- */

const PASSWORD_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_=+?";

/* ---------------- IBM helpers ---------------- */

const IBM_ATTR = "Results from IBM Quantum processors via IBM Quantum Platform (Qiskit Runtime). IBM Quantum is a trademark of IBM.";
const IBM_LIMITS =
  "IBM Quantum Open plan: 10 minutes of quantum time per 28-day period for the whole Tollvex instance, shared queue (jobs can wait minutes to hours). Tollvex caps runs at 10 qubits, 100 two-qubit gates, 4000 shots and 5 jobs per day.";
const ibmBase = { ...base, upstream: "IBM Quantum Platform", attribution: IBM_ATTR, requiresEnv: "IBM_QUANTUM_API_KEY", requiresEnvAll: ["IBM_QUANTUM_CRN"], limits: IBM_LIMITS };
const HW = { maxQubits: 10, maxTwoQubit: 100, maxShots: 4000, minSecondsLeft: 20 };

const deviceSummary = (d: IbmDevice) => ({
  name: d.name,
  qubits: d.qubits,
  status: d.status?.name ?? null,
  status_reason: d.status?.reason ?? null,
  queue_length: d.queue_length,
  processor: d.processor_type ? `${d.processor_type.family} r${d.processor_type.revision}` : null,
  clops: d.clops?.value ?? null,
  two_qubit_error_median: d.performance_metrics?.two_q_error_median?.value ?? null,
  two_qubit_error_layered: d.performance_metrics?.two_q_error_layered?.value ?? null,
  readout_error_median: d.performance_metrics?.readout_error_median?.value ?? null,
});

const r4 = (x: number | null) => (x === null ? null : Number(x.toPrecision(4)));

/* ---------------- PQC helpers ---------------- */

const enc = (b: Uint8Array, f: unknown) => (f === "hex" ? Buffer.from(b).toString("hex") : Buffer.from(b).toString("base64"));
function dec(s: unknown, name: string, expectLen?: number): Uint8Array {
  const t = String(s ?? "").trim();
  if (!t) throw new Error(`${name} is required`);
  const b = /^[0-9a-f]+$/i.test(t) && t.length % 2 === 0 ? Buffer.from(t, "hex") : Buffer.from(t, "base64");
  if (expectLen && b.length !== expectLen) throw new Error(`${name} must be ${expectLen} bytes (hex or base64), got ${b.length}`);
  return new Uint8Array(b);
}
const PQC_WARNING =
  "Generated on a remote server (Tollvex) and sent over the network: fine for testing, interoperability checks and learning, NOT for protecting real secrets. Generate production keys on your own device.";
const PQC_ATTR = "Uses @noble/post-quantum (MIT, Paul Miller), a pure-JS implementation of FIPS 203/204.";

/* ---------------- arXiv ---------------- */

const SUBTOPICS: Record<string, string> = {
  all: "",
  error_correction: '(abs:"error correction" OR abs:"fault-tolerant" OR abs:"surface code" OR abs:"logical qubit")',
  algorithms: '(abs:"quantum algorithm" OR abs:variational OR abs:"quantum advantage")',
  hardware: '(abs:superconducting OR abs:"trapped ion" OR abs:"neutral atom" OR abs:photonic OR abs:"spin qubit")',
  cryptography: '(abs:"quantum key distribution" OR abs:QKD OR abs:"post-quantum")',
  machine_learning: '(abs:"quantum machine learning" OR abs:"quantum neural")',
  networking: '(abs:"quantum network" OR abs:"quantum internet" OR abs:"quantum repeater")',
  simulation: '(abs:"Hamiltonian simulation" OR abs:"quantum simulation")',
};

/* ================================================================ */

export const QUANTUM_TOOLS: BuiltinTool[] = [
  {
    ...computed,
    slug: "quantum.simulate",
    name: "Quantum circuit simulator",
    summary: "Run a quantum circuit (JSON gates or OpenQASM) on an exact statevector simulator: counts, probabilities, Bloch vectors.",
    description:
      `Tollvex's own ideal statevector simulator (pure TypeScript, verified against analytic results). It is a classical simulation of a noise-free quantum computer, not quantum hardware; for real hardware use quantum.run. Up to ${LIMITS.maxQubits} qubits and a CPU budget of about 150 gates at 12 qubits (more gates at fewer qubits). Gates: ${SUPPORTED_GATES}. ` +
      "Mid-circuit measurement, reset and classical conditions are simulated exactly as a mixture of branches (max 64). Returns sampled counts (seeded pseudo-random sampling; clbit 0 is the rightmost character, like Qiskit), exact probabilities, the statevector (≤ 6 qubits, or on request), depth, gate counts, per-qubit probabilities, Bloch vectors and single-qubit purity (entanglement indicator).",
    inputSchema: {
      type: "object",
      properties: {
        ...circuitFields,
        shots: { type: "integer", default: 1024, minimum: 0, maximum: LIMITS.maxShots, description: "Samples to draw (0 = probabilities only)" },
        seed: { type: "integer", description: "Seed for the sampling PRNG (same seed = same counts)" },
        return_statevector: { type: "boolean", default: false, description: "Return amplitudes even above 6 qubits" },
        top: { type: "integer", default: 32, minimum: 1, maximum: 256, description: "How many most-likely outcomes to list in probabilities" },
      },
    },
    example: { circuit: [{ gate: "h", qubits: [0] }, { gate: "cx", qubits: [0, 1] }], shots: 1000, seed: 7 },
    async run(input) {
      const c = readCircuit(input, LIMITS.maxQubits);
      const seed = input.seed === undefined ? undefined : Number(input.seed);
      return simulate(c, { shots: Number(input.shots), seed, returnStatevector: !!input.return_statevector, topN: Number(input.top) });
    },
  },
  {
    ...computed,
    slug: "quantum.algorithms",
    name: "Quantum algorithms (simulated)",
    summary: "Bell, GHZ, Grover, QFT, Deutsch-Jozsa, Bernstein-Vazirani, teleportation, superdense coding, phase estimation: circuit + simulated result + check.",
    description:
      "Builds a textbook quantum circuit from your parameters, runs it on Tollvex's ideal statevector simulator (not hardware) and compares the result with the theory. Returns the circuit as JSON and OpenQASM 2.0 (ready for quantum.simulate or quantum.run), the simulated counts/probabilities, a plain-English explanation and whether the outcome matches. Parameters by algorithm: ghz n; grover n (2-5) + marked; qft n + input; deutsch_jozsa n + oracle; bernstein_vazirani secret; teleportation theta + phi; superdense_coding message; phase_estimation phase + precision.",
    inputSchema: {
      type: "object",
      properties: {
        algorithm: {
          type: "string",
          enum: ["bell", "ghz", "grover", "qft", "deutsch_jozsa", "bernstein_vazirani", "teleportation", "superdense_coding", "phase_estimation"],
        },
        n: { type: "integer", minimum: 1, maximum: 12, description: "Qubits (ghz 2-12, grover 2-5, qft 1-10, deutsch_jozsa inputs 1-11). Default 3." },
        marked: { type: "string", description: "grover: bitstring to find, n bits (default all ones)" },
        input: { type: "integer", minimum: 0, description: "qft: basis state |x> to transform (default 1)" },
        oracle: { type: "string", enum: ["constant", "balanced"], default: "balanced", description: "deutsch_jozsa oracle type" },
        secret: { type: "string", description: "bernstein_vazirani: secret bitstring (default 1011)" },
        theta: { type: "number", description: "teleportation: polar angle of the state to send (default 1.0)" },
        phi: { type: "number", description: "teleportation: azimuth (default 0.5)" },
        message: { type: "string", description: "superdense_coding: 2 bits (default 10)" },
        phase: { type: "number", minimum: 0, maximum: 0.999999, description: "phase_estimation: φ in [0,1) (default 0.375)" },
        precision: { type: "integer", minimum: 1, maximum: 10, description: "phase_estimation: counting qubits (default 4)" },
        shots: { type: "integer", default: 1024, minimum: 0, maximum: LIMITS.maxShots },
        seed: { type: "integer" },
      },
      required: ["algorithm"],
    },
    example: { algorithm: "grover", n: 3, marked: "101", shots: 1000, seed: 1 },
    async run(input) {
      const n = input.n === undefined ? 3 : Number(input.n);
      let b: alg.Built;
      switch (input.algorithm) {
        case "bell": b = alg.bell(); break;
        case "ghz": b = alg.ghz(n); break;
        case "grover": b = alg.grover(n, input.marked === undefined ? "1".repeat(n) : String(input.marked)); break;
        case "qft": b = alg.qft(n, input.input === undefined ? 1 : Number(input.input)); break;
        case "deutsch_jozsa": b = alg.deutschJozsa(n, input.oracle === "constant" ? "constant" : "balanced", Number(input.seed ?? 1)); break;
        case "bernstein_vazirani": b = alg.bernsteinVazirani(input.secret === undefined ? "1011" : String(input.secret)); break;
        case "teleportation": b = alg.teleportation(input.theta === undefined ? 1 : Number(input.theta), input.phi === undefined ? 0.5 : Number(input.phi)); break;
        case "superdense_coding": b = alg.superdense(input.message === undefined ? "10" : String(input.message)); break;
        case "phase_estimation": b = alg.phaseEstimation(input.phase === undefined ? 0.375 : Number(input.phase), input.precision === undefined ? 4 : Number(input.precision)); break;
        default: throw new Error("unknown algorithm");
      }
      validateCircuit(b.circuit);
      const seed = input.seed === undefined ? undefined : Number(input.seed);
      const result = simulate(b.circuit, { shots: Number(input.shots), seed, returnStatevector: b.qftInput !== undefined, topN: 16 });
      const res = run(b.circuit);
      let check: Record<string, unknown> = {};
      if (b.expected !== undefined) {
        const p = res.dist.get(parseInt(b.expected, 2)) ?? 0;
        check = { expected_outcome: b.expected, theoretical_probability: Number(b.expectedProbability!.toFixed(6)), simulated_probability: Number(p.toFixed(6)), matches_theory: Math.abs(p - b.expectedProbability!) < 1e-6 };
      } else if (input.algorithm === "deutsch_jozsa") {
        const p0 = res.dist.get(0) ?? 0;
        check = { all_zeros_probability: Number(p0.toFixed(6)), conclusion: p0 > 0.5 ? "constant" : "balanced", matches_theory: (p0 > 0.5 ? "constant" : "balanced") === input.oracle };
      } else if (b.blochCheck) {
        const got = result.qubit_states[b.blochCheck.qubit].bloch;
        const want = b.blochCheck.bloch.map((x) => Number(x.toFixed(6)));
        const err = Math.max(Math.abs(got.x - want[0]), Math.abs(got.y - want[1]), Math.abs(got.z - want[2]));
        check = { input_bloch: { x: want[0], y: want[1], z: want[2] }, received_bloch: got, matches_theory: err < 1e-5 };
      } else if (b.qftInput !== undefined) {
        const N = 2 ** b.circuit.nQubits;
        const st = res.branches[0].st;
        let err = 0;
        for (let k = 0; k < N; k++) {
          const ph = (2 * Math.PI * b.qftInput * k) / N;
          err = Math.max(err, Math.hypot(st.re[k] - Math.cos(ph) / Math.sqrt(N), st.im[k] - Math.sin(ph) / Math.sqrt(N)));
        }
        check = { amplitudes_match_formula: err < 1e-9, max_amplitude_error: Number(err.toExponential(2)), matches_theory: err < 1e-9 };
      } else {
        const keys = [...res.dist.keys()];
        const ends = [0, 2 ** b.circuit.nClbits - 1];
        const ok = keys.every((k) => ends.includes(k)) && ends.every((k) => Math.abs((res.dist.get(k) ?? 0) - 0.5) < 1e-9);
        check = { only_all_zeros_and_all_ones: ok, matches_theory: ok };
      }
      return {
        algorithm: input.algorithm,
        title: b.title,
        explanation: b.explanation,
        check,
        source: "simulator (Tollvex ideal statevector simulator, classical computation)",
        circuit: toJsonOps(b.circuit),
        qasm: toQasm2(b.circuit),
        result,
      };
    },
  },
  {
    ...computed,
    slug: "quantum.bb84",
    name: "BB84 quantum key distribution (simulated)",
    summary: "Simulate BB84 QKD with an optional intercept-resend eavesdropper: sifted key, error rate, detection.",
    description:
      "Simulates the BB84 protocol qubit by qubit on Tollvex's 1-qubit statevector simulator (ideal, noise-free channel; not real quantum hardware, and the key it shows is NOT secure: it is generated by a seeded pseudo-random generator for teaching and testing). Alice sends random bits in random bases (z or x), an optional eavesdropper intercepts a fraction of qubits and resends them in her own random basis, Bob measures in random bases. They keep bits where bases match (sifting), publicly compare a random half to estimate the quantum bit error rate (QBER), and keep the rest as the key. Theory: QBER = 25% × intercept rate; on an ideal channel any error reveals interference, and real QKD systems abort above about 11%.",
    inputSchema: {
      type: "object",
      properties: {
        n: { type: "integer", default: 256, minimum: 8, maximum: 8192, description: "Qubits Alice sends" },
        eavesdrop: { type: "number", default: 0, minimum: 0, maximum: 1, description: "Fraction of qubits Eve intercepts (0-1)" },
        seed: { type: "integer", description: "PRNG seed (default random)" },
        sample: { type: "integer", default: 12, minimum: 0, maximum: 64, description: "Rows of the protocol transcript to show" },
      },
    },
    example: { n: 512, eavesdrop: 0.5, seed: 42 },
    async run(input) {
      const n = Number(input.n), eve = Number(input.eavesdrop);
      const seed = input.seed === undefined ? Math.floor(Math.random() * 2 ** 31) : Number(input.seed);
      const r = bb84(n, eve, seed, Number(input.sample));
      const detected = r.errors > 0;
      return {
        source: "simulator (ideal 1-qubit statevector simulation, seeded pseudo-random choices)",
        seed,
        qubits_sent: n,
        eavesdropper: eve > 0 ? { intercept_rate: eve, qubits_intercepted: r.intercepted, strategy: "intercept-resend in a random basis" } : null,
        sifted_bits: r.sifted.length,
        test_bits_compared: r.test.length,
        errors_in_test: r.errors,
        qber: Number(r.qber.toFixed(4)),
        theoretical_qber: Number((0.25 * eve).toFixed(4)),
        eavesdropping_detected: detected,
        abort_threshold_note: "ideal channel: any error means interference. With real channel noise, BB84 implementations abort above roughly 11% QBER.",
        would_abort_at_11_percent: r.qber > 0.11,
        final_key_length: r.key.length,
        key_bits_where_bob_differs: r.keyMismatches,
        final_key_preview: r.key.slice(0, 64).join(""),
        key_warning: "simulation only: this key comes from a seeded pseudo-random generator and must not be used for real encryption",
        transcript_sample: r.rows,
      };
    },
  },
  {
    ...base,
    slug: "quantum.random",
    name: "Quantum random numbers (ANU hardware)",
    kind: "api",
    summary: "True random numbers from quantum vacuum fluctuation measurements (ANU): integers, floats, hex, coins, dice, UUIDs, passwords.",
    description:
      "Randomness from real quantum hardware: the Australian National University's quantum random number generator measures vacuum fluctuations of the electromagnetic field. Tollvex fetches 1024 16-bit values per upstream request and serves later calls from the unused part of that batch (each bit is used once, never cached or reused). Ranges use rejection sampling, so there is no modulo bias. Floats have 48 bits of resolution. Passwords and UUIDs are built from the same quantum bits; they travel over the network, so for high-value secrets generate locally.",
    upstream: "ANU Quantum Random Numbers",
    attribution: "Quantum random numbers from the ANU Quantum Random Numbers Server, Australian National University (quantumnumbers.anu.edu.au).",
    requiresEnv: "ANU_QRNG_API_KEY",
    limits: "ANU free API plan: a small monthly request quota (about 100 requests per month). Tollvex serves many calls from one 1024-value batch and allows at most 3 calls per day across all users.",
    probe: false,
    globalDailyLimit: 3,
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["integers", "floats", "hex", "coins", "dice", "uuid", "password"], default: "integers" },
        count: { type: "integer", default: 10, minimum: 1, maximum: 256, description: "How many values (uuid max 32, password max 16)" },
        min: { type: "integer", default: 1, description: "integers: lowest value (inclusive)" },
        max: { type: "integer", default: 100, description: "integers: highest value (inclusive); range up to 2^32" },
        sides: { type: "integer", default: 6, minimum: 2, maximum: 1000, description: "dice: sides per die" },
        length: { type: "integer", default: 16, minimum: 1, maximum: 64, description: "hex: bytes per string; password: characters" },
      },
    },
    example: { type: "dice", count: 5 },
    async run(input) {
      const type = String(input.type);
      const count = Number(input.count);
      const length = Number(input.length);
      let need: number;
      let make: () => unknown;
      switch (type) {
        case "integers": {
          const lo = Number(input.min), hi = Number(input.max);
          if (!(hi >= lo)) throw new Error("max must be >= min");
          const span = hi - lo + 1;
          if (span > 2 ** 32) throw new Error("range is larger than 2^32");
          need = count * Math.ceil(Math.log2(Math.max(span, 2))) * 2 + 64;
          make = () => lo + uniform(span);
          break;
        }
        case "floats":
          need = count * 48;
          make = () => takeBits(48) / 2 ** 48;
          break;
        case "hex":
          need = count * length * 8;
          make = () => Array.from({ length }, () => takeBits(8).toString(16).padStart(2, "0")).join("");
          break;
        case "coins":
          need = count;
          make = () => (takeBits(1) ? "heads" : "tails");
          break;
        case "dice": {
          const sides = Number(input.sides);
          need = count * Math.ceil(Math.log2(sides)) * 2 + 64;
          make = () => 1 + uniform(sides);
          break;
        }
        case "uuid":
          if (count > 32) throw new Error("at most 32 UUIDs per call");
          need = count * 128;
          make = () => {
            const b = Array.from({ length: 16 }, () => takeBits(8));
            b[6] = (b[6] & 0x0f) | 0x40; // version 4
            b[8] = (b[8] & 0x3f) | 0x80; // RFC 4122 variant
            const h = b.map((x) => x.toString(16).padStart(2, "0")).join("");
            return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
          };
          break;
        case "password":
          if (count > 16) throw new Error("at most 16 passwords per call");
          need = count * length * 7 * 2 + 64;
          make = () => Array.from({ length }, () => PASSWORD_CHARS[uniform(PASSWORD_CHARS.length)]).join("");
          break;
        default:
          throw new Error("unknown type");
      }
      if (need > 1024 * 16 - 64) throw new Error("request needs more quantum bits than one batch holds; ask for fewer values");
      const fetched = await ensureBits(need);
      const before = poolRemainingBits();
      const values = Array.from({ length: count }, make);
      return {
        type,
        values,
        source: "ANU Quantum Random Numbers (vacuum fluctuation measurements)",
        hardware: "quantum hardware (optical homodyne measurement of vacuum noise at the Australian National University)",
        new_upstream_request: fetched,
        batch_fetched_at: poolFetchedAt(),
        bits_used: before - poolRemainingBits(),
        pool_remaining_bits: poolRemainingBits(),
        pool_note: "Unused bits from one 1024×16-bit ANU batch are kept in this server instance's memory and handed out once each; they are never cached in responses or reused.",
        ...(type === "integers" || type === "dice" ? { method: "rejection sampling (unbiased)" } : {}),
        ...(type === "password" ? { alphabet: "letters and digits without look-alikes (0/O, 1/l/I) plus !@#$%^&*-_=+?", entropy_bits_each: Number((length * Math.log2(PASSWORD_CHARS.length)).toFixed(1)) } : {}),
      };
    },
  },
  {
    ...ibmBase,
    slug: "quantum.backends",
    name: "IBM quantum computers (status)",
    kind: "data",
    summary: "Live list of IBM's real quantum computers: qubits, status, queue length, processor, error rates.",
    description:
      "Lists the IBM Quantum processors available to Tollvex's IBM Quantum Platform (Open plan) instance, with online status, pending jobs in the queue, processor family, CLOPS speed and median error rates, plus how much of the instance's monthly quantum time is left. These are real superconducting quantum computers; submit circuits to them with quantum.run.",
    cacheTtl: 300,
    probe: { everyMinutes: 60, weight: 3 },
    inputSchema: { type: "object", properties: {} },
    example: {},
    async run() {
      const [devices, usage] = await Promise.all([listDevices(), instanceUsage().catch(() => null)]);
      const list = devices.map(deviceSummary).sort((a, b) => a.queue_length - b.queue_length);
      return {
        source: "IBM Quantum Platform (real quantum hardware status)",
        backends: list,
        least_busy: list.find((d) => d.status === "online")?.name ?? null,
        quantum_time: usage ? usageSummary(usage) : null,
        error_rates_note: "two_qubit_error_* and readout_error_median are fractions (0.002 = 0.2%), from IBM's latest calibration.",
      };
    },
  },
  {
    ...ibmBase,
    slug: "quantum.backend",
    name: "IBM quantum computer details",
    kind: "data",
    summary: "Calibration and configuration of one IBM quantum computer: basis gates, coupling map, T1/T2, gate and readout errors.",
    description:
      "Configuration and latest calibration of one IBM Quantum processor: native (ISA) gates, connectivity, max shots, supported features, median T1/T2 coherence times and gate/readout errors, plus the best qubits and couplers. Real hardware data from IBM Quantum Platform.",
    cacheTtl: 300,
    probe: { everyMinutes: 60, weight: 3 },
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Backend name, e.g. ibm_kingston (see quantum.backends)" },
        include_qubits: { type: "boolean", default: false, description: "Also return per-qubit T1/T2/readout error (large)" },
      },
      required: ["name"],
    },
    example: { name: "ibm_kingston" },
    async run({ name, include_qubits }) {
      const n = String(name).trim();
      if (!/^[a-z0-9_]{2,40}$/i.test(n)) throw new Error("name must be a backend name like ibm_kingston");
      const [conf, props] = await Promise.all([backendConfig(n), backendProps(n).catch(() => null)]);
      const sum = props ? summariseProps(props) : null;
      const edges = new Set(conf.coupling_map.map(([a, b]) => (a < b ? `${a}-${b}` : `${b}-${a}`)));
      const bestEdges = sum ? [...sum.edgeError.entries()].sort((a, b) => a[1] - b[1]).slice(0, 5).map(([e, v]) => ({ qubits: e, error: r4(v) })) : [];
      const bestReadout = sum ? [...sum.readout.entries()].sort((a, b) => a[1] - b[1]).slice(0, 5).map(([qb, v]) => ({ qubit: qb, readout_error: r4(v) })) : [];
      return {
        source: "IBM Quantum Platform (real quantum hardware configuration and calibration)",
        name: conf.backend_name,
        qubits: conf.n_qubits,
        processor: conf.processor_type ? `${conf.processor_type.family} r${conf.processor_type.revision}` : null,
        basis_gates: conf.basis_gates,
        supported_instructions: conf.supported_instructions ?? null,
        couplers: edges.size,
        max_shots: conf.max_shots,
        max_circuits_per_job: conf.max_experiments ?? null,
        supported_features: conf.supported_features ?? [],
        online_date: conf.online_date ?? null,
        calibration: sum
          ? {
              last_update: props!.last_update_date,
              median_t1_us: r4(sum.medians.t1_us),
              median_t2_us: r4(sum.medians.t2_us),
              median_readout_error: r4(sum.medians.readout_error),
              median_sx_error: r4(sum.medians.sx_error),
              median_two_qubit_error: r4(sum.medians.two_qubit_error),
              best_couplers: bestEdges,
              best_readout_qubits: bestReadout,
            }
          : null,
        ...(include_qubits && props
          ? {
              per_qubit: props.qubits.map((list, i) => ({
                qubit: i,
                t1_us: r4(list.find((x) => x.name === "T1")?.value ?? null),
                t2_us: r4(list.find((x) => x.name === "T2")?.value ?? null),
                readout_error: r4(list.find((x) => x.name === "readout_error")?.value ?? null),
              })),
            }
          : {}),
      };
    },
  },
  {
    ...ibmBase,
    slug: "quantum.run",
    name: "Run on a real IBM quantum computer",
    kind: "api",
    summary: "Submit a small circuit to a real IBM quantum processor; returns a job id right away (poll with quantum.job).",
    description:
      "Transpiles your circuit (JSON gates or OpenQASM 2/3) to the processor's native gates (rz, sx, x, cz), places it on a low-error connected chain of physical qubits (inserting SWAPs as needed), checks on Tollvex's simulator that the transpiled circuit gives exactly the same ideal distribution, and submits it with IBM's Sampler primitive. Returns the job id immediately (queues can take minutes to hours) together with the ideal simulator prediction, so you can compare it with the real, noisy hardware counts from quantum.job. " +
      `Limits: ${HW.maxQubits} qubits, ${HW.maxTwoQubit} two-qubit gates after transpiling, ${HW.maxShots} shots; no classically conditioned gates. Without measure ops, all qubits are measured at the end.`,
    probe: false,
    globalDailyLimit: 5,
    inputSchema: {
      type: "object",
      properties: {
        ...circuitFields,
        backend: { type: "string", default: "least_busy", description: "IBM backend name (see quantum.backends) or least_busy" },
        shots: { type: "integer", default: 1000, minimum: 1, maximum: HW.maxShots },
      },
    },
    example: { circuit: [{ gate: "h", qubits: [0] }, { gate: "cx", qubits: [0, 1] }, { gate: "measure", qubits: [0], clbits: [0] }, { gate: "measure", qubits: [1], clbits: [1] }], shots: 1000 },
    async run(input) {
      const c = readCircuit(input, HW.maxQubits);
      if (!c.ops.some((o) => o.gate === "measure")) {
        c.nClbits = c.nQubits;
        for (let k = 0; k < c.nQubits; k++) c.ops.push({ gate: "measure", qubits: [k], clbits: [k] });
      }
      const usage = await instanceUsage();
      const left = usage.usage_limit_seconds - usage.usage_consumed_seconds;
      if (usage.usage_limit_reached || left < HW.minSecondsLeft) {
        throw new UpstreamError(`IBM Quantum free quantum time for this period is used up (${Math.max(0, left)} s left); it resets ${usage.usage_period?.end_time ?? "next period"}`);
      }
      const devices = await listDevices();
      const want = String(input.backend ?? "least_busy");
      const online = devices.filter((d) => d.status?.name === "online");
      const dev = want === "least_busy" ? online.sort((a, b) => a.queue_length - b.queue_length)[0] : devices.find((d) => d.name === want);
      if (!dev) throw new UpstreamError(want === "least_busy" ? "no IBM backend is online right now" : `unknown backend "${want}"; see quantum.backends`);
      if (dev.status?.name !== "online") throw new UpstreamError(`${dev.name} is ${dev.status?.name ?? "not online"}`);
      const [conf, props] = await Promise.all([backendConfig(dev.name), backendProps(dev.name).catch(() => null)]);
      const sum = props ? summariseProps(props) : null;
      const tr = transpile(c, { nQubits: conf.n_qubits, edges: conf.coupling_map, basis: conf.basis_gates, edgeError: sum?.edgeError, readoutError: sum?.readout });
      if (tr.twoQubitGates > HW.maxTwoQubit) throw new Error(`circuit needs ${tr.twoQubitGates} two-qubit gates on hardware; the limit is ${HW.maxTwoQubit}`);
      // Verify: the transpiled circuit must give the same ideal distribution.
      const ideal = run(c, { maxWork: 4 * LIMITS.maxWork });
      const check = run(tr.circuit, { maxWork: 8 * LIMITS.maxWork });
      let tvd = 0;
      for (const k of new Set([...ideal.dist.keys(), ...check.dist.keys()])) tvd += Math.abs((ideal.dist.get(k) ?? 0) - (check.dist.get(k) ?? 0)) / 2;
      if (tvd > 1e-6) throw new Error(`internal transpiler check failed (distance ${tvd}); not submitted`);
      const qasm = toQasm3(tr.circuit, tr.physical);
      const shots = Number(input.shots);
      const job = await ibm<{ id: string; backend: string }>("/jobs", {
        method: "POST",
        body: { program_id: "sampler", backend: dev.name, params: { pubs: [[qasm, null, shots]], version: 2 } },
        timeoutMs: 30_000,
      });
      const gateCounts: Record<string, number> = {};
      for (const o of tr.circuit.ops) gateCounts[o.gate] = (gateCounts[o.gate] ?? 0) + 1;
      const idealProbs = [...ideal.dist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 16).map(([k, p]) => [bitstring(k, c.nClbits), Number(p.toFixed(6))]);
      return {
        source: "quantum hardware (job submitted to an IBM Quantum processor)",
        job_id: job.id,
        backend: job.backend ?? dev.name,
        status: "Queued",
        queue_length_at_submit: dev.queue_length,
        shots,
        next: "Call quantum.job with this job_id; results appear when the job reaches Completed.",
        physical_qubits: tr.physical,
        transpiled: { gate_counts: gateCounts, two_qubit_gates: tr.twoQubitGates, swaps_inserted: tr.swapsInserted, depth: depth(tr.circuit), qasm3: qasm },
        transpile_check: { method: "both circuits simulated ideally on Tollvex's statevector simulator", total_variation_distance: Number(tvd.toExponential(2)), equivalent: true },
        ideal_prediction: { source: "simulator (noise-free)", bit_order: "classical bit 0 on the right", probabilities: Object.fromEntries(idealProbs) },
        noise_note: "Real hardware is noisy (gate, readout and decoherence errors), so counts will spread a little beyond the ideal prediction.",
        quantum_time_left_seconds: left,
      };
    },
  },
  {
    ...ibmBase,
    slug: "quantum.job",
    name: "IBM quantum job status and results",
    kind: "data",
    summary: "Status of a job on a real IBM quantum computer and, once done, its measured counts and quantum time used.",
    description:
      "Looks up a job submitted with quantum.run: status (Queued, Running, Completed, Failed, Cancelled), backend, timestamps, and once completed the measured counts per bitstring (classical bit 0 on the right) decoded from IBM's Sampler results, plus quantum seconds used. These counts come from real quantum hardware and include hardware noise.",
    probe: false,
    inputSchema: { type: "object", properties: { job_id: { type: "string", description: "Job id returned by quantum.run" } }, required: ["job_id"] },
    example: { job_id: "dcdp510m0k8s738lfg90" },
    async run({ job_id }) {
      const id = String(job_id).trim();
      if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new Error("job_id looks invalid");
      const j = await ibm<Record<string, unknown> & { status?: string; state?: { status?: string; reason?: string }; backend?: string; created?: string; ended?: string; params?: { pubs?: unknown[][] } }>(`/jobs/${id}`);
      const status = j.state?.status ?? j.status ?? "unknown";
      const out: Record<string, unknown> = {
        source: "quantum hardware (IBM Quantum processor)",
        job_id: id,
        status,
        reason: j.state?.reason ?? null,
        backend: j.backend ?? null,
        created: j.created ?? null,
        estimated_running_time_seconds: j.estimated_running_time_seconds ?? null,
      };
      const pub = j.params?.pubs?.[0];
      if (Array.isArray(pub) && typeof pub[0] === "string") out.submitted_qasm3 = pub[0];
      if (status === "Completed") {
        const [res, metrics] = await Promise.all([
          ibm<unknown>(`/jobs/${id}/results`, { allow204: true }),
          ibm<{ timestamps?: Record<string, string>; usage?: { qpu_charge_time_seconds?: number; quantum_seconds?: number; value?: number; unit?: string }; circuits_execution_time_ns?: number }>(`/jobs/${id}/metrics`).catch(() => null),
        ]);
        const decoded = decodeSamplerResults(res);
        out.results = decoded ?? { note: "results are in a format this tool does not decode yet", raw_keys: res && typeof res === "object" ? Object.keys(res) : [] };
        out.bit_order = "classical bit 0 on the right (Qiskit convention)";
        if (metrics) {
          out.timestamps = metrics.timestamps ?? null;
          out.quantum_seconds_charged = metrics.usage?.qpu_charge_time_seconds ?? metrics.usage?.quantum_seconds ?? null;
          out.circuit_execution_ms = metrics.circuits_execution_time_ns ? Math.round(metrics.circuits_execution_time_ns / 1e5) / 10 : null;
        }
      } else if (["Queued", "Running"].includes(status)) {
        out.next = "Not finished yet: call quantum.job again later (queues on the free plan can take minutes to hours).";
      }
      return out;
    },
  },
  {
    ...base,
    slug: "pqc.keygen",
    name: "Post-quantum key pair (ML-KEM / ML-DSA)",
    kind: "api",
    upstream: "Computed",
    attribution: PQC_ATTR,
    summary: "Generate ML-KEM-768 (FIPS 203) and/or ML-DSA-65 (FIPS 204) post-quantum key pairs.",
    description:
      "Classical computation of NIST's standardised post-quantum algorithms (no quantum computer involved): ML-KEM-768 key encapsulation (FIPS 203, formerly Kyber) and ML-DSA-65 signatures (FIPS 204, formerly Dilithium), both NIST security category 3. Returns keys in base64 or hex with their sizes. Keys made by a remote service should be used for testing only, never for real secrets.",
    inputSchema: {
      type: "object",
      properties: {
        algorithm: { type: "string", enum: ["ml-kem-768", "ml-dsa-65", "both"], default: "both" },
        format: { type: "string", enum: ["base64", "hex"], default: "base64" },
      },
    },
    example: { algorithm: "ml-kem-768" },
    async run({ algorithm, format }) {
      const out: Record<string, unknown> = { source: "classical (post-quantum cryptography computed on Tollvex's server)", warning: PQC_WARNING };
      if (algorithm !== "ml-dsa-65") {
        const k = ml_kem768.keygen();
        out.ml_kem_768 = {
          standard: "FIPS 203 ML-KEM-768 (NIST category 3)",
          use: "key encapsulation: share the public key; others call pqc.encapsulate to get a shared secret only you can recover",
          public_key: enc(k.publicKey, format),
          secret_key: enc(k.secretKey, format),
          sizes_bytes: { public_key: k.publicKey.length, secret_key: k.secretKey.length, ciphertext: 1088, shared_secret: 32 },
        };
      }
      if (algorithm !== "ml-kem-768") {
        const k = ml_dsa65.keygen();
        out.ml_dsa_65 = {
          standard: "FIPS 204 ML-DSA-65 (NIST category 3)",
          use: "digital signatures: sign with the secret key (pqc.sign), anyone verifies with the public key (pqc.verify)",
          public_key: enc(k.publicKey, format),
          secret_key: enc(k.secretKey, format),
          sizes_bytes: { public_key: k.publicKey.length, secret_key: k.secretKey.length, signature: 3309 },
        };
      }
      out.encoding = format;
      return out;
    },
  },
  {
    ...base,
    slug: "pqc.encapsulate",
    name: "ML-KEM encapsulate / decapsulate",
    kind: "api",
    upstream: "Computed",
    attribution: PQC_ATTR,
    summary: "ML-KEM-768 (FIPS 203): make a ciphertext + shared secret for a public key, or recover the secret with the secret key.",
    description:
      "Encapsulate: given an ML-KEM-768 public key, returns a ciphertext and the 32-byte shared secret it carries. Decapsulate: given the secret key and that ciphertext, returns the same shared secret. Classical post-quantum cryptography (FIPS 203). For testing and learning only: the shared secret is visible to Tollvex.",
    inputSchema: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["encapsulate", "decapsulate"], default: "encapsulate" },
        public_key: { type: "string", description: "encapsulate: ML-KEM-768 public key (1184 bytes, base64 or hex)" },
        secret_key: { type: "string", description: "decapsulate: ML-KEM-768 secret key (2400 bytes)" },
        ciphertext: { type: "string", description: "decapsulate: ciphertext (1088 bytes)" },
        format: { type: "string", enum: ["base64", "hex"], default: "base64" },
      },
    },
    example: { mode: "encapsulate", public_key: "" },
    async run(input) {
      const fmt = input.format;
      if (input.mode === "decapsulate") {
        const ss = ml_kem768.decapsulate(dec(input.ciphertext, "ciphertext", 1088), dec(input.secret_key, "secret_key", 2400));
        return { source: "classical (FIPS 203 ML-KEM-768)", shared_secret: enc(ss, fmt), note: "ML-KEM never reports failure: a wrong key or ciphertext silently gives a different (random-looking) secret.", warning: PQC_WARNING };
      }
      // An empty public key (the catalog example) uses a fresh demo key pair so the round trip can be shown.
      const demo = !String(input.public_key ?? "").trim();
      const kp = demo ? ml_kem768.keygen() : null;
      const pk = kp ? kp.publicKey : dec(input.public_key, "public_key", 1184);
      const { cipherText, sharedSecret } = ml_kem768.encapsulate(pk);
      return {
        source: "classical (FIPS 203 ML-KEM-768)",
        ciphertext: enc(cipherText, fmt),
        shared_secret: enc(sharedSecret, fmt),
        sizes_bytes: { ciphertext: cipherText.length, shared_secret: sharedSecret.length },
        ...(kp ? { demo: { note: "no public_key given: used a fresh demo key pair", round_trip_ok: Buffer.from(ml_kem768.decapsulate(cipherText, kp.secretKey)).equals(Buffer.from(sharedSecret)) } } : {}),
        warning: PQC_WARNING,
      };
    },
  },
  {
    ...base,
    slug: "pqc.sign",
    name: "ML-DSA sign",
    kind: "api",
    upstream: "Computed",
    attribution: PQC_ATTR,
    summary: "Sign a message with an ML-DSA-65 (FIPS 204) secret key; without a key, signs with a fresh demo key.",
    description:
      "Creates an ML-DSA-65 post-quantum signature (FIPS 204, hedged/randomised signing) over a UTF-8 message or hex bytes. Without secret_key, a fresh demo key pair is generated and its public key returned so the signature can be checked with pqc.verify. Classical computation; sending a secret key to any remote service exposes it, so use test keys only.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "Text to sign (UTF-8), max 64 KB" },
        message_hex: { type: "boolean", default: false, description: "Treat message as hex bytes" },
        secret_key: { type: "string", description: "ML-DSA-65 secret key (4032 bytes, base64 or hex); omit for a demo key" },
        format: { type: "string", enum: ["base64", "hex"], default: "base64" },
      },
      required: ["message"],
    },
    example: { message: "hello quantum-safe world" },
    async run({ message, message_hex, secret_key, format }) {
      const m = String(message);
      if (m.length > 65_536) throw new Error("message is longer than 64 KB");
      const msg = message_hex ? dec(m, "message") : new TextEncoder().encode(m);
      const demo = !String(secret_key ?? "").trim();
      const kp = demo ? ml_dsa65.keygen() : null;
      const sk = kp ? kp.secretKey : dec(secret_key, "secret_key", 4032);
      const sig = ml_dsa65.sign(msg, sk);
      return {
        source: "classical (FIPS 204 ML-DSA-65)",
        signature: enc(sig, format),
        signature_bytes: sig.length,
        ...(kp ? { demo_public_key: enc(kp.publicKey, format), demo_note: "no secret_key given: signed with a fresh demo key pair (secret key discarded)" } : {}),
        warning: PQC_WARNING,
      };
    },
  },
  {
    ...base,
    slug: "pqc.verify",
    name: "ML-DSA verify",
    kind: "api",
    upstream: "Computed",
    attribution: PQC_ATTR,
    summary: "Verify an ML-DSA-65 (FIPS 204) post-quantum signature.",
    description: "Checks an ML-DSA-65 signature (FIPS 204) against a message and public key. Classical computation of a post-quantum algorithm. Returns valid true/false.",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "Signed text (UTF-8) or hex with message_hex" },
        message_hex: { type: "boolean", default: false },
        signature: { type: "string", description: "Signature (3309 bytes, base64 or hex)" },
        public_key: { type: "string", description: "ML-DSA-65 public key (1952 bytes, base64 or hex)" },
      },
      required: ["message"],
    },
    example: { message: "x", signature: "", public_key: "" },
    async run({ message, message_hex, signature, public_key }) {
      // Empty signature + key (the catalog example) runs a self-test with a demo key.
      if (!String(signature ?? "").trim() && !String(public_key ?? "").trim()) {
        const kp = ml_dsa65.keygen();
        const msg = new TextEncoder().encode(String(message));
        const sig = ml_dsa65.sign(msg, kp.secretKey);
        const tampered = new TextEncoder().encode(`${String(message)}!`);
        return { source: "classical (FIPS 204 ML-DSA-65)", self_test: true, valid: ml_dsa65.verify(sig, msg, kp.publicKey), tampered_message_valid: ml_dsa65.verify(sig, tampered, kp.publicKey) };
      }
      const msg = message_hex ? dec(message, "message") : new TextEncoder().encode(String(message));
      const valid = ml_dsa65.verify(dec(signature, "signature", 3309), msg, dec(public_key, "public_key", 1952));
      return { source: "classical (FIPS 204 ML-DSA-65)", valid };
    },
  },
  {
    ...base,
    slug: "pqc.check",
    name: "Post-quantum TLS check",
    kind: "data",
    upstream: "Computed (direct TLS handshake probe)",
    summary: "Does a website's TLS server support post-quantum hybrid key exchange (X25519MLKEM768)?",
    description:
      "Opens a TCP connection to the domain on port 443 and sends a real TLS 1.3 ClientHello offering only X25519MLKEM768 (codepoint 0x11EC, the ML-KEM-768 + X25519 hybrid used by Chrome, Firefox, Cloudflare and Google). A ServerHello choosing it means the server supports post-quantum key exchange; a handshake_failure alert or HelloRetryRequest means it does not. A second, browser-like probe offers the hybrid plus classical groups and reports which one the server picks. Only the first server message is read; no handshake is completed. This checks key exchange only (protection against record-now-decrypt-later), not post-quantum certificates.",
    cacheTtl: 3600,
    probe: { everyMinutes: 60 },
    inputSchema: { type: "object", properties: { domain: { type: "string", description: "Domain name, e.g. cloudflare.com" } }, required: ["domain"] },
    example: { domain: "cloudflare.com" },
    async run({ domain }) {
      const host = String(domain).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/:].*$/, "");
      if (!/^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host)) throw new Error("domain must be a public domain name like example.com");
      await assertPublicUrl(`https://${host}/`);
      const r = await checkPq(host);
      return {
        domain: host,
        post_quantum_key_exchange: r.supported,
        verdict: r.verdict,
        source: "classical network probe (direct TLS 1.3 ClientHello from Tollvex)",
        pq_only_probe: r.pqOnly,
        browser_like_probe: { offered: ["X25519MLKEM768", "x25519", "secp256r1", "secp384r1"], ...r.browser },
        note: "Covers the key exchange only. Results can differ by region, CDN edge or subdomain (try www.).",
      };
    },
  },
  {
    ...base,
    slug: "quantum.papers",
    name: "Latest quantum research (arXiv)",
    kind: "data",
    upstream: "arXiv",
    attribution: "Metadata from arXiv (CC0). Thank you to arXiv for use of its open access interoperability.",
    summary: "Newest quantum computing papers from arXiv quant-ph, filterable by subtopic (error correction, algorithms, hardware, ...).",
    description:
      "A focused feed of the newest arXiv preprints in quantum physics (quant-ph; cs.CR is added for cryptography), optionally narrowed by subtopic and keywords. For general paper search use arxiv.search.",
    cacheTtl: 3600,
    inputSchema: {
      type: "object",
      properties: {
        subtopic: { type: "string", enum: Object.keys(SUBTOPICS), default: "all" },
        query: { type: "string", description: "Optional keywords (all must match)" },
        limit: { type: "integer", default: 10, minimum: 1, maximum: 30 },
      },
    },
    example: { subtopic: "error_correction", limit: 3 },
    async run({ subtopic, query, limit }) {
      const parts = [subtopic === "cryptography" ? "(cat:quant-ph OR cat:cs.CR)" : "cat:quant-ph"];
      const st = SUBTOPICS[String(subtopic)] ?? "";
      if (st) parts.push(st);
      const words = String(query ?? "").replace(/["()]/g, " ").trim().split(/\s+/).filter(Boolean).slice(0, 8);
      for (const w of words) parts.push(`all:${w}`);
      const xml = await getText(`https://export.arxiv.org/api/query?search_query=${q(parts.join(" AND "))}&sortBy=submittedDate&sortOrder=descending&max_results=${limit}`);
      const papers = xml
        .split("<entry>")
        .slice(1)
        .map((e) => ({
          title: xmlTag(e, "title").replace(/\s+/g, " "),
          authors: [...e.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => m[1].trim()).slice(0, 6),
          published: xmlTag(e, "published"),
          categories: [...e.matchAll(/<category[^>]*term="([^"]+)"/g)].map((m) => m[1]).slice(0, 5),
          summary: xmlTag(e, "summary").replace(/\s+/g, " ").slice(0, 600),
          url: xmlTag(e, "id"),
          pdf: e.match(/<link[^>]*title="pdf"[^>]*href="([^"]+)"/)?.[1] ?? null,
        }));
      if (papers.length === 0) throw new UpstreamError("no matching papers");
      return { subtopic, query: words.join(" ") || null, papers };
    },
  },
];

