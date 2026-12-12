import "server-only";
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { db, newId, now } from "./db";
import { policyFromRow, type KeyPolicy } from "./keys";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const SESSION_COOKIE = "tvx_session";
/** Script-readable twin of the session cookie, with no secret in it: static pages use it to show the signed-in header. */
export const SESSION_HINT = "tvx_in";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type User = {
  id: string;
  email: string;
  balance_micros: number;
  earnings_micros: number;
  created_at: number;
  email_verified_at: number | null;
};

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, saltHex, hashHex] = stored.split("$");
  if (algo !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(expected, actual);
}

export async function createSession(userId: string) {
  const token = randomBytes(32).toString("base64url");
  const c = await db();
  await c.execute({
    sql: "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
    args: [sha256(token), userId, now() + SESSION_TTL_MS],
  });
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  });
  jar.set(SESSION_HINT, "1", { sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: SESSION_TTL_MS / 1000 });
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    const c = await db();
    await c.execute({ sql: "DELETE FROM sessions WHERE token_hash = ?", args: [sha256(token)] });
  }
  jar.delete(SESSION_COOKIE);
  jar.delete(SESSION_HINT);
}

export async function userFromSessionToken(token: string | undefined): Promise<User | null> {
  if (!token) return null;
  const c = await db();
  const r = await c.execute({
    sql: `SELECT u.id, u.email, u.balance_micros, u.earnings_micros, u.created_at, u.email_verified_at
          FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = ? AND s.expires_at > ?`,
    args: [sha256(token), now()],
  });
  return (r.rows[0] as unknown as User) ?? null;
}

export async function getSessionUser(): Promise<User | null> {
  const jar = await cookies();
  return userFromSessionToken(jar.get(SESSION_COOKIE)?.value);
}

export async function requireUser(next = "/dashboard"): Promise<User> {
  const user = await getSessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  return user;
}

export async function createUser(email: string, password: string, creditMicros: number) {
  const c = await db();
  const id = newId();
  const ts = now();
  const tx = await c.transaction("write");
  try {
    await tx.execute({
      sql: "INSERT INTO users (id, email, password_hash, balance_micros, created_at) VALUES (?, ?, ?, ?, ?)",
      args: [id, email, await hashPassword(password), creditMicros, ts],
    });
    if (creditMicros > 0) {
      await tx.execute({
        sql: "INSERT INTO ledger (id, user_id, delta_micros, reason, created_at) VALUES (?, ?, ?, 'signup_credit', ?)",
        args: [newId(), id, creditMicros, ts],
      });
    }
    await tx.commit();
  } finally {
    tx.close();
  }
  return id;
}

/* ---------- API keys ---------- */

export function generateApiKey() {
  const key = `tvx_${randomBytes(24).toString("base64url")}`;
  return { key, prefix: key.slice(0, 12), hash: sha256(key) };
}

export async function userFromApiKey(key: string): Promise<{ user: User; apiKeyId: string; key: KeyPolicy } | null> {
  const c = await db();
  const r = await c.execute({
    sql: `SELECT k.id AS key_id, k.scopes, k.daily_limit, k.allow_models, u.id, u.email, u.balance_micros, u.earnings_micros, u.created_at, u.email_verified_at
          FROM api_keys k JOIN users u ON u.id = k.user_id
          WHERE k.key_hash = ? AND k.revoked_at IS NULL`,
    args: [sha256(key)],
  });
  const row = r.rows[0] as unknown as (User & { key_id: string; scopes: unknown; daily_limit: unknown; allow_models: unknown }) | undefined;
  if (!row) return null;
  await c.execute({ sql: "UPDATE api_keys SET last_used_at = ? WHERE id = ?", args: [now(), row.key_id] });
  const { key_id, scopes, daily_limit, allow_models, ...user } = row;
  return { user: { ...user }, apiKeyId: key_id, key: policyFromRow({ scopes, daily_limit, allow_models }) };
}
