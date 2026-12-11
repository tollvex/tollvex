import type { Circuit, Op } from "./sim";

/*
 * Textbook circuits, parameterised. Each builder returns the circuit plus what an ideal
 * run should show, so the tool can compare the simulated result with the expectation.
 */

export type Built = {
  circuit: Circuit;
  title: string;
  explanation: string;
  /** Expected outcome as a bitstring (clbit 0 rightmost), when one outcome is expected with certainty or as the target. */
  expected?: string;
  /** Analytic probability of the expected outcome. */
  expectedProbability?: number;
  /** For teleportation: qubit whose Bloch vector should equal `bloch`. */
  blochCheck?: { qubit: number; bloch: [number, number, number] };
  /** For QFT: the input value (output amplitudes should be e^{2πi·x·k/N}/√N). */
  qftInput?: number;
};

const op = (gate: string, qubits: number[], params?: number[]): Op => ({ gate, qubits, ...(params ? { params } : {}) });
const meas = (q: number, c: number): Op => ({ gate: "measure", qubits: [q], clbits: [c] });
const range = (n: number) => Array.from({ length: n }, (_, k) => k);

/** Parses a bitstring written with bit 0 on the right. */
const bitsOf = (s: string) => [...s].reverse().map((ch) => ch === "1");

export function qftOps(qs: number[]): Op[] {
  const out: Op[] = [];
  const n = qs.length;
  for (let j = n - 1; j >= 0; j--) {
    out.push(op("h", [qs[j]]));
    for (let k = j - 1; k >= 0; k--) out.push(op("cp", [qs[k], qs[j]], [Math.PI / 2 ** (j - k)]));
  }
  for (let k = 0; k < Math.floor(n / 2); k++) out.push(op("swap", [qs[k], qs[n - 1 - k]]));
  return out;
}

export function iqftOps(qs: number[]): Op[] {
  return qftOps(qs)
    .reverse()
    .map((o) => (o.gate === "cp" ? { ...o, params: [-o.params![0]] } : o));
}

/** Multi-controlled Z on the given qubits (all symmetric). Supports 1..5 qubits. */
function mcz(qs: number[]): Op[] {
  const t = qs[qs.length - 1];
  const ctl = qs.slice(0, -1);
  if (qs.length === 1) return [op("z", qs)];
  if (qs.length === 2) return [op("cz", qs)];
  const name = { 2: "ccx", 3: "c3x", 4: "c4x" }[ctl.length];
  if (!name) throw new Error("grover supports 2 to 5 qubits");
  return [op("h", [t]), op(name, [...ctl, t]), op("h", [t])];
}

export function bell(): Built {
  return {
    title: "Bell state (|00> + |11>)/√2",
    circuit: { nQubits: 2, nClbits: 2, ops: [op("h", [0]), op("cx", [0, 1]), meas(0, 0), meas(1, 1)] },
    explanation: "A Hadamard puts qubit 0 in superposition and a CNOT entangles it with qubit 1. Ideal result: only 00 and 11, each with probability 0.5; 01 and 10 never occur. Each qubit alone looks random (Bloch vector at the centre, purity 0.5).",
  };
}

export function ghz(n: number): Built {
  if (n < 2 || n > 12) throw new Error("ghz needs 2 to 12 qubits");
  const ops = [op("h", [0]), ...range(n - 1).map((k) => op("cx", [k, k + 1])), ...range(n).map((k) => meas(k, k))];
  return {
    title: `${n}-qubit GHZ state`,
    circuit: { nQubits: n, nClbits: n, ops },
    explanation: `All ${n} qubits are entangled: ideal result is all zeros or all ones, each with probability 0.5, nothing else.`,
  };
}

