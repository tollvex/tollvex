import type { Metadata } from "next";
import { baseUrl } from "@/lib/base-url";
import { builtins } from "@/lib/catalog";
import { Divide } from "@/components/landing/dot-scene";
import { CodeBlock } from "@/components/code";
import { ListingCard } from "@/components/listing-card";
import { KeyButton, Lead, PageHead, SectionTitle } from "@/components/page-head";
import { ButtonLink } from "@/components/ui";

export const metadata: Metadata = {
  title: "On Base",
  description:
    "Give your AI agent Base onchain data: wallets, tokens, DEX pools, gas, verified contracts, Basenames and swap quotes. Read-only and free, on one key.",
};

const PILLARS = [
  {
    tag: "Wallets",
    title: "Balances and history",
    body: "ETH and token balances, a priced portfolio, recent transfers, transactions and blocks for any Base address.",
  },
  {
    tag: "Markets",
    title: "Tokens and DEX pools",
    body: "Live prices, liquidity, volume and buys versus sells for Base pools on Aerodrome, Uniswap and the rest, plus trending and new pools.",
  },
  {
    tag: "Contracts",
    title: "Contracts and names",
    body: "Check whether a contract is verified, read its functions and events, follow its logs, and turn Basenames into addresses and back.",
  },
  {
    tag: "Costs",
    title: "Gas and swap quotes",
    body: "Base fee, priority fees and the L1 data fee, the cost of a transfer or swap in USD, and the best swap route across Base DEXs.",
  },
];

const PROMISES = [
  ["Read-only", "Tollvex never holds a key, signs or sends a transaction. Swap quotes are quotes, never trades."],
  ["Base only", "Every onchain tool is pinned to Base (chain id 8453). Results from other networks are left out."],
  ["Sources named", "Each result names where it came from: Base RPC, Alchemy, Ankr, Codex, CoinGecko, Sourcify, KyberSwap, LI.FI or DefiLlama."],
];

export default async function BasePage() {
  const base = await baseUrl();
  const tools = builtins().filter((t) => t.category === "base");

  return (
    <>
      <section className="mx-auto max-w-6xl px-6 pt-14 lg:pt-8">
        <PageHead title="Your agent, on Base" scene="STEP_GLOBE">
          <Lead>Wallets, tokens, DEX pools, gas, contracts, Basenames and swap quotes on Base. {tools.length} tools, read-only, on the same free key.</Lead>
          <div className="mt-8 flex flex-wrap gap-3">
            <KeyButton />
            <ButtonLink href="/market/base.gas" variant="ghost">
              Check Base gas
            </ButtonLink>
          </div>
        </PageHead>
      </section>

      <Divide kind={0} />
      <section className="mx-auto max-w-6xl px-6">
        <div className="grid gap-x-8 gap-y-10 md:grid-cols-2 lg:grid-cols-4">
          {PILLARS.map((p) => (
            <div key={p.title} className="min-w-0">
              <span className="text-sm text-toll">{p.tag}</span>
              <h2 className="mt-2 text-xl font-semibold tracking-tight">{p.title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-muted">{p.body}</p>
            </div>
          ))}
        </div>
      </section>

      <Divide kind={2} />
      <section className="mx-auto max-w-6xl px-6">
        <SectionTitle>Base in one call</SectionTitle>
        <div className="mt-8 grid gap-4 lg:grid-cols-2">
          <CodeBlock
            title="Who is jesse.base.eth?"
            code={`curl ${base}/api/v1/tools/basename.resolve/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"name":"jesse.base.eth"}}'`}
          />
          <CodeBlock
            title="What does a 100 USDC swap to ETH get?"
            code={`curl ${base}/api/v1/tools/base.swap_quote/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"from_token":"USDC","to_token":"ETH","amount":100}}'`}
          />
        </div>
      </section>

      <Divide kind={0} />
      <section className="mx-auto max-w-6xl px-6">
        <SectionTitle>All {tools.length} Base tools</SectionTitle>
        <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {tools.map((l) => (
            <ListingCard key={l.slug} l={l} />
          ))}
        </div>
      </section>

      <Divide kind={1} />
      <section className="mx-auto max-w-6xl px-6">
        <SectionTitle>How the Base tools behave</SectionTitle>
        <dl className="mt-8 divide-y divide-line border-y border-line text-sm">
          {PROMISES.map(([k, v]) => (
            <div key={k} className="grid gap-2 py-3 md:grid-cols-[14rem_1fr]">
              <dt className="font-medium text-toll">{k}</dt>
              <dd className="text-muted">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-6 max-w-2xl text-sm leading-relaxed text-dim">
          Some sources run on small free quotas shared by everyone, so a few tools have a daily cap. Each tool page lists its limits.
        </p>
      </section>
    </>
  );
}
