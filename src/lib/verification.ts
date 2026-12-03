import "server-only";
import { randomInt } from "node:crypto";
import { sha256 } from "./auth";
import { db, newId, now } from "./db";
import { sendEmail, verificationEmail } from "./email";
import { SIGNUP_CREDIT_MICROS } from "./money";

const CODE_TTL_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const RESEND_GAP_MS = 60 * 1000;
const MAX_SENDS_PER_DAY = 5;

/** Throwaway-inbox providers commonly used to farm signup credit. */
const DISPOSABLE = new Set(
  "mailinator.com guerrillamail.com guerrillamail.net sharklasers.com grr.la 10minutemail.com 10minutemail.net temp-mail.org tempmail.com tempmail.net tempmailo.com yopmail.com yopmail.net trashmail.com trashmail.de getnada.com nada.email dispostable.com maildrop.cc throwawaymail.com fakeinbox.com mintemail.com mohmal.com emailondeck.com tempr.email discard.email spamgourmet.com mailnesia.com burnermail.io 1secmail.com 1secmail.net moakt.com mailpoof.com tmail.ws tmpmail.org emailfake.com inboxkitten.com mail.tm".split(" "),
);

export const isDisposableEmail = (email: string) => DISPOSABLE.has(email.split("@")[1]?.toLowerCase() ?? "");

const hashCode = (userId: string, code: string) => sha256(`${userId}:${code}`);

export type SendResult = { ok: true } | { ok: false; error: string };

/** Creates a fresh code (invalidating older ones) and emails it, within rate limits. */
export async function sendVerificationCode(user: { id: string; email: string }, base: string): Promise<SendResult> {
  const c = await db();
  const recent = await c.execute({
    sql: "SELECT created_at FROM email_codes WHERE user_id = ? AND created_at > ? ORDER BY created_at DESC",
    args: [user.id, now() - 86_400_000],
  });
  const last = Number(recent.rows[0]?.created_at ?? 0);
  if (last && now() - last < RESEND_GAP_MS) {
    return { ok: false, error: `Please wait ${Math.ceil((RESEND_GAP_MS - (now() - last)) / 1000)} seconds before requesting another code.` };
  }
  if (recent.rows.length >= MAX_SENDS_PER_DAY) return { ok: false, error: "Too many codes requested today. Try again tomorrow." };

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await c.batch(
    [
      { sql: "UPDATE email_codes SET expires_at = 0 WHERE user_id = ?", args: [user.id] },
      {
        sql: "INSERT INTO email_codes (id, user_id, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)",
        args: [newId(), user.id, hashCode(user.id, code), now() + CODE_TTL_MS, now()],
      },
    ],
    "write",
  );
  try {
    await sendEmail({ to: user.email, ...verificationEmail(code, `${base}/verify?code=${code}`) });
    return { ok: true };
  } catch (e) {
    console.error("verification email failed", e);
    return { ok: false, error: "We could not send the email right now. Try again in a minute." };
  }
}

export type VerifyResult = { ok: true; credited: number } | { ok: false; error: string };

/** Checks the latest live code; on success marks the email verified and grants the one-time signup credit. */
export async function verifyCode(userId: string, code: string): Promise<VerifyResult> {
  const clean = code.replace(/\D/g, "");
  if (clean.length !== 6) return { ok: false, error: "Enter the 6-digit code from the email." };
  const c = await db();
  const r = await c.execute({
    sql: "SELECT id, code_hash, attempts, expires_at FROM email_codes WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
    args: [userId],
  });
  const row = r.rows[0];
  if (!row || Number(row.expires_at) < now()) return { ok: false, error: "This code has expired. Request a new one." };
  if (Number(row.attempts) >= MAX_ATTEMPTS) return { ok: false, error: "Too many wrong attempts. Request a new code." };
  if (row.code_hash !== hashCode(userId, clean)) {
    await c.execute({ sql: "UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?", args: [row.id] });
    const left = MAX_ATTEMPTS - Number(row.attempts) - 1;
    return { ok: false, error: left > 0 ? `Wrong code. ${left} attempt${left === 1 ? "" : "s"} left.` : "Too many wrong attempts. Request a new code." };
  }

  const ts = now();
  const tx = await c.transaction("write");
  try {
    const upd = await tx.execute({
      sql: "UPDATE users SET email_verified_at = ? WHERE id = ? AND email_verified_at IS NULL",
      args: [ts, userId],
    });
    await tx.execute({ sql: "UPDATE email_codes SET expires_at = 0 WHERE user_id = ?", args: [userId] });
    let credited = 0;
    if (upd.rowsAffected === 1 && SIGNUP_CREDIT_MICROS > 0) {
      const already = await tx.execute({ sql: "SELECT 1 FROM ledger WHERE user_id = ? AND reason = 'signup_credit'", args: [userId] });
      if (!already.rows.length) {
        await tx.execute({ sql: "UPDATE users SET balance_micros = balance_micros + ? WHERE id = ?", args: [SIGNUP_CREDIT_MICROS, userId] });
        await tx.execute({
          sql: "INSERT INTO ledger (id, user_id, delta_micros, reason, created_at) VALUES (?, ?, ?, 'signup_credit', ?)",
          args: [newId(), userId, SIGNUP_CREDIT_MICROS, ts],
        });
        credited = SIGNUP_CREDIT_MICROS;
      }
    }
    await tx.commit();
    return { ok: true, credited };
  } finally {
    tx.close();
  }
}
