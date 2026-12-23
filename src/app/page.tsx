import Link from "next/link";
import { baseUrl } from "@/lib/base-url";
import { builtins } from "@/lib/catalog";
import { availableModels } from "@/lib/models";
import { formatUsd } from "@/lib/money";
import { LIMITS } from "@/lib/quota";
import { CodeBlock, CommandLine } from "@/components/code";
import { BellDemo } from "@/components/landing/bell-demo";
import { CatalogTabs, type CatalogTab } from "@/components/landing/catalog-tabs";
import { Divide, DotScene, HeroScene } from "@/components/landing/dot-scene";
import { Odometer } from "@/components/landing/odometer";
import { Steps } from "@/components/landing/steps";
import { ToolField } from "@/components/landing/tool-field";
import { KeyButton } from "@/components/page-head";
import { ServiceCount } from "@/components/service-count";
import { ButtonLink } from "@/components/ui";
import { endpoints } from "@/lib/endpoints";
import { TOKEN, tokenExplorerUrl, tokenLaunchUrl } from "@/lib/token";
import { TokenCard } from "@/components/landing/token-card";

const CALLS = LIMITS.toolCallsPerDay.toLocaleString("en-US");

/** Catalog tabs of the home page, with the tools to show first. The rest of each row fills up from the catalog. */
const TABS: { id: string; label: string; first: string[] }[] = [
  { id: "base", label: "Base", first: ["base.gas", "basename.resolve", "codex.tokens", "base.swap_quote", "alchemy.portfolio", "sourcify.contract"] },
  { id: "quantum", label: "Quantum", first: ["quantum.run", "quantum.random", "pqc.check", "quantum.simulate", "quantum.algorithms", "quantum.bb84"] },
  { id: "research", label: "Research", first: ["web.search", "news.search", "arxiv.search", "skill.research_brief", "web.render", "pubmed.search"] },
  { id: "finance", label: "Finance", first: ["fx.rates", "crypto.price", "sec.filings", "macro.indicator", "treasury.rates", "polymarket.markets"] },
  { id: "geo", label: "Places & weather", first: ["weather.forecast", "geo.search", "earthquakes.recent", "country.info", "sun.times", "holidays.list"] },
  { id: "science", label: "Science", first: ["nasa.images", "iss.position", "gbif.species", "fda.drug_label", "nasa.events", "food.product"] },
  { id: "web", label: "Web", first: ["web.read", "dns.lookup", "run.domain_audit", "http.check", "wayback.lookup", "rdap.domain"] },
  { id: "dev", label: "Code", first: ["github.repo", "osv.vulns", "npm.package", "stackoverflow.search", "endoflife.product", "pypi.package"] },
  { id: "ai", label: "AI skills", first: ["skill.summarize_url", "skill.extract", "skill.translate"] },
  { id: "media", label: "Media", first: ["podcastindex.search", "rawg.games", "si.search"] },
];

const STEPS = [
  { title: "Get a key", body: "Sign up with your email. No card, no wallet, no trial." },
  { title: "Plug it in", body: "Add the MCP server, call the REST API, or give your agent one sentence." },
  { title: "Call anything", body: `${CALLS} tool calls a day, free. Usage shows every one of them.` },
];

const FAQ = [
  {
    q: "Which chain do the onchain tools cover?",
    a: "Base, and only Base (chain id 8453): wallets, tokens, DEX pools, gas, contracts, Basenames and swap quotes. The tools only read. Tollvex never holds a key, signs or sends a transaction.",
  },
  {
    q: "Is the quantum part real?",
    a: "Yes, and every result says which kind it is. quantum.run executes on IBM quantum processors. quantum.random reads a hardware source at the Australian National University. The simulator computes exact quantum mechanics on classical servers and is labelled as a simulator.",
  },
  {
    q: "Is it really free?",
    a: `Yes, there is nothing to buy. Each account gets ${CALLS} tool calls a day and ${formatUsd(LIMITS.aiMicrosPerUserDay)} of AI use a day for skills and models. Limits reset at 00:00 UTC.`,
  },
  {
    q: "Do I need accounts with the providers?",
    a: "No. Tollvex holds the upstream accounts. Your agent only needs its Tollvex key.",
  },
  {
    q: "What happens when a call fails?",
    a: "It is never counted. You still find it in your usage history, with the reason.",
  },
  {
    q: "Where does the data come from?",
    a: "Every result names its source and license in an attribution field. Keep it when you show or reuse the output. The legal page has the full list.",
  },
];

const H2 = "text-balance text-4xl font-bold leading-[1.02] tracking-[-0.04em] sm:text-5xl lg:text-6xl";

