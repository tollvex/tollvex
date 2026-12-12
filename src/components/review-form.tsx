"use client";

import { startTransition, useActionState, useEffect, useState, type FormEvent } from "react";
import { submitReview, type FormState } from "@/app/actions";

const LABELS = ["Poor", "Fair", "Good", "Very good", "Excellent"];

export function ReviewForm({ slug, existing, max, onSaved }: { slug: string; existing: { rating: number; body: string } | null; max: number; onSaved?: () => void }) {
  const [state, action, pending] = useActionState<FormState, FormData>(submitReview, undefined);
  const [rating, setRating] = useState(existing?.rating ?? 0);
  const [hover, setHover] = useState(0);
  const [len, setLen] = useState(existing?.body.length ?? 0);
  const shown = hover || rating;

  useEffect(() => {
    if (state?.ok) onSaved?.();
  }, [state, onSaved]);

  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => action(fd));
  };

  return (
    <form onSubmit={onSubmit} className="space-y-3 rounded-xl border border-line bg-surface p-5">
      <input type="hidden" name="slug" value={slug} />
      <fieldset>
        <legend className="text-sm text-muted">{existing ? "Your review" : "Rate this tool"}</legend>
        <div className="mt-2 flex items-center gap-3" onMouseLeave={() => setHover(0)}>
          <div className="flex">
            {[1, 2, 3, 4, 5].map((n) => (
              <label key={n} className="cursor-pointer px-0.5 text-2xl leading-none" onMouseEnter={() => setHover(n)}>
                <input type="radio" name="rating" value={n} checked={rating === n} onChange={() => setRating(n)} className="peer sr-only" />
                <span className={`${n <= shown ? "text-toll" : "text-line-strong"} rounded peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-toll`} aria-hidden>
                  ★
                </span>
                <span className="sr-only">{`${n} star${n > 1 ? "s" : ""}, ${LABELS[n - 1]}`}</span>
              </label>
            ))}
          </div>
          <span className="text-sm text-dim">{shown ? LABELS[shown - 1] : "Pick 1-5"}</span>
        </div>
      </fieldset>
      <textarea
        name="body"
        defaultValue={existing?.body}
        maxLength={max}
        rows={3}
        onChange={(e) => setLen(e.target.value.length)}
        placeholder="What worked, what didn't? (optional)"
        className="w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-toll"
      />
      <div className="flex flex-wrap items-center gap-3">
        <button
          disabled={pending || !rating}
          className="h-9 cursor-pointer rounded-full bg-toll px-4 text-sm font-medium text-ink hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {pending ? "Saving…" : existing ? "Update review" : "Post review"}
        </button>
        <span className="text-xs text-dim">
          {len}/{max}
        </span>
        {state?.error && <span className="text-sm text-bad">{state.error}</span>}
        {state?.ok && <span className="text-sm text-ok">{state.ok}</span>}
      </div>
    </form>
  );
}
