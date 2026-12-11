import { matrix1, type Circuit, type Op } from "./sim";

/*
 * Minimal transpiler for IBM Heron/Eagle-class backends (ISA gates rz, sx, x, cz or ecr).
 *  1. Rewrite every gate as one-qubit gates + cx (standard textbook identities).
 *  2. Place logical qubit k on position k of a connected chain of physical qubits and
 *     route each cx by swapping along the chain (swap = 3 cx).
 *  3. Turn cx(a,b) into h(b) cz(a,b) h(b) (or the ecr form), merge runs of one-qubit
 *     gates into one 2x2 unitary and write it as rz·sx·rz·sx·rz (ZSX, global phase dropped).
 * The result is checked by simulating both circuits (see verifyTranspile in the tool).
 */

type C = [number, number];
type M2 = [C, C, C, C];

const PI = Math.PI;
const g1 = (gate: string, q: number, params?: number[]): Op => ({ gate, qubits: [q], ...(params ? { params } : {}) });
const cx = (a: number, b: number): Op => ({ gate: "cx", qubits: [a, b] });

/** Step 1: one-qubit gates + cx only. */
export function toCxBasis(ops: Op[]): Op[] {
  const out: Op[] = [];
  const push = (...o: Op[]) => out.push(...o);
  for (const op of ops) {
    if (op.condition) throw new Error("classically conditioned gates are not supported for hardware runs");
    const [a, b, c] = op.qubits;
    const [t = 0, f = 0, l = 0, gm = 0] = op.params ?? [];
    switch (op.gate) {
      case "measure": case "reset": case "barrier":
        push(op); break;
      case "cx": case "cnot":
        push(cx(a, b)); break;
      case "cz":
        push(g1("h", b), cx(a, b), g1("h", b)); break;
      case "cy":
        push(g1("sdg", b), cx(a, b), g1("s", b)); break;
      case "ch":
        push(g1("s", b), g1("h", b), g1("t", b), cx(a, b), g1("tdg", b), g1("h", b), g1("sdg", b)); break;
      case "swap":
        push(cx(a, b), cx(b, a), cx(a, b)); break;
      case "iswap":
        push(g1("s", a), g1("s", b), g1("h", a), cx(a, b), cx(b, a), g1("h", b)); break;
      case "crz":
        push(g1("rz", b, [t / 2]), cx(a, b), g1("rz", b, [-t / 2]), cx(a, b)); break;
      case "cry":
        push(g1("ry", b, [t / 2]), cx(a, b), g1("ry", b, [-t / 2]), cx(a, b)); break;
      case "crx":
        push(g1("p", b, [PI / 2]), cx(a, b), g1("u", b, [-t / 2, 0, 0]), cx(a, b), g1("u", b, [t / 2, -PI / 2, 0])); break;
      case "cp": case "cu1": case "cphase":
        push(g1("p", a, [t / 2]), cx(a, b), g1("p", b, [-t / 2]), cx(a, b), g1("p", b, [t / 2])); break;
      case "csx":
        push(g1("h", b), ...toCxBasis([{ gate: "cp", qubits: [a, b], params: [PI / 2] }]), g1("h", b)); break;
      case "cu3": case "cu": {
        const g = op.gate === "cu" ? gm : 0;
        push(
          g1("p", a, [g]), g1("p", a, [(l + f) / 2]), g1("p", b, [(l - f) / 2]), cx(a, b),
          g1("u", b, [-t / 2, 0, -(f + l) / 2]), cx(a, b), g1("u", b, [t / 2, f, 0]),
        );
        break;
      }
      case "rzz":
        push(cx(a, b), g1("rz", b, [t]), cx(a, b)); break;
      case "rxx":
        push(g1("h", a), g1("h", b), cx(a, b), g1("rz", b, [t]), cx(a, b), g1("h", a), g1("h", b)); break;
      case "ryy":
        push(g1("rx", a, [PI / 2]), g1("rx", b, [PI / 2]), cx(a, b), g1("rz", b, [t]), cx(a, b), g1("rx", a, [-PI / 2]), g1("rx", b, [-PI / 2])); break;
      case "ccx": case "toffoli":
        push(
          g1("h", c), cx(b, c), g1("tdg", c), cx(a, c), g1("t", c), cx(b, c), g1("tdg", c), cx(a, c),
          g1("t", b), g1("t", c), g1("h", c), cx(a, b), g1("t", a), g1("tdg", b), cx(a, b),
        );
        break;
      case "cswap": case "fredkin":
        push(cx(c, b), ...toCxBasis([{ gate: "ccx", qubits: [a, b, c] }]), cx(c, b)); break;
      default:
        if (op.qubits.length === 1 && matrix1(op.gate, op.params)) { push(op); break; }
        throw new Error(`gate "${op.gate}" is not supported for hardware runs (simulator only)`);
    }
  }
  return out;
}

