"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import { createApiKey, createListing, updateApiKeyPolicy, type FormState } from "@/app/actions";
import { CATEGORIES_CLIENT } from "@/lib/categories";
import { CopyButton } from "./code";
import { Field, Input, Textarea } from "./ui";

function Secret({ state }: { state: FormState }) {
  if (!state?.secret) return null;
  return (
    <div className="space-y-2 rounded-lg border border-toll/40 bg-toll-soft p-4">
      <p className="text-sm text-toll">{state.ok}</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 break-all font-mono text-xs">{state.secret}</code>
        <CopyButton text={state.secret} />
      </div>
    </div>
  );
}

/**
 * Submit handler that keeps what the user typed when the action returns an
 * error (a plain form action resets uncontrolled fields after every submit).
 */
const keepValues = (action: (fd: FormData) => void) => (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  const fd = new FormData(e.currentTarget);
  startTransition(() => action(fd));
};

type PolicyValues = { tools: string; dailyLimit: string; models: boolean };

/** Fields shared by the create and edit forms: allowed tools, own daily limit, models on/off. */
function PolicyFields({ v }: { v: PolicyValues }) {
  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Field label="Allowed tools" hint="Empty = all. Slugs or patterns, comma separated: weather.*, fx.rates">
        <Input name="tools" defaultValue={v.tools} placeholder="all tools" maxLength={1200} />
      </Field>
      <Field label="Daily call limit" hint="Empty = only your account limit">
        <Input name="daily_limit" type="number" min={1} defaultValue={v.dailyLimit} placeholder="none" />
      </Field>
      <label className="flex items-center gap-2 text-sm text-muted md:col-span-2">
        <input type="hidden" name="has_models" value="1" />
        <input type="checkbox" name="models" defaultChecked={v.models} className="h-4 w-4 accent-[#ffb020]" />
        Can use models (chat completions)
      </label>
    </div>
  );
}

export function KeyPolicyForm({ id, v }: { id: string; v: PolicyValues }) {
  const [state, action, pending] = useActionState<FormState, FormData>(updateApiKeyPolicy, undefined);
  return (
    <form onSubmit={keepValues(action)} className="space-y-4 pt-3">
      <input type="hidden" name="id" value={id} />
      <PolicyFields v={v} />
      <div className="flex items-center gap-3">
        <button disabled={pending} className="h-9 rounded-md border border-line-strong px-3 text-sm hover:border-muted disabled:opacity-50 cursor-pointer">
          Save
        </button>
        {state?.error && <span className="text-sm text-bad">{state.error}</span>}
        {state?.ok && <span className="text-sm text-ok">{state.ok}</span>}
      </div>
    </form>
  );
}

export function NewKeyForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(createApiKey, undefined);
  return (
    <div className="space-y-3">
      <form onSubmit={keepValues(action)} className="space-y-3">
        <div className="flex gap-2">
          <Input name="name" placeholder="Key name, e.g. claude-code" maxLength={40} />
          <button
            disabled={pending}
            className="h-10 shrink-0 rounded-md bg-toll px-4 text-sm font-medium text-ink hover:bg-[#ffc24d] disabled:opacity-50 cursor-pointer"
          >
            Create key
          </button>
        </div>
        <details className="text-sm">
          <summary className="cursor-pointer text-dim hover:text-fg">Options: limit this key to some tools, a daily limit, or no models</summary>
          <div className="pt-3">
            <PolicyFields v={{ tools: "", dailyLimit: "", models: true }} />
          </div>
        </details>
      </form>
      {state?.error && <p className="text-sm text-bad">{state.error}</p>}
      <Secret state={state} />
    </div>
  );
}

const SCHEMA_EXAMPLE = `{
  "type": "object",
  "properties": {
    "domain": { "type": "string", "description": "Company domain" }
  },
  "required": ["domain"]
}`;

export function NewListingForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(createListing, undefined);
  return (
    <form onSubmit={keepValues(action)} className="space-y-5">
      <div className="grid gap-5 md:grid-cols-2">
        <Field label="Slug" hint='Format "yourname.tool", e.g. acme.lead-lookup'>
          <Input name="slug" required placeholder="acme.lead-lookup" />
        </Field>
        <Field label="Name">
          <Input name="name" required placeholder="Lead lookup" />
        </Field>
      </div>
      <Field label="Summary" hint="One line, 10-160 characters. Agents read this.">
        <Input name="summary" required placeholder="Find decision-makers' emails for a company domain." />
      </Field>
      <Field label="Description (optional)">
        <Textarea name="description" rows={3} className="font-sans text-sm" />
      </Field>
      <div className="grid gap-5 md:grid-cols-2">
        <Field label="Category">
          <select name="category" className="h-10 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-toll">
            {CATEGORIES_CLIENT.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field label="Endpoint URL" hint="HTTPS, public">
          <Input name="endpoint" required placeholder="https://api.example.com/tollvex" />
        </Field>
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        <Field label="Input schema (JSON)">
          <Textarea name="schema" rows={8} defaultValue={SCHEMA_EXAMPLE} />
        </Field>
        <Field label="Example input (JSON)">
          <Textarea name="example" rows={8} defaultValue={`{ "domain": "example.com" }`} />
        </Field>
      </div>
      {state?.error && <p className="text-sm text-bad">{state.error}</p>}
      <Secret state={state} />
      <button
        disabled={pending}
        className="h-10 rounded-md bg-toll px-5 text-sm font-medium text-ink hover:bg-[#ffc24d] disabled:opacity-50 cursor-pointer"
      >
        {pending ? "Publishing…" : "Publish listing"}
      </button>
    </form>
  );
}
