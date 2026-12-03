import Link from "next/link";
import { notFound } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { baseUrl } from "@/lib/base-url";
import { getListing } from "@/lib/catalog";
import { formatUsd } from "@/lib/money";
import { CodeBlock } from "@/components/code";
import { TryIt } from "@/components/try-it";
import { Card, Pill } from "@/components/ui";

export async function generateMetadata({ params }: PageProps<"/market/[slug]">) {
  const { slug } = await params;
  return { title: slug };
}

export default async function ListingPage({ params }: PageProps<"/market/[slug]">) {
  const { slug } = await params;
  const l = await getListing(slug);
  if (!l || l.status !== "live") notFound();
  const [base, user] = await Promise.all([baseUrl(), getSessionUser()]);
  const body = JSON.stringify({ input: l.example });

  return (
    <div className="mx-auto max-w-6xl px-6 py-14">
      <Link href="/market" className="text-sm text-dim hover:text-fg">
        ← Market
      </Link>
      <div className="mt-6 grid gap-10 lg:grid-cols-[1fr_340px]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-mono text-3xl font-semibold tracking-tight">{l.slug}</h1>
            <Pill>{l.category}</Pill>
            {l.firstParty && <Pill tone="toll">first-party</Pill>}
          </div>
          <p className="mt-2 text-xl text-fg">{l.name}</p>
          <p className="mt-4 max-w-2xl leading-relaxed text-muted">{l.description || l.summary}</p>

          <h2 className="mt-12 mb-3 text-lg font-semibold">Try it</h2>
          <TryIt slug={l.slug} example={l.example} signedIn={!!user} />

          <h2 className="mt-12 mb-3 text-lg font-semibold">Call it</h2>
          <div className="space-y-4">
            <CodeBlock
              title="curl"
              code={`curl -X POST ${base}/api/v1/tools/${l.slug}/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '${body}'`}
            />
            <CodeBlock
              title="MCP · tools/call"
              code={JSON.stringify({ name: "run_tool", arguments: { slug: l.slug, input: l.example } }, null, 2)}
            />
          </div>

          <h2 className="mt-12 mb-3 text-lg font-semibold">Input schema</h2>
          <CodeBlock title="JSON Schema" code={JSON.stringify(l.inputSchema, null, 2)} />
        </div>

        <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start">
          <Card className="p-6">
            <p className="text-sm text-muted">Price</p>
            <p className="mt-1 font-mono text-3xl text-toll">Free</p>
            <p className="text-sm text-dim">{l.aiCostMicros ? `counts up to ${formatUsd(l.aiCostMicros)} against your daily AI limit` : "counts as one call against your daily limit"}</p>
            <dl className="mt-6 space-y-3 border-t border-line pt-4 text-sm">
              <div className="flex justify-between">
                <dt className="text-dim">Seller</dt>
                <dd>{l.seller}</dd>
              </div>
              {l.upstream && (
                <div className="flex justify-between">
                  <dt className="text-dim">Data source</dt>
                  <dd>{l.upstream}</dd>
                </div>
              )}
              <div className="flex justify-between">
                <dt className="text-dim">Failed calls</dt>
                <dd>do not count</dd>
              </div>
            </dl>
            {l.attribution && (
              <p className="mt-4 border-t border-line pt-4 text-xs leading-relaxed text-dim">
                <span className="text-muted">Attribution.</span> {l.attribution} Returned with every result.
              </p>
            )}
          </Card>
        </aside>
      </div>
    </div>
  );
}
