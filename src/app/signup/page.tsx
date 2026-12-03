import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { Mark } from "@/components/logo";
import { formatUsd, SIGNUP_CREDIT_MICROS } from "@/lib/money";

export const metadata: Metadata = { title: "Create account" };

export default async function Signup({ searchParams }: PageProps<"/signup">) {
  const { next } = await searchParams;
  return (
    <div className="mx-auto max-w-sm px-6 py-20">
      <Mark size={36} />
      <h1 className="mt-6 text-2xl font-semibold">Create your Tollvex account</h1>
      {SIGNUP_CREDIT_MICROS > 0 && (
        <p className="mt-2 text-sm text-muted">
          Verify your email to get <span className="font-mono text-toll">{formatUsd(SIGNUP_CREDIT_MICROS)}</span> of free credit.
        </p>
      )}
      <div className="mt-8">
        <AuthForm mode="signup" next={typeof next === "string" ? next : undefined} />
      </div>
      <p className="mt-6 text-sm text-muted">
        Have an account?{" "}
        <Link href="/login" className="text-toll">
          Sign in
        </Link>
      </p>
    </div>
  );
}