export function grover(n: number, marked: string): Built {
  if (n < 2 || n > 5) throw new Error("grover supports 2 to 5 qubits");
  if (!new RegExp(`^[01]{${n}}$`).test(marked)) throw new Error(`marked must be a ${n}-bit string like ${"1".padStart(n, "0")}`);
  const N = 2 ** n;
  const iters = Math.floor((Math.PI / 4) * Math.sqrt(N));
  const bits = bitsOf(marked);
  const all = range(n);
  const flips = all.filter((q) => !bits[q]).map((q) => op("x", [q]));
  const oracle = [...flips, ...mcz(all), ...flips];
  const diffuser = [...all.map((q) => op("h", [q])), ...all.map((q) => op("x", [q])), ...mcz(all), ...all.map((q) => op("x", [q])), ...all.map((q) => op("h", [q]))];
  const ops: Op[] = all.map((q) => op("h", [q]));
  for (let i = 0; i < iters; i++) ops.push(...oracle, ...diffuser);
  ops.push(...all.map((q) => meas(q, q)));
  const p = Math.sin((2 * iters + 1) * Math.asin(1 / Math.sqrt(N))) ** 2;
  return {
    title: `Grover search, ${n} qubits, marked ${marked}`,
    circuit: { nQubits: n, nClbits: n, ops },
    expected: marked,
    expectedProbability: p,
    explanation: `Searches ${N} items for ${marked} with ${iters} Grover iteration(s) (oracle + diffuser). Theory: the marked item is measured with probability sin²((2k+1)·asin(1/√N)) = ${p.toFixed(4)}, versus ${(1 / N).toFixed(4)} for a random guess.`,
  };
}

export function qft(n: number, input: number): Built {
  if (n < 1 || n > 10) throw new Error("qft supports 1 to 10 qubits");
  if (!Number.isInteger(input) || input < 0 || input >= 2 ** n) throw new Error(`input must be an integer 0..${2 ** n - 1}`);
  const prep = range(n).filter((q) => (input >> q) & 1).map((q) => op("x", [q]));
  return {
    title: `Quantum Fourier transform of |${input}> on ${n} qubits`,
    circuit: { nQubits: n, nClbits: 0, ops: [...prep, ...qftOps(range(n))] },
    qftInput: input,
    explanation: `QFT maps the basis state |x> (x = ${input}) to (1/√N)·Σ_k e^{2πi·x·k/N}|k>. Every outcome has the same probability 1/${2 ** n}; the information is in the phases, which the statevector shows (amplitude k has phase 2π·${input}·k/${2 ** n}). No measurement is added, so counts are uniform.`,
  };
}

export function deutschJozsa(n: number, oracle: "constant" | "balanced", seedBits = 1): Built {
  if (n < 1 || n > 11) throw new Error("deutsch_jozsa supports 1 to 11 input qubits");
  const anc = n;
  const ops: Op[] = [op("x", [anc]), ...range(n + 1).map((q) => op("h", [q]))];
  if (oracle === "constant") {
    if (seedBits & 1) ops.push(op("x", [anc])); // f(x) = 1 for all x
  } else {
    // f(x) = s·x mod 2 with a nonzero s: balanced.
    const s = (seedBits % (2 ** n - 1)) + 1;
    for (let q = 0; q < n; q++) if ((s >> q) & 1) ops.push(op("cx", [q, anc]));
  }
  ops.push(...range(n).map((q) => op("h", [q])), ...range(n).map((q) => meas(q, q)));
  return {
    title: `Deutsch-Jozsa, ${n} input qubits, ${oracle} oracle`,
    circuit: { nQubits: n + 1, nClbits: n, ops },
    expected: oracle === "constant" ? "0".repeat(n) : undefined,
    expectedProbability: oracle === "constant" ? 1 : 0,
    explanation: `One oracle query decides whether f is constant or balanced. Constant: the input register reads ${"0".repeat(n)} with probability 1. Balanced: it never reads ${"0".repeat(n)} (probability 0).`,
  };
}

export function bernsteinVazirani(secret: string): Built {
  if (!/^[01]{1,11}$/.test(secret)) throw new Error("secret must be a bitstring of 1 to 11 bits");
  const n = secret.length;
  const bits = bitsOf(secret);
  const anc = n;
  const ops: Op[] = [op("x", [anc]), ...range(n + 1).map((q) => op("h", [q]))];
  for (let q = 0; q < n; q++) if (bits[q]) ops.push(op("cx", [q, anc]));
  ops.push(...range(n).map((q) => op("h", [q])), ...range(n).map((q) => meas(q, q)));
  return {
    title: `Bernstein-Vazirani, secret ${secret}`,
    circuit: { nQubits: n + 1, nClbits: n, ops },
    expected: secret,
    expectedProbability: 1,
    explanation: `The oracle computes f(x) = s·x mod 2. One quantum query reveals s: the register reads ${secret} with probability 1 (a classical algorithm needs ${n} queries).`,
  };
}

