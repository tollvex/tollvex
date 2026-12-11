import "server-only";
import { randomBytes, randomInt } from "node:crypto";
import { getJson, htmlToText, toCsv, UpstreamError, type BuiltinTool } from "./shared";

/*
 * Utilities computed inside Tollvex, with no upstream. Inputs are size-capped:
 * Workers on the free plan get about 10 ms of CPU per request.
 */

const ZERO = BigInt(0);
const computed = { kind: "api" as const, category: "utility", upstream: "Computed" };
const MAX_TEXT = 100_000;

function capText(v: unknown, name = "text", max = MAX_TEXT): string {
  const s = String(v ?? "");
  if (s.length > max) throw new UpstreamError(`${name} is longer than ${max.toLocaleString("en-US")} characters`);
  return s;
}

/* ---------- JSON Schema (common subset) ---------- */

type Schema = {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  enum?: unknown[];
  const?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  format?: string;
  additionalProperties?: boolean | Schema;
};

const jsonType = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);

function validate(v: unknown, s: Schema, path: string, errors: string[]) {
  if (errors.length >= 50) return;
  if (s.type) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    const t = jsonType(v);
    if (!types.some((x) => x === t || (x === "number" && t === "integer"))) {
      errors.push(`${path}: expected ${types.join(" or ")}, got ${t}`);
      return;
    }
  }
  if (s.enum && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) errors.push(`${path}: must be one of ${JSON.stringify(s.enum)}`);
  if (s.const !== undefined && JSON.stringify(s.const) !== JSON.stringify(v)) errors.push(`${path}: must equal ${JSON.stringify(s.const)}`);
  if (typeof v === "number") {
    if (s.minimum !== undefined && v < s.minimum) errors.push(`${path}: must be >= ${s.minimum}`);
    if (s.maximum !== undefined && v > s.maximum) errors.push(`${path}: must be <= ${s.maximum}`);
  }
  if (typeof v === "string") {
    if (s.minLength !== undefined && v.length < s.minLength) errors.push(`${path}: shorter than ${s.minLength}`);
    if (s.maxLength !== undefined && v.length > s.maxLength) errors.push(`${path}: longer than ${s.maxLength}`);
    if (s.pattern && !new RegExp(s.pattern, "u").test(v)) errors.push(`${path}: does not match /${s.pattern}/`);
    if (s.format === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) errors.push(`${path}: not an email`);
    if (s.format === "date-time" && Number.isNaN(Date.parse(v))) errors.push(`${path}: not a date-time`);
    if (s.format === "uri" && !/^[a-z][a-z0-9+.-]*:/i.test(v)) errors.push(`${path}: not a URI`);
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) errors.push(`${path}: fewer than ${s.minItems} items`);
    if (s.maxItems !== undefined && v.length > s.maxItems) errors.push(`${path}: more than ${s.maxItems} items`);
    if (s.items) v.forEach((x, i) => validate(x, s.items!, `${path}[${i}]`, errors));
  }
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    for (const r of s.required ?? []) if (!(r in o)) errors.push(`${path}: missing required "${r}"`);
    for (const [k, sub] of Object.entries(s.properties ?? {})) if (k in o) validate(o[k], sub, `${path}.${k}`, errors);
    if (s.additionalProperties !== undefined && s.additionalProperties !== true) {
      for (const k of Object.keys(o)) {
        if (s.properties && k in s.properties) continue;
        if (s.additionalProperties === false) errors.push(`${path}: unexpected property "${k}"`);
        else validate(o[k], s.additionalProperties, `${path}.${k}`, errors);
      }
    }
  }
}

/* ---------- path extraction: a.b[0].c, items[*].name ---------- */

