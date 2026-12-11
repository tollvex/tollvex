/** Shown instantly on navigation while the server renders the next page. */
export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl px-6 py-14" aria-busy="true" aria-label="Loading">
      <div className="h-3 w-20 animate-pulse rounded bg-raised" />
      <div className="mt-4 h-9 w-2/3 max-w-lg animate-pulse rounded bg-raised" />
      <div className="mt-3 h-4 w-1/2 max-w-md animate-pulse rounded bg-raised" />
      <div className="mt-10 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="h-36 animate-pulse rounded-xl border border-line bg-surface" />
        ))}
      </div>
    </div>
  );
}
