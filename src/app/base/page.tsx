import type { Metadata } from "next";
import type { ReactNode } from "react";
import { baseUrl } from "@/lib/base-url";
import { builtins } from "@/lib/catalog";
import { Divide } from "@/components/landing/dot-scene";
import { CodeBlock } from "@/components/code";
import { ListingCard } from "@/components/listing-card";
import { KeyButton, Lead, PageHead, SectionTitle } from "@/components/page-head";
import { ButtonLink } from "@/components/ui";
import { endpoints } from "@/lib/endpoints";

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

/** External link inside running text. */
function A({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener" className="font-medium text-toll underline decoration-toll/30 underline-offset-2 hover:decoration-toll">
      {children}
    </a>
  );
}

const IDENTITY = "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432";
const REPUTATION = "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63";

/** Why Tollvex picked Base. Every claim links to its source; checked on 23 December 2026. */
const WHY: { title: string; body: ReactNode }[] = [
  {
    title: "Base writes its docs for agents too",
    body: (
      <>
        Base publishes{" "}
        <A href="https://docs.base.org/get-started/resources-for-ai-agents">resources for AI agents</A>: an{" "}
        <A href="https://docs.base.org/llms.txt">llms.txt</A> index, a docs MCP server and installable{" "}
        <A href="https://github.com/base/skills">skills</A>. An agent can learn the chain the same way it learns Tollvex, by reading a file and
        connecting a server, with no human in between.
      </>
    ),
  },
  {
    title: "Agents can pay per request",
    body: (
      <>
        <A href="https://www.x402.org">x402</A> is an open standard for internet-native payments that brings back HTTP status 402, Payment
        Required: a server names its price, the client answers with a signed stablecoin payment, and the request goes through. No account, no
        card, no API key. Base documents it in{" "}
        <A href="https://docs.base.org/build-on-base/accept-payments/pay-per-api-request">Pay per API request</A>. Tollvex is free, so your agent
        pays nothing here, but the same agent can pay the APIs that do charge.
      </>
    ),
  },
  {
    title: "Agents can have an identity and a track record",
    body: (
      <>
        <A href="https://eips.ethereum.org/EIPS/eip-8004">ERC-8004: Trustless Agents</A> (a draft standard) gives agents an onchain identity, a
        reputation from the people who used them, and a way to have their work checked. Its Identity Registry is live on Base at{" "}
        <A href={`https://basescan.org/address/${IDENTITY}`}>{IDENTITY.slice(0, 10)}…</A> and its Reputation Registry at{" "}
        <A href={`https://basescan.org/address/${REPUTATION}`}>{REPUTATION.slice(0, 10)}…</A>. An agent that finds another agent there can look
        it up before trusting it.
      </>
    ),
  },
  {
    title: "Fast enough for a conversation",
    body: (
      <>
        Since the <A href="https://docs.base.org/upgrades/denim/200ms-blocks">Denim upgrade</A> on 5 November 2026, Base makes five complete
        blocks a second, one every 200 ms. An agent that sends a transaction sees it in a block before the user finishes reading the reply.
      </>
    ),
  },
  {
    title: "Cheap enough to do it often",
    body: (
      <>
        A Base transaction pays an execution fee on Base plus an L1 data fee for publishing its data to Ethereum, as the{" "}
        <A href="https://docs.base.org/specifications/transactions/network-fees">network fees page</A> explains, with a minimum base fee of
        0.005 gwei. That data goes to Ethereum as{" "}
        <A href="https://eips.ethereum.org/EIPS/eip-4844">EIP-4844</A> blobs, which are far cheaper than calldata. Ask{" "}
        <code className="font-mono text-fg">base.gas</code> for both parts in ETH and USD right now.
      </>
    ),
  },
  {
    title: "Wallets that can run code",
    body: (
      <>
        <A href="https://eips.ethereum.org/EIPS/eip-7702">EIP-7702</A> lets an ordinary account delegate to a smart-account contract, for
        batched calls, spending limits and sponsored gas. It works on Base today: Vitalik Buterin&apos;s account there already carries a 7702
        delegation, which <code className="font-mono text-fg">base.address</code> shows as 23 bytes of code.
      </>
    ),
  },
  {
    title: "Names people can read",
    body: (
      <>
        <A href="https://www.base.org/names">Basenames</A> such as jesse.base.eth live onchain on Base, with an avatar, links and a primary name
        for each address. <code className="font-mono text-fg">basename.resolve</code> turns them into addresses and back, so an agent can say
        who it is paying.
      </>
    ),
  },
  {
    title: "Ethereum underneath",
    body: (
      <>
        Base is an Ethereum layer 2 built by Coinbase on the open-source OP Stack. Its transactions are published to Ethereum, its contracts
        are ordinary EVM contracts, and the tools, wallets and standards above work the same way they do on Ethereum.
      </>
    ),
  },
];

const PROMISES = [
  ["Read-only", "Tollvex never holds a key, signs or sends a transaction. Swap quotes are quotes, never trades."],
  ["Base only", "Every onchain tool is pinned to Base (chain id 8453). Results from other networks are left out."],
  ["Sources named", "Each result names where it came from: Base RPC, Alchemy, Ankr, Codex, CoinGecko, Sourcify, KyberSwap, LI.FI or DefiLlama."],
];

export default async function BasePage() {
  const base = await baseUrl();
  const { apiUrl } = endpoints(base);
  const tools = builtins().filter((t) => t.category === "base");

  return (
    <>
      <section className="mx-auto max-w-6xl px-6 pt-14 lg:pt-8">
        <PageHead title="Your agent on Base" scene="STEP_GLOBE">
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

      <Divide kind={1} />
      <section id="why-base" className="mx-auto max-w-6xl scroll-mt-28 px-6">
        <SectionTitle>Why Base?</SectionTitle>
        <p className="mt-4 max-w-3xl text-lg leading-relaxed text-muted">
          An agent that acts on its own needs more than data. It needs a way to pay, a way to be trusted, and a chain that is fast and cheap enough
          to use on every request. Base is where those pieces already meet, so Tollvex reads Base and nothing else.
        </p>
        <div className="mt-10 grid gap-x-12 gap-y-10 md:grid-cols-2">
          {WHY.map((w, i) => (
            <div key={w.title} className="min-w-0 border-t border-line pt-6">
              <span className="font-mono text-sm text-toll">{String(i + 1).padStart(2, "0")}</span>
              <h3 className="mt-2 text-xl font-semibold tracking-tight">{w.title}</h3>
              <p className="mt-3 leading-relaxed text-muted">{w.body}</p>
            </div>
          ))}
        </div>
        <p className="mt-10 max-w-3xl text-sm leading-relaxed text-dim">
          Tollvex&apos;s part is the reading: balances, prices, pools, gas, contracts and names, for any agent with a free key. It never holds a key,
          signs or sends a transaction. Sources checked on 23 December 2026.
        </p>
      </section>

      <Divide kind={2} />
      <section className="mx-auto max-w-6xl px-6">
        <SectionTitle>Base in one call</SectionTitle>
        <div className="mt-8 grid gap-4 lg:grid-cols-2">
          <CodeBlock
            title="Who is jesse.base.eth?"
            code={`curl ${apiUrl}/tools/basename.resolve/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"name":"jesse.base.eth"}}'`}
          />
          <CodeBlock
            title="What does a 100 USDC swap to ETH get?"
            code={`curl ${apiUrl}/tools/base.swap_quote/run \\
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