/* ---------- one-qubit synthesis ---------- */

const mul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];
const add = (a: C, b: C): C => [a[0] + b[0], a[1] + b[1]];
/** Matrix product B·A (apply A first). */
const after = (b: M2, a: M2): M2 => [
  add(mul(b[0], a[0]), mul(b[1], a[2])), add(mul(b[0], a[1]), mul(b[1], a[3])),
  add(mul(b[2], a[0]), mul(b[3], a[2])), add(mul(b[2], a[1]), mul(b[3], a[3])),
];
const abs = (z: C) => Math.hypot(z[0], z[1]);
const arg = (z: C) => Math.atan2(z[1], z[0]);
/** Angle wrapped to (-π, π]. */
const wrap = (x: number) => {
  let y = ((x + PI) % (2 * PI) + 2 * PI) % (2 * PI) - PI;
  if (y <= -PI + 1e-12) y += 2 * PI;
  return y;
};
const EPS = 1e-9;

/** u3 angles (θ, φ, λ) of a 2x2 unitary, up to global phase. */
export function zyz(m: M2): [number, number, number] {
  const c = abs(m[0]), s = abs(m[2]);
  const th = 2 * Math.atan2(s, c);
  if (s < EPS) return [0, 0, arg(m[3]) - arg(m[0])];
  if (c < EPS) return [PI, arg(m[2]) - arg([-m[1][0], -m[1][1]]), 0];
  const a = arg(m[0]);
  return [th, arg(m[2]) - a, arg([-m[1][0], -m[1][1]]) - a];
}

/** Writes a 2x2 unitary as rz/sx/x ops on qubit q (circuit order), global phase dropped. */
export function synth1(m: M2, q: number): Op[] {
  const [th, ph, la] = zyz(m);
  const rz = (x: number): Op[] => (Math.abs(wrap(x)) < EPS ? [] : [g1("rz", q, [wrap(x)])]);
  if (Math.abs(th) < EPS) return rz(ph + la);
  if (Math.abs(th - PI / 2) < EPS) return [...rz(la - PI / 2), g1("sx", q), ...rz(ph + PI / 2)];
  if (Math.abs(th - PI) < EPS) return [g1("x", q), ...rz(ph - la + PI)];
  return [...rz(la), g1("sx", q), ...rz(th + PI), g1("sx", q), ...rz(ph + PI)];
}

/* ---------- layout ---------- */

export type Device = {
  nQubits: number;
  edges: [number, number][];
  basis: string[];
  /** Two-qubit error per undirected edge "a-b" (a<b) and readout error per qubit, when known. */
  edgeError?: Map<string, number>;
  readoutError?: Map<number, number>;
};

const ekey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);

