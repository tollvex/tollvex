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
import { endpoints } from "@/lib/endpoints";

/** First-party tools are prerendered; community listings render on request. */
export const generateStaticParams = () => builtins().map((l) => ({ slug: l.slug }));

export async function generateMetadata({ params }: PageProps<"/market/[slug]">) {
  const { slug } = await params;
  const l = await getListing(slug);
  return { title: l ? `${l.name} (${slug})` : slug, description: l?.summary };
}

export default async function ListingPage({ params }: PageProps<"/market/[slug]">) {
  const { slug } = await params;
  const l = await getListing(slug);
  if (!l || l.status !== "live") notFound();
  const base = await baseUrl();
  const { apiUrl } = endpoints(base);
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
            <h1 className="min-w-0 break-words font-mono text-3xl font-semibold tracking-tight sm:text-4xl">{l.slug}</h1>
            <Pill>{l.category}</Pill>
            {l.firstParty && <Pill tone="toll">by Tollvex</Pill>}
            {verified && <VerifiedBadge />}
          </div>
          <p className="mt-2 text-xl text-fg">{l.name}</p>
          <RatingLine />
          <p className="mt-4 max-w-2xl leading-relaxed text-muted">{l.description || l.summary}</p>

          <h2 className="mt-12 mb-4 text-2xl font-semibold tracking-tight">Try it</h2>
          <TryIt slug={l.slug} example={l.example} />

          <h2 className="mt-12 mb-4 text-2xl font-semibold tracking-tight">Call it</h2>
          <div className="space-y-4">
            <CodeBlock
              title="curl"
              code={`curl -X POST ${apiUrl}/tools/${l.slug}/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '${body}'`}
            />
            <CodeBlock
              title="MCP · tools/call"
              code={JSON.stringify({ name: "run_tool", arguments: { slug: l.slug, input: l.example } }, null, 2)}
            />
          </div>

          <h2 className="mt-12 mb-4 text-2xl font-semibold tracking-tight">Input</h2>
          <CodeBlock title="JSON Schema" code={JSON.stringify(l.inputSchema, null, 2)} />

          <section id="reviews" className="scroll-mt-24">
            <h2 className="mt-12 mb-1 text-2xl font-semibold tracking-tight">Reviews</h2>
            <p className="mb-5 text-sm text-dim">Only people who ran this tool can review it.</p>
            <ToolReviews max={REVIEW_MAX} />
          </section>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start">
          <Card className="p-6">
            <p className="text-sm text-muted">Price</p>
            <p className="mt-1 font-mono text-3xl text-toll">Free</p>
            <p className="text-sm text-dim">{l.aiCostMicros ? `Uses up to ${formatUsd(l.aiCostMicros)} of your daily AI limit` : "Uses one call of your daily limit"}</p>
            <dl className="mt-6 space-y-3 border-t border-line pt-4 text-sm">
              <div className="flex justify-between">
                <dt className="text-dim">Listed by</dt>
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
                <dd>Never counted</dd>
              </div>
            </dl>
            {l.attribution && (
              <p className="mt-4 border-t border-line pt-4 text-xs leading-relaxed text-dim">
                <span className="text-muted">Source.</span> {l.attribution} This credit comes with every result.
              </p>
            )}
            {(l.limits || l.globalDailyLimit) && (
              <p className="mt-4 border-t border-line pt-4 text-xs leading-relaxed text-dim">
                <span className="text-muted">Limits.</span> {l.limits}
                {l.globalDailyLimit ? ` All users share ${l.globalDailyLimit} fresh calls a day${l.userDailyLimit ? `, at most ${l.userDailyLimit} each` : ""}.` : ""}
              </p>
            )}
          </Card>
          {vs && !verified && (
            <p className="px-1 text-xs leading-relaxed text-dim">
              Not verified yet. The badge needs a verified email and at least {VERIFIED_MIN_CALLS} calls in the last 7 days, {VERIFIED_MIN_SUCCESS * 100}% of them successful.
            </p>
          )}
        </aside>
      </div>
    </div>
    </ToolLive>
  );
}
