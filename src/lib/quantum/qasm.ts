import { GATES, type Circuit, type Op } from "./sim";

/*
 * OpenQASM reader for the subset agents actually send: OpenQASM 2.0 (qelib1.inc gates,
 * qreg/creg, measure, reset, barrier, if(creg==n), user `gate` definitions) and the
 * matching OpenQASM 3 forms (qubit[n]/bit[n] declarations, `c[0] = measure q[0];`,
 * stdgates.inc names, physical qubits `$n`).
 */

/* ---------- parameter expressions ---------- */

const FUNCS: Record<string, (x: number) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, exp: Math.exp, ln: Math.log, log: Math.log, sqrt: Math.sqrt,
  asin: Math.asin, acos: Math.acos, atan: Math.atan,
};

export function evalExpr(src: string, vars: Record<string, number> = {}): number {
  const toks = src.match(/\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|[A-Za-z_π][A-Za-z0-9_]*|\*\*|[-+*/^()]/gi) ?? [];
  if (toks.join("") !== src.replace(/\s+/g, "")) throw new Error(`cannot parse expression "${src}"`);
  let i = 0;
  const peek = () => toks[i];
  const expr = (): number => {
    let v = term();
    while (peek() === "+" || peek() === "-") v = toks[i++] === "+" ? v + term() : v - term();
    return v;
  };
  const term = (): number => {
    let v = unary();
    while (peek() === "*" || peek() === "/") v = toks[i++] === "*" ? v * unary() : v / unary();
    return v;
  };
  const unary = (): number => {
    if (peek() === "-") { i++; return -unary(); }
    if (peek() === "+") { i++; return unary(); }
    return power();
  };
  const power = (): number => {
    const b = atom();
    if (peek() === "^" || peek() === "**") { i++; return b ** unary(); }
    return b;
  };
  const atom = (): number => {
    const t = toks[i++];
    if (t === undefined) throw new Error(`unexpected end of expression "${src}"`);
    if (t === "(") {
      const v = expr();
      if (toks[i++] !== ")") throw new Error(`missing ")" in "${src}"`);
      return v;
    }
    if (/^[\d.]/.test(t)) return Number(t);
    if (t === "pi" || t === "π") return Math.PI;
    if (t === "tau" || t === "τ") return 2 * Math.PI;
    if (t === "euler") return Math.E;
    if (FUNCS[t]) {
      if (toks[i++] !== "(") throw new Error(`expected "(" after ${t}`);
      const v = expr();
      if (toks[i++] !== ")") throw new Error(`missing ")" in "${src}"`);
      return FUNCS[t](v);
    }
    if (t in vars) return vars[t];
    throw new Error(`unknown name "${t}" in expression "${src}"`);
  };
  const v = expr();
  if (i !== toks.length) throw new Error(`unexpected "${toks[i]}" in expression "${src}"`);
  if (!Number.isFinite(v)) throw new Error(`expression "${src}" is not a finite number`);
  return v;
}

/** Splits on top-level commas (ignores commas inside parentheses). */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/* ---------- parser ---------- */

type Reg = { offset: number; size: number };
type GateDef = { params: string[]; args: string[]; body: string };

const MAX_EXPANDED_OPS = 5000;
const ALIASES: Record<string, string> = { CX: "cx", U: "u", phase: "p", cphase: "cp", cnot: "cx", toffoli: "ccx", fredkin: "cswap" };