function extract(root: unknown, path: string): unknown[] {
  const tokens = path
    .replace(/^\$\.?/, "")
    .match(/[^.[\]]+|\[(\d+|\*|"[^"]*"|'[^']*')\]/g);
  let current: unknown[] = [root];
  for (const raw of tokens ?? []) {
    const t = raw.startsWith("[") ? raw.slice(1, -1).replace(/^["']|["']$/g, "") : raw;
    const next: unknown[] = [];
    for (const c of current) {
      if (c === null || typeof c !== "object") continue;
      if (t === "*") next.push(...(Array.isArray(c) ? c : Object.values(c)));
      else if (Array.isArray(c) && /^-?\d+$/.test(t)) {
        const i = Number(t) < 0 ? c.length + Number(t) : Number(t);
        if (i in c) next.push(c[i]);
      } else if (t in (c as object)) next.push((c as Record<string, unknown>)[t]);
    }
    current = next;
  }
  return current;
}

/* ---------- markdown (escaped, no raw HTML) ---------- */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function mdInline(s: string): string {
  const codes: string[] = [];
  let out = esc(s).replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(`<code>${c}</code>`) - 1}\u0000`);
  out = out
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, '<img src="$2" alt="$1">')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+|\/[^\s)]*|#[^\s)]*)\)/g, '<a href="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_, a, b) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>");
  return out.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const html: string[] = [];
  let para: string[] = [];
  let list: { tag: "ul" | "ol"; items: string[] } | null = null;
  const flushPara = () => {
    if (para.length) html.push(`<p>${mdInline(para.join(" "))}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) html.push(`<${list.tag}>${list.items.map((i) => `<li>${mdInline(i)}</li>`).join("")}</${list.tag}>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^```\s*([\w-]*)/);
    if (fence) {
      flushPara();
      flushList();
      const code: string[] = [];
      while (++i < lines.length && !/^```/.test(lines[i])) code.push(lines[i]);
      html.push(`<pre><code${fence[1] ? ` class="language-${esc(fence[1])}"` : ""}>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    const ul = line.match(/^\s*[-*+]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    const quote = line.match(/^>\s?(.*)$/);
    if (!line.trim()) {
      flushPara();
      flushList();
    } else if (h) {
      flushPara();
      flushList();
      html.push(`<h${h[1].length}>${mdInline(h[2])}</h${h[1].length}>`);
    } else if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flushPara();
      flushList();
      html.push("<hr>");
    } else if (ul || ol) {
      flushPara();
      const tag = ul ? "ul" : "ol";
      if (!list || list.tag !== tag) {
        flushList();
        list = { tag, items: [] };
      }
      list.items.push((ul ?? ol)![1]);
    } else if (quote) {
      flushPara();
      flushList();
      html.push(`<blockquote>${mdInline(quote[1])}</blockquote>`);
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return html.join("\n");
}

/* ---------- cron ---------- */

const CRON_NAMES: Record<string, Record<string, number>> = {
  month: { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 },
  dow: { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 },
};
const MACROS: Record<string, string> = { "@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *", "@monthly": "0 0 1 * *", "@weekly": "0 0 * * 0", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@hourly": "0 * * * *" };

function cronField(expr: string, min: number, max: number, names?: Record<string, number>): Set<number> {
  const out = new Set<number>();
  for (const part of expr.toLowerCase().split(",")) {
    const [range, stepRaw] = part.split("/");
    const step = stepRaw ? Number(stepRaw) : 1;
    if (!Number.isInteger(step) || step < 1) throw new UpstreamError(`bad step in "${part}"`);
    const val = (s: string) => {
      const n = names && s in names ? names[s] : Number(s);
      if (!Number.isInteger(n) || n < min || n > max + (names === CRON_NAMES.dow ? 1 : 0)) throw new UpstreamError(`"${s}" is out of range ${min}-${max}`);
      return n;
    };
    let lo: number, hi: number;
    if (range === "*") [lo, hi] = [min, max];
    else if (range.includes("-")) [lo, hi] = range.split("-").map(val) as [number, number];
    else [lo, hi] = [val(range), stepRaw ? max : val(range)];
    for (let i = lo; i <= hi; i += step) out.add(names === CRON_NAMES.dow && i === 7 ? 0 : i);
  }
  return out;
}

function parseCron(expr: string) {
  const e = MACROS[expr.trim().toLowerCase()] ?? expr.trim();
  const f = e.split(/\s+/);
  if (f.length !== 5) throw new UpstreamError("cron needs 5 fields: minute hour day-of-month month day-of-week");
  return {
    minute: cronField(f[0], 0, 59),
    hour: cronField(f[1], 0, 23),
    dom: cronField(f[2], 1, 31),
    month: cronField(f[3], 1, 12, CRON_NAMES.month),
    dow: cronField(f[4], 0, 6, CRON_NAMES.dow),
    domStar: f[2] === "*",
    dowStar: f[4] === "*",
  };
}

/** Wall-clock parts of an instant in a time zone. */
function parts(d: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", weekday: "short", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, dow: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday) };
}

function nextRuns(expr: string, tz: string, from: Date, count: number): string[] {
  const c = parseCron(expr);
  const dayOk = (p: ReturnType<typeof parts>) => {
    const dom = c.dom.has(p.d);
    const dow = c.dow.has(p.dow);
    // Standard cron: if both are restricted, either may match.
    return c.domStar && c.dowStar ? true : c.domStar ? dow : c.dowStar ? dom : dom || dow;
  };
  const out: string[] = [];
  let t = new Date(Math.floor(from.getTime() / 60_000) * 60_000 + 60_000);
  const limit = from.getTime() + 5 * 366 * 86_400_000;
  while (out.length < count && t.getTime() < limit) {
    const p = parts(t, tz);
    // Skip whole days, then hours, that cannot match: far fewer steps than minute by minute.
    if (!c.month.has(p.mo) || !dayOk(p)) {
      t = new Date(t.getTime() + ((23 - p.h) * 60 + (60 - p.mi)) * 60_000);
      continue;
    }
    if (!c.hour.has(p.h)) {
      t = new Date(t.getTime() + (60 - p.mi) * 60_000);
      continue;
    }
    if (c.minute.has(p.mi)) out.push(t.toISOString());
    t = new Date(t.getTime() + 60_000);
  }
  return out;
}

/* ---------- math expressions (no eval) ---------- */

const FUNCS: Record<string, (...a: number[]) => number> = {
  sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil,
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  ln: Math.log, log: Math.log10, log2: Math.log2, exp: Math.exp, min: Math.min, max: Math.max, pow: Math.pow,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E, tau: 2 * Math.PI };

function evaluate(src: string, vars: Record<string, number>): number {
  const s = src.replace(/\s+/g, "");
  let i = 0;
  const peek = () => s[i];
  const fail = (msg: string): never => {
    throw new UpstreamError(`${msg} at position ${i + 1}`);
  };
  function expr(): number {
    let v = term();
    while (peek() === "+" || peek() === "-") v = s[i++] === "+" ? v + term() : v - term();
    return v;
  }
  function term(): number {
    let v = factor();
    while (peek() === "*" || peek() === "/" || peek() === "%") {
      const op = s[i++];
      const r = factor();
      v = op === "*" ? v * r : op === "/" ? v / r : v % r;
    }
    return v;
  }
  function factor(): number {
    const base = unary();
    if (peek() === "^") {
      i++;
      return base ** factor(); // right-associative
    }
    return base;
  }
  function unary(): number {
    if (peek() === "-") return i++, -unary();
    if (peek() === "+") return i++, unary();
    return postfix(primary());
  }
  function postfix(v: number): number {
    while (peek() === "!") {
      i++;
      if (!Number.isInteger(v) || v < 0 || v > 170) fail("factorial needs an integer 0-170");
      let f = 1;
      for (let k = 2; k <= v; k++) f *= k;
      v = f;
    }
    return v;
  }
  function primary(): number {
    if (peek() === "(") {
      i++;
      const v = expr();
      if (s[i++] !== ")") fail("missing )");
      return v;
    }
    const num = s.slice(i).match(/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i);
    if (num) {
      i += num[0].length;
      return Number(num[0]);
    }
    const id = s.slice(i).match(/^[a-z_][a-z0-9_]*/i);
    if (id) {
      i += id[0].length;
      const name = id[0].toLowerCase();
      if (peek() === "(") {
        const fn = FUNCS[name] ?? fail(`unknown function ${name}`);
        i++;
        const args = [expr()];
        while (peek() === ",") {
          i++;
          args.push(expr());
        }
        if (s[i++] !== ")") fail("missing )");
        return fn(...args);
      }
      if (name in vars) return vars[name];
      if (name in CONSTS) return CONSTS[name];
      return fail(`unknown name ${id[0]}`);
    }
    return fail(peek() ? `unexpected "${peek()}"` : "unexpected end");
  }
  const v = expr();
  if (i < s.length) fail(`unexpected "${s[i]}"`);
  return v;
}

/* ---------- IPv4 ---------- */

const ipToInt = (ip: string) => {
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) throw new UpstreamError(`"${ip}" is not an IPv4 address`);
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
};
const intToIp = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");

/* ---------- colors ---------- */

function parseColor(c: string): [number, number, number] {
  const s = c.trim().toLowerCase();
  let m = s.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (m) {
    const h = m[1].length === 3 ? m[1].split("").map((x) => x + x).join("") : m[1];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
  }
  m = s.match(/^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/);
  if (m) return [+m[1], +m[2], +m[3]].map((x) => Math.min(255, x)) as [number, number, number];
  m = s.match(/^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/);
  if (m) {
    const [h, sat, l] = [+m[1] / 360, +m[2] / 100, +m[3] / 100];
    const f = (n: number) => {
      const k = (n + h * 12) % 12;
      const a = sat * Math.min(l, 1 - l);
      return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return [f(0), f(8), f(4)];
  }
  throw new UpstreamError(`cannot read color "${c}" (use #hex, rgb() or hsl())`);
}

const luminance = ([r, g, b]: number[]) => {
  const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};

function toHsl([r, g, b]: number[]) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
    h *= 60;
  }
  return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}

/* ---------- semver ---------- */

type SV = { major: number; minor: number; patch: number; pre: string[] };
function parseSemver(v: string): SV {
  const m = v.trim().replace(/^[=v]+/, "").match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  if (!m) throw new UpstreamError(`"${v}" is not a semantic version`);
  return { major: +m[1], minor: +(m[2] ?? 0), patch: +(m[3] ?? 0), pre: m[4] ? m[4].split(".") : [] };
}
function cmpSemver(a: SV, b: SV): number {
  for (const k of ["major", "minor", "patch"] as const) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  if (!a.pre.length || !b.pre.length) return a.pre.length ? -1 : b.pre.length ? 1 : 0;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return +x < +y ? -1 : 1;
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}
/** npm-style ranges: ^, ~, comparators, x-ranges, hyphen ranges and ||. */
function satisfies(version: string, range: string): boolean {
  const v = parseSemver(version);
  return range.split("||").some((alt) => {
    const a = alt.trim();
    if (!a || a === "*" || a.toLowerCase() === "x") return v.pre.length === 0;
    const hyphen = a.match(/^(\S+)\s+-\s+(\S+)$/);
    const comps = hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : a.split(/\s+/);
    // npm rule: a pre-release matches only if some comparator names a pre-release of the same x.y.z.
    if (v.pre.length && !comps.some((c) => c.includes("-") && cmpSemver({ ...parseSemver(c.replace(/^[\^~<>=]+/, "")), pre: [] }, { ...v, pre: [] }) === 0)) return false;
    return comps.every((c) => {
      const m = c.match(/^(\^|~|>=|<=|>|<|=)?\s*v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(-[0-9A-Za-z.-]+)?$/);
      if (!m) throw new UpstreamError(`cannot read range "${c}"`);
      const [, op = "", M, mi, p, pre = ""] = m;
      const wild = (x?: string) => x === undefined || /^[xX*]$/.test(x);
      const base = parseSemver(`${wild(M) ? 0 : M}.${wild(mi) ? 0 : mi}.${wild(p) ? 0 : p}${pre}`);
      const cmp = cmpSemver(v, base);
      if (op === "^" || op === "~" || (!op && (wild(mi) || wild(p)))) {
        let upper: SV;
        if (op === "~") upper = wild(mi) ? { ...base, major: base.major + 1, minor: 0, patch: 0, pre: [] } : { ...base, minor: base.minor + 1, patch: 0, pre: [] };
        else if (op === "^") upper = base.major > 0 || wild(mi) ? { major: base.major + 1, minor: 0, patch: 0, pre: [] } : base.minor > 0 || wild(p) ? { major: 0, minor: base.minor + 1, patch: 0, pre: [] } : { major: 0, minor: 0, patch: base.patch + 1, pre: [] };
        else upper = wild(mi) ? { major: base.major + 1, minor: 0, patch: 0, pre: [] } : { ...base, minor: base.minor + 1, patch: 0, pre: [] };
        return cmp >= 0 && cmpSemver(v, upper) < 0;
      }
      return op === ">" ? cmp > 0 : op === ">=" ? cmp >= 0 : op === "<" ? cmp < 0 : op === "<=" ? cmp <= 0 : cmp === 0;
    });
  });
}

/* ---------- CSV ---------- */

function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) {
      row.push(field);
      field = "";
    }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c !== ""));
}

