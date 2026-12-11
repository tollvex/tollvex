/*
 * Ideal (noise-free) statevector simulator in plain TypeScript.
 *
 * State: 2^n complex amplitudes in two Float64Arrays. Basis index bit q is qubit q
 * (little-endian, like Qiskit), so bitstrings print with qubit 0 / clbit 0 rightmost.
 *
 * Measurement: measurements that nothing acts on afterwards ("terminal") are not
 * applied to the state; their outcome distribution is read off the final amplitudes.
 * Mid-circuit measurements, resets and classically conditioned gates split the state
 * into weighted branches (an exact mixture), capped so the work stays bounded.
 */

export type Op = {
  gate: string;
  qubits: number[];
  params?: number[];
  /** For measure: the classical bit written. */
  clbits?: number[];
  /** Classical condition (OpenQASM 2 `if(c==v)`): apply only when the bits `bits` read as `value`. */
  condition?: { bits: number[]; value: number };
};

export type Circuit = { nQubits: number; nClbits: number; ops: Op[] };

type C = [number, number];
type M2 = [C, C, C, C]; // row-major 2x2: m00 m01 m10 m11

const SQ = Math.SQRT1_2;
const cis = (t: number): C => [Math.cos(t), Math.sin(t)];
const cmul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];

/** u(θ,φ,λ) with OpenQASM / Qiskit conventions. */
export function u3(t: number, p: number, l: number): M2 {
  const c = Math.cos(t / 2);
  const s = Math.sin(t / 2);
  const el = cis(l);
  const ep = cis(p);
  const epl = cis(p + l);
  return [
    [c, 0],
    [-el[0] * s, -el[1] * s],
    [ep[0] * s, ep[1] * s],
    [epl[0] * c, epl[1] * c],
  ];
}

const diag = (a: C, b: C): M2 => [a, [0, 0], [0, 0], b];

/** 2x2 matrix of every supported one-qubit gate (also the target part of controlled gates). */
export function matrix1(gate: string, p: number[] = []): M2 | null {
  const [a = 0, b = 0, c = 0] = p;
  switch (gate) {
    case "id":
    case "i":
    case "u0":
      return diag([1, 0], [1, 0]);
    case "x":
      return [[0, 0], [1, 0], [1, 0], [0, 0]];
    case "y":
      return [[0, 0], [0, -1], [0, 1], [0, 0]];
    case "z":
      return diag([1, 0], [-1, 0]);
    case "h":
      return [[SQ, 0], [SQ, 0], [SQ, 0], [-SQ, 0]];
    case "s":
      return diag([1, 0], [0, 1]);
    case "sdg":
      return diag([1, 0], [0, -1]);
    case "t":
      return diag([1, 0], cis(Math.PI / 4));
    case "tdg":
      return diag([1, 0], cis(-Math.PI / 4));
    case "sx":
      return [[0.5, 0.5], [0.5, -0.5], [0.5, -0.5], [0.5, 0.5]];
    case "sxdg":
      return [[0.5, -0.5], [0.5, 0.5], [0.5, 0.5], [0.5, -0.5]];
    case "rx":
      return [[Math.cos(a / 2), 0], [0, -Math.sin(a / 2)], [0, -Math.sin(a / 2)], [Math.cos(a / 2), 0]];
    case "ry":
      return [[Math.cos(a / 2), 0], [-Math.sin(a / 2), 0], [Math.sin(a / 2), 0], [Math.cos(a / 2), 0]];
    case "rz":
      return diag(cis(-a / 2), cis(a / 2));
    case "p":
    case "u1":
      return diag([1, 0], cis(a));
    case "u2":
      return u3(Math.PI / 2, a, b);
    case "u":
    case "u3":
      return u3(a, b, c);
  }
  return null;
}

/** Gate name -> [number of qubits, number of params]. */
export const GATES: Record<string, [number, number]> = {
  id: [1, 0], i: [1, 0], u0: [1, 1], x: [1, 0], y: [1, 0], z: [1, 0], h: [1, 0], s: [1, 0], sdg: [1, 0], t: [1, 0], tdg: [1, 0],
  sx: [1, 0], sxdg: [1, 0], rx: [1, 1], ry: [1, 1], rz: [1, 1], p: [1, 1], u1: [1, 1], u2: [1, 2], u3: [1, 3], u: [1, 3],
  cx: [2, 0], cnot: [2, 0], cy: [2, 0], cz: [2, 0], ch: [2, 0], csx: [2, 0], swap: [2, 0], iswap: [2, 0],
  crx: [2, 1], cry: [2, 1], crz: [2, 1], cp: [2, 1], cu1: [2, 1], cphase: [2, 1], cu3: [2, 3], cu: [2, 4],
  rxx: [2, 1], ryy: [2, 1], rzz: [2, 1],
  ccx: [3, 0], toffoli: [3, 0], cswap: [3, 0], fredkin: [3, 0], c3x: [4, 0], c4x: [5, 0],
  measure: [1, 0], reset: [1, 0], barrier: [-1, 0],
};

