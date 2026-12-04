"use client";

import { useRef, useState } from "react";
import { Markdown } from "./markdown";

type Step =
  | { kind: "user"; text: string }
  | { kind: "call"; id: string; name: string; input: unknown; ok?: boolean; output?: unknown; attribution?: string }
  | { kind: "answer"; text: string }
  | { kind: "error"; text: string };

const EXAMPLES = [
  "What's the weather in Tokyo, and how many yen is 100 USD today?",
  "Is the npm package left-pad healthy? Any known vulnerabilities?",
  "Find 3 recent papers on retrieval-augmented generation.",
  "Any earthquakes above magnitude 5 in the last day?",
];

export function Playground({ models }: { models: { id: string; name: string; note: string }[] }) {
  const [model, setModel] = useState(models[0]?.id ?? "");
  const [input, setInput] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [meta, setMeta] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  async function send(text: string) {
    const q = text.trim();
    if (!q || busy) return;
    setInput("");
    setMeta(null);
    const next: Step[] = [...steps, { kind: "user", text: q }];
    setSteps(next);
    setBusy(true);
    // Only the user/answer turns go back as history; tool steps are re-run as needed.
    const history = next
      .filter((s) => s.kind === "user" || s.kind === "answer")
      .map((s) => ({ role: s.kind === "user" ? "user" : "assistant", content: (s as { text: string }).text }));
    try {
      const res = await fetch("/api/playground", {
        method: "POST",
        headers: { "content-type": "application/json", "x-tollvex-client": "web" },
        body: JSON.stringify({ model, messages: history }),
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => null);
        setSteps((s) => [...s, { kind: "error", text: j?.error?.message ?? `HTTP ${res.status}` }]);
        return;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const ev = JSON.parse(line);
          setSteps((s) => {
            if (ev.type === "tool_call") return [...s, { kind: "call", id: ev.id, name: ev.name, input: ev.input }];
            if (ev.type === "tool_result")
              return s.map((x) => (x.kind === "call" && x.id === ev.id ? { ...x, ok: ev.ok, output: ev.output, attribution: ev.attribution } : x));
            if (ev.type === "answer") return [...s, { kind: "answer", text: ev.text }];
            if (ev.type === "error") return [...s, { kind: "error", text: ev.message }];
            return s;
          });
          if (ev.type === "done") setMeta(`${ev.steps} step${ev.steps === 1 ? "" : "s"} · AI cost counted $${(ev.ai_cost_usd_micros / 1e6).toFixed(4)}`);
          bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
        }
      }
    } catch (e) {
      setSteps((s) => [...s, { kind: "error", text: String(e) }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="min-h-[22rem] space-y-3 rounded-xl border border-line bg-surface p-4 sm:p-5">
        {steps.length === 0 && (
          <div className="space-y-3">
            <p className="text-sm text-muted">Ask something that needs live data. The model finds the right Tollvex tools and calls them.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {EXAMPLES.map((e) => (
                <button
                  key={e}
                  onClick={() => send(e)}
                  className="cursor-pointer rounded-lg border border-line p-3 text-left text-sm text-muted hover:border-line-strong hover:text-fg"
                >
                  {e}
                </button>
              ))}
            </div>
          </div>
        )}
        {steps.map((s, i) => {
          if (s.kind === "user")
            return (
              <div key={i} className="ml-auto max-w-[85%] rounded-lg bg-raised px-4 py-2.5 text-sm">
                {s.text}
              </div>
            );
          if (s.kind === "answer")
            return (
              <div key={i} className="max-w-[95%] break-words rounded-lg border border-line px-4 py-3 text-sm leading-relaxed">
                <Markdown text={s.text} />
              </div>
            );
          if (s.kind === "error")
            return (
              <div key={i} className="rounded-lg border border-bad/40 px-4 py-2.5 text-sm text-bad">
                {s.text}
              </div>
            );
          const label =
            s.name === "run_tool"
              ? String((s.input as { slug?: string })?.slug ?? "run_tool")
              : `search: ${String((s.input as { query?: string })?.query ?? "")}`;
          return (
            <details key={i} className="rounded-lg border border-line bg-bg text-xs">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 font-mono">
                <span className={s.ok === undefined ? "text-toll" : s.ok ? "text-ok" : "text-bad"}>
                  {s.ok === undefined ? "…" : s.ok ? "✓" : "✗"}
                </span>
                <span className="text-muted">{s.name === "run_tool" ? "run" : "find"}</span>
                <span className="truncate">{label}</span>
              </summary>
              <pre className="max-h-64 overflow-auto border-t border-line p-3 font-mono leading-relaxed text-muted">
                {JSON.stringify({ input: s.input, output: s.output, attribution: s.attribution }, null, 2)}
              </pre>
            </details>
          );
        })}
        {busy && <p className="animate-pulse font-mono text-xs text-dim">working…</p>}
        <div ref={bottom} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
        className="flex flex-col gap-2 sm:flex-row"
      >
        <select
          value={model}
          onChange={(e) => setModel(e.target.value)}
          className="h-11 rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-toll"
          aria-label="Model"
        >
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} {m.note}
            </option>
          ))}
        </select>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask anything that needs live data…"
          className="h-11 min-w-0 flex-1 rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-toll"
        />
        <button
          disabled={busy || !input.trim()}
          className="h-11 cursor-pointer rounded-md bg-toll px-5 text-sm font-medium text-ink hover:bg-[#ffc24d] disabled:opacity-50"
        >
          Send
        </button>
      </form>
      {meta && <p className="font-mono text-xs text-dim">{meta}</p>}
      {steps.length > 0 && !busy && (
        <button onClick={() => (setSteps([]), setMeta(null))} className="cursor-pointer text-xs text-dim hover:text-fg">
          Clear conversation
        </button>
      )}
    </div>
  );
}
