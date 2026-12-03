import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { formatUsd, SIGNUP_CREDIT_MICROS } from "@/lib/money";
import { Mark } from "@/components/logo";
import { VerifyForm } from "@/components/verify-form";

export const metadata: Metadata = { title: "Verify your email" };

export default async function Verify({ searchParams }: PageProps<"/verify">) {
  const sp = await searchParams;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const rawNext = str(sp.next) ?? "/dashboard";
  const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/dashboard";
  const code = str(sp.code)?.replace(/\D/g, "").slice(0, 6);

  const user = await requireUser(`/verify${code ? `?code=${code}` : ""}`);
  if (user.email_verified_at) redirect(next);

  return (
    <div className="mx-auto max-w-sm px-6 py-20">
      <Mark size={36} />
      <h1 className="mt-6 text-2xl font-semibold">Check your email</h1>
      <p className="mt-2 text-sm leading-relaxed text-muted">
        We sent a 6-digit code to <span className="text-fg">{user.email}</span>. It expires in 15 minutes.
        {SIGNUP_CREDIT_MICROS > 0 && (
          <>
            {" "}
            Verifying adds <span className="font-mono text-toll">{formatUsd(SIGNUP_CREDIT_MICROS)}</span> of free credit and
            unlocks API keys.
          </>
        )}
      </p>
      {sp.mail_error && (
        <p className="mt-4 rounded-md border border-bad/40 p-3 text-sm text-bad">
          We could not send the email just now. Use &quot;send a new code&quot; below in a minute.
        </p>
      )}
      <div className="mt-8">
        <VerifyForm next={next} code={code} />
      </div>
    </div>
  );
}
