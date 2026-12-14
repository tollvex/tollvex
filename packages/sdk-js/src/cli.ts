#!/usr/bin/env node
import { Tollvex, TollvexError } from "./index.js";

const HELP = `tollvex: free tools, data and models for AI agents (https://tollvex.com)

Usage:
  tollvex search [words...]            find tools (no key needed)
  tollvex info <slug>                  show a tool's input schema and example
  tollvex run <slug> [input]           run a tool; input is JSON or key=value pairs
  tollvex batch <file.json|->          run up to 10 calls: [{"tool": "...", "input": {...}}]
  tollvex usage                        today's limits and this key's policy
  tollvex status                       health of every tool

Examples:
  tollvex search weather
  tollvex run weather.current city=Lisbon
  tollvex run earthquakes.recent '{"min_magnitude":"4.5","period":"day"}'

Set TOLLVEX_API_KEY first (free key: https://tollvex.com/signup).
Options: --json prints the raw response.`;

/** Parses `key=value` pairs; values that look like JSON (numbers, true, [..], {..}) are parsed. */
function parseInput(args: string[]): Record<string, unknown> {
  if (args.length === 1 && args[0].trim().startsWith("{")) return JSON.parse(args[0]);
  const out: Record<string, unknown> = {};
  for (const a of args) {
    const i = a.indexOf("=");
    if (i < 1) throw new Error(`Expected key=value or a JSON object, got "${a}"`);
    const k = a.slice(0, i);
    const v = a.slice(i + 1);
    try {
      out[k] = /^(-?\d+(\.\d+)?|true|false|null|\[.*\]|\{.*\})$/s.test(v) ? JSON.parse(v) : v;
    } catch {
      out[k] = v;
    }
  }
  return out;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

const print = (v: unknown) => console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));

async function main() {
  const argv = process.argv.slice(2);
  const raw = argv.includes("--json");
  const args = argv.filter((a) => a !== "--json");
  const [cmd, ...rest] = args;
  const tv = new Tollvex();

  switch (cmd) {
    case "search":
    case "list": {
      const tools = await tv.listTools({ q: rest.join(" ") || undefined });
      if (raw) return print(tools);
      if (!tools.length) return print("No tools matched.");
      const w = Math.max(...tools.map((t) => t.slug.length));
      for (const t of tools) console.log(`${t.slug.padEnd(w)}  ${t.summary}`);
      return;
    }
    case "info": {
      if (!rest[0]) throw new Error("Usage: tollvex info <slug>");
      const t = await tv.getTool(rest[0]);
      if (raw) return print(t);
      print(`${t.slug}: ${t.summary}\n\ninput schema:\n${JSON.stringify(t.input_schema, null, 2)}\n\nexample:\n  tollvex run ${t.slug} '${JSON.stringify(t.example_input)}'`);
      if (t.attribution) print(`\nsource: ${t.attribution}`);
      return;
    }
    case "run": {
      const [slug, ...inputArgs] = rest;
      if (!slug) throw new Error("Usage: tollvex run <slug> [input]");
      const r = await tv.run(slug, parseInput(inputArgs));
      if (raw) return print(r);
      print(r.output);
      if (r.attribution) console.error(`\nsource: ${r.attribution}`);
      return;
    }
    case "batch": {
      const src = rest[0];
      if (!src) throw new Error("Usage: tollvex batch <file.json|->");
      const { readFile } = await import("node:fs/promises");
      const calls = JSON.parse(src === "-" ? await readStdin() : await readFile(src, "utf8"));
      return print(await tv.batch(calls));
    }
    case "usage":
      return print(await tv.usage());
    case "status": {
      const s = await tv.status();
      if (raw) return print(s);
      print(`overall: ${s.overall} (${s.up}/${s.total} up)`);
      for (const t of s.tools.filter((x) => x.state !== "up")) print(`  ${t.state.padEnd(8)} ${t.slug}${t.last_error ? `  ${t.last_error}` : ""}`);
      return;
    }
    case undefined:
    case "help":
    case "--help":
    case "-h":
      return print(HELP);
    default:
      throw new Error(`Unknown command "${cmd}". Run: tollvex help`);
  }
}

main().catch((e) => {
  if (e instanceof TollvexError) console.error(`error ${e.status} ${e.code}: ${e.message}`);
  else console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