export function teleportation(theta: number, phi: number): Built {
  const ops: Op[] = [
    op("u", [0], [theta, phi, 0]),
    op("h", [1]), op("cx", [1, 2]),
    op("cx", [0, 1]), op("h", [0]),
    meas(0, 0), meas(1, 1),
    { gate: "x", qubits: [2], condition: { bits: [1], value: 1 } },
    { gate: "z", qubits: [2], condition: { bits: [0], value: 1 } },
  ];
  const b: [number, number, number] = [Math.sin(theta) * Math.cos(phi), Math.sin(theta) * Math.sin(phi), Math.cos(theta)];
  return {
    title: `Quantum teleportation of u(θ=${theta}, φ=${phi})|0>`,
    circuit: { nQubits: 3, nClbits: 2, ops },
    blochCheck: { qubit: 2, bloch: b },
    explanation: "Qubit 0 holds the state to send; qubits 1 and 2 share a Bell pair. After a Bell measurement of qubits 0 and 1, two classical bits tell the receiver which X/Z correction to apply. Qubit 2 then holds the original state: its Bloch vector should equal (sinθ·cosφ, sinθ·sinφ, cosθ). The measured bits c1c0 are uniformly random.",
  };
}

export function superdense(message: string): Built {
  if (!/^[01]{2}$/.test(message)) throw new Error("message must be 2 bits, like 10");
  const [b1, b0] = [message[0] === "1", message[1] === "1"];
  const ops: Op[] = [op("h", [0]), op("cx", [0, 1])];
  if (b0) ops.push(op("x", [0]));
  if (b1) ops.push(op("z", [0]));
  ops.push(op("cx", [0, 1]), op("h", [0]), meas(1, 0), meas(0, 1));
  return {
    title: `Superdense coding of "${message}"`,
    circuit: { nQubits: 2, nClbits: 2, ops },
    expected: message,
    expectedProbability: 1,
    explanation: `Alice and Bob share a Bell pair. Alice encodes 2 classical bits by applying X (low bit) and/or Z (high bit) to her one qubit and sends it; Bob's Bell measurement reads ${message} with probability 1.`,
  };
}

export function phaseEstimation(phase: number, t: number): Built {
  if (!(phase >= 0 && phase < 1)) throw new Error("phase must be in [0, 1)");
  if (t < 1 || t > 10) throw new Error("precision must be 1 to 10 counting qubits");
  const e = t;
  const ops: Op[] = [op("x", [e]), ...range(t).map((q) => op("h", [q]))];
  for (let j = 0; j < t; j++) ops.push(op("cp", [j, e], [2 * Math.PI * phase * 2 ** j]));
  ops.push(...iqftOps(range(t)), ...range(t).map((q) => meas(q, q)));
  const best = Math.round(phase * 2 ** t) % 2 ** t;
  const delta = phase * 2 ** t - Math.round(phase * 2 ** t);
  // Probability of the nearest t-bit estimate, δ = φ·N − m: |(1/N)·Σ_k e^{2πiδk/N}|² = sin²(πδ) / (N²·sin²(πδ/N))
  const N = 2 ** t;
  const p = Math.abs(delta) < 1e-12 ? 1 : (Math.sin(Math.PI * delta) / (N * Math.sin((Math.PI * delta) / N))) ** 2;
  return {
    title: `Quantum phase estimation of phase ${phase} with ${t} counting qubits`,
    circuit: { nQubits: t + 1, nClbits: t, ops },
    expected: best.toString(2).padStart(t, "0"),
    expectedProbability: p,
    explanation: `Estimates φ in U|1> = e^{2πiφ}|1> for U = p(2πφ). The counting register reads round(φ·2^${t}) = ${best} (estimate ${best}/${N} = ${best / N}). ${Math.abs(delta) < 1e-12 ? "φ is exactly representable in t bits, so the result is certain." : `φ is not exactly representable in ${t} bits, so the nearest estimate has probability ${p.toFixed(4)} (theory ≥ 4/π² ≈ 0.405).`}`,
  };
}
