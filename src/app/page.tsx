import Link from "next/link";
import { baseUrl } from "@/lib/base-url";
import { builtins } from "@/lib/catalog";
import { KIND_LABEL, KINDS, type Kind } from "@/lib/categories";
import { formatUsd } from "@/lib/money";
import { LIMITS } from "@/lib/quota";
import { availableModels } from "@/lib/models";
import { CodeBlock, CommandLine } from "@/components/code";
import { ListingCard } from "@/components/listing-card";
import { ServiceCount } from "@/components/service-count";
import { ButtonLink, Card, Eyebrow } from "@/components/ui";

const KIND_BLURB: Record<Kind, string> = {
  api: "Lookups and actions",
  data: "Datasets and records",
  skill: "AI tasks by Claude",
  run: "Multi-step reports",
};

/** A cross-section of the catalog for the home page. */
const FEATURED = ["quantum.run", "quantum.random", "quantum.simulate", "pqc.check", "run.domain_audit", "skill.research_brief"];

const STEPS = [
  {
    n: "01",
    title: "Get one key",
    body: "Sign up and verify your email. No card, no wallet, no trial clock.",
  },
  {
    n: "02",
    title: "Connect your agent",
    body: "Point it at SKILL.md, add the MCP server, or call the REST API. Every tool shares the same key.",
  },
  {
    n: "03",
    title: "Call anything, free",
    body: `Every tool is free within daily limits (${LIMITS.toolCallsPerDay.toLocaleString("en-US")} tool calls per day, plus a daily AI budget). Every call shows up in Usage.`,
  },
];

const FAQ = [
  {
    q: "Is the quantum part real?",
    a: "Yes, and every result says which kind it is. quantum.run executes on IBM quantum processors and quantum.random reads a hardware quantum source at ANU. The simulator computes exact quantum mechanics on classical servers and is labelled as a simulator. Post-quantum crypto tools are classical algorithms built to resist quantum attacks.",
  },
  {
    q: "Do I need an account with each provider?",
    a: "No. Tollvex holds the upstream relationships; your agent only needs a Tollvex key.",
  },
  {
    q: "Is it really free?",
    a: `Yes. There is nothing to buy. Each account gets ${LIMITS.toolCallsPerDay.toLocaleString("en-US")} tool calls per day and a daily AI budget of ${formatUsd(LIMITS.aiMicrosPerUserDay)} for Claude skills and models. Limits reset at 00:00 UTC.`,
  },
  {
    q: "What happens when a call fails?",
    a: "It does not count toward your limits. The failure is still logged in your usage history so you can see what happened.",
  },
  {
    q: "Where does the data come from?",
    a: "Every result carries an attribution field naming its source and license. Keep it when you show or reuse the output. Full list on the legal page.",
  },
];

