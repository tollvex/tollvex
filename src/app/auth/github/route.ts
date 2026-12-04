import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { baseUrl } from "@/lib/base-url";
import { authorizeUrl, githubEnabled, newState, safeNext, STATE_COOKIE } from "@/lib/github-auth";

/** Starts "Continue with GitHub": sets a one-time state cookie and redirects to GitHub. */
export async function GET(req: Request) {
  if (!githubEnabled()) redirect("/login?error=github_off");
  const base = await baseUrl();
  const next = safeNext(new URL(req.url).searchParams.get("next"));
  const state = newState();
  const jar = await cookies();
  jar.set(STATE_COOKIE, `${state}|${next}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/auth/github",
    maxAge: 600,
  });
  redirect(authorizeUrl(`${base}/auth/github/callback`, state));
}
