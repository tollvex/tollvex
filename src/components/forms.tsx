"use client";

import { useActionState } from "react";
import { createApiKey, createListing, type FormState } from "@/app/actions";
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

export function NewKeyForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(createApiKey, undefined);
  return (
    <div className="space-y-3">
      <form action={action} className="flex gap-2">
        <Input name="name" placeholder="Key name, e.g. claude-code" maxLength={40} />
        <button
          disabled={pending}
          className="h-10 shrink-0 rounded-md bg-toll px-4 text-sm font-medium text-ink hover:bg-[#ffc24d] disabled:opacity-50 cursor-pointer"
        >
          Create key
        </button>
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
    <form action={action} className="space-y-5">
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
      <div className="grid gap-5 md:grid-cols-3">
        <Field label="Category">
          <select name="category" className="h-10 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-toll">
            {CATEGORIES_CLIENT.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field label="Price per call (USD)" hint="$0.0001 – $10">
          <Input name="price" required placeholder="0.005" inputMode="decimal" />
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