export default async function Home() {
  const base = await baseUrl();
  const tools = builtins();
  const models = availableModels();

  return (
    <>
      <section className="relative overflow-hidden border-b border-line">
        <div className="grid-bg pointer-events-none absolute inset-0 opacity-60" />
        <div className="relative mx-auto grid max-w-6xl gap-12 px-6 pb-20 pt-20 lg:grid-cols-[1.1fr_1fr] lg:items-center">
          <div className="min-w-0">
            <Eyebrow>Quantum + free tools for AI agents</Eyebrow>
            <h1 className="mt-5 text-4xl font-semibold leading-[1.05] tracking-tight sm:text-5xl md:text-6xl">
              Quantum-ready tools
              <br />
              for <span className="text-toll">AI agents</span>.
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-muted">
              Run circuits on real IBM quantum computers, draw true quantum randomness and simulate circuits exactly, next
              to {tools.length}+ tools, data APIs and models. One free key, MCP or REST, no card.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <ButtonLink href="/signup">Get an API key</ButtonLink>
              <ButtonLink href="/quantum" variant="ghost">
                Explore quantum
              </ButtonLink>
            </div>
            <div className="mt-10 max-w-xl">
              <p className="mb-2 font-mono text-xs text-dim">Paste this into Claude Code, Cursor, Codex or any agent:</p>
              <CommandLine command={`Read ${base}/SKILL.md and connect Tollvex`} />
            </div>
          </div>

          <Card className="min-w-0 overflow-hidden shadow-2xl shadow-black/50">
            <div className="flex items-center gap-1.5 border-b border-line px-4 py-3">
              <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
              <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
              <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
              <span className="ml-3 font-mono text-[11px] text-dim">a Bell pair, one call</span>
            </div>
            <pre className="overflow-x-auto p-5 font-mono text-[12.5px] leading-relaxed">
              <span className="text-dim"># request</span>
              {"\n"}
              <span className="text-toll">POST</span> /api/v1/tools/quantum.algorithms/run
              {"\n"}Authorization: Bearer tvx_••••••••
              {"\n\n"}
              {`{ "input": { "algorithm": "bell", "shots": 1000 } }`}
              {"\n\n"}
              <span className="text-dim"># response shape</span>
              {"\n"}
              {`{
  "output": { "counts": { "00": …, "11": … },
              "probabilities": { "00": 0.5, "11": 0.5 },
              "backend": "tollvex-statevector-simulator" },
  "quota": { "tool_calls": { "used": 1, "limit": ${LIMITS.toolCallsPerDay} } },
  "request_id": "…"
}`}
            </pre>
            <div className="flex items-center justify-between border-t border-line bg-raised px-5 py-3 text-xs">
              <span className="text-muted">Want real hardware?</span>
              <Link href="/quantum" className="font-mono text-toll hover:underline">
                quantum.run on IBM →
              </Link>
            </div>
          </Card>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-20">
        <Eyebrow>How it works</Eyebrow>
        <div className="mt-8 grid gap-px overflow-hidden rounded-xl border border-line bg-line md:grid-cols-3">
          {STEPS.map((s) => (
            <div key={s.n} className="bg-surface p-7">
              <span className="font-mono text-sm text-toll">{s.n}</span>
              <h3 className="mt-3 text-lg font-semibold">{s.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">{s.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 pb-20">
        <div className="flex items-end justify-between gap-6">
          <div>
            <Eyebrow>On the market now</Eyebrow>
            <h2 className="mt-3 text-3xl font-semibold tracking-tight">
              {tools.length + models.length} resources, one free key
            </h2>
          </div>
          <ButtonLink href="/market" variant="ghost">
            See all
          </ButtonLink>
        </div>
        <div className="mt-8 grid gap-px overflow-hidden rounded-xl border border-line bg-line sm:grid-cols-3 lg:grid-cols-6">
          {[
            ...KINDS.map((k) => ({ kind: k as string, label: KIND_LABEL[k], n: tools.filter((t) => t.kind === k).length, blurb: KIND_BLURB[k] })),
            { kind: "model", label: KIND_LABEL.model, n: models.length, blurb: "Claude and open models" },
          ].map((c) => (
            <Link key={c.kind} href={`/market?kind=${c.kind}`} className="bg-surface p-5 hover:bg-raised">
              <p className="font-mono text-2xl text-toll">{c.n}</p>
              <p className="mt-1 font-medium">{c.label}</p>
              <p className="mt-1 text-xs text-dim">{c.blurb}</p>
            </Link>
          ))}
          <Link href="/market?kind=service" className="bg-surface p-5 hover:bg-raised">
            <p className="font-mono text-2xl text-toll">
              <ServiceCount />
            </p>
            <p className="mt-1 font-medium">{KIND_LABEL.service}</p>
            <p className="mt-1 text-xs text-dim">Work by people, on request</p>
          </Link>
        </div>
        <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {FEATURED.map((slug) => tools.find((t) => t.slug === slug))
            .filter((l) => l !== undefined)
            .map((l) => (
              <ListingCard key={l.slug} l={l} />
            ))}
        </div>
      </section>

      <section className="border-y border-line bg-surface/50">
        <div className="mx-auto max-w-6xl px-6 py-20">
          <Eyebrow>Connect your agent</Eyebrow>
          <h2 className="mt-3 text-3xl font-semibold tracking-tight">MCP, REST or a single sentence</h2>
          <div className="mt-8 grid gap-4 lg:grid-cols-3">
            <CodeBlock
              title="Claude Code"
              code={`claude mcp add --transport http tollvex \\\n  ${base}/mcp \\\n  --header "Authorization: Bearer $TOLLVEX_API_KEY"`}
            />
            <CodeBlock
              title="Cursor · mcp.json"
              code={`{
  "mcpServers": {
    "tollvex": {
      "url": "${base}/mcp",
      "headers": { "Authorization": "Bearer tvx_..." }
    }
  }
}`}
            />
            <CodeBlock
              title="curl"
              code={`curl ${base}/api/v1/tools/hn.search/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"query":"agents"}}'`}
            />
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-6 py-20">
        <div className="relative overflow-hidden rounded-2xl border border-line bg-surface">
          <div className="stripes absolute inset-y-0 left-0 w-2" />
          <div className="flex flex-col gap-6 p-10 pl-12 md:flex-row md:items-center md:justify-between">
            <div>
              <Eyebrow>For API builders</Eyebrow>
              <h2 className="mt-3 text-3xl font-semibold tracking-tight">
                List your API where agents look.
              </h2>
              <p className="mt-3 max-w-xl text-muted">
                Bring any HTTPS endpoint. Tollvex handles discovery, keys and rate limits, and signs every request it
                sends you.
              </p>
            </div>
            <ButtonLink href="/sellers">List an API</ButtonLink>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-3xl px-6">
        <Eyebrow>Questions</Eyebrow>
        <div className="mt-6 divide-y divide-line border-y border-line">
          {FAQ.map((f) => (
            <details key={f.q} className="group py-5">
              <summary className="flex cursor-pointer list-none items-center justify-between font-medium">
                {f.q}
                <span className="font-mono text-toll transition-transform group-open:rotate-45">+</span>
              </summary>
              <p className="mt-3 text-sm leading-relaxed text-muted">{f.a}</p>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}