/** Controlled one-qubit gates: name -> [controls, target gate]. */
const CONTROLLED: Record<string, [number, string]> = {
  cx: [1, "x"], cnot: [1, "x"], cy: [1, "y"], cz: [1, "z"], ch: [1, "h"], csx: [1, "sx"], crx: [1, "rx"], cry: [1, "ry"], crz: [1, "rz"],
  cp: [1, "p"], cu1: [1, "p"], cphase: [1, "p"], cu3: [1, "u3"], cu: [1, "u"], ccx: [2, "x"], toffoli: [2, "x"], c3x: [3, "x"], c4x: [4, "x"],
};

export class State {
  re: Float64Array;
  im: Float64Array;
  constructor(public n: number) {
    this.re = new Float64Array(1 << n);
    this.im = new Float64Array(1 << n);
    this.re[0] = 1;
  }
  clone(): State {
    const s = new State(this.n);
    s.re.set(this.re);
    s.im.set(this.im);
    return s;
  }

  /** Applies m to qubit t on the amplitudes whose control bits (cmask) are all 1. */
  apply1(t: number, m: M2, cmask = 0) {
    const { re, im } = this;
    const bit = 1 << t;
    const [[ar, ai], [br, bi], [cr, ci], [dr, di]] = m;
    const half = re.length >> 1;
    const low = bit - 1;
    for (let k = 0; k < half; k++) {
      // k with a 0 inserted at bit position t: visits each (i, i|bit) pair once.
      const i = ((k & ~low) << 1) | (k & low);
      if ((i & cmask) !== cmask) continue;
      const j = i | bit;
      const xr = re[i], xi = im[i], yr = re[j], yi = im[j];
      re[i] = ar * xr - ai * xi + br * yr - bi * yi;
      im[i] = ar * xi + ai * xr + br * yi + bi * yr;
      re[j] = cr * xr - ci * xi + dr * yr - di * yi;
      im[j] = cr * xi + ci * xr + dr * yi + di * yr;
    }
  }

