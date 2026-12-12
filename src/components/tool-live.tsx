"use client";

import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { removeReview } from "@/app/actions";
import type { Rating, Review, ReviewEligibility } from "@/lib/reviews";
import { ReviewForm } from "./review-form";
import { Stars } from "./stars";

type Live = { signedIn: boolean; reviews: Review[]; breakdown: number[]; rating: Rating | null; eligibility: ReviewEligibility | null };
const Ctx = createContext<{ slug: string; live: Live | null; failed: boolean; reload: () => void }>({ slug: "", live: null, failed: false, reload: () => {} });

/** Loads reviews and the viewer's state after the prerendered tool page is on screen. */
export function ToolLive({ slug, children }: { slug: string; children: ReactNode }) {
  const [live, setLive] = useState<Live | null>(null);
  const [failed, setFailed] = useState(false);
  const [n, setN] = useState(0);
  const reload = useCallback(() => setN((x) => x + 1), []);
  useEffect(() => {
    const ac = new AbortController();
    fetch(`/api/site/tool/${slug}`, { signal: ac.signal, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((j) => {
        setLive(j);
        setFailed(false);
      })
      .catch(() => !ac.signal.aborted && setFailed(true));
    return () => ac.abort();
  }, [slug, n]);
  useEffect(() => {
    window.addEventListener("tvx:ran", reload);
    return () => window.removeEventListener("tvx:ran", reload);
  }, [reload]);
  return <Ctx value={{ slug, live, failed, reload }}>{children}</Ctx>;
}

/** Stars under the title; nothing while there are no reviews. */
export function RatingLine() {
  const rating = useContext(Ctx).live?.rating;
  if (!rating) return null;
  return (
    <a href="#reviews" className="mt-2 inline-flex items-center gap-2 text-sm text-muted hover:text-fg">
      <Stars value={rating.average} />
      <span className="font-mono">{rating.average.toFixed(1)}</span>
      <span className="text-dim">
        ({rating.count} review{rating.count === 1 ? "" : "s"})
      </span>
    </a>
  );
}

export function RatingText() {
  const { live } = useContext(Ctx);
  if (!live) return <>…</>;
  return <>{live.rating ? `${live.rating.average.toFixed(1)} / 5 (${live.rating.count})` : "no reviews yet"}</>;
}

export function ToolReviews({ max }: { max: number }) {
  const { slug, live, failed, reload } = useContext(Ctx);
  const box = "rounded-xl border border-dashed border-line-strong p-5 text-sm text-muted";
  if (!live)
    return failed ? (
      <p className={box}>
        Reviews could not be loaded.{" "}
        <button onClick={reload} className="cursor-pointer text-toll">
          Try again
        </button>
      </p>
    ) : (
      <div className="h-16 animate-pulse rounded-xl border border-line bg-surface" aria-busy="true" />
    );
  const { reviews, breakdown, rating, eligibility } = live;
  const total = breakdown.reduce((a, b) => a + b, 0);
  return (
    <>
      {total > 0 && rating && (
        <div className="mb-6 flex flex-col gap-6 sm:flex-row sm:items-center">
          <div className="shrink-0">
            <p className="font-mono text-4xl">{rating.average.toFixed(1)}</p>
            <Stars value={rating.average} />
            <p className="mt-1 text-xs text-dim">
              {total} review{total === 1 ? "" : "s"}
            </p>
          </div>
          <table className="w-full max-w-xs text-xs">
            <caption className="sr-only">Reviews by star rating</caption>
            <tbody>
              {[5, 4, 3, 2, 1].map((s) => (
                <tr key={s}>
                  <th scope="row" className="w-10 py-0.5 pr-2 text-left font-normal text-dim">
                    {s} ★
                  </th>
                  <td className="py-0.5">
                    <div className="h-1.5 rounded-full bg-raised">
                      <div className="h-1.5 rounded-full bg-toll" style={{ width: `${(breakdown[s - 1] / total) * 100}%` }} />
                    </div>
                  </td>
                  <td className="w-8 py-0.5 pl-2 text-right font-mono text-muted">{breakdown[s - 1]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!live.signedIn ? (
        <p className={box}>
          <Link href={`/login?next=/market/${slug}%23reviews`} className="text-toll">
            Sign in
          </Link>{" "}
          to review this tool.
        </p>
      ) : eligibility?.ok ? (
        <ReviewForm key={slug} slug={slug} existing={eligibility.existing} max={max} onSaved={reload} />
      ) : (
        <p className={box}>{eligibility?.reason}</p>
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
                <form
                  action={async (fd) => {
                    await removeReview(fd);
                    reload();
                  }}
                  className="ml-auto"
                >
                  <input type="hidden" name="slug" value={slug} />
                  <button className="cursor-pointer text-xs text-dim hover:text-bad">Delete</button>
                </form>
              )}
            </div>
            {r.body && <p className="mt-2 whitespace-pre-line break-words text-sm leading-relaxed text-muted">{r.body}</p>}
          </li>
        ))}
      </ul>
      {total === 0 && <p className="text-sm text-dim">No reviews yet.</p>}
    </>
  );
}
