"use client";

import { useState } from "react";
import Link from "next/link";

export function TryIt({ slug, example }: { slug: string; example: object }) {
  const [input, setInput] = useState(JSON.stringify(example, null, 2));
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function run() {
    setBusy(true);
    setResult(null);
    try {
      const parsed = JSON.parse(input);
      const res = await fetch(`/api/v1/tools/${slug}/run`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tollvex-client": "web" },
        body: JSON.stringify({ input: parsed }),
      });
      const json = await res.json();
      setFailed(!res.ok);
      setResult(JSON.stringify(json, null, 2));
      if (res.ok) window.dispatchEvent(new Event("tvx:ran")); // the viewer may now be allowed to review
    } catch (e) {
      setFailed(true);
      setResult(e instanceof SyntaxError ? "Input is not valid JSON." : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    <div className="when-out rounded-lg border border-dashed border-line-strong p-6 text-sm text-muted">
      <Link href={`/login?next=/market/${slug}`} className="text-toll">
        Sign in
      </Link>{" "}
      to run this tool from the browser. Calls count toward your daily free limits like any API call.
    </div>
    <div className="when-in space-y-3">
      <textarea
        value={input}
        onChange={(e) => setInput(e.target.value)}
        rows={Math.min(12, input.split("\n").length + 1)}
        spellCheck={false}
        className="w-full rounded-lg border border-line bg-bg p-3 font-mono text-xs outline-none focus:border-toll"
      />
      <button
        onClick={run}
        disabled={busy}
        className="inline-flex h-10 items-center rounded-md bg-toll px-4 text-sm font-medium text-ink hover:bg-[#ffc24d] disabled:opacity-50 cursor-pointer"
      >
        {busy ? "Running…" : "Run"}
      </button>
      {result && (
        <pre
          className={`max-h-[28rem] overflow-auto rounded-lg border p-3 font-mono text-xs leading-relaxed ${failed ? "border-bad/40 text-bad" : "border-line text-fg"}`}
        >
          {result}
        </pre>
      )}
    </div>
    </>
  );
}