  /** Swaps qubits a and b on the amplitudes whose control bits are all 1. */
  swap(a: number, b: number, cmask = 0) {
    const { re, im } = this;
    const ba = 1 << a, bb = 1 << b;
    for (let i = 0; i < re.length; i++) {
      // Visit each pair once: bit a set, bit b clear.
      if (!(i & ba) || i & bb || (i & cmask) !== cmask) continue;
      const j = (i & ~ba) | bb;
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }

  /** General two-qubit unitary; matrix index = bit(a) + 2*bit(b) (little-endian, like Qiskit). */
  apply2(a: number, b: number, m: C[]) {
    const { re, im } = this;
    const ba = 1 << a, bb = 1 << b;
    const mr = new Float64Array(16), mi = new Float64Array(16);
    m.forEach(([x, y], k) => { mr[k] = x; mi[k] = y; });
    const idx = new Int32Array(4), vr = new Float64Array(4), vi = new Float64Array(4);
    const lo = Math.min(a, b), hi = Math.max(a, b);
    const quarter = re.length >> 2;
    for (let k = 0; k < quarter; k++) {
      // Insert zeros at bit positions lo and hi.
      let i = ((k >> lo) << (lo + 1)) | (k & ((1 << lo) - 1));
      i = ((i >> hi) << (hi + 1)) | (i & ((1 << hi) - 1));
      idx[0] = i; idx[1] = i | ba; idx[2] = i | bb; idx[3] = i | ba | bb;
      for (let s = 0; s < 4; s++) { vr[s] = re[idx[s]]; vi[s] = im[idx[s]]; }
      for (let r = 0; r < 4; r++) {
        let sr = 0, si = 0;
        for (let s = 0; s < 4; s++) {
          const x = mr[r * 4 + s], y = mi[r * 4 + s];
          sr += x * vr[s] - y * vi[s];
          si += x * vi[s] + y * vr[s];
        }
        re[idx[r]] = sr;
        im[idx[r]] = si;
      }
    }
  }

  /** Probability that qubit q reads 1. */
  prob1(q: number): number {
    const bit = 1 << q;
    let p = 0;
    for (let i = 0; i < this.re.length; i++) if (i & bit) p += this.re[i] ** 2 + this.im[i] ** 2;
    return p;
  }

  /** Projects qubit q onto |v> and renormalises. */
  project(q: number, v: 0 | 1, prob: number) {
    const bit = 1 << q;
    const k = 1 / Math.sqrt(prob);
    for (let i = 0; i < this.re.length; i++) {
      if (((i & bit) ? 1 : 0) === v) { this.re[i] *= k; this.im[i] *= k; }
      else { this.re[i] = 0; this.im[i] = 0; }
    }
  }

  norm(): number {
    let s = 0;
    for (let i = 0; i < this.re.length; i++) s += this.re[i] ** 2 + this.im[i] ** 2;
    return s;
  }
}

/** Pauli-pair rotation exp(-iθ/2 P⊗P) as a 4x4 matrix. */
function pauliPair(gate: string, th: number): C[] {
  const c = Math.cos(th / 2), s = Math.sin(th / 2);
  const m: C[] = Array.from({ length: 16 }, () => [0, 0] as C);
  if (gate === "rzz") {
    // Parity even -> e^{-iθ/2}, odd -> e^{+iθ/2}
    [0, 1, 1, 0].forEach((odd, k) => (m[k * 5] = cis(odd ? th / 2 : -th / 2)));
    return m;
  }
  for (let k = 0; k < 4; k++) m[k * 5] = [c, 0];
  // X⊗X and Y⊗Y are anti-diagonal; Y⊗Y has signs (-1, +1, +1, -1) reading rows 0..3.
  const sign = gate === "ryy" ? [-1, 1, 1, -1] : [1, 1, 1, 1];
  for (let r = 0; r < 4; r++) m[r * 4 + (3 - r)] = [0, -s * sign[r]];
  return m;
}

const ISWAP: C[] = (() => {
  const m: C[] = Array.from({ length: 16 }, () => [0, 0] as C);
  m[0] = [1, 0]; m[15] = [1, 0]; m[1 * 4 + 2] = [0, 1]; m[2 * 4 + 1] = [0, 1];
  return m;
})();

/** Applies one unitary gate (not measure/reset/barrier) to a state. */
export function applyGate(st: State, op: Op) {
  const { gate, qubits: q, params = [] } = op;
  const m1 = matrix1(gate, params);
  if (m1) return st.apply1(q[0], m1);
  const ctl = CONTROLLED[gate];
  if (ctl) {
    const [nc, base] = ctl;
    let cmask = 0;
    for (let k = 0; k < nc; k++) cmask |= 1 << q[k];
    let m = matrix1(base, gate === "cu" ? params.slice(0, 3) : params)!;
    // cu's 4th parameter is a phase on the controlled branch: e^{iγ}·u(θ,φ,λ).
    if (gate === "cu" && params[3]) m = m.map((x) => cmul(x, cis(params[3]))) as M2;
    return st.apply1(q[nc], m, cmask);
  }
  switch (gate) {
    case "swap":
      return st.swap(q[0], q[1]);
    case "cswap":
    case "fredkin":
      return st.swap(q[1], q[2], 1 << q[0]);
    case "iswap":
      return st.apply2(q[0], q[1], ISWAP);
    case "rxx":
    case "ryy":
    case "rzz":
      return st.apply2(q[0], q[1], pauliPair(gate, params[0]));
  }
  throw new Error(`unsupported gate "${gate}"`);
}

/* ---------------- validation ---------------- */

/**
 * CPU guard for the Workers free plan (~10 ms CPU per request). One unit = one pass of a gate over
 * one amplitude; ~150 gates on 12 qubits (measured ~2-3 ms in Node) fits with room for sampling.
 */
export const LIMITS = { maxQubits: 12, maxOps: 2000, maxClbits: 24, maxBranches: 64, maxShots: 100_000, maxWork: 150 * 4096 };

export function validateCircuit(c: Circuit, maxQubits = LIMITS.maxQubits) {
  if (!Number.isInteger(c.nQubits) || c.nQubits < 1) throw new Error("circuit needs at least 1 qubit");
  if (c.nQubits > maxQubits) throw new Error(`circuit uses ${c.nQubits} qubits; the limit is ${maxQubits}`);
  if (c.nClbits > LIMITS.maxClbits) throw new Error(`at most ${LIMITS.maxClbits} classical bits`);
  if (c.ops.length > LIMITS.maxOps) throw new Error(`at most ${LIMITS.maxOps} operations`);
  c.ops.forEach((op, i) => {
    const spec = GATES[op.gate];
    if (!spec) throw new Error(`op ${i}: unknown gate "${op.gate}"`);
    const [nq, np] = spec;
    if (nq > 0 && op.qubits.length !== nq) throw new Error(`op ${i}: ${op.gate} acts on ${nq} qubit(s), got ${op.qubits.length}`);
    if ((op.params ?? []).length < np) throw new Error(`op ${i}: ${op.gate} needs ${np} parameter(s)`);
    if ((op.params ?? []).some((p) => !Number.isFinite(p))) throw new Error(`op ${i}: parameters must be finite numbers`);
    const seen = new Set<number>();
    for (const x of op.qubits) {
      if (!Number.isInteger(x) || x < 0 || x >= c.nQubits) throw new Error(`op ${i}: qubit ${x} out of range 0..${c.nQubits - 1}`);
      if (seen.has(x)) throw new Error(`op ${i}: qubit ${x} used twice in one gate`);
      seen.add(x);
    }
    if (op.gate === "measure") {
      const cb = op.clbits?.[0];
      if (cb === undefined || !Number.isInteger(cb) || cb < 0 || cb >= c.nClbits) throw new Error(`op ${i}: measure needs a classical bit in 0..${c.nClbits - 1}`);
    }
    for (const b of op.condition?.bits ?? []) if (b < 0 || b >= c.nClbits) throw new Error(`op ${i}: condition bit out of range`);
  });
}

/* ---------------- running ---------------- */

type Branch = { st: State; w: number; cbits: number };

export type RunResult = {
  /** Exact distribution over classical bitstrings (or over all qubits when the circuit has no measure). */
  dist: Map<number, number>;
  nBits: number;
  implicitMeasure: boolean;
  branches: Branch[];
  midCircuit: boolean;
};

/** Index of ops whose measurement can be read from the final state instead of collapsing it. */
function terminalMeasures(ops: Op[]): Set<number> {
  const out = new Set<number>();
  const touched = new Set<number>();
  let conditionalLater = false;
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    if (op.condition) conditionalLater = true;
    if (op.gate === "measure") {
      if (!touched.has(op.qubits[0]) && !conditionalLater) out.add(i);
      continue;
    }
    if (op.gate === "barrier") continue;
    op.qubits.forEach((q) => touched.add(q));
  }
  return out;
}

