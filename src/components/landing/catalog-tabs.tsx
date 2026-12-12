"use client";

import { useRef, useState } from "react";
import { HoverLink } from "@/components/hover-link";

export type CatalogTab = { id: string; label: string; count: number; href: string; tools: { slug: string; name: string; summary: string }[] };

/** Cards drift by in two rows; the second copy of each row only closes the loop and is hidden from readers. */
function Row({ tools, reverse }: { tools: CatalogTab["tools"]; reverse?: boolean }) {
  return (
    <div className="marquee fade-sides flex overflow-hidden" data-solid="">
      {[0, 1].map((copy) => (
        <ul
          key={copy}
          aria-hidden={copy === 1 || undefined}
          className="marquee-track flex shrink-0 gap-3 pr-3"
          style={{ animationDuration: `${tools.length * 9}s`, animationDirection: reverse ? "reverse" : undefined }}
        >
          {tools.map((t) => (
            <li key={t.slug} className="w-[270px] shrink-0 sm:w-[310px]">
              <HoverLink
                href={`/market/${t.slug}`}
                tabIndex={copy === 1 ? -1 : undefined}
                className="group flex h-full min-h-[178px] flex-col rounded-2xl bg-white p-5 transition-colors hover:bg-toll"
              >
                <span className="text-lg font-semibold leading-snug tracking-tight group-hover:text-white">{t.name}</span>
                <span className="mt-2 line-clamp-3 text-sm leading-relaxed text-muted group-hover:text-white/80">{t.summary}</span>
                <span className="mt-auto pt-4 font-mono text-xs text-toll group-hover:text-white">{t.slug}</span>
              </HoverLink>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}

export function CatalogTabs({ tabs }: { tabs: CatalogTab[] }) {
  const [on, setOn] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const tab = tabs[on];
  const half = Math.ceil(tab.tools.length / 2);
  return (
    <div className="grid gap-8 lg:grid-cols-[300px_minmax(0,1fr)]">
      <div
        ref={list}
        role="tablist"
        aria-label="Tool categories"
        aria-orientation="vertical"
        onKeyDown={(e) => {
          const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
          if (!step) return;
          e.preventDefault();
          const next = (on + step + tabs.length) % tabs.length;
          setOn(next);
          (list.current!.children[next] as HTMLElement).focus();
        }}
        className="flex gap-2 overflow-x-auto [scrollbar-width:none] lg:flex-col lg:gap-0 lg:overflow-visible"
      >
        {tabs.map((t, i) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`cat-${t.id}`}
            aria-selected={i === on}
            aria-controls="cat-panel"
            tabIndex={i === on ? 0 : -1}
            onClick={() => setOn(i)}
            className={`flex shrink-0 cursor-pointer items-baseline justify-between gap-3 rounded-full border px-4 py-2 text-left font-semibold tracking-tight transition-colors lg:rounded-none lg:border-0 lg:border-b lg:px-0 lg:py-3.5 lg:text-2xl ${
              i === on ? "border-toll text-toll lg:border-line" : "border-line text-dim hover:text-fg"
            }`}
          >
            {t.label}
            <span className="font-mono text-xs font-normal tabular-nums">{t.count}</span>
          </button>
        ))}
      </div>
      <div id="cat-panel" role="tabpanel" aria-labelledby={`cat-${tab.id}`} className="min-w-0 rounded-3xl bg-raised py-6">
        <div key={tab.id} className="fade-up space-y-3">
          <Row tools={tab.tools.slice(0, half)} />
          <Row tools={tab.tools.slice(half)} reverse />
        </div>
        <div className="px-6 pt-6">
          <HoverLink href={tab.href} className="text-sm font-medium text-toll hover:underline">
            See all {tab.count} in {tab.label} →
          </HoverLink>
        </div>
      </div>
    </div>
  );
}
