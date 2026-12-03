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
import { CATEGORIES, isBuiltinSlug, SLUG_RE } from "@/lib/catalog";
import { db, newId, now } from "@/lib/db";
import { SIGNUP_CREDIT_MICROS, usdToMicros } from "@/lib/money";
import { assertPublicUrl } from "@/lib/net";
import { isInputSchema } from "@/lib/schema";

export type FormState = { error?: string; ok?: string; secret?: string } | undefined;

const safeNext = (v: FormDataEntryValue | null) => {
  const s = typeof v === "string" ? v : "";
  return s.startsWith("/") && !s.startsWith("//") ? s : "/dashboard";
};

export async function signup(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: "Enter a valid email." };
  if (password.length < 8) return { error: "Password must be at least 8 characters." };
  const c = await db();
  const exists = await c.execute({ sql: "SELECT 1 FROM users WHERE email = ?", args: [email] });
  if (exists.rows.length) return { error: "An account with this email already exists." };
  const id = await createUser(email, password, SIGNUP_CREDIT_MICROS);
  await createSession(id);
  redirect(safeNext(form.get("next")));
}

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
  const name = String(form.get("name") ?? "").trim().slice(0, 40) || "default";
  const c = await db();
  const count = await c.execute({
    sql: "SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ? AND revoked_at IS NULL",
    args: [user.id],
  });
  if (Number(count.rows[0].n) >= 10) return { error: "Limit is 10 active keys. Revoke one first." };
  const k = generateApiKey();
  await c.execute({
    sql: "INSERT INTO api_keys (id, user_id, name, prefix, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    args: [newId(), user.id, name, k.prefix, k.hash, now()],
  });
  revalidatePath("/dashboard");
  return { ok: "Key created. Copy it now: it will not be shown again.", secret: k.key };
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
  const f = (k: string) => String(form.get(k) ?? "").trim();

  const slug = f("slug").toLowerCase();
  if (!SLUG_RE.test(slug)) return { error: 'Slug must look like "yourname.tool" (lowercase, digits, dashes).' };
  if (isBuiltinSlug(slug)) return { error: "That slug is reserved." };

  const name = f("name");
  const summary = f("summary");
  if (name.length < 3 || name.length > 60) return { error: "Name must be 3-60 characters." };
  if (summary.length < 10 || summary.length > 160) return { error: "Summary must be 10-160 characters." };

  const category = f("category");
  if (!(CATEGORIES as readonly string[]).includes(category)) return { error: "Pick a category." };

  const price = usdToMicros(f("price"));
  if (price === null || price < 100 || price > 10_000_000) {
    return { error: "Price per call must be between $0.0001 and $10." };
  }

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
    args: [newId(), slug, user.id, name, category, summary, f("description").slice(0, 2000), price, f("endpoint"), secret, JSON.stringify(schema), JSON.stringify(example), now()],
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
