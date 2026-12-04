import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createSession } from "@/lib/auth";
import { baseUrl } from "@/lib/base-url";
import { githubEnabled, githubIdentity, safeNext, STATE_COOKIE, upsertGithubUser } from "@/lib/github-auth";

const fail = (msg: string): never => redirect(`/login?error=${encodeURIComponent(msg)}`);

/** GitHub redirects here with ?code&state. Signs the user in, creating the account if it is new. */
export async function GET(req: Request) {
  if (!githubEnabled()) fail("GitHub sign-in is not enabled.");
  const url = new URL(req.url);
  const jar = await cookies();
  const [expected, nextRaw] = (jar.get(STATE_COOKIE)?.value ?? "").split("|");
  jar.delete({ name: STATE_COOKIE, path: "/auth/github" });
  if (url.searchParams.get("error")) fail("GitHub sign-in was cancelled.");
  const code = url.searchParams.get("code");
  if (!code || !expected || url.searchParams.get("state") !== expected) fail("GitHub sign-in expired. Please try again.");

  let error: string | null = null;
  try {
    const { githubId, email } = await githubIdentity(code!, `${await baseUrl()}/auth/github/callback`);
    await createSession(await upsertGithubUser(githubId, email));
  } catch (e) {
    error = e instanceof Error ? e.message.slice(0, 200) : "GitHub sign-in failed.";
  }
  // redirect() throws, so it stays outside the try block.
  if (error) fail(error);
  redirect(safeNext(nextRaw));
}
