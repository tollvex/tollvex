import { GithubMark } from "./github-mark";

/** "Continue with GitHub", shown only when the OAuth app is configured. */
export function GithubButton({ next }: { next?: string }) {
  const href = `/auth/github${next ? `?next=${encodeURIComponent(next)}` : ""}`;
  return (
    <>
      {/* A plain link: the route redirects to GitHub, so client-side navigation must not intercept it. */}
      <a
        href={href}
        className="flex h-10 w-full items-center justify-center gap-2 rounded-full border border-line-strong text-sm font-medium hover:border-muted"
      >
        <GithubMark className="h-4 w-4" />
        Continue with GitHub
      </a>
      <div className="my-6 flex items-center gap-3 text-xs text-dim">
        <span className="h-px flex-1 bg-line" />
        or with email
        <span className="h-px flex-1 bg-line" />
      </div>
    </>
  );
}

/** Error passed back from the GitHub callback as ?error=. */
export function AuthError({ error }: { error?: string | string[] }) {
  if (typeof error !== "string" || !error) return null;
  const msg = error === "github_off" ? "GitHub sign-in is not available right now." : error;
  return <p className="mb-6 rounded-md border border-bad/40 px-3 py-2 text-sm text-bad">{msg.slice(0, 200)}</p>;
}