/** Lowest-error chain of `n` connected physical qubits (greedy walk with a small backtracking budget). */
export function findChain(dev: Device, n: number): number[] {
  const adj = new Map<number, number[]>();
  for (const [a, b] of dev.edges) {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    if (!adj.get(a)!.includes(b)) adj.get(a)!.push(b);
    if (!adj.get(b)!.includes(a)) adj.get(b)!.push(a);
  }
  const eErr = (a: number, b: number) => dev.edgeError?.get(ekey(a, b)) ?? 0.01;
  const rErr = (q: number) => dev.readoutError?.get(q) ?? 0.02;
  if (n === 1) {
    let best = 0, bs = Infinity;
    for (let q = 0; q < dev.nQubits; q++) if (rErr(q) < bs) { bs = rErr(q); best = q; }
    return [best];
  }
  let best: number[] | null = null, bestScore = Infinity;
  for (const start of adj.keys()) {
    let budget = 300;
    const path = [start];
    const used = new Set(path);
    const dfs = (score: number): void => {
      if (budget-- <= 0 || score >= bestScore) return;
      if (path.length === n) { bestScore = score; best = [...path]; return; }
      const last = path[path.length - 1];
      const next = (adj.get(last) ?? []).filter((x) => !used.has(x)).sort((x, y) => eErr(last, x) + rErr(x) - eErr(last, y) - rErr(y));
      for (const x of next) {
        path.push(x); used.add(x);
        dfs(score + eErr(last, x) + rErr(x));
        path.pop(); used.delete(x);
      }
    };
    dfs(rErr(start));
  }
  if (!best) throw new Error(`no chain of ${n} connected qubits found on this backend`);
  return best;
}

/* ---------- full pipeline ---------- */

export type Transpiled = { circuit: Circuit; physical: number[]; finalLayout: number[]; twoQubitGates: number; swapsInserted: number };

export function transpile(c: Circuit, dev: Device): Transpiled {
  const twoQ = dev.basis.includes("cz") ? "cz" : dev.basis.includes("ecr") ? "ecr" : null;
  if (!twoQ) throw new Error(`backend basis ${dev.basis.join(",")} has neither cz nor ecr`);
  if (!dev.basis.includes("sx") || !dev.basis.includes("rz")) throw new Error("backend basis lacks rz/sx");
  const n = c.nQubits;
  const chain = findChain(dev, n);
  const coupled = new Set(dev.edges.map(([a, b]) => ekey(a, b)));

  // Routing on the chain: pos[logical] = chain position, at[position] = logical.
  const pos = Array.from({ length: n }, (_, k) => k);
  const at = [...pos];
  const routed: Op[] = [];
  let swaps = 0;
  const swapPos = (p: number, r: number) => {
    routed.push(cx(p, r), cx(r, p), cx(p, r));
    const lp = at[p], lr = at[r];
    at[p] = lr; at[r] = lp; pos[lr] = p; pos[lp] = r;
    swaps++;
  };
  for (const op of toCxBasis(c.ops)) {
    if (op.gate === "cx") {
      const [a, b] = op.qubits;
      while (Math.abs(pos[a] - pos[b]) > 1) swapPos(pos[a], pos[a] + Math.sign(pos[b] - pos[a]));
      routed.push(cx(pos[a], pos[b]));
    } else routed.push({ ...op, qubits: op.qubits.map((q) => pos[q]) });
  }

  // Basis translation + one-qubit merging, on chain positions.
  const out: Op[] = [];
  const pending: (M2 | null)[] = new Array(n).fill(null);
  const flush = (p: number) => {
    if (pending[p]) out.push(...synth1(pending[p]!, p));
    pending[p] = null;
  };
  const acc = (p: number, m: M2) => (pending[p] = pending[p] ? after(m, pending[p]!) : m);
  const H = matrix1("h")!;
  let twoQubitGates = 0;
  for (const op of routed) {
    if (op.gate === "cx") {
      const [a, b] = op.qubits;
      if (twoQ === "cz") {
        acc(b, H);
        flush(a); flush(b);
        out.push({ gate: "cz", qubits: [a, b] });
        acc(b, H);
      } else {
        // ECR is directional and needs its own verified decomposition; not written yet.
        throw new Error("ECR-basis backends are not supported yet; choose a CZ-basis (Heron) backend");
      }
      twoQubitGates++;
      if (!coupled.has(ekey(chain[a], chain[b]))) throw new Error("internal routing error: uncoupled pair");
    } else if (op.gate === "measure" || op.gate === "reset" || op.gate === "barrier") {
      op.qubits.forEach(flush);
      out.push(op);
    } else acc(op.qubits[0], matrix1(op.gate, op.params)!);
  }
  for (let p = 0; p < n; p++) flush(p);
  return { circuit: { nQubits: n, nClbits: c.nClbits, ops: out }, physical: chain, finalLayout: [...pos], twoQubitGates, swapsInserted: swaps };
}
