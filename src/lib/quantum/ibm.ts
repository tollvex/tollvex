import { USER_AGENT } from "../net";
import { UpstreamError } from "../tools/shared";

/*
 * IBM Quantum Platform (Qiskit Runtime REST API). IAM bearer token cached per isolate.
 * Keys come from process.env and never appear in outputs or error messages.
 */

const API = "https://quantum.cloud.ibm.com/api/v1";
/** Runtime REST API version header (the docs' newest dated version at the time of writing). */
export const IBM_API_VERSION = "2026-04-15";

let token: { value: string; exp: number } | null = null;

/** Strips anything account-identifying from upstream text. */
const scrub = (s: string) =>
  [process.env.IBM_QUANTUM_CRN, process.env.IBM_QUANTUM_API_KEY, token?.value]
    .filter((x): x is string => !!x && x.length >= 8)
    .reduce((acc, v) => acc.split(v).join("[redacted]"), s)
    .replace(/crn:v1:[^\s"',]+/g, "[instance]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/g, "Bearer [redacted]");

async function bearer(): Promise<string> {
  if (token && Date.now() < token.exp - 5 * 60_000) return token.value;
  const key = process.env.IBM_QUANTUM_API_KEY;
  if (!key) throw new UpstreamError("IBM Quantum is not configured");
  const res = await fetch("https://iam.cloud.ibm.com/identity/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json", "user-agent": USER_AGENT },
    body: `grant_type=${encodeURIComponent("urn:ibm:params:oauth:grant-type:apikey")}&apikey=${encodeURIComponent(key)}`,
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new UpstreamError(`IBM Cloud IAM token request failed (HTTP ${res.status})`);
  const j = (await res.json()) as { access_token: string; expires_in: number };
  token = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return token.value;
}

export async function ibm<T>(path: string, init: { method?: string; body?: unknown; timeoutMs?: number; allow204?: boolean } = {}): Promise<T> {
  const go = async () =>
    fetch(API + path, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${await bearer()}`,
        "service-crn": process.env.IBM_QUANTUM_CRN ?? "",
        "ibm-api-version": IBM_API_VERSION,
        accept: "application/json",
        "user-agent": USER_AGENT,
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
    });
  let res = await go();
  if (res.status === 401) {
    token = null;
    res = await go();
  }
  if (res.status === 204 && init.allow204) return null as T;
  if (!res.ok) {
    const text = scrub((await res.text().catch(() => "")).replace(/\s+/g, " ")).slice(0, 300);
    if (res.status === 404) throw new UpstreamError(`IBM Quantum: not found${text ? ` (${text})` : ""}`);
    throw new UpstreamError(`IBM Quantum returned HTTP ${res.status}${text ? `: ${text}` : ""}`);
  }
  return (await res.json()) as T;
}

export type IbmDevice = {
  name: string;
  status: { name: string; reason?: string };
  qubits: number;
  clops?: { type: string; value: number };
  processor_type?: { family: string; revision: string };
  queue_length: number;
  performance_metrics?: Record<string, { value: number; gate?: string; qubits?: number[] }>;
};

export const listDevices = () => ibm<{ devices: IbmDevice[] }>("/backends").then((r) => r.devices);

export type IbmConfig = {
  backend_name: string;
  n_qubits: number;
  basis_gates: string[];
  supported_instructions?: string[];
  coupling_map: [number, number][];
  max_shots: number;
  max_experiments?: number;
  processor_type?: { family: string; revision: string };
  supported_features?: string[];
  online_date?: string;
  dt?: number;
  quantum_volume?: number | null;
};

type Param = { name: string; value: number; unit?: string; date?: string };
export type IbmProps = {
  last_update_date: string;
  qubits: Param[][];
  gates: { gate: string; qubits: number[]; parameters: Param[] }[];
};

export const backendConfig = (name: string) => ibm<IbmConfig>(`/backends/${encodeURIComponent(name)}/configuration`);
export const backendProps = (name: string) => ibm<IbmProps>(`/backends/${encodeURIComponent(name)}/properties`);

export type Usage = { usage_consumed_seconds: number; usage_limit_seconds: number; usage_limit_reached?: boolean; usage_period?: { start_time: string; end_time: string } };
export const instanceUsage = () => ibm<Usage>("/instances/usage");
export const usageSummary = (u: Usage) => ({
  quantum_seconds_used: u.usage_consumed_seconds,
  quantum_seconds_limit: u.usage_limit_seconds,
  quantum_seconds_left: Math.max(0, u.usage_limit_seconds - u.usage_consumed_seconds),
  limit_reached: !!u.usage_limit_reached,
  period: u.usage_period ? { start: u.usage_period.start_time, end: u.usage_period.end_time } : null,
});

const median = (xs: number[]) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};

/** Per-qubit and per-edge errors plus medians from a properties document. */
export function summariseProps(p: IbmProps) {
  const q = (list: Param[], name: string) => list.find((x) => x.name === name)?.value;
  const readout = new Map<number, number>();
  const t1: number[] = [], t2: number[] = [];
  p.qubits.forEach((list, i) => {
    const r = q(list, "readout_error");
    if (r !== undefined) readout.set(i, r);
    const a = q(list, "T1"), b = q(list, "T2");
    if (a !== undefined) t1.push(a);
    if (b !== undefined) t2.push(b);
  });
  const edgeError = new Map<string, number>();
  const twoQ: number[] = [], sx: number[] = [];
  for (const g of p.gates) {
    const e = g.parameters.find((x) => x.name === "gate_error")?.value;
    if (e === undefined) continue;
    if (g.qubits.length === 2) {
      const [a, b] = g.qubits;
      edgeError.set(a < b ? `${a}-${b}` : `${b}-${a}`, e);
      twoQ.push(e);
    } else if (g.gate === "sx") sx.push(e);
  }
  return {
    readout,
    edgeError,
    medians: {
      t1_us: median(t1),
      t2_us: median(t2),
      readout_error: median([...readout.values()]),
      sx_error: median(sx),
      two_qubit_error: median(twoQ),
    },
  };
}

/** Decodes Sampler V2 results (`results[i].data.<register>.samples` as hex strings) into counts. */
export function decodeSamplerResults(r: unknown): { register: string; num_bits: number; shots: number; counts: Record<string, number> }[] | null {
  const results = (r as { results?: { data?: Record<string, { samples?: string[]; num_bits?: number }> }[] })?.results;
  if (!Array.isArray(results)) return null;
  const out: { register: string; num_bits: number; shots: number; counts: Record<string, number> }[] = [];
  for (const pub of results) {
    for (const [reg, d] of Object.entries(pub.data ?? {})) {
      if (!Array.isArray(d.samples)) continue;
      const nb = d.num_bits ?? 0;
      const counts: Record<string, number> = {};
      for (const h of d.samples) {
        const k = BigInt(h).toString(2).padStart(nb, "0");
        counts[k] = (counts[k] ?? 0) + 1;
      }
      const sorted = Object.fromEntries(Object.entries(counts).sort((a, b) => b[1] - a[1]));
      out.push({ register: reg, num_bits: nb, shots: d.samples.length, counts: sorted });
    }
  }
  return out;
}
