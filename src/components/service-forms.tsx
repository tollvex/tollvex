"use client";

import Link from "next/link";
import { startTransition, useActionState, type FormEvent } from "react";
import { changeServiceStatus, saveService, sendServiceRequest, type FormState } from "@/app/actions";
import { SERVICE_CATEGORIES } from "@/lib/categories";
import { Button, Field, Input, Textarea } from "./ui";

/** Submits without resetting the form, so an error never loses what was typed. */
const submit = (action: (fd: FormData) => void) => (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  const fd = new FormData(e.currentTarget);
  startTransition(() => action(fd));
};

type Values = { id: string; name: string; provider: string; category: string; summary: string; description: string; price: string; turnaround: string; url: string | null };

/** Creates a service, or edits the one given. */
export function ServiceForm({ v }: { v?: Values }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveService, undefined);
  if (state?.href) {
    return (
      <div className="space-y-4">
        <p className="text-ok">{state.ok}</p>
        <p className="text-sm text-muted">It shows in the market within a minute. New requests appear in your dashboard and by email.</p>
        <div className="flex flex-wrap gap-4 text-sm">
          <Link href={state.href} className="text-toll">
            Open its page →
          </Link>
          <Link href="/dashboard#services" className="text-toll">
            Manage it in the dashboard →
          </Link>
        </div>
      </div>
    );
  }
  return (
    <form onSubmit={submit(action)} className="space-y-5">
      {v && <input type="hidden" name="id" value={v.id} />}
      <div className="grid gap-5 md:grid-cols-2">
        <Field label="Service name">
          <Input name="name" required minLength={3} maxLength={60} defaultValue={v?.name} placeholder="Custom MCP server" />
        </Field>
        <Field label="Your name or team" hint="Shown on the listing">
          <Input name="provider" required minLength={2} maxLength={40} defaultValue={v?.provider} placeholder="Ada's workshop" />
        </Field>
      </div>
      <Field label="Summary" hint="One line, 10-160 characters. People and agents read this first.">
        <Input name="summary" required minLength={10} maxLength={160} defaultValue={v?.summary} placeholder="I build and deploy an MCP server for your existing API." />
      </Field>
      <Field label="Description" hint="What the buyer gets, what you need from them, and what is not included. 30-3,000 characters.">
        <Textarea name="description" required minLength={30} maxLength={3000} rows={6} defaultValue={v?.description} className="font-sans text-sm" />
      </Field>
      <div className="grid gap-5 md:grid-cols-3">
        <Field label="Category">
          <select name="category" defaultValue={v?.category} className="h-10 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-toll">
            {SERVICE_CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field label="Price" hint='In your words, e.g. "Free" or "On request"'>
          <Input name="price" required minLength={2} maxLength={40} defaultValue={v?.price} />
        </Field>
        <Field label="Delivery time" hint='e.g. "3 days"'>
          <Input name="turnaround" required minLength={2} maxLength={40} defaultValue={v?.turnaround} />
        </Field>
      </div>
      <Field label="Website or portfolio (optional)" hint="HTTPS link">
        <Input name="url" type="url" defaultValue={v?.url ?? ""} placeholder="https://example.com" />
      </Field>
      <div className="flex flex-wrap items-center gap-4">
        <Button disabled={pending}>{pending ? "Saving…" : v ? "Save changes" : "List service"}</Button>
        {state?.error && <span className="text-sm text-bad">{state.error}</span>}
        {state?.ok && <span className="text-sm text-ok">{state.ok}</span>}
      </div>
    </form>
  );
}

export function ServiceRequestForm({ slug, min, max }: { slug: string; min: number; max: number }) {
  const [state, action, pending] = useActionState<FormState, FormData>(sendServiceRequest, undefined);
  if (state?.ok) {
    return (
      <p className="rounded-xl border border-ok/40 p-5 text-sm">
        <span className="text-ok">{state.ok}</span>{" "}
        <Link href="/dashboard#services" className="text-toll">
          See your requests
        </Link>
      </p>
    );
  }
  return (
    <form onSubmit={submit(action)} className="space-y-3 rounded-xl border border-line bg-surface p-5">
      <input type="hidden" name="slug" value={slug} />
      <Field label="What do you need?" hint="The goal, what you already have, your deadline and budget. The provider also sees your email address, to answer you.">
        <Textarea name="message" required minLength={min} maxLength={max} rows={6} className="font-sans text-sm" />
      </Field>
      <div className="flex flex-wrap items-center gap-4">
        <Button disabled={pending}>{pending ? "Sending…" : "Send request"}</Button>
        {state?.error && <span className="text-sm text-bad">{state.error}</span>}
      </div>
    </form>
  );
}

export function DeleteServiceButton({ id, name }: { id: string; name: string }) {
  return (
    <form action={changeServiceStatus} onSubmit={(e) => !confirm(`Delete "${name}"? This cannot be undone.`) && e.preventDefault()}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value="deleted" />
      <button className="cursor-pointer text-xs text-bad hover:underline">Delete</button>
    </form>
  );
}
