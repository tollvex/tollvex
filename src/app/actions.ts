"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  createSession,
  createUser,
  destroySession,
  generateApiKey,
  requireUser,
  verifyPassword,
} from "@/lib/auth";
import { CATEGORIES, getListing, isBuiltinSlug, SLUG_RE } from "@/lib/catalog";
import { deleteReview, REVIEW_MAX, reviewEligibility, saveReview } from "@/lib/reviews";
import { db, newId, now } from "@/lib/db";
import { baseUrl } from "@/lib/base-url";
import { isDisposableEmail, sendVerificationCode, verifyCode } from "@/lib/verification";
import { assertPublicUrl } from "@/lib/net";
import { isInputSchema } from "@/lib/schema";
import { MAX_KEYS, parseDailyLimit, parsePatterns } from "@/lib/keys";
import { ApiError } from "@/lib/gateway";
import { closeRequest, createService, parseServiceFields, requestService, setServiceStatus, updateService } from "@/lib/services";

export type FormState = { error?: string; ok?: string; secret?: string; href?: string } | undefined;

const safeNext = (v: FormDataEntryValue | null) => {
  const s = typeof v === "string" ? v : "";
  return s.startsWith("/") && !s.startsWith("//") ? s : "/dashboard";
};

export async function signup(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email." };
  if (password.length < 8) return { error: "Password must be at least 8 characters." };
  if (isDisposableEmail(email)) return { error: "Please use a permanent email address." };
  const c = await db();
  const exists = await c.execute({ sql: "SELECT 1 FROM users WHERE email = ?", args: [email] });
  if (exists.rows.length) return { error: "An account with this email already exists." };
  const id = await createUser(email, password, 0);
  await createSession(id);
  const sent = await sendVerificationCode({ id, email }, await baseUrl());
  const next = encodeURIComponent(safeNext(form.get("next")));
  redirect(`/verify?next=${next}${sent.ok ? "" : "&mail_error=1"}`);
}

export async function verifyEmail(_: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser("/verify");
  if (user.email_verified_at) redirect(safeNext(form.get("next")));
  const r = await verifyCode(user.id, String(form.get("code") ?? ""));
  if (!r.ok) return { error: r.error };
  revalidatePath("/dashboard");
  redirect(safeNext(form.get("next")));
}

export async function resendVerification(): Promise<FormState> {
  const user = await requireUser("/verify");
  if (user.email_verified_at) return { ok: "Your email is already verified." };
  const r = await sendVerificationCode(user, await baseUrl());
  return r.ok ? { ok: `A new code was sent to ${user.email}.` } : { error: r.error };
}

const NEEDS_VERIFIED = "Verify your email first (check your inbox or open /verify).";

export async function login(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const c = await db();
  const r = await c.execute({ sql: "SELECT id, password_hash FROM users WHERE email = ?", args: [email] });
  const row = r.rows[0];
  if (!row || !(await verifyPassword(password, String(row.password_hash)))) {
    return { error: "Wrong email or password." };
  }
  await createSession(String(row.id));
  redirect(safeNext(form.get("next")));
}

export async function logout() {
  await destroySession();
  redirect("/");
}

export async function createApiKey(_: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  if (!user.email_verified_at) return { error: NEEDS_VERIFIED };
  const name = String(form.get("name") ?? "").trim().slice(0, 40) || "default";
  const c = await db();
  const count = await c.execute({
    sql: "SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL",
    args: [user.id],
  });
  if (Number(count.rows[0].n) >= MAX_KEYS) return { error: `Limit is ${MAX_KEYS} active keys. Revoke one first.` };
  const policy = policyFromForm(form);
  if ("error" in policy) return { error: policy.error };
  const k = generateApiKey();
  await c.execute({
    sql: "INSERT INTO api_keys (id, user_id, name, prefix, key_hash, created_at, scopes, daily_limit, allow_models) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    args: [newId(), user.id, name, k.prefix, k.hash, now(), ...policy.args],
  });
  revalidatePath("/dashboard");
  return { ok: "Key created. Copy it now: it will not be shown again.", secret: k.key };
}

/** Reads the key policy fields shared by the create and edit forms. */
function policyFromForm(form: FormData): { args: [string | null, number | null, number] } | { error: string } {
  const tools = parsePatterns(String(form.get("tools") ?? ""));
  if ("error" in tools) return tools;
  const limit = parseDailyLimit(String(form.get("daily_limit") ?? ""));
  if ("error" in limit) return limit;
  // An unchecked checkbox sends nothing, so the forms add has_models=1 to tell "unchecked" from "not on this form".
  const models = form.get("has_models") === "1" && form.get("models") !== "on" ? 0 : 1;
  return { args: [tools.tools ? JSON.stringify(tools.tools) : null, limit.dailyLimit, models] };
}

export async function updateApiKeyPolicy(_: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  const policy = policyFromForm(form);
  if ("error" in policy) return { error: policy.error };
  const c = await db();
  const r = await c.execute({
    sql: "UPDATE api_keys SET scopes = ?, daily_limit = ?, allow_models = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
    args: [...policy.args, String(form.get("id")), user.id],
  });
  if (!r.rowsAffected) return { error: "Key not found." };
  revalidatePath("/dashboard");
  return { ok: "Saved." };
}

export async function revokeApiKey(form: FormData) {
  const user = await requireUser();
  const c = await db();
  await c.execute({
    sql: "UPDATE api_keys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
    args: [now(), String(form.get("id")), user.id],
  });
  revalidatePath("/dashboard");
}

