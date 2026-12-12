import type { Metadata } from "next";
import { Suspense } from "react";
import { builtins, cardItem } from "@/lib/catalog";
import { availableModels } from "@/lib/models";
import { MarketBrowser, MarketView } from "@/components/market-browser";
import { Lead, PageHead } from "@/components/page-head";

export const metadata: Metadata = { title: "Market", description: "Every tool, AI model and service your agent can reach with one free Tollvex key." };

export default function Market() {
  const items = builtins().map(cardItem);
  const models = availableModels().map((m) => ({ id: m.id, summary: m.summary, contextWindow: m.contextWindow }));

  return (
    <div className="mx-auto max-w-6xl px-6 py-14">
      <PageHead title="Everything your agent can call">
        <Lead>
          {items.length} tools and {models.length} models, all on one free key.
        </Lead>
      </PageHead>
      <Suspense fallback={<MarketView items={items} models={models} tab="all" q="" />}>
        <MarketBrowser items={items} models={models} />
      </Suspense>
    </div>
  );
}
