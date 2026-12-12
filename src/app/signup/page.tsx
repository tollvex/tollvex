import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { githubEnabled } from "@/lib/github-auth";
import { AuthPanel, AuthPanelView } from "@/components/auth-panel";
import { Mark } from "@/components/logo";

export const metadata: Metadata = { title: "Create account" };

export default function Signup() {
  const github = githubEnabled();
  return (
    <div className="mx-auto max-w-sm px-6 py-20">
      <Mark size={36} />
      <h1 className="mt-6 text-4xl font-bold tracking-[-0.04em]">Create your account</h1>
      <p className="mt-2 text-sm text-muted">Free. We email you a code, then you get your key.</p>
      <div className="mt-8">
        <Suspense fallback={<AuthPanelView mode="signup" github={github} />}>
          <AuthPanel mode="signup" github={github} />
        </Suspense>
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
