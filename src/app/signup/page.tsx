import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { Mark } from "@/components/logo";
import { AuthError, GithubButton } from "@/components/github-button";

export const metadata: Metadata = { title: "Create account" };

export default async function Signup({ searchParams }: PageProps<"/signup">) {
  const { next, error } = await searchParams;
  return (
    <div className="mx-auto max-w-sm px-6 py-20">
      <Mark size={36} />
      <h1 className="mt-6 text-2xl font-semibold">Create your Tollvex account</h1>
      <p className="mt-2 text-sm text-muted">Free. Verify your email to get an API key.</p>
      <div className="mt-8">
        <AuthError error={error} />
        <GithubButton next={typeof next === "string" ? next : undefined} />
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
