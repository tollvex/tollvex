import Link from "next/link";
import { notFound } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { baseUrl } from "@/lib/base-url";
import { getListingDetail } from "@/lib/catalog";
import { listReviews, REVIEW_MAX, reviewEligibility, VERIFIED_MIN_CALLS, VERIFIED_MIN_SUCCESS } from "@/lib/reviews";
import { formatUsd } from "@/lib/money";
import { CodeBlock } from "@/components/code";
import { TryIt } from "@/components/try-it";
import { ReviewForm } from "@/components/review-form";
import { Stars, VerifiedBadge } from "@/components/stars";
import { removeReview } from "@/app/actions";
import { Card, Pill } from "@/components/ui";

export async function generateMetadata({ params }: PageProps<"/market/[slug]">) {
  const { slug } = await params;
  return { title: slug };
}

export default async function ListingPage({ params }: PageProps<"/market/[slug]">) {
  const { slug } = await params;
  const l = await getListingDetail(slug);
  if (!l || l.status !== "live") notFound();
  const [base, user] = await Promise.all([baseUrl(), getSessionUser()]);
  const sellerId = "sellerId" in l ? l.sellerId : undefined;
  const [{ reviews, breakdown }, eligibility] = await Promise.all([
    listReviews(l.slug, user?.id),
    user ? reviewEligibility(user.id, l.slug, sellerId) : Promise.resolve(null),
  ]);
  const totalReviews = breakdown.reduce((a, b) => a + b, 0);
  const vs = "verifiedStats" in l ? l.verifiedStats : undefined;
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
            {l.verified && <VerifiedBadge />}
          </div>
          <p className="mt-2 text-xl text-fg">{l.name}</p>
          {l.rating && (
            <a href="#reviews" className="mt-2 inline-flex items-center gap-2 text-sm text-muted hover:text-fg">
              <Stars value={l.rating.average} />
              <span className="font-mono">{l.rating.average.toFixed(1)}</span>
              <span className="text-dim">
                ({l.rating.count} review{l.rating.count === 1 ? "" : "s"})
              </span>
            </a>
          )}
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

          <section id="reviews" className="scroll-mt-24">
            <h2 className="mt-12 mb-1 text-lg font-semibold">Reviews</h2>
            <p className="mb-5 text-sm text-dim">Only people who have run this tool successfully can review it.</p>
            {totalReviews > 0 && l.rating && (
              <div className="mb-6 flex flex-col gap-6 sm:flex-row sm:items-center">
                <div className="shrink-0">
                  <p className="font-mono text-4xl">{l.rating.average.toFixed(1)}</p>
                  <Stars value={l.rating.average} />
                  <p className="mt-1 text-xs text-dim">
                    {totalReviews} review{totalReviews === 1 ? "" : "s"}
                  </p>
                </div>
                <table className="w-full max-w-xs text-xs">
                  <caption className="sr-only">Reviews by star rating</caption>
                  <tbody>
                    {[5, 4, 3, 2, 1].map((n) => (
                      <tr key={n}>
                        <th scope="row" className="w-10 py-0.5 pr-2 text-left font-normal text-dim">
                          {n} ★
                        </th>
                        <td className="py-0.5">
                          <div className="h-1.5 rounded-full bg-raised">
                            <div className="h-1.5 rounded-full bg-toll" style={{ width: `${(breakdown[n - 1] / totalReviews) * 100}%` }} />
                          </div>
                        </td>
                        <td className="w-8 py-0.5 pl-2 text-right font-mono text-muted">{breakdown[n - 1]}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {!user ? (
              <p className="rounded-xl border border-dashed border-line-strong p-5 text-sm text-muted">
                <Link href={`/login?next=/market/${l.slug}%23reviews`} className="text-toll">
                  Sign in
                </Link>{" "}
                to review this tool.
              </p>
            ) : eligibility?.ok ? (
              <ReviewForm slug={l.slug} existing={eligibility.existing} max={REVIEW_MAX} />
            ) : (
              <p className="rounded-xl border border-dashed border-line-strong p-5 text-sm text-muted">{eligibility?.reason}</p>
            )}
            <ul className="mt-6 divide-y divide-line">
              {reviews.map((r) => (
                <li key={r.id} className="py-4">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <Stars value={r.rating} />
                    <span className="font-mono text-xs text-muted">{r.rating}/5</span>
                    <span className="text-dim">{r.author}</span>
                    <time className="text-xs text-dim" dateTime={new Date(r.updatedAt).toISOString()}>
                      {new Date(r.updatedAt).toISOString().slice(0, 10)}
                      {r.updatedAt !== r.createdAt && " (edited)"}
                    </time>
                    {r.mine && (
                      <form action={removeReview} className="ml-auto">
                        <input type="hidden" name="slug" value={l.slug} />
                        <button className="cursor-pointer text-xs text-dim hover:text-bad">Delete</button>
                      </form>
                    )}
                  </div>
                  {r.body && <p className="mt-2 whitespace-pre-line break-words text-sm leading-relaxed text-muted">{r.body}</p>}
                </li>
              ))}
            </ul>
            {totalReviews === 0 && <p className="text-sm text-dim">No reviews yet.</p>}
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
                <dd>{l.rating ? `${l.rating.average.toFixed(1)} / 5 (${l.rating.count})` : "no reviews yet"}</dd>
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
          {vs && !l.verified && (
            <p className="px-1 text-xs leading-relaxed text-dim">
              Not verified yet. Listings get the verified badge when the seller&apos;s email is verified and the last 7 days show at least {VERIFIED_MIN_CALLS} calls with {VERIFIED_MIN_SUCCESS * 100}% or more succeeding.
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}