/* ---------- line diff (LCS) ---------- */

function lineDiff(a: string[], b: string[]) {
  const n = a.length;
  const m = b.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops: { op: " " | "-" | "+"; line: string }[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ op: " ", line: a[i] });
      i++;
      j++;
    }
    else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push({ op: "-", line: a[i++] });
    else ops.push({ op: "+", line: b[j++] });
  }
  while (i < n) ops.push({ op: "-", line: a[i++] });
  while (j < m) ops.push({ op: "+", line: b[j++] });
  return ops;
}

/* ---------- text cases ---------- */

const words = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);

const cap = (w: string) => w[0].toUpperCase() + w.slice(1).toLowerCase();

export const LOCAL_TOOLS: BuiltinTool[] = [
  {
    ...computed,
    slug: "json.validate",
    name: "JSON validator",
    summary: "Check that text is valid JSON, optionally against a JSON Schema; get errors with paths, pretty and minified output.",
    description: "Supports the common JSON Schema keywords: type, properties, required, items, enum, const, minimum/maximum, minLength/maxLength, minItems/maxItems, pattern, format (email, date-time, uri), additionalProperties.",
    inputSchema: {
      type: "object",
      properties: { json: { type: "string", description: "The JSON text" }, schema: { type: "object", description: "Optional JSON Schema" } },
      required: ["json"],
    },
    example: { json: '{"name":"Ada","age":"36"}', schema: { type: "object", required: ["name", "age"], properties: { name: { type: "string" }, age: { type: "integer" } } } },
    async run({ json, schema }) {
      const text = capText(json, "json");
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const pos = Number(msg.match(/position (\d+)/)?.[1]);
        const line = Number.isFinite(pos) ? text.slice(0, pos).split("\n").length : null;
        return { valid_json: false, error: msg, line };
      }
      const errors: string[] = [];
      if (schema) validate(value, schema as Schema, "$", errors);
      return {
        valid_json: true,
        valid_schema: schema ? errors.length === 0 : null,
        errors,
        type: jsonType(value),
        pretty: JSON.stringify(value, null, 2).slice(0, 20_000),
        minified: JSON.stringify(value).slice(0, 20_000),
      };
    },
  },
  {
    ...computed,
    slug: "json.extract",
    name: "JSON path extract",
    summary: "Pull values out of a JSON document with a path like data.items[0].name or items[*].id.",
    description: "Dot and bracket paths, [*] wildcards and negative indexes ([-1] is the last item).",
    inputSchema: {
      type: "object",
      properties: { json: { type: "string", description: "JSON text" }, paths: { type: "array", description: 'e.g. ["user.name","items[*].id"]' } },
      required: ["json", "paths"],
    },
    example: { json: '{"items":[{"id":1,"tags":["a"]},{"id":2,"tags":["b","c"]}]}', paths: ["items[*].id", "items[-1].tags"] },
    async run({ json, paths }) {
      let root: unknown;
      try {
        root = JSON.parse(capText(json, "json"));
      } catch (e) {
        throw new UpstreamError(`invalid JSON: ${e instanceof Error ? e.message : e}`);
      }
      const out: Record<string, unknown> = {};
      for (const p of (paths as unknown[]).slice(0, 50).map(String)) {
        const hits = extract(root, p);
        out[p] = p.includes("*") ? hits : (hits[0] ?? null);
      }
      return { results: out };
    },
  },
  {
    ...computed,
    slug: "regex.test",
    name: "Regex tester",
    summary: "Run a JavaScript regular expression on text: matches, capture groups, positions, and an optional replace.",
    description: "Flags g, i, m, s, u, y. Pattern up to 500 characters, text up to 20,000.",
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        text: { type: "string" },
        flags: { type: "string", default: "g" },
        replace: { type: "string", description: "Optional replacement ($1, $<name>)" },
      },
      required: ["pattern", "text"],
    },
    example: { pattern: "(\\w+)@(\\w+)\\.com", text: "ada@example.com, bob@test.com", flags: "g", replace: "$1 at $2" },
    async run({ pattern, text, flags, replace }) {
      const p = capText(pattern, "pattern", 500);
      const t = capText(text, "text", 20_000);
      const f = String(flags ?? "");
      if (/[^gimsuyd]/.test(f)) throw new UpstreamError("flags may only contain g i m s u y d");
      let re: RegExp;
      try {
        re = new RegExp(p, f.includes("g") ? f : f + "g");
      } catch (e) {
        throw new UpstreamError(`invalid regex: ${e instanceof Error ? e.message : e}`);
      }
      const matches = [];
      for (const m of t.matchAll(re)) {
        matches.push({ match: m[0], index: m.index, groups: m.slice(1), named: m.groups ?? null });
        if (matches.length >= 200 || !f.includes("g")) break;
      }
      return {
        matched: matches.length > 0,
        count: matches.length,
        matches,
        ...(replace !== undefined ? { replaced: t.replace(new RegExp(p, f), String(replace)) } : {}),
      };
    },
  },
  {
    ...computed,
    slug: "markdown.to_html",
    name: "Markdown to HTML",
    summary: "Convert Markdown to safe HTML: headings, lists, links, emphasis, code blocks, quotes.",
    description: "Raw HTML in the input is escaped, so the output is safe to embed. Links are limited to http(s), mailto, relative and anchors.",
    inputSchema: { type: "object", properties: { markdown: { type: "string" } }, required: ["markdown"] },
    example: { markdown: "# Title\n\nSome **bold** text and a [link](https://tollvex.com).\n\n- one\n- two" },
    async run({ markdown }) {
      return { html: markdownToHtml(capText(markdown, "markdown")) };
    },
  },
  {
    ...computed,
    slug: "html.to_text",
    name: "HTML to text",
    summary: "Strip HTML down to readable text, and list the links it contains.",
    description: "For HTML you already have. To fetch a page first, use web.read.",
    inputSchema: { type: "object", properties: { html: { type: "string" } }, required: ["html"] },
    example: { html: '<h1>Hello</h1><p>Read <a href="https://tollvex.com">the docs</a>.</p>' },
    async run({ html }) {
      const h = capText(html, "html", 500_000);
      const { title, text } = htmlToText(h);
      const links = [...h.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].slice(0, 200).map((m) => ({ href: m[1], text: htmlToText(m[2]).text }));
      return { title: title || null, text, links };
    },
  },
  {
    ...computed,
    slug: "cron.next",
    name: "Cron schedule",
    summary: "Next run times of a cron expression in any time zone, to check a schedule before you deploy it.",
    description: "Standard 5-field cron (minute hour day-of-month month day-of-week) with ranges, lists, steps, names and @daily-style macros.",
    inputSchema: {
      type: "object",
      properties: {
        expression: { type: "string", description: 'e.g. "*/15 9-17 * * mon-fri"' },
        timezone: { type: "string", default: "UTC" },
        count: { type: "integer", minimum: 1, maximum: 20, default: 5 },
        from: { type: "string", description: "ISO time to start from, default now" },
      },
      required: ["expression"],
    },
    example: { expression: "30 9 * * mon-fri", timezone: "America/New_York", count: 3 },
    async run({ expression, timezone, count, from }) {
      const tz = String(timezone);
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
      } catch {
        throw new UpstreamError(`unknown time zone "${tz}"`);
      }
      const start = from ? new Date(String(from)) : new Date();
      if (Number.isNaN(start.getTime())) throw new UpstreamError("from is not a valid time");
      const runs = nextRuns(String(expression), tz, start, Number(count));
      const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short" });
      return { expression, timezone: tz, runs: runs.map((r) => ({ utc: r, local: fmt.format(new Date(r)) })) };
    },
  },
  {
    ...computed,
    slug: "uuid.generate",
    name: "UUID generator",
    summary: "Generate UUIDs: random v4, or time-ordered v7 for database keys.",
    description: "Cryptographically random. v7 sorts by creation time.",
    inputSchema: {
      type: "object",
      properties: { version: { type: "integer", enum: [4, 7], default: 4 }, count: { type: "integer", minimum: 1, maximum: 100, default: 1 } },
    },
    example: { version: 7, count: 3 },
    async run({ version, count }) {
      const v7 = () => {
        const b = randomBytes(16);
        const ts = BigInt(Date.now());
        for (let i = 0; i < 6; i++) b[i] = Number((ts >> BigInt(8 * (5 - i))) & BigInt(255));
        b[6] = (b[6] & 0x0f) | 0x70;
        b[8] = (b[8] & 0x3f) | 0x80;
        const h = b.toString("hex");
        return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      };
      return { version, uuids: Array.from({ length: Number(count) }, () => (Number(version) === 7 ? v7() : crypto.randomUUID())) };
    },
  },
  {
    ...computed,
    slug: "base64.convert",
    name: "Base64 encode/decode",
    summary: "Encode text to Base64 (standard or URL-safe), or decode Base64 back to text.",
    description: "UTF-8 text in and out. Decoding accepts both alphabets and missing padding.",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string" }, mode: { type: "string", enum: ["encode", "decode"], default: "encode" }, url_safe: { type: "boolean", default: false } },
      required: ["text"],
    },
    example: { text: "Hello, Tollvex!", mode: "encode" },
    async run({ text, mode, url_safe }) {
      const t = capText(text);
      if (mode === "decode") {
        const clean = t.trim().replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, "");
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) throw new UpstreamError("not valid Base64");
        const buf = Buffer.from(clean, "base64");
        const out = buf.toString("utf8");
        return { text: out, bytes: buf.length, valid_utf8: Buffer.from(out, "utf8").equals(buf) };
      }
      const b64 = Buffer.from(t, "utf8").toString(url_safe ? "base64url" : "base64");
      return { base64: b64, bytes: Buffer.byteLength(t, "utf8") };
    },
  },
  {
    ...computed,
    slug: "url.parse",
    name: "URL parser",
    summary: "Split a URL into protocol, host, path, query parameters and fragment; normalise it.",
    description: "Query parameters come back as an object (repeated keys as arrays). Tracking parameters (utm_*, fbclid, gclid) are listed and removed in `clean`.",
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    example: { url: "https://Example.com:443/a/b/../c?q=agents&utm_source=x&tag=1&tag=2#top" },
    async run({ url }) {
      let u: URL;
      try {
        u = new URL(String(url));
      } catch {
        throw new UpstreamError("not a valid absolute URL");
      }
      const query: Record<string, string | string[]> = {};
      for (const [k, v] of u.searchParams) query[k] = k in query ? [...[query[k]].flat(), v] : v;
      const tracking = [...u.searchParams.keys()].filter((k) => /^(utm_|fbclid$|gclid$|mc_eid$|ref_src$|yclid$|msclkid$)/i.test(k));
      const clean = new URL(u.toString());
      tracking.forEach((k) => clean.searchParams.delete(k));
      return {
        normalized: u.toString(),
        clean: clean.toString(),
        protocol: u.protocol.replace(/:$/, ""),
        username: u.username || null,
        host: u.hostname,
        port: u.port || null,
        origin: u.origin,
        path: u.pathname,
        segments: u.pathname.split("/").filter(Boolean),
        query,
        tracking_params: tracking,
        fragment: u.hash.replace(/^#/, "") || null,
      };
    },
  },
  {
    ...computed,
    slug: "jwt.decode",
    name: "JWT decoder",
    summary: "Decode a JSON Web Token's header and claims, with issued/expiry times in plain dates. Does not verify the signature.",
    description: "For inspecting tokens. The signature is NOT checked, so never trust the claims for access decisions based on this alone.",
    inputSchema: { type: "object", properties: { token: { type: "string" } }, required: ["token"] },
    example: { token: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMiLCJuYW1lIjoiQWRhIiwiaWF0IjoxNzAwMDAwMDAwLCJleHAiOjE3MDAwMDM2MDB9.c2lnbmF0dXJl" },
    async run({ token }) {
      const parts = String(token).trim().replace(/^Bearer\s+/i, "").split(".");
      if (parts.length < 2) throw new UpstreamError("a JWT has three dot-separated parts");
      const dec = (s: string, what: string) => {
        try {
          return JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
        } catch {
          throw new UpstreamError(`the ${what} is not Base64URL-encoded JSON`);
        }
      };
      const header = dec(parts[0], "header");
      const payload = dec(parts[1], "payload");
      const time = (v: unknown) => (typeof v === "number" ? new Date(v * 1000).toISOString() : null);
      const now = Date.now() / 1000;
      return {
        header,
        payload,
        issued_at: time(payload.iat),
        not_before: time(payload.nbf),
        expires_at: time(payload.exp),
        expired: typeof payload.exp === "number" ? payload.exp < now : null,
        signature_verified: false,
      };
    },
  },
  {
    ...computed,
    slug: "date.calc",
    name: "Date calculator",
    summary: "Days, weeks and business days between two dates, or a date plus/minus a duration.",
    description: "Dates as YYYY-MM-DD or ISO times. Business days skip Saturdays and Sundays (not holidays; see holidays.list).",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", description: "Start date, default today (UTC)" },
        to: { type: "string", description: "End date: give this to get the difference" },
        add: { type: "object", description: 'Duration to add, e.g. {"days": 30, "months": 1}; negative values subtract' },
      },
    },
    example: { from: "2026-01-01", to: "2026-12-25" },
    async run({ from, to, add }) {
      const parse = (s: unknown, name: string) => {
        const d = s ? new Date(/^\d{4}-\d{2}-\d{2}$/.test(String(s)) ? `${s}T00:00:00Z` : String(s)) : new Date(new Date().toISOString().slice(0, 10) + "T00:00:00Z");
        if (Number.isNaN(d.getTime())) throw new UpstreamError(`${name} is not a valid date`);
        return d;
      };
      const a = parse(from, "from");
      if (add) {
        const d = add as Record<string, number>;
        const r = new Date(a);
        r.setUTCFullYear(r.getUTCFullYear() + (d.years ?? 0), r.getUTCMonth() + (d.months ?? 0), r.getUTCDate() + (d.days ?? 0) + 7 * (d.weeks ?? 0));
        r.setUTCHours(r.getUTCHours() + (d.hours ?? 0), r.getUTCMinutes() + (d.minutes ?? 0));
        return { from: a.toISOString(), add, result: r.toISOString(), result_date: r.toISOString().slice(0, 10), weekday: r.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }) };
      }
      if (!to) throw new UpstreamError("give `to` for a difference or `add` for a new date");
      const b = parse(to, "to");
      const ms = b.getTime() - a.getTime();
      const days = Math.round(ms / 86_400_000);
      let business = 0;
      const sign = days < 0 ? -1 : 1;
      const total = Math.abs(days);
      if (total <= 40_000) {
        const first = new Date(Math.min(a.getTime(), b.getTime()));
        const fullWeeks = Math.floor(total / 7);
        business = fullWeeks * 5;
        for (let i = fullWeeks * 7; i < total; i++) {
          const wd = new Date(first.getTime() + i * 86_400_000).getUTCDay();
          if (wd !== 0 && wd !== 6) business++;
        }
      }
      let months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
      if (sign > 0 && b.getUTCDate() < a.getUTCDate()) months--;
      if (sign < 0 && b.getUTCDate() > a.getUTCDate()) months++;
      return { from: a.toISOString().slice(0, 10), to: b.toISOString().slice(0, 10), days, weeks: Number((days / 7).toFixed(2)), whole_months: months, business_days: sign * business, hours: Math.round(ms / 3_600_000) };
    },
  },
  {
    ...computed,
    slug: "math.evaluate",
    name: "Calculator",
    summary: "Evaluate a math expression exactly as written: + - * / % ^ !, parentheses, functions, constants, variables.",
    description: `No code execution: a small expression parser. Functions: ${Object.keys(FUNCS).join(", ")}. Constants: pi, e, tau. Trig uses radians.`,
    inputSchema: {
      type: "object",
      properties: { expression: { type: "string" }, variables: { type: "object", description: 'e.g. {"x": 3}' } },
      required: ["expression"],
    },
    example: { expression: "sqrt(x^2 + y^2) * 2", variables: { x: 3, y: 4 } },
    async run({ expression, variables }) {
      const vars: Record<string, number> = {};
      for (const [k, v] of Object.entries((variables as Record<string, unknown>) ?? {})) {
        if (typeof v !== "number") throw new UpstreamError(`variable ${k} must be a number`);
        vars[k.toLowerCase()] = v;
      }
      const result = evaluate(capText(expression, "expression", 2_000), vars);
      return { expression, result: Number.isFinite(result) ? Number(result.toPrecision(15)) : String(result) };
    },
  },
  {
    ...computed,
    slug: "ip.cidr",
    name: "IPv4 subnet calculator",
    summary: "Network, broadcast, mask, host range and size of an IPv4 CIDR block; check whether an IP is inside it.",
    description: "IPv4 only.",
    inputSchema: {
      type: "object",
      properties: { cidr: { type: "string", description: "e.g. 192.168.1.0/24" }, contains: { type: "string", description: "Optional IP to test" } },
      required: ["cidr"],
    },
    example: { cidr: "10.20.30.40/22", contains: "10.20.31.200" },
    async run({ cidr, contains }) {
      const [ipRaw, bitsRaw = "32"] = String(cidr).trim().split("/");
      const bits = Number(bitsRaw);
      if (!Number.isInteger(bits) || bits < 0 || bits > 32) throw new UpstreamError("prefix length must be 0-32");
      const ip = ipToInt(ipRaw);
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      const network = (ip & mask) >>> 0;
      const broadcast = (network | (~mask >>> 0)) >>> 0;
      const size = 2 ** (32 - bits);
      const usable = bits >= 31 ? size : size - 2;
      const out: Record<string, unknown> = {
        cidr: `${intToIp(network)}/${bits}`,
        network: intToIp(network),
        broadcast: intToIp(broadcast),
        netmask: intToIp(mask),
        wildcard: intToIp(~mask >>> 0),
        first_host: intToIp(bits >= 31 ? network : network + 1),
        last_host: intToIp(bits >= 31 ? broadcast : broadcast - 1),
        addresses: size,
        usable_hosts: usable,
        private: /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(intToIp(network)),
      };
      if (contains) {
        const c = ipToInt(String(contains));
        out.contains = { ip: contains, inside: ((c & mask) >>> 0) === network };
      }
      return out;
    },
  },
  {
    ...computed,
    slug: "color.convert",
    name: "Color converter",
    summary: "Convert a color between hex, RGB and HSL; get its WCAG contrast ratio against another color.",
    description: "Accepts #rgb, #rrggbb, rgb(), hsl(). Contrast follows WCAG 2.x (AA needs 4.5:1 for body text, 3:1 for large text).",
    inputSchema: {
      type: "object",
      properties: { color: { type: "string" }, against: { type: "string", description: "Optional second color for contrast, e.g. #ffffff" } },
      required: ["color"],
    },
    example: { color: "#ffb020", against: "#0b0b0c" },
    async run({ color, against }) {
      const rgb = parseColor(String(color));
      const hex = "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
      const [h, s, l] = toHsl(rgb);
      const out: Record<string, unknown> = { hex, rgb: `rgb(${rgb.join(", ")})`, hsl: `hsl(${h}, ${s}%, ${l}%)`, values: { r: rgb[0], g: rgb[1], b: rgb[2], h, s, l } };
      if (against) {
        const other = parseColor(String(against));
        const [l1, l2] = [luminance(rgb), luminance(other)].sort((x, y) => y - x);
        const ratio = Number(((l1 + 0.05) / (l2 + 0.05)).toFixed(2));
        out.contrast = { against, ratio, aa_text: ratio >= 4.5, aa_large_text: ratio >= 3, aaa_text: ratio >= 7 };
      }
      return out;
    },
  },
  {
    ...computed,
    slug: "text.case",
    name: "Text case converter",
    summary: "Turn text into a slug, camelCase, PascalCase, snake_case, kebab-case, CONSTANT_CASE, Title Case or Sentence case.",
    description: "Splits on spaces, punctuation and camelCase boundaries; accents are removed for the code-style cases.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    example: { text: "Tollvex: quantum-ready tools for AI agents" },
    async run({ text }) {
      const t = capText(text, "text", 10_000);
      const w = words(t);
      const lower = w.map((x) => x.toLowerCase());
      return {
        slug: lower.join("-"),
        camel: lower.map((x, i) => (i ? cap(x) : x)).join(""),
        pascal: w.map(cap).join(""),
        snake: lower.join("_"),
        kebab: lower.join("-"),
        constant: lower.join("_").toUpperCase(),
        title: t.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_m, a, b) => a + b.toUpperCase()),
        sentence: t.charAt(0).toUpperCase() + t.slice(1).toLowerCase(),
        upper: t.toUpperCase(),
        lower: t.toLowerCase(),
      };
    },
  },
  {
    ...computed,
    slug: "semver.compare",
    name: "Semantic version check",
    summary: "Compare versions, sort them, and test them against npm-style ranges (^1.2.0, ~2.1, >=3 <4, 1.x).",
    description: "Follows semver 2.0 precedence, including pre-releases. Ranges support ^, ~, comparators, x-ranges, hyphen ranges and ||.",
    inputSchema: {
      type: "object",
      properties: { versions: { type: "array", description: 'e.g. ["1.2.3","1.10.0","2.0.0-rc.1"]' }, range: { type: "string", description: "Optional range to test each version against" } },
      required: ["versions"],
    },
    example: { versions: ["1.2.3", "1.10.0", "2.0.0-rc.1", "2.0.0"], range: "^1.2.0" },
    async run({ versions, range }) {
      const list = (versions as unknown[]).slice(0, 200).map(String);
      const parsed = list.map((v) => ({ v, s: parseSemver(v) }));
      const sorted = [...parsed].sort((a, b) => cmpSemver(a.s, b.s)).map((x) => x.v);
      const out: Record<string, unknown> = { sorted, lowest: sorted[0], highest: sorted[sorted.length - 1] };
      if (list.length === 2) out.compare = cmpSemver(parsed[0].s, parsed[1].s);
      if (range) {
        const matches = list.filter((v) => satisfies(v, String(range)));
        out.range = { range, satisfying: matches, max_satisfying: [...matches].sort((a, b) => cmpSemver(parseSemver(a), parseSemver(b))).pop() ?? null };
      }
      return out;
    },
  },
  {
    ...computed,
    slug: "csv.convert",
    name: "CSV / JSON converter",
    summary: "Convert CSV (with a header row) to JSON objects, or a JSON array of objects to CSV.",
    description: "Handles quoted fields, embedded commas, quotes and new lines. Numbers stay strings unless `infer_types` is on.",
    inputSchema: {
      type: "object",
      properties: {
        csv: { type: "string", description: "CSV text to turn into JSON" },
        json: { type: "string", description: "JSON array of objects to turn into CSV" },
        delimiter: { type: "string", default: "," },
        infer_types: { type: "boolean", default: false },
      },
    },
    example: { csv: 'name,age,city\nAda,36,"London, UK"\nAlan,41,Wilmslow', infer_types: true },
    async run({ csv, json, delimiter, infer_types }) {
      if (csv !== undefined) {
        const d = String(delimiter || ",");
        if (d.length !== 1) throw new UpstreamError("delimiter must be one character");
        const rows = parseCsv(capText(csv, "csv", 500_000), d === "\\t" ? "\t" : d);
        if (!rows.length) return { rows: 0, columns: [], data: [] };
        const [head, ...body] = rows;
        const cast = (v: string) => (infer_types ? (v === "" ? null : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v === "true" ? true : v === "false" ? false : v) : v);
        const data = body.slice(0, 5_000).map((r) => Object.fromEntries(head.map((h, i) => [h || `column_${i + 1}`, cast(r[i] ?? "")])));
        return { rows: body.length, columns: head, truncated: body.length > 5_000, data };
      }
      if (json !== undefined) {
        let arr: unknown;
        try {
          arr = JSON.parse(capText(json, "json", 500_000));
        } catch (e) {
          throw new UpstreamError(`invalid JSON: ${e instanceof Error ? e.message : e}`);
        }
        if (!Array.isArray(arr) || arr.some((x) => !x || typeof x !== "object" || Array.isArray(x))) throw new UpstreamError("json must be an array of objects");
        return { rows: arr.length, csv: toCsv(arr as Record<string, unknown>[]) };
      }
      throw new UpstreamError("give csv or json");
    },
  },
  {
    ...computed,
    slug: "text.diff",
    name: "Text diff",
    summary: "Line-by-line differences between two texts, as a unified-style diff with added and removed counts.",
    description: "Up to 1,000 lines per side.",
    inputSchema: {
      type: "object",
      properties: { before: { type: "string" }, after: { type: "string" }, context: { type: "integer", minimum: 0, maximum: 10, default: 2 } },
      required: ["before", "after"],
    },
    example: { before: "apples\nbananas\ncherries", after: "apples\nblueberries\ncherries\ndates" },
    async run({ before, after, context }) {
      const a = capText(before, "before").split(/\r?\n/);
      const b = capText(after, "after").split(/\r?\n/);
      if (a.length > 1_000 || b.length > 1_000) throw new UpstreamError("each side may have at most 1,000 lines");
      const ops = lineDiff(a, b);
      const ctx = Number(context);
      const keep = ops.map((o, i) => o.op !== " " || ops.slice(Math.max(0, i - ctx), i + ctx + 1).some((x) => x.op !== " "));
      const lines: string[] = [];
      ops.forEach((o, i) => {
        if (keep[i]) lines.push(`${o.op}${o.line}`);
        else if (keep[i - 1]) lines.push("…");
      });
      return {
        identical: ops.every((o) => o.op === " "),
        added: ops.filter((o) => o.op === "+").length,
        removed: ops.filter((o) => o.op === "-").length,
        diff: lines.join("\n"),
      };
    },
  },
  {
    ...computed,
    slug: "password.generate",
    name: "Password generator",
    summary: "Strong random passwords or passphrases, with their entropy in bits.",
    description: "Uses a cryptographic random source. Characters that look alike (O/0, l/1/I) can be excluded.",
    inputSchema: {
      type: "object",
      properties: {
        length: { type: "integer", minimum: 8, maximum: 128, default: 20 },
        symbols: { type: "boolean", default: true },
        avoid_ambiguous: { type: "boolean", default: true },
        count: { type: "integer", minimum: 1, maximum: 20, default: 1 },
        passphrase_words: { type: "integer", minimum: 0, maximum: 12, default: 0, description: "Give 4-12 to get a passphrase instead" },
      },
    },
    example: { length: 24, count: 2 },
    async run({ length, symbols, avoid_ambiguous, count, passphrase_words }) {
      const n = Number(count);
      if (Number(passphrase_words) > 0) {
        // Short, easy words; entropy below is computed from the real list size.
        const W = (
          "able acid aged also area army away baby back ball band bank base bath bear beat bell belt best bird blow blue boat body bone book boot born boss both bowl bulk burn bush busy cake calm came camp card care cart case cash cast cell chat chip city clay club coal coat code cold come cook cool cope copy core corn cost crew crop dark data date dawn deal dear deep desk dial diet dirt disk dock door dose down draw drop drum dual duck dust duty each earn ease east easy edge else epic even ever exit face fact fair fall farm fast fear feed feel file fill film find fine fire firm fish five flag flat flow folk food foot fork form fort four free frog fuel full fund gain game gate gear gift girl give glad glow goal gold golf good grab gray grew grid grip grow gulf hair half hall hand hang hard harm hawk head heat help herb hero high hike hill hint hold hole home hook hope horn host hour huge hunt idea inch iron item jazz join joke jump jury keen keep kept kick kind king kite knee knot lake lamp land lane last late lawn lead leaf lean left lens life lift like lime line link lion list live load loan lock loft long look loop lord lose loud love luck lung made mail main make mall many mark mask mass math meal meat melt menu mild milk mind mine mint miss mode moon more moss most move much must name navy near neat neck need nest news next nice nine none noon norm nose note oaks open oval oven pace pack page pair palm park part pass path peak pear pick pine pink pipe plan play plot plug poem pole pond pool port pose post pour pure"
        ).split(" ");
        const k = Number(passphrase_words);
        const phrases = Array.from({ length: n }, () => Array.from({ length: k }, () => W[randomInt(W.length)]).join("-"));
        return { passphrases: phrases, entropy_bits: Math.round(k * Math.log2(W.length)) };
      }
      let chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
      if (symbols) chars += "!@#$%^&*()-_=+[]{};:,.?/";
      if (avoid_ambiguous) chars = chars.replace(/[O0lI1|]/g, "");
      const len = Number(length);
      const passwords = Array.from({ length: n }, () => Array.from({ length: len }, () => chars[randomInt(chars.length)]).join(""));
      return { passwords, entropy_bits: Math.round(len * Math.log2(chars.length)) };
    },
  },
  {
    ...computed,
    slug: "number.base",
    name: "Number base converter",
    summary: "Convert an integer between binary, octal, decimal, hex or any base 2-36. Big integers are exact.",
    description: "Accepts prefixes 0b, 0o, 0x when from_base is omitted.",
    inputSchema: {
      type: "object",
      properties: { value: { type: "string", description: "e.g. 0xff, 1010, 255" }, from_base: { type: "integer", minimum: 2, maximum: 36 } },
      required: ["value"],
    },
    example: { value: "0xdeadbeef" },
    async run({ value, from_base }) {
      let s = String(value).trim().toLowerCase().replace(/_/g, "");
      const neg = s.startsWith("-");
      if (neg) s = s.slice(1);
      let base = from_base ? Number(from_base) : 10;
      if (!from_base) {
        const pre = s.match(/^0([bxo])/);
        if (pre) {
          base = { b: 2, o: 8, x: 16 }[pre[1] as "b" | "o" | "x"];
          s = s.slice(2);
        }
      }
      const digits = "0123456789abcdefghijklmnopqrstuvwxyz".slice(0, base);
      if (!s || s.length > 1_000 || [...s].some((c) => !digits.includes(c))) throw new UpstreamError(`"${value}" is not a base-${base} integer`);
      let n = ZERO;
      for (const c of s) n = n * BigInt(base) + BigInt(digits.indexOf(c));
      if (neg) n = -n;
      const as = (b: number) => (n < ZERO ? "-" : "") + (n < ZERO ? -n : n).toString(b);
      return { input: value, from_base: base, decimal: n.toString(), binary: as(2), octal: as(8), hex: as(16), base36: as(36), bits: (n < ZERO ? -n : n).toString(2).length };
    },
  },
  {
    slug: "email.validate",
    name: "Email address check",
    kind: "api",
    category: "utility",
    summary: "Check an email address: syntax, whether its domain accepts mail (MX records), and common typos.",
    description: "Does not send any email or contact the mailbox. MX records are looked up over DNS-over-HTTPS.",
    upstream: "Cloudflare DNS over HTTPS",
    attribution: "DNS: Cloudflare 1.1.1.1 DNS over HTTPS.",
    inputSchema: { type: "object", properties: { email: { type: "string" } }, required: ["email"] },
    example: { email: "someone@gmial.com" },
    async run({ email }) {
      const e = String(email).trim();
      const m = e.match(/^([A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64})@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)$/);
      const syntax = !!m && !m[1].startsWith(".") && !m[1].endsWith(".") && !m[1].includes("..");
      if (!syntax) return { email: e, valid_syntax: false, accepts_mail: null };
      const domain = m![2].toLowerCase();
      const TYPOS: Record<string, string> = { "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gamil.com": "gmail.com", "gmail.co": "gmail.com", "hotmial.com": "hotmail.com", "hotmai.com": "hotmail.com", "yahooo.com": "yahoo.com", "yaho.com": "yahoo.com", "outlok.com": "outlook.com", "iclod.com": "icloud.com" };
      type Dns = { Status: number; Answer?: { type: number; data: string }[] };
      const dns = (type: string) => getJson<Dns>(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=${type}`, { headers: { accept: "application/dns-json" } });
      const mx = await dns("MX");
      let records = (mx.Answer ?? []).filter((a) => a.type === 15).map((a) => a.data.split(" ").pop()!.replace(/\.$/, ""));
      let implicit = false;
      if (!records.length && mx.Status === 0) {
        // No MX: mail goes to the domain's A record, if it has one (RFC 5321).
        const a = await dns("A");
        implicit = (a.Answer ?? []).some((x) => x.type === 1);
      }
      const nullMx = records.length === 1 && records[0] === "";
      if (nullMx) records = [];
      return {
        email: e,
        valid_syntax: true,
        domain,
        domain_exists: mx.Status !== 3,
        accepts_mail: !nullMx && (records.length > 0 || implicit),
        mx: records.slice(0, 5),
        suggestion: TYPOS[domain] ? `${m![1]}@${TYPOS[domain]}` : null,
      };
    },
  },
];