export async function createListing(_: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser("/sellers");
  if (!user.email_verified_at) return { error: NEEDS_VERIFIED };
  const f = (k: string) => String(form.get(k) ?? "").trim();

  const slug = f("slug").toLowerCase();
  if (!SLUG_RE.test(slug)) return { error: 'Slug must look like "yourname.tool" (lowercase, digits, dashes).' };
  if (isBuiltinSlug(slug) || slug.startsWith("services.")) return { error: "That slug is reserved." };

  const name = f("name");
  const summary = f("summary");
  if (name.length < 3 || name.length > 60) return { error: "Name must be 3-60 characters." };
  if (summary.length < 10 || summary.length > 160) return { error: "Summary must be 10-160 characters." };

  const category = f("category");
  if (!(CATEGORIES as readonly string[]).includes(category)) return { error: "Pick a category." };

  try {
    await assertPublicUrl(f("endpoint"), { httpsOnly: true });
  } catch (e) {
    return { error: `Endpoint: ${(e as Error).message}` };
  }

  let schema: unknown;
  let example: unknown;
  try {
    schema = JSON.parse(f("schema") || '{"type":"object","properties":{}}');
    example = JSON.parse(f("example") || "{}");
  } catch {
    return { error: "Input schema and example must be valid JSON." };
  }
  if (!isInputSchema(schema)) {
    return { error: 'Input schema must be {"type":"object","properties":{"field":{"type":"string"}},"required":[...]}.' };
  }
  if (typeof example !== "object" || example === null || Array.isArray(example)) {
    return { error: "Example input must be a JSON object." };
  }

  const c = await db();
  const taken = await c.execute({ sql: "SELECT 1 FROM listings WHERE slug = ?", args: [slug] });
  if (taken.rows.length) return { error: "That slug is taken." };

  const secret = `whsec_${randomBytes(24).toString("base64url")}`;
  await c.execute({
    sql: `INSERT INTO listings (id, slug, seller_id, name, category, summary, description, price_micros, endpoint_url, secret, input_schema, example_input, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live', ?)`,
    args: [newId(), slug, user.id, name, category, summary, f("description").slice(0, 2000), 0, f("endpoint"), secret, JSON.stringify(schema), JSON.stringify(example), now()],
  });
  revalidatePath("/dashboard");
  revalidatePath("/market");
  return { ok: `Listed ${slug}. Save the signing secret below; use it to verify requests.`, secret };
}

export async function toggleListing(form: FormData) {
  const user = await requireUser();
  const c = await db();
  await c.execute({
    sql: "UPDATE listings SET status = CASE status WHEN 'live' THEN 'paused' ELSE 'live' END WHERE id = ? AND seller_id = ?",
    args: [String(form.get("id")), user.id],
  });
  revalidatePath("/dashboard");
  revalidatePath("/market");
}

export async function submitReview(_: FormState, form: FormData): Promise<FormState> {
  const slug = String(form.get("slug") ?? "");
  const user = await requireUser(`/market/${slug}`);
  if (!user.email_verified_at) return { error: "Verify your email first, then you can review." };
  const listing = await getListing(slug);
  if (!listing || listing.status !== "live") return { error: "This tool is not available." };
  const rating = Number(form.get("rating"));
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { error: "Pick 1 to 5 stars." };
  const body = String(form.get("body") ?? "").trim().replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n");
  if (body.length > REVIEW_MAX) return { error: `Keep it under ${REVIEW_MAX} characters.` };
  const can = await reviewEligibility(user.id, slug, "sellerId" in listing ? listing.sellerId : undefined);
  if (!can.ok) return { error: can.reason };
  await saveReview(user.id, slug, rating, body);
  revalidatePath(`/market/${slug}`);
  revalidatePath("/market");
  return { ok: can.existing ? "Review updated." : "Thanks, your review is posted." };
}

export async function removeReview(form: FormData) {
  const slug = String(form.get("slug") ?? "");
  const user = await requireUser(`/market/${slug}`);
  await deleteReview(user.id, slug);
  revalidatePath(`/market/${slug}`);
  revalidatePath("/market");
}

/** Creates a service, or updates the one named by the hidden `id` field. */
export async function saveService(_: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser("/services#new");
  if (!user.email_verified_at) return { error: NEEDS_VERIFIED };
  const parsed = await parseServiceFields((k) => String(form.get(k) ?? ""));
  if ("error" in parsed) return parsed;
  const id = String(form.get("id") ?? "");
  if (id) {
    if (!(await updateService(user.id, id, parsed.fields))) return { error: "Service not found." };
    revalidatePath("/dashboard");
    return { ok: "Saved." };
  }
  const r = await createService(user.id, parsed.fields);
  if ("error" in r) return r;
  return { ok: "Your service is live.", href: `/services/${r.slug}` };
}

export async function changeServiceStatus(form: FormData) {
  const user = await requireUser();
  const status = String(form.get("status"));
  if (status === "live" || status === "paused" || status === "deleted") await setServiceStatus(user.id, String(form.get("id")), status);
  revalidatePath("/dashboard");
}

export async function sendServiceRequest(_: FormState, form: FormData): Promise<FormState> {
  const slug = String(form.get("slug") ?? "");
  const user = await requireUser(`/services/${encodeURIComponent(slug)}`);
  try {
    const r = await requestService(user, slug, form.get("message"));
    return { ok: `Sent to ${r.provider}. They can answer you at ${user.email}.` };
  } catch (e) {
    if (e instanceof ApiError) return { error: e.message };
    throw e;
  }
}

export async function closeServiceRequest(form: FormData) {
  const user = await requireUser();
  const status = String(form.get("status"));
  if (status === "done" || status === "declined") await closeRequest(user.id, String(form.get("id")), status);
  revalidatePath("/dashboard");
}
