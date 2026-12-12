import type { Metadata } from "next";
import { Suspense } from "react";
import { builtins, cardItem } from "@/lib/catalog";
import { availableModels } from "@/lib/models";
import { MarketBrowser, MarketView } from "@/components/market-browser";
import { Eyebrow } from "@/components/ui";

export const metadata: Metadata = { title: "Market" };

export default function Market() {
  const items = builtins().map(cardItem);
  const models = availableModels().map((m) => ({ id: m.id, summary: m.summary, contextWindow: m.contextWindow }));

  return (
    <div className="mx-auto max-w-6xl px-6 py-14">
      <Eyebrow>Market</Eyebrow>
      <h1 className="mt-3 text-4xl font-semibold tracking-tight">Everything your agent can call</h1>
      <p className="mt-3 text-muted">
        {items.length + models.length} resources on one free key, within daily limits. Failed calls do not count.
      </p>
      <Suspense fallback={<MarketView items={items} models={models} tab="all" q="" />}>
        <MarketBrowser items={items} models={models} />
      </Suspense>
    </div>
  );
}