const condHolds = (cbits: number, cond?: Op["condition"]) => {
  if (!cond) return true;
  let v = 0;
  cond.bits.forEach((b, k) => { if ((cbits >> b) & 1) v |= 1 << k; });
  return v === cond.value;
};

export function run(c: Circuit, opts: { initial?: State; maxBranches?: number; maxWork?: number } = {}): RunResult {
  const maxBranches = opts.maxBranches ?? LIMITS.maxBranches;
  const maxWork = opts.maxWork ?? Infinity;
  let work = 0;
  const terminal = terminalMeasures(c.ops);
  let branches: Branch[] = [{ st: opts.initial ? opts.initial.clone() : new State(c.nQubits), w: 1, cbits: 0 }];
  const finalMap: [number, number][] = []; // [clbit, qubit] read from the final state, in program order
  let midCircuit = false;

  c.ops.forEach((op, i) => {
    if (op.gate === "barrier") return;
    work += branches.length * (1 << c.nQubits);
    if (work > maxWork) {
      throw new Error(`circuit is too large for the CPU budget (gates × 2^qubits; about ${Math.round(maxWork / 4096)} gates at 12 qubits, ${Math.round(maxWork / 1024)} at 10, ${Math.round(maxWork / 256)} at 8): use fewer gates or qubits`);
    }
    if (op.gate === "measure" && terminal.has(i)) {
      finalMap.push([op.clbits![0], op.qubits[0]]);
      return;
    }
    if (op.gate === "measure" || op.gate === "reset") {
      midCircuit = true;
      const q = op.qubits[0];
      const next: Branch[] = [];
      for (const b of branches) {
        if (!condHolds(b.cbits, op.condition)) { next.push(b); continue; }
        const p1 = Math.min(1, Math.max(0, b.st.prob1(q)));
        const outcomes: [0 | 1, number][] = [[0, 1 - p1], [1, p1]];
        const live = outcomes.filter(([, p]) => p > 1e-12);
        live.forEach(([v, p], k) => {
          const st = k === live.length - 1 ? b.st : b.st.clone();
          st.project(q, v, p);
          let cbits = b.cbits;
          if (op.gate === "measure") {
            const cb = op.clbits![0];
            cbits = v ? cbits | (1 << cb) : cbits & ~(1 << cb);
          } else if (v === 1) st.apply1(q, matrix1("x")!);
          next.push({ st, w: b.w * p, cbits });
        });
      }
      if (next.length > maxBranches) {
        throw new Error(`mid-circuit measurements/resets created more than ${maxBranches} branches; move measurements to the end or use fewer`);
      }
      branches = next;
      return;
    }
    for (const b of branches) if (condHolds(b.cbits, op.condition)) applyGate(b.st, op);
  });

  const implicitMeasure = !c.ops.some((o) => o.gate === "measure");
  const nBits = implicitMeasure ? c.nQubits : c.nClbits;
  const dist = new Map<number, number>();
  for (const b of branches) {
    const { re, im } = b.st;
    for (let k = 0; k < re.length; k++) {
      const p = (re[k] ** 2 + im[k] ** 2) * b.w;
      if (p < 1e-15) continue;
      let key: number;
      if (implicitMeasure) key = k;
      else {
        key = b.cbits;
        for (const [cb, q] of finalMap) key = (k >> q) & 1 ? key | (1 << cb) : key & ~(1 << cb);
      }
      dist.set(key, (dist.get(key) ?? 0) + p);
    }
  }
  return { dist, nBits, implicitMeasure, branches, midCircuit };
}

