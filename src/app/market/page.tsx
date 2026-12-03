import type { Metadata } from "next";
import Link from "next/link";
import { CATEGORIES, listListings } from "@/lib/catalog";
import { KIND_LABEL, KINDS } from "@/lib/categories";
import { formatUsd } from "@/lib/money";
import { availableModels } from "@/lib/models";
import { ListingCard } from "@/components/listing-card";
import { ButtonLink, Eyebrow } from "@/components/ui";

export const metadata: Metadata = { title: "Market" };

const TABS = ["all", ...KINDS, "model", "service"] as const;
type Tab = (typeof TABS)[number];

export default async function Market({ searchParams }: PageProps<"/market">) {
  const sp = await searchParams;
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const tab: Tab = (TABS as readonly string[]).includes(String(sp.kind)) ? (sp.kind as Tab) : "all";
  const category = str(sp.category);
  const q = str(sp.q);

  const all = await listListings();
  const models = availableModels();
  const counts: Record<string, number> = { all: all.length + models.length, model: models.length, service: 0 };
  for (const k of KINDS) counts[k] = all.filter((l) => l.kind === k).length;

  const tools = tab === "model" || tab === "service" ? [] : await listListings({ kind: tab === "all" ? undefined : tab, category, q });

  const href = (next: { kind?: string; category?: string }) => {
    const p = new URLSearchParams();
    const k = "kind" in next ? next.kind : tab;
    const c = "category" in next ? next.category : category;
    if (k && k !== "all") p.set("kind", k);
    if (c) p.set("category", c);
    if (q) p.set("q", q);
    return `/market${p.size ? `?${p}` : ""}`;
  };

  return (
    <div className="mx-auto max-w-6xl px-6 py-14">
      <Eyebrow>Market</Eyebrow>
      <h1 className="mt-3 text-4xl font-semibold tracking-tight">Everything your agent can call</h1>
      <p className="mt-3 text-muted">
        {counts.all} resources on one key. Prices are per successful call; failed calls are not charged.
      </p>

      <div className="mt-8 flex flex-wrap gap-1 border-b border-line">
        {TABS.map((t) => (
          <Link
            key={t}
            href={href({ kind: t, category: undefined })}
            className={`-mb-px border-b-2 px-4 py-2.5 text-sm ${tab === t ? "border-toll text-fg" : "border-transparent text-muted hover:text-fg"}`}
          >
            {t === "all" ? "All" : KIND_LABEL[t]}
            <span className="ml-1.5 font-mono text-xs text-dim">{counts[t]}</span>
          </Link>
        ))}
      </div>

      {tab === "model" ? (
        <ModelsTable models={models} />
      ) : tab === "service" ? (
        <div className="mt-10 rounded-xl border border-dashed border-line-strong p-10 text-center">
          <p className="text-lg font-medium">No services listed yet.</p>
          <p className="mx-auto mt-2 max-w-md text-sm text-muted">
            Services are work delivered by people or teams on demand, billed through Tollvex. Be the first to list one.
          </p>
          <ButtonLink href="/sellers" className="mt-6">
            Become a seller
          </ButtonLink>
        </div>
      ) : (
        <>
          <form className="mt-6 flex flex-col gap-4 md:flex-row md:items-center">
            <input
              name="q"
              defaultValue={q}
              placeholder="Search…"
              className="h-10 w-full rounded-md border border-line bg-surface px-3 text-sm outline-none focus:border-toll md:max-w-xs"
            />
            {tab !== "all" && <input type="hidden" name="kind" value={tab} />}
            {category && <input type="hidden" name="category" value={category} />}
            <div className="flex flex-wrap gap-2">
              <Link
                href={href({ category: undefined })}
                className={`rounded-full border px-3 py-1 text-sm ${!category ? "border-toll bg-toll-soft text-toll" : "border-line text-muted hover:text-fg"}`}
              >
                any
              </Link>
              {CATEGORIES.map((c) => (
                <Link
                  key={c}
                  href={href({ category: c })}
                  className={`rounded-full border px-3 py-1 text-sm ${category === c ? "border-toll bg-toll-soft text-toll" : "border-line text-muted hover:text-fg"}`}
                >
                  {c}
                </Link>
              ))}
            </div>
          </form>

          {tools.length ? (
            <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {tools.map((l) => (
                <ListingCard key={l.slug} l={l} />
              ))}
            </div>
          ) : (
            <p className="mt-16 text-center text-muted">Nothing matches yet.</p>
          )}
        </>
      )}
    </div>
  );
}

function ModelsTable({ models }: { models: ReturnType<typeof availableModels> }) {
  if (models.length === 0) return <p className="mt-16 text-center text-muted">No model routes are enabled on this deployment.</p>;
  return (
    <div className="mt-8 overflow-x-auto rounded-xl border border-line bg-surface">
      <table className="w-full text-sm">
        <thead className="border-b border-line text-left text-xs text-dim">
          <tr>
            <th className="px-5 py-3 font-normal">Model</th>
            <th className="px-5 py-3 font-normal">Context</th>
            <th className="px-5 py-3 text-right font-normal">Input / 1M tokens</th>
            <th className="px-5 py-3 text-right font-normal">Output / 1M tokens</th>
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
              <td className="px-5 py-4 text-right font-mono text-toll">{formatUsd(m.inputMicrosPer1M)}</td>
              <td className="px-5 py-4 text-right font-mono text-toll">{formatUsd(m.outputMicrosPer1M)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="border-t border-line px-5 py-3 text-xs text-dim">
        OpenAI-compatible: <code className="font-mono">POST /api/v1/chat/completions</code>. Billed per token. See{" "}
        <Link href="/docs#models" className="text-toll">
          docs
        </Link>
        .
      </p>
    </div>
  );
}
