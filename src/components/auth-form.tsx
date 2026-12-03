"use client";

import { useActionState } from "react";
import { login, signup, type FormState } from "@/app/actions";

export function AuthForm({ mode, next }: { mode: "login" | "signup"; next?: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(mode === "login" ? login : signup, undefined);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="next" value={next ?? "/dashboard"} />
      <label className="block space-y-1.5">
        <span className="text-sm font-medium">Email</span>
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          className="h-10 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-toll"
        />
      </label>
      <label className="block space-y-1.5">
        <span className="text-sm font-medium">Password</span>
        <input
          name="password"
          type="password"
          required
          minLength={8}
          autoComplete={mode === "login" ? "current-password" : "new-password"}
          className="h-10 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-toll"
        />
      </label>
      {state?.error && <p className="text-sm text-bad">{state.error}</p>}
      <button
        disabled={pending}
        className="h-10 w-full rounded-md bg-toll text-sm font-medium text-ink hover:bg-[#ffc24d] disabled:opacity-50 cursor-pointer"
      >
        {pending ? "…" : mode === "login" ? "Sign in" : "Create account"}
      </button>
    </form>
  );
}