/* ---------------- analysis ---------------- */

/** Seeded PRNG (sfc32 over a splitmix32-expanded seed). Pseudo-random, not cryptographic. */
export function prng(seed: number): () => number {
  let s = seed >>> 0;
  const split = () => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return (z ^ (z >>> 16)) >>> 0;
  };
  let a = split(), b = split(), c = split(), d = split();
  return () => {
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) >>> 0;
    return t / 4294967296;
  };
}

/** Draws `shots` samples from an exact distribution. */
export function sample(dist: Map<number, number>, shots: number, rand: () => number): Map<number, number> {
  const keys = [...dist.keys()].sort((a, b) => a - b);
  const cum = new Float64Array(keys.length);
  let acc = 0;
  keys.forEach((k, i) => { acc += dist.get(k)!; cum[i] = acc; });
  const counts = new Map<number, number>();
  for (let s = 0; s < shots; s++) {
    const r = rand() * acc;
    let lo = 0, hi = keys.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] > r) hi = mid; else lo = mid + 1;
    }
    counts.set(keys[lo], (counts.get(keys[lo]) ?? 0) + 1);
  }
  return counts;
}

export const bitstring = (k: number, n: number) => k.toString(2).padStart(n, "0");

/** Bloch vector of qubit q, averaged over branches (the reduced state is linear in ρ). */
export function bloch(branches: Branch[], q: number): [number, number, number] {
  let x = 0, y = 0, z = 0;
  const bit = 1 << q;
  for (const { st, w } of branches) {
    const { re, im } = st;
    let r01r = 0, r01i = 0, p0 = 0, p1 = 0;
    for (let i = 0; i < re.length; i++) {
      if (i & bit) { p1 += re[i] ** 2 + im[i] ** 2; continue; }
      const j = i | bit;
      p0 += re[i] ** 2 + im[i] ** 2;
      // ρ01 = Σ a_i · conj(a_j)
      r01r += re[i] * re[j] + im[i] * im[j];
      r01i += im[i] * re[j] - re[i] * im[j];
    }
    // ρ = (I + xX + yY + zZ)/2  =>  ρ01 = (x - iy)/2
    x += w * 2 * r01r;
    y += w * -2 * r01i;
    z += w * (p0 - p1);
  }
  return [x, y, z];
}

