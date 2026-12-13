"use client";

import { useId, useRef, useState } from "react";
import { CodeBlock } from "@/components/code";

export type CodeTab = { label: string; title?: string; code: string; note?: string };

/** The same thing in several languages or clients. */
export function CodeTabs({ tabs, label }: { tabs: CodeTab[]; label: string }) {
  const [on, setOn] = useState(0);
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const go = (i: number) => {
    setOn(i);
    (list.current?.children[i] as HTMLElement | undefined)?.focus();
  };
  return (
    <div>
      <div
        ref={list}
        role="tablist"
        aria-label={label}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") go((on + 1) % tabs.length);
          if (e.key === "ArrowLeft") go((on + tabs.length - 1) % tabs.length);
        }}
        className="mb-2 flex flex-wrap gap-1"
      >
        {tabs.map((t, i) => (
          <button
            key={t.label}
            type="button"
            role="tab"
            id={`${id}-t${i}`}
            aria-selected={i === on}
            aria-controls={`${id}-p`}
            tabIndex={i === on ? 0 : -1}
            onClick={() => setOn(i)}
            className={`h-9 cursor-pointer rounded-lg px-3 text-sm font-medium transition-colors ${i === on ? "bg-toll text-ink" : "text-muted hover:bg-raised hover:text-fg"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-p`} aria-labelledby={`${id}-t${on}`}>
        <CodeBlock key={on} title={tabs[on].title ?? tabs[on].label} code={tabs[on].code} />
        {tabs[on].note && <p className="mt-2.5 text-sm text-muted">{tabs[on].note}</p>}
      </div>
    </div>
  );
}
