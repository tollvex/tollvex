"use client";

import { useActionState } from "react";
import { resendVerification, verifyEmail, type FormState } from "@/app/actions";

export function VerifyForm({ next, code }: { next: string; code?: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(verifyEmail, undefined);
  const [resent, resend, resending] = useActionState<FormState, FormData>(async () => resendVerification(), undefined);
  return (
    <div className="space-y-6">
      <form action={action} className="space-y-4">
        <input type="hidden" name="next" value={next} />
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">6-digit code</span>
          <input
            name="code"
            defaultValue={code}
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9 ]{6,7}"
            maxLength={7}
            placeholder="123456"
            className="h-12 w-full rounded-md border border-line bg-bg px-3 text-center font-mono text-2xl tracking-[0.4em] outline-none focus:border-toll"
          />
        </label>
        {state?.error && <p className="text-sm text-bad">{state.error}</p>}
        <button
          disabled={pending}
          className="h-10 w-full rounded-md bg-toll text-sm font-medium text-ink hover:bg-[#ffc24d] disabled:opacity-50 cursor-pointer"
        >
          {pending ? "Checking…" : "Verify email"}
        </button>
      </form>
      <form action={resend} className="text-sm text-muted">
        Didn&apos;t get it? Check spam, or{" "}
        <button disabled={resending} className="text-toll hover:underline disabled:opacity-50 cursor-pointer">
          {resending ? "sending…" : "send a new code"}
        </button>
        .
        {resent?.ok && <p className="mt-2 text-ok">{resent.ok}</p>}
        {resent?.error && <p className="mt-2 text-bad">{resent.error}</p>}
      </form>
    </div>
  );
}
