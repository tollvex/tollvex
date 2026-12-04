import { githubEnabled } from "@/lib/github-auth";

const GITHUB_PATH =
  "M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.36-3.87-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.38-5.26 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z";

/** "Continue with GitHub", shown only when the OAuth app is configured. */
export function GithubButton({ next }: { next?: string }) {
  if (!githubEnabled()) return null;
  const href = `/auth/github${next ? `?next=${encodeURIComponent(next)}` : ""}`;
  return (
    <>
      {/* A plain link: the route redirects to GitHub, so client-side navigation must not intercept it. */}
      <a
        href={href}
        className="flex h-10 w-full items-center justify-center gap-2 rounded-md border border-line-strong text-sm font-medium hover:border-muted"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
          <path d={GITHUB_PATH} />
        </svg>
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
