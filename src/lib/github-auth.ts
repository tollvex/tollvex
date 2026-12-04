import "server-only";
import { randomBytes } from "node:crypto";
import { db, newId, now } from "./db";

/**
 * "Continue with GitHub" (OAuth App, web flow). Off until GITHUB_CLIENT_ID and
 * GITHUB_CLIENT_SECRET are set. GitHub only hands over verified emails here,
 * so a GitHub sign-in counts as a verified email.
 */

export const STATE_COOKIE = "tvx_gh_state";
export const githubEnabled = () => !!process.env.GITHUB_CLIENT_ID && !!process.env.GITHUB_CLIENT_SECRET;

/** A same-site path to go to after sign-in; anything else falls back to the dashboard. */
export const safeNext = (v: string | null | undefined) => (v && /^\/(?![/\\])/.test(v) ? v : "/dashboard");

export function authorizeUrl(redirectUri: string, state: string) {
  const u = new URL("https://github.com/login/oauth/authorize");
  u.searchParams.set("client_id", process.env.GITHUB_CLIENT_ID!);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("scope", "read:user user:email");
  u.searchParams.set("state", state);
  u.searchParams.set("allow_signup", "true");
  return u.toString();
}

export const newState = () => randomBytes(24).toString("base64url");

const gh = (path: string, token: string) =>
  fetch(`https://api.github.com${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "Tollvex", "x-github-api-version": "2022-11-28" },
    signal: AbortSignal.timeout(10_000),
  });

/** Exchanges the code and returns the GitHub user id and primary verified email. */
export async function githubIdentity(code: string, redirectUri: string): Promise<{ githubId: string; email: string }> {
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "user-agent": "Tollvex" },
    body: JSON.stringify({ client_id: process.env.GITHUB_CLIENT_ID, client_secret: process.env.GITHUB_CLIENT_SECRET, code, redirect_uri: redirectUri }),
    signal: AbortSignal.timeout(10_000),
  });
  const tok = (await tokenRes.json().catch(() => ({}))) as { access_token?: string; error_description?: string };
  if (!tok.access_token) throw new Error(tok.error_description ?? "GitHub did not return an access token");

  const [userRes, emailsRes] = await Promise.all([gh("/user", tok.access_token), gh("/user/emails", tok.access_token)]);
  if (!userRes.ok || !emailsRes.ok) throw new Error(`GitHub API returned ${userRes.status}/${emailsRes.status}`);
  const user = (await userRes.json()) as { id: number };
  const emails = (await emailsRes.json()) as { email: string; primary: boolean; verified: boolean }[];
  const email = (emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified))?.email;
  if (!email) throw new Error("Your GitHub account has no verified email. Verify one on GitHub, or sign up with email.");
  return { githubId: String(user.id), email: email.toLowerCase() };
}

/**
 * Finds the Tollvex account for this GitHub identity: by GitHub id, then by
 * email (linking it), or creates one. Returns the user id.
 */
export async function upsertGithubUser(githubId: string, email: string): Promise<string> {
  const c = await db();
  const byGithub = await c.execute({ sql: "SELECT id FROM users WHERE github_id = ?", args: [githubId] });
  if (byGithub.rows[0]) return String(byGithub.rows[0].id);

  const byEmail = await c.execute({ sql: "SELECT id, github_id FROM users WHERE email = ?", args: [email] });
  const found = byEmail.rows[0];
  if (found) {
    if (found.github_id && String(found.github_id) !== githubId) {
      throw new Error("This email is already linked to a different GitHub account.");
    }
    await c.execute({
      sql: "UPDATE users SET github_id = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?",
      args: [githubId, now(), String(found.id)],
    });
    return String(found.id);
  }

  const id = newId();
  // No password: "github" can never match a scrypt hash, so email sign-in stays closed until a reset flow exists.
  await c.execute({
    sql: "INSERT INTO users (id, email, password_hash, balance_micros, created_at, email_verified_at, github_id) VALUES (?, ?, 'github', 0, ?, ?, ?)",
    args: [id, email, now(), now(), githubId],
  });
  return id;
}