export function parseQasm(src: string, maxQubits = 64): Circuit {
  if (src.length > 200_000) throw new Error("QASM text is longer than 200,000 characters");
  const text = src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
  const qregs = new Map<string, Reg>();
  const cregs = new Map<string, Reg>();
  const defs = new Map<string, GateDef>();
  const ops: Op[] = [];
  let nQ = 0, nC = 0;
  let physical = false;
  const physMap = new Map<number, number>(); // $n -> dense index

  const addQreg = (name: string, size: number) => {
    if (qregs.has(name)) throw new Error(`register "${name}" declared twice`);
    qregs.set(name, { offset: nQ, size });
    nQ += size;
    if (nQ > maxQubits) throw new Error(`circuit declares ${nQ} qubits; the limit is ${maxQubits}`);
  };
  const addCreg = (name: string, size: number) => {
    if (cregs.has(name)) throw new Error(`register "${name}" declared twice`);
    cregs.set(name, { offset: nC, size });
    nC += size;
  };

  /** Resolves `q[2]`, `q` or `$3` to a list of qubit (or clbit) indices. */
  const resolve = (arg: string, regs: Map<string, Reg>, kind: string): number[] => {
    const a = arg.trim();
    const phys = a.match(/^\$(\d+)$/);
    if (phys && kind === "qubit") {
      physical = true;
      const p = Number(phys[1]);
      if (!physMap.has(p)) {
        physMap.set(p, physMap.size);
        if (physMap.size > maxQubits) throw new Error(`circuit uses more than ${maxQubits} qubits`);
      }
      return [physMap.get(p)!];
    }
    const m = a.match(/^([A-Za-z_][A-Za-z0-9_]*)(?:\s*\[\s*(\d+)\s*\])?$/);
    if (!m) throw new Error(`bad ${kind} argument "${a}"`);
    const reg = regs.get(m[1]);
    if (!reg) throw new Error(`unknown ${kind} register "${m[1]}"`);
    if (m[2] === undefined) return Array.from({ length: reg.size }, (_, k) => reg.offset + k);
    const idx = Number(m[2]);
    if (idx >= reg.size) throw new Error(`${a}: index out of range (size ${reg.size})`);
    return [reg.offset + idx];
  };

  /** Emits a gate call, expanding user-defined gates and register broadcasting. */
  const emitGate = (name: string, params: number[], args: number[][], condition: Op["condition"], depth: number) => {
    const width = Math.max(...args.map((a) => a.length));
    for (const a of args) if (a.length !== 1 && a.length !== width) throw new Error(`${name}: registers of different sizes`);
    for (let k = 0; k < width; k++) {
      const qs = args.map((a) => (a.length === 1 ? a[0] : a[k]));
      const def = defs.get(name);
      if (def) {
        if (depth > 20) throw new Error(`gate "${name}" nests too deeply`);
        if (def.params.length !== params.length || def.args.length !== qs.length) throw new Error(`gate "${name}" called with wrong arguments`);
        const vars = Object.fromEntries(def.params.map((p, i) => [p, params[i]]));
        const local = new Map(def.args.map((a, i) => [a, qs[i]]));
        for (const st of def.body.split(";").map((s) => s.trim()).filter(Boolean)) {
          const g = parseCall(st);
          if (g.name === "barrier") continue;
          const sub = g.args.map((a) => {
            if (!local.has(a)) throw new Error(`gate "${name}": unknown argument "${a}"`);
            return [local.get(a)!];
          });
          emitGate(g.name, g.params.map((p) => evalExpr(p, vars)), sub, condition, depth + 1);
        }
        continue;
      }
      const gate = ALIASES[name] ?? name;
      if (!GATES[gate] || gate === "measure" || gate === "reset" || gate === "barrier") throw new Error(`unknown gate "${name}"`);
      ops.push({ gate, qubits: qs, ...(params.length ? { params } : {}), ...(condition ? { condition } : {}) });
      if (ops.length > MAX_EXPANDED_OPS) throw new Error(`circuit expands to more than ${MAX_EXPANDED_OPS} operations`);
    }
  };

  const parseCall = (st: string) => {
    const m = st.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(([^]*)\))?\s*([^()]*)$/);
    if (!m) throw new Error(`cannot parse statement "${st.slice(0, 80)}"`);
    return { name: m[1], params: m[2] !== undefined ? splitTop(m[2]) : [], args: m[3].trim() ? m[3].split(",").map((s) => s.trim()) : [] };
  };

  // Pull out gate definitions first (their bodies contain ';').
  const body = text.replace(/\bgate\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\(([^)]*)\))?\s*([^{]*)\{([^}]*)\}/g, (_, name, ps, as, b) => {
    defs.set(name, {
      params: ps ? ps.split(",").map((s: string) => s.trim()).filter(Boolean) : [],
      args: as.split(",").map((s: string) => s.trim()).filter(Boolean),
      body: b,
    });
    return " ";
  });
  if (/\b(opaque|for|while|def|defcal|cal)\b/.test(body)) throw new Error("opaque gates, loops, subroutines and calibrations are not supported");

  for (const raw of body.split(";")) {
    let st = raw.trim();
    if (!st) continue;
    if (/^OPENQASM\b/i.test(st) || /^include\b/.test(st)) continue;
    let m: RegExpMatchArray | null;
    if ((m = st.match(/^qreg\s+([A-Za-z_]\w*)\s*\[\s*(\d+)\s*\]$/))) { addQreg(m[1], Number(m[2])); continue; }
    if ((m = st.match(/^creg\s+([A-Za-z_]\w*)\s*\[\s*(\d+)\s*\]$/))) { addCreg(m[1], Number(m[2])); continue; }
    if ((m = st.match(/^qubit\s*(?:\[\s*(\d+)\s*\])?\s+([A-Za-z_]\w*)$/))) { addQreg(m[2], Number(m[1] ?? 1)); continue; }
    if ((m = st.match(/^bit\s*(?:\[\s*(\d+)\s*\])?\s+([A-Za-z_]\w*)$/))) { addCreg(m[2], Number(m[1] ?? 1)); continue; }

    let condition: Op["condition"];
    if ((m = st.match(/^if\s*\(\s*([A-Za-z_]\w*)\s*==\s*(\d+)\s*\)\s*([^]*)$/))) {
      const reg = cregs.get(m[1]);
      if (!reg) throw new Error(`if(): unknown classical register "${m[1]}"`);
      condition = { bits: Array.from({ length: reg.size }, (_, k) => reg.offset + k), value: Number(m[2]) };
      st = m[3].trim();
    }

    // measure: QASM 2 `measure q -> c` or QASM 3 `c = measure q`
    let mq: string | undefined, mc: string | undefined;
    if ((m = st.match(/^measure\s+(.+?)\s*->\s*(.+)$/))) { mq = m[1]; mc = m[2]; }
    else if ((m = st.match(/^(.+?)\s*=\s*measure\s+(.+)$/))) { mc = m[1]; mq = m[2]; }
    if (mq !== undefined && mc !== undefined) {
      const qs = resolve(mq, qregs, "qubit");
      const cs = resolve(mc, cregs, "classical bit");
      if (qs.length !== cs.length) throw new Error(`measure: ${mq} and ${mc} have different sizes`);
      qs.forEach((q, k) => ops.push({ gate: "measure", qubits: [q], clbits: [cs[k]], ...(condition ? { condition } : {}) }));
      continue;
    }
    if (/^measure\b/.test(st)) throw new Error(`measure needs a target classical bit: "${st}"`);
    if ((m = st.match(/^reset\s+(.+)$/))) {
      for (const q of resolve(m[1], qregs, "qubit")) ops.push({ gate: "reset", qubits: [q], ...(condition ? { condition } : {}) });
      continue;
    }
    if ((m = st.match(/^barrier\b\s*(.*)$/))) {
      const qs = m[1].trim() ? m[1].split(",").flatMap((a) => resolve(a, qregs, "qubit")) : [];
      ops.push({ gate: "barrier", qubits: qs });
      continue;
    }
    const g = parseCall(st);
    emitGate(g.name, g.params.map((p) => evalExpr(p)), g.args.map((a) => resolve(a, qregs, "qubit")), condition, 0);
  }
  if (physical) {
    if (qregs.size) throw new Error("mixing physical qubits ($n) with qubit registers is not supported");
    nQ = physMap.size;
  }
  for (const op of ops) if (op.gate === "barrier" && op.qubits.length === 0) op.qubits = Array.from({ length: nQ }, (_, k) => k);
  if (nQ === 0) throw new Error("circuit declares no qubits");
  return { nQubits: nQ, nClbits: nC, ops };
}