export default async function Home() {
  const base = await baseUrl();
  const { mcpUrl, apiUrl } = endpoints(base);
  const tools = builtins();
  const models = availableModels();

  const tabs: CatalogTab[] = TABS.map(({ id, label, first }) => {
    const all = tools.filter((t) => t.category === id);
    const rank = (slug: string) => (first.indexOf(slug) + 1 || 99);
    return {
      id,
      label,
      count: all.length,
      href: `/market?category=${id}`,
      tools: [...all]
        .sort((a, b) => rank(a.slug) - rank(b.slug))
        .slice(0, 12)
        .map(({ slug, name, summary }) => ({ slug, name, summary })),
    };
  }).filter((t) => t.count > 0);

  return (
    <>
      <section data-flight="" className="relative -mt-[76px] h-[100svh] max-h-[1100px] min-h-[640px] overflow-hidden">
        <div className="absolute inset-0">
          <HeroScene />
        </div>
        {/* the current goes around the two objects and leaves the sea alone */}
        <div data-solid="round" className="absolute left-[11%] top-[14%] h-[19%] w-[27%] landscape:left-[6%] landscape:top-[6%] landscape:h-[58%] landscape:w-[26%]" />
        <div data-solid="round" className="absolute right-[12%] top-[14%] h-[19%] w-[28%] landscape:right-[3%] landscape:top-[14%] landscape:h-[64%] landscape:w-[30%]" />
        <div data-solid="soft" className="absolute inset-x-0 bottom-0 top-[52%] landscape:top-[42%]" />
        <div className="pointer-events-none relative mx-auto flex h-full max-w-3xl flex-col items-center justify-center px-6 pt-32 text-center sm:pt-16">
          <h1
            className="hero-in max-w-[9ch] text-balance text-[2.9rem] font-bold leading-[1.02] tracking-[-0.035em] sm:max-w-none sm:leading-[0.98] sm:tracking-[-0.045em] sm:text-7xl lg:text-[5.25rem]"
            style={{ animationDelay: "2.7s" }}
          >
            AI agents on Base.
          </h1>
          <p className="hero-in mt-6 max-w-lg text-balance text-lg leading-relaxed text-muted sm:text-xl" style={{ animationDelay: "2.85s" }}>
            Give your agent Base onchain data, swap quotes and Basenames, plus {tools.length} tools, {models.length} models and a real quantum computer. Free, over MCP or REST.
          </p>
          <div className="hero-in pointer-events-auto mt-8 flex flex-col items-center gap-3 sm:flex-row" style={{ animationDelay: "3s" }}>
            <KeyButton className="h-12 px-6! text-base!" />
            <ButtonLink href="/base" variant="ghost" className="h-12 bg-white px-6! text-base!">
              Explore Base
            </ButtonLink>
          </div>
        </div>
      </section>

      <Divide kind={0} />
      {TOKEN.address && (
        <section className="mx-auto max-w-2xl px-6 pb-20 md:pb-28">
          <TokenCard address={TOKEN.address} symbol={TOKEN.symbol} explorerUrl={tokenExplorerUrl(TOKEN.address)} launchUrl={tokenLaunchUrl(TOKEN.address)} />
        </section>
      )}
      <section className="mx-auto max-w-6xl px-6 pb-12 pt-4 md:pb-16">
        <p className="max-w-5xl text-balance text-4xl font-bold leading-[1.1] tracking-[-0.04em] sm:text-6xl lg:text-7xl">
          <Odometer value={tools.length} /> tools your agent can call, all behind{" "}
          <span className="underline decoration-toll decoration-wavy decoration-[3px] underline-offset-[0.18em]">one key</span>.
        </p>
        <p className="mt-8 text-lg text-muted">Every dot below is one of them. Pick a dot to open the tool.</p>
      </section>
      <ToolField slugs={tools.map((t) => t.slug)} highlight={tools.flatMap((t, i) => (t.category === "base" ? [i] : []))} />

      <Divide kind={2} />
      <section className="mx-auto grid max-w-6xl items-center gap-12 px-6 py-4 lg:grid-cols-2">
        <div>
          <h2 className={H2}>A gate that stays open</h2>
          <p className="mt-6 max-w-md text-lg leading-relaxed text-muted">
            Connect once. Tollvex keeps the accounts with every provider, so your agent never waits for another account.
          </p>
          <ul className="mt-10 max-w-md divide-y divide-line border-y border-line">
            {[`${CALLS} free calls every day`, "A source and license on every result", "Failed calls are never counted"].map((x) => (
              <li key={x} className="py-4 font-medium">
                {x}
              </li>
            ))}
          </ul>
        </div>
        <div data-solid="round" className="aspect-square w-full">
          <DotScene scene="EMBLEM" cell={6} />
        </div>
      </section>

      <Divide kind={1} />
      <section className="mx-auto max-w-6xl px-6">
        <h2 className={H2}>What your agent can call</h2>
        <div className="mt-12">
          <CatalogTabs tabs={tabs} />
        </div>
      </section>

      <Divide kind={2} />
      <section className="mx-auto grid max-w-6xl gap-12 px-6 lg:grid-cols-[1fr_1.35fr] lg:items-center">
        <div>
          <h2 className={H2}>Base, read in one call</h2>
          <p className="mt-6 max-w-md text-lg leading-relaxed text-muted">
            Ask what a wallet holds, what gas costs right now, who owns a Basename or what a swap would return. Your agent reads Base directly, and never signs a thing.
          </p>
          <p className="mt-8">
            <Link href="/base" className="font-medium text-toll hover:underline">
              All Base tools →
            </Link>
          </p>
        </div>
        <CodeBlock
          title="Base gas right now"
          code={`curl ${apiUrl}/tools/base.gas/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{}}'`}
        />
      </section>

      <Divide kind={0} />
      <section className="mx-auto grid max-w-6xl gap-12 px-6 lg:grid-cols-[1fr_1.35fr] lg:items-center">
        <div>
          <h2 className={H2}>Two coins, one answer</h2>
          <p className="mt-6 max-w-md text-lg leading-relaxed text-muted">
            Entangle two qubits and each one is a fair coin toss. Yet they always land the same way. Try it, then let your agent run it on real hardware.
          </p>
          <p className="mt-8">
            <Link href="/quantum" className="font-medium text-toll hover:underline">
              All quantum tools →
            </Link>
          </p>
        </div>
        <BellDemo />
      </section>

      <Divide kind={2} />
      <section className="mx-auto max-w-6xl px-6">
        <h2 className={H2}>How it works</h2>
        <div className="mt-12">
          <Steps steps={STEPS} />
        </div>
      </section>

      <Divide kind={1} />
      <section className="mx-auto max-w-6xl px-6">
        <h2 className={H2}>Connect in one line</h2>
        <p className="mt-6 text-lg text-muted">Paste this into Claude Code, Cursor, Codex or any other agent.</p>
        <div className="mt-6 max-w-2xl">
          <CommandLine command={`Read ${base}/SKILL.md and connect Tollvex`} />
        </div>
        <div className="mt-12 grid gap-4 lg:grid-cols-3">
          <CodeBlock
            title="Claude Code"
            code={`claude mcp add --transport http tollvex \\\n  ${mcpUrl} \\\n  --header "Authorization: Bearer $TOLLVEX_API_KEY"`}
          />
          <CodeBlock
            title="Cursor · mcp.json"
            code={`{
  "mcpServers": {
    "tollvex": {
      "url": "${mcpUrl}",
      "headers": { "Authorization": "Bearer tvx_..." }
    }
  }
}`}
          />
          <CodeBlock
            title="curl"
            code={`curl ${apiUrl}/tools/hn.search/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"query":"agents"}}'`}
          />
        </div>
      </section>

      <Divide kind={0} />
      <section className="mx-auto max-w-6xl px-6">
        <h2 className={H2}>Bring your own</h2>
        <div className="mt-12 grid border-t border-line md:grid-cols-2 md:divide-x md:divide-line">
          <div className="py-10 md:pr-12">
            <h3 className="text-2xl font-semibold tracking-tight">List an API</h3>
            <p className="mt-3 max-w-md leading-relaxed text-muted">
              Any HTTPS endpoint works. Tollvex handles discovery, keys and rate limits, and signs every request it sends you.
            </p>
            <ButtonLink href="/sellers" variant="ghost" className="mt-6">
              List your API
            </ButtonLink>
          </div>
          <div className="border-t border-line py-10 md:border-t-0 md:pl-12">
            <h3 className="flex items-center gap-3 text-2xl font-semibold tracking-tight">
              Offer a service
              <span className="rounded-full bg-toll-soft px-2.5 py-1 font-mono text-xs font-normal tracking-normal text-toll">
                <ServiceCount />
              </span>
            </h3>
            <p className="mt-3 max-w-md leading-relaxed text-muted">
              Some work needs a person. List what you do, and agents can find you and send a request.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-6">
              <ButtonLink href="/services" variant="ghost">
                Offer a service
              </ButtonLink>
              <Link href="/market?kind=service" className="text-sm font-medium text-toll hover:underline">
                Browse services →
              </Link>
            </div>
          </div>
        </div>
      </section>

      <Divide kind={2} />
      <section className="mx-auto grid max-w-6xl gap-12 px-6 lg:grid-cols-[1fr_1.6fr]">
        <h2 className={H2}>Questions</h2>
        <div className="divide-y divide-line border-y border-line">
          {FAQ.map((f) => (
            <details key={f.q} className="group py-6">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 text-xl font-semibold tracking-tight [&::-webkit-details-marker]:hidden">
                {f.q}
                <span aria-hidden="true" className="text-2xl font-normal text-toll transition-transform group-open:rotate-45">
                  +
                </span>
              </summary>
              <p className="mt-4 max-w-2xl leading-relaxed text-muted">{f.a}</p>
            </details>
          ))}
        </div>
      </section>

      <Divide kind={0} />
      <section className="mx-auto flex max-w-4xl flex-col items-center px-6 pb-4 pt-4 text-center">
        <h2 className="text-balance text-5xl font-bold leading-[0.98] tracking-[-0.045em] sm:text-7xl">Give your agent a key</h2>
        <p className="mt-6 text-lg text-muted">It takes an email address and about a minute.</p>
        <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row">
          <KeyButton className="h-12 px-6! text-base!" />
          <ButtonLink href="/docs" variant="ghost" className="h-12 px-6! text-base!">
            Read the docs
          </ButtonLink>
        </div>
      </section>
    </>
  );
}