/** Circuit depth (longest chain of non-barrier operations on shared qubits or classical bits). */
export function depth(c: Circuit): number {
  const qd = new Array<number>(c.nQubits).fill(0);
  const cd = new Array<number>(Math.max(c.nClbits, 1)).fill(0);
  let max = 0;
  for (const op of c.ops) {
    if (op.gate === "barrier") continue;
    const cbs = [...(op.clbits ?? []), ...(op.condition?.bits ?? [])];
    const d = 1 + Math.max(0, ...op.qubits.map((q) => qd[q]), ...cbs.map((b) => cd[b]));
    op.qubits.forEach((q) => (qd[q] = d));
    cbs.forEach((b) => (cd[b] = d));
    max = Math.max(max, d);
  }
  return max;
}

const r6 = (x: number) => {
  const v = Math.round(x * 1e6) / 1e6;
  return Object.is(v, -0) ? 0 : v;
};

export type SimOptions = { shots: number; seed?: number; topN?: number; returnStatevector?: boolean; maxWork?: number };

/** Runs a circuit and builds the full, labelled result object. */
export function simulate(c: Circuit, o: SimOptions) {
  const t0 = Date.now();
  const res = run(c, { maxWork: o.maxWork ?? LIMITS.maxWork });
  const seed = o.seed ?? Math.floor(Math.random() * 2 ** 31);
  const counts = o.shots > 0 ? sample(res.dist, o.shots, prng(seed)) : new Map<number, number>();
  const n = res.nBits;
  const probs = [...res.dist.entries()].sort((a, b) => b[1] - a[1]);
  const topN = o.topN ?? 32;
  const pure = res.branches.length === 1;

  const gateCounts: Record<string, number> = {};
  for (const op of c.ops) gateCounts[op.gate] = (gateCounts[op.gate] ?? 0) + 1;

  const qubits = Array.from({ length: c.nQubits }, (_, q) => {
    const [x, y, z] = bloch(res.branches, q);
    const purity = (1 + x * x + y * y + z * z) / 2;
    return {
      qubit: q,
      p0: r6((1 + z) / 2),
      p1: r6((1 - z) / 2),
      bloch: { x: r6(x), y: r6(y), z: r6(z) },
      purity: r6(purity),
      ...(pure ? { entangled: purity < 1 - 1e-9 } : {}),
    };
  });

  let statevector: [number, number][] | null = null;
  let statevectorNote: string | undefined;
  if (pure && (o.returnStatevector || c.nQubits <= 6)) {
    const { re, im } = res.branches[0].st;
    statevector = Array.from(re, (r, i) => [r6(r), r6(im[i])]);
  } else if (!pure) {
    statevectorNote = "mid-circuit measurement or reset leaves a mixed state; no single statevector exists (per-qubit Bloch vectors describe the mixture)";
  }

  return {
    backend: "tollvex-statevector-simulator",
    noise: "none (ideal)",
    source: "simulator (classical computation, not quantum hardware)",
    qubits_used: c.nQubits,
    clbits: c.nClbits,
    shots: o.shots,
    seed,
    sampling: "counts are pseudo-random samples (seeded sfc32 PRNG) from the exact probabilities below; the same seed gives the same counts",
    bit_order: `bitstrings are written with ${res.implicitMeasure ? "qubit" : "classical bit"} 0 on the right (Qiskit convention)`,
    measured: res.implicitMeasure
      ? "circuit has no measure ops, so all qubits are measured at the end in the computational basis"
      : `${c.nClbits} classical bit(s) as written by the circuit's measure ops`,
    counts: Object.fromEntries([...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => [bitstring(k, n), v])),
    probabilities: Object.fromEntries(probs.slice(0, topN).map(([k, p]) => [bitstring(k, n), r6(p)])),
    nonzero_outcomes: probs.length,
    ...(probs.length > topN ? { probabilities_note: `showing the ${topN} most likely of ${probs.length} outcomes` } : {}),
    qubit_states: qubits,
    entanglement_note: pure
      ? "purity is Tr(ρ²) of each qubit's reduced state: 1 = not entangled with the rest, 0.5 = maximally entangled (the global state is pure)"
      : "the global state is a mixture (mid-circuit measurement/reset), so purity < 1 can come from classical mixing and is not an entanglement test",
    statevector,
    ...(statevector ? { statevector_note: "amplitudes [re, im] of the state just before the final measurements, index = basis state with qubit 0 as least significant bit, rounded to 6 decimals" } : {}),
    ...(statevectorNote ? { statevector_note: statevectorNote } : {}),
    mid_circuit_measurement: res.midCircuit,
    ...(res.midCircuit ? { branches: res.branches.length } : {}),
    depth: depth(c),
    gate_counts: gateCounts,
    cpu_ms: Date.now() - t0,
  };
}