/* ---------- JSON gate list ---------- */

export function parseJsonOps(list: unknown, nQubits?: number): Circuit {
  if (!Array.isArray(list)) throw new Error("circuit must be an array of {gate, qubits, params?} objects");
  let maxQ = -1, maxC = -1;
  const ops: Op[] = list.map((raw, i) => {
    if (!raw || typeof raw !== "object") throw new Error(`gate ${i}: must be an object`);
    const o = raw as Record<string, unknown>;
    const name = String(o.gate ?? o.name ?? "").trim().toLowerCase();
    const gate = ALIASES[name] ?? name;
    if (!GATES[gate]) throw new Error(`gate ${i}: unknown gate "${name}" (supported: ${Object.keys(GATES).join(", ")})`);
    const qubits = (Array.isArray(o.qubits) ? o.qubits : o.qubit !== undefined ? [o.qubit] : []).map(Number);
    const params = (Array.isArray(o.params) ? o.params : []).map((p) => (typeof p === "number" ? p : evalExpr(String(p))));
    let clbits = Array.isArray(o.clbits) ? o.clbits.map(Number) : o.clbit !== undefined ? [Number(o.clbit)] : undefined;
    if (gate === "measure" && !clbits) clbits = [qubits[0]];
    qubits.forEach((q) => (maxQ = Math.max(maxQ, q)));
    clbits?.forEach((c) => (maxC = Math.max(maxC, c)));
    let condition: Op["condition"];
    if (o.condition && typeof o.condition === "object") {
      const cd = o.condition as Record<string, unknown>;
      const bits = (Array.isArray(cd.clbits) ? cd.clbits : [cd.clbit]).map(Number);
      if (bits.some((b) => !Number.isInteger(b) || b < 0)) throw new Error(`gate ${i}: condition needs clbit(s)`);
      bits.forEach((b) => (maxC = Math.max(maxC, b)));
      condition = { bits, value: Number(cd.value ?? 1) };
    }
    return { gate, qubits, ...(params.length ? { params } : {}), ...(clbits ? { clbits } : {}), ...(condition ? { condition } : {}) };
  });
  const n = nQubits ?? maxQ + 1;
  for (const op of ops) if (op.gate === "barrier" && op.qubits.length === 0) op.qubits = Array.from({ length: n }, (_, k) => k);
  return { nQubits: n, nClbits: maxC + 1, ops };
}

