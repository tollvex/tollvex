import Link from "next/link";
import { notFound } from "next/navigation";
import { baseUrl } from "@/lib/base-url";
import { builtins, getListing } from "@/lib/catalog";
import { REVIEW_MAX, VERIFIED_MIN_CALLS, VERIFIED_MIN_SUCCESS, verifiedStats } from "@/lib/reviews";
import { formatUsd } from "@/lib/money";
import { CodeBlock } from "@/components/code";
import { TryIt } from "@/components/try-it";
import { VerifiedBadge } from "@/components/stars";
import { RatingLine, RatingText, ToolLive, ToolReviews } from "@/components/tool-live";
import { Card, Pill } from "@/components/ui";

/** First-party tools are prerendered; community listings render on request. */
export const generateStaticParams = () => builtins().map((l) => ({ slug: l.slug }));

export async function generateMetadata({ params }: PageProps<"/market/[slug]">) {
  const { slug } = await params;
  return { title: slug };
}

export default async function ListingPage({ params }: PageProps<"/market/[slug]">) {
  const { slug } = await params;
  const l = await getListing(slug);
  if (!l || l.status !== "live") notFound();
  const base = await baseUrl();
  const vs = "sellerId" in l ? await verifiedStats(l.slug, l.sellerId) : undefined;
  const verified = !!vs?.verified;
  // Single quotes in the example must survive the shell's single-quoted -d argument.
  const body = JSON.stringify({ input: l.example }).replaceAll("'", `'\\''`);

  return (
    <ToolLive slug={l.slug}>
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
            {verified && <VerifiedBadge />}
          </div>
          <p className="mt-2 text-xl text-fg">{l.name}</p>
          <RatingLine />
          <p className="mt-4 max-w-2xl leading-relaxed text-muted">{l.description || l.summary}</p>

          <h2 className="mt-12 mb-3 text-lg font-semibold">Try it</h2>
          <TryIt slug={l.slug} example={l.example} />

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

          <section id="reviews" className="scroll-mt-24">
            <h2 className="mt-12 mb-1 text-lg font-semibold">Reviews</h2>
            <p className="mb-5 text-sm text-dim">Only people who have run this tool successfully can review it.</p>
            <ToolReviews max={REVIEW_MAX} />
          </section>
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
                <dt className="text-dim">Rating</dt>
                <dd>
                  <RatingText />
                </dd>
              </div>
              {vs && (
                <div className="flex justify-between gap-4">
                  <dt className="text-dim">Last 7 days</dt>
                  <dd className="text-right">
                    {vs.calls} calls{vs.successRate !== null && ` · ${Math.round(vs.successRate * 100)}% ok`}
                  </dd>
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
            {(l.limits || l.globalDailyLimit) && (
              <p className="mt-4 border-t border-line pt-4 text-xs leading-relaxed text-dim">
                <span className="text-muted">Upstream limits.</span> {l.limits}
                {l.globalDailyLimit ? ` Shared by all Tollvex users: ${l.globalDailyLimit} fresh calls per day.` : ""}
              </p>
            )}
          </Card>
          {vs && !verified && (
            <p className="px-1 text-xs leading-relaxed text-dim">
              Not verified yet. Listings get the verified badge when the seller&apos;s email is verified and the last 7 days show at least {VERIFIED_MIN_CALLS} calls with {VERIFIED_MIN_SUCCESS * 100}% or more succeeding.
            </p>
          )}
        </aside>
      </div>
    </div>
    </ToolLive>
  );
}
