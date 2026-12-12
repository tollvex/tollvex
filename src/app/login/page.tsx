import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { githubEnabled } from "@/lib/github-auth";
import { AuthPanel, AuthPanelView } from "@/components/auth-panel";
import { Mark } from "@/components/logo";

export const metadata: Metadata = { title: "Sign in" };

export default function Login() {
  const github = githubEnabled();
  return (
    <div className="mx-auto max-w-sm px-6 py-20">
      <Mark size={36} />
      <h1 className="mt-6 text-2xl font-semibold">Sign in to Tollvex</h1>
      <div className="mt-8">
        <Suspense fallback={<AuthPanelView mode="login" github={github} />}>
          <AuthPanel mode="login" github={github} />
        </Suspense>
      </div>
      <p className="mt-6 text-sm text-muted">
        New here?{" "}
        <Link href="/signup" className="text-toll">
          Create an account
        </Link>
      </p>
    </div>
  );
}