/* ---------- writers ---------- */

const fmt = (x: number) => {
  const r = x / Math.PI;
  for (const d of [1, 2, 3, 4, 6, 8, 16, 32]) {
    const k = Math.round(r * d);
    if (Math.abs(r * d - k) < 1e-12 && k !== 0) {
      const num = k === 1 ? "pi" : k === -1 ? "-pi" : `${k}*pi`;
      return d === 1 ? num : `${num}/${d}`;
    }
  }
  return Number(x.toPrecision(15)).toString();
};

const QASM3_NAMES: Record<string, string> = { u3: "U", u: "U", u1: "p", cu1: "cp", cnot: "cx", toffoli: "ccx", fredkin: "cswap" };

/** OpenQASM 2.0 (qelib1.inc) text for a circuit. */
export function toQasm2(c: Circuit): string {
  // OpenQASM 2 can only condition on a whole register, so single-bit conditions get one register per bit.
  const perBit = c.ops.some((o) => o.condition);
  const lines = ["OPENQASM 2.0;", 'include "qelib1.inc";', `qreg q[${c.nQubits}];`];
  if (perBit) for (let k = 0; k < c.nClbits; k++) lines.push(`creg c${k}[1];`);
  else if (c.nClbits) lines.push(`creg c[${c.nClbits}];`);
  const cb = (k: number) => (perBit ? `c${k}[0]` : `c[${k}]`);
  const extra = new Set(c.ops.map((o) => o.gate).filter((g) => g === "iswap" || g === "ryy"));
  if (extra.has("iswap")) lines.splice(2, 0, "gate iswap a,b { s a; s b; h a; cx a,b; cx b,a; h b; }");
  if (extra.has("ryy")) lines.splice(2, 0, "gate ryy(theta) a,b { rx(pi/2) a; rx(pi/2) b; cx a,b; rz(theta) b; cx a,b; rx(-pi/2) a; rx(-pi/2) b; }");
  for (const op of c.ops) {
    let pre = "";
    if (op.condition) {
      if (op.condition.bits.length !== 1) throw new Error("only single-bit conditions can be written as OpenQASM 2");
      pre = `if(c${op.condition.bits[0]}==${op.condition.value}) `;
    }
    const qs = op.qubits.map((q) => `q[${q}]`).join(",");
    if (op.gate === "measure") lines.push(`${pre}measure q[${op.qubits[0]}] -> ${cb(op.clbits![0])};`);
    else if (op.gate === "barrier") lines.push(`barrier ${qs};`);
    else lines.push(`${pre}${op.gate}${op.params?.length ? `(${op.params.map(fmt).join(",")})` : ""} ${qs};`);
  }
  return lines.join("\n");
}

/** OpenQASM 3 text. With `physical`, qubit k is written as `$physical[k]` (ISA circuits for hardware). */
export function toQasm3(c: Circuit, physical?: number[]): string {
  const lines = ["OPENQASM 3.0;", 'include "stdgates.inc";'];
  if (c.nClbits) lines.push(`bit[${c.nClbits}] c;`);
  if (!physical) lines.push(`qubit[${c.nQubits}] q;`);
  const qn = (k: number) => (physical ? `$${physical[k]}` : `q[${k}]`);
  for (const op of c.ops) {
    if (op.condition) throw new Error("conditioned gates are not supported in this writer");
    const qs = op.qubits.map(qn).join(", ");
    if (op.gate === "measure") lines.push(`c[${op.clbits![0]}] = measure ${qn(op.qubits[0])};`);
    else if (op.gate === "barrier") lines.push(`barrier ${qs};`);
    else if (op.gate === "reset") lines.push(`reset ${qs};`);
    else {
      const name = QASM3_NAMES[op.gate] ?? op.gate;
      lines.push(`${name}${op.params?.length ? `(${op.params.map(fmt).join(", ")})` : ""} ${qs};`);
    }
  }
  return lines.join("\n");
}

/** The circuit as a JSON gate list (the tool input format). */
export const toJsonOps = (c: Circuit) =>
  c.ops.map((o) => ({
    gate: o.gate,
    qubits: o.qubits,
    ...(o.params?.length ? { params: o.params.map((p) => Number(p.toPrecision(15))) } : {}),
    ...(o.clbits ? { clbits: o.clbits } : {}),
    ...(o.condition ? { condition: { clbits: o.condition.bits, value: o.condition.value } } : {}),
  }));
