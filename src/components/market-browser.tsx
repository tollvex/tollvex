"use client";

import { useSearchParams } from "next/navigation";
import { useDeferredValue, useEffect, useMemo, useState, type MouseEvent } from "react";
import type { CardItem } from "@/lib/catalog";
import { CATEGORIES_CLIENT, KIND_LABEL, KINDS, SERVICE_CATEGORIES } from "@/lib/categories";
import { ListingCard } from "./listing-card";
import { ServiceCard, type ServiceCardItem } from "./service-card";
import { ButtonLink } from "./ui";

const TABS = ["all", ...KINDS, "model", "service"] as const;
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
function search<T>(items: T[], q: string, text: (l: T) => string): T[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  const scored = items
    .map((l) => {
      const hay = text(l).toLowerCase();
      return { l, hits: words.filter((w) => hay.includes(w)).length };
    })
    .filter((x) => x.hits > 0);
  const full = scored.filter((x) => x.hits === words.length);
  return (full.length ? full : scored.sort((a, b) => b.hits - a.hits)).map((x) => x.l);
}

const toolText = (l: CardItem) => `${l.slug} ${l.name} ${l.summary} ${l.category} ${l.kind} ${l.upstream ?? ""} ${l.seller}`;
const serviceText = (s: ServiceCardItem) => `${s.name} ${s.summary} ${s.category} ${s.provider} service`;

/** The market with its filters in the URL. Filtering happens here in the browser, so a click never waits for a server. */
export function MarketBrowser({ items, models }: { items: CardItem[]; models: ModelRow[] }) {
  const sp = useSearchParams();
  const kind = sp.get("kind") ?? "all";
  const [live, setLive] = useState<{ listings: CardItem[]; services: ServiceCardItem[]; ratings: Record<string, CardItem["rating"]> } | null>(null);
  const [failed, setFailed] = useState(false);

  // Community listings, services and ratings are not in the prerendered page; add them when they arrive.
  useEffect(() => {
    const ac = new AbortController();
    fetch("/api/site/market", { signal: ac.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(setLive)
      .catch(() => !ac.signal.aborted && setFailed(true));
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
      services={live?.services ?? null}
      servicesFailed={failed}
      tab={(TABS as readonly string[]).includes(kind) ? (kind as Tab) : "all"}
      category={sp.get("category") ?? undefined}
      q={sp.get("q") ?? ""}
      all={sp.get("all") === "1"}
    />
  );
}

type ViewProps = { items: CardItem[]; models: ModelRow[]; services?: ServiceCardItem[] | null; servicesFailed?: boolean } & Filters;

export function MarketView({ items, models, services = null, servicesFailed, tab, category, q, all }: ViewProps) {
  const [text, setText] = useState(q);
  const [urlQ, setUrlQ] = useState(q);
  if (urlQ !== q) {
    // Back/forward or a link changed ?q=.
    setUrlQ(q);
    setText(q);
  }
  const query = useDeferredValue(text.trim());

  const counts = useMemo(() => {
    const nServices = services?.length ?? 0;
    const n: Record<string, number> = { all: items.length + models.length + nServices, model: models.length, service: nServices };
    for (const k of KINDS) n[k] = items.filter((l) => l.kind === k).length;
    return n;
  }, [items, models, services]);
  const tools = useMemo(
    () => (tab === "model" || tab === "service" ? [] : search(items.filter((l) => (tab === "all" || l.kind === tab) && (!category || l.category === category)), query, toolText)),
    [items, tab, category, query],
  );
  // In "All", services only join in when you search; browsing them has its own tab.
  const foundServices = useMemo(() => {
    if (tab === "service") return search((services ?? []).filter((s) => !category || s.category === category), query, serviceText);
    return tab === "all" && query && !category ? search(services ?? [], query, serviceText) : [];
  }, [services, tab, category, query]);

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
            {counts[t] > 0 && <span className="ml-1.5 font-mono text-xs text-dim">{counts[t]}</span>}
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
              aria-label={tab === "service" ? "Search services" : "Search tools"}
              className="h-10 w-full rounded-md border border-line bg-surface px-3 text-sm outline-none focus:border-toll md:max-w-xs"
            />
            <div className="flex flex-wrap gap-2">
              {[undefined, ...(tab === "service" ? SERVICE_CATEGORIES : CATEGORIES_CLIENT)].map((c) => (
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

          {foundServices.length > 0 && (
            <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {foundServices.map((s) => (
                <ServiceCard key={s.slug} s={s} />
              ))}
            </div>
          )}
          {tab === "service" ? (
            <ServicesNote state={servicesFailed ? "failed" : !services ? "loading" : foundServices.length ? "listed" : services.length ? "nomatch" : "empty"} />
          ) : tools.length ? (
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
            !foundServices.length && <p className="mt-16 text-center text-muted">Nothing matches yet.</p>
          )}
        </>
      )}
    </>
  );
}

const SERVICE_NOTE = {
  failed: "Services could not be loaded. Refresh the page to try again.",
  listed: "Do you do work like this? Listing it is free.",
  nomatch: "No service matches yet. If you can do it, list it.",
  empty: "No one has listed a service yet. Do you build MCP servers, review code or collect data? Be the first one people and agents find here.",
};

/** Under the services: what is going on, and the way to add one. */
function ServicesNote({ state }: { state: keyof typeof SERVICE_NOTE | "loading" }) {
  if (state === "loading") return <div className="mt-8 h-40 animate-pulse rounded-xl border border-line bg-surface" aria-busy="true" />;
  return (
    <div className="mt-8 flex flex-col items-center gap-5 rounded-xl border border-dashed border-line-strong px-6 py-10 text-center">
      <p className="max-w-md text-muted">{SERVICE_NOTE[state]}</p>
      {state !== "failed" && <ButtonLink href="/services">List your service</ButtonLink>}
    </div>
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
