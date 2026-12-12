"use client";

import { useSearchParams } from "next/navigation";
import { useDeferredValue, useEffect, useMemo, useState, type MouseEvent } from "react";
import type { CardItem } from "@/lib/catalog";
import { CATEGORIES_CLIENT, KIND_LABEL, KINDS } from "@/lib/categories";
import { ListingCard } from "./listing-card";

const TABS = ["all", ...KINDS, "model"] as const;
type Tab = (typeof TABS)[number];
type ModelRow = { id: string; summary: string; contextWindow: number };
type Filters = { tab: Tab; category?: string; q: string; all?: boolean };

/** Cards rendered before "Show all": the full catalog is hundreds of cards. */
const PAGE = 60;

function hrefOf({ tab, category, q, all }: Filters) {
  const p = new URLSearchParams();
  if (tab !== "all") p.set("kind", tab);
  if (category) p.set("category", category);
  if (q) p.set("q", q);
  if (all) p.set("all", "1");
  return `/market${p.size ? `?${p}` : ""}`;
}

/** Same rule as the server's filterListings: cards with every word first, else the best partial matches. */
function search(items: CardItem[], q: string): CardItem[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  const scored = items
    .map((l) => {
      const hay = `${l.slug} ${l.name} ${l.summary} ${l.category} ${l.kind} ${l.upstream ?? ""} ${l.seller}`.toLowerCase();
      return { l, hits: words.filter((w) => hay.includes(w)).length };
    })
    .filter((x) => x.hits > 0);
  const full = scored.filter((x) => x.hits === words.length);
  return (full.length ? full : scored.sort((a, b) => b.hits - a.hits)).map((x) => x.l);
}

/** The market with its filters in the URL. Filtering happens here in the browser, so a click never waits for a server. */
export function MarketBrowser({ items, models }: { items: CardItem[]; models: ModelRow[] }) {
  const sp = useSearchParams();
  const kind = sp.get("kind") ?? "all";
  const [live, setLive] = useState<{ listings: CardItem[]; ratings: Record<string, CardItem["rating"]> } | null>(null);

  // Community listings and ratings are not in the prerendered page; add them when they arrive.
  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/site/market", { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j && setLive(j))
      .catch(() => {});
    return () => ac.abort();
  }, []);

  const merged = useMemo(
    () => (live ? [...items.map((i) => (live.ratings[i.slug] ? { ...i, rating: live.ratings[i.slug] } : i)), ...live.listings] : items),
    [items, live],
  );
  return (
    <MarketView
      items={merged}
      models={models}
      tab={(TABS as readonly string[]).includes(kind) ? (kind as Tab) : "all"}
      category={sp.get("category") ?? undefined}
      q={sp.get("q") ?? ""}
      all={sp.get("all") === "1"}
    />
  );
}

export function MarketView({ items, models, tab, category, q, all }: { items: CardItem[]; models: ModelRow[] } & Filters) {
  const [text, setText] = useState(q);
  const [urlQ, setUrlQ] = useState(q);
  if (urlQ !== q) {
    // Back/forward or a link changed ?q=.
    setUrlQ(q);
    setText(q);
  }
  const query = useDeferredValue(text.trim());

  const counts = useMemo(() => {
    const n: Record<string, number> = { all: items.length + models.length, model: models.length };
    for (const k of KINDS) n[k] = items.filter((l) => l.kind === k).length;
    return n;
  }, [items, models]);
  const tools = useMemo(
    () => (tab === "model" ? [] : search(items.filter((l) => (tab === "all" || l.kind === tab) && (!category || l.category === category)), query)),
    [items, tab, category, query],
  );

  /** A normal link (open in new tab works) that only changes the URL, without asking the server for a page. */
  const to = (f: Partial<Filters>) => {
    const href = hrefOf({ tab, category, q: text.trim(), ...f });
    return {
      href,
      onClick: (e: MouseEvent) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault();
        window.history.pushState(null, "", href);
      },
    };
  };
  const type = (v: string) => {
    setText(v);
    setUrlQ(v.trim());
    window.history.replaceState(null, "", hrefOf({ tab, category, q: v.trim() }));
  };

  return (
    <>
      <div className="mt-8 flex flex-wrap gap-1 border-b border-line">
        {TABS.map((t) => (
          <a
            key={t}
            {...to({ tab: t, category: undefined })}
            aria-current={tab === t ? "page" : undefined}
            className={`-mb-px border-b-2 px-4 py-2.5 text-sm ${tab === t ? "border-toll text-fg" : "border-transparent text-muted hover:text-fg"}`}
          >
            {t === "all" ? "All" : KIND_LABEL[t]}
            <span className="ml-1.5 font-mono text-xs text-dim">{counts[t]}</span>
          </a>
        ))}
      </div>

      {tab === "model" ? (
        <ModelsTable models={models} />
      ) : (
        <>
          <form className="mt-6 flex flex-col gap-4 md:flex-row md:items-center" onSubmit={(e) => e.preventDefault()}>
            <input
              name="q"
              type="search"
              value={text}
              onChange={(e) => type(e.target.value)}
              placeholder="Search…"
              aria-label="Search tools"
              className="h-10 w-full rounded-md border border-line bg-surface px-3 text-sm outline-none focus:border-toll md:max-w-xs"
            />
            <div className="flex flex-wrap gap-2">
              {[undefined, ...CATEGORIES_CLIENT].map((c) => (
                <a
                  key={c ?? "any"}
                  {...to({ category: c })}
                  aria-current={category === c ? "true" : undefined}
                  className={`rounded-full border px-3 py-1 text-sm ${category === c ? "border-toll bg-toll-soft text-toll" : "border-line text-muted hover:text-fg"}`}
                >
                  {c ?? "any"}
                </a>
              ))}
            </div>
          </form>

          {tools.length ? (
            <>
              <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                {(all ? tools : tools.slice(0, PAGE)).map((l) => (
                  <ListingCard key={l.slug} l={l} />
                ))}
              </div>
              {!all && tools.length > PAGE && (
                <div className="mt-10 text-center">
                  <a
                    {...to({ all: true })}
                    className="inline-flex h-10 items-center justify-center rounded-md border border-line-strong px-4 text-sm font-medium hover:border-muted hover:bg-raised"
                  >
                    Show all {tools.length}
                  </a>
                </div>
              )}
            </>
          ) : (
            <p className="mt-16 text-center text-muted">Nothing matches yet.</p>
          )}
        </>
      )}
    </>
  );
}

function ModelsTable({ models }: { models: ModelRow[] }) {
  if (models.length === 0) return <p className="mt-16 text-center text-muted">No model routes are enabled on this deployment.</p>;
  return (
    <div className="mt-8 overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full text-sm">
        <thead className="border-b border-line text-left text-xs text-dim">
          <tr>
            <th className="px-5 py-3 font-normal">Model</th>
            <th className="px-5 py-3 font-normal">Context</th>
            <th className="px-5 py-3 text-right font-normal">Price</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {models.map((m) => (
            <tr key={m.id}>
              <td className="px-5 py-4">
                <code className="font-mono text-[13px]">{m.id}</code>
                <p className="mt-1 text-xs text-muted">{m.summary}</p>
              </td>
              <td className="px-5 py-4 font-mono text-xs text-muted">{(m.contextWindow / 1000).toLocaleString("en-US")}K</td>
              <td className="px-5 py-4 text-right font-mono text-toll">free</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
