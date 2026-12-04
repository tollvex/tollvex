import type { Metadata } from "next";
import Link from "next/link";
import { AuthForm } from "@/components/auth-form";
import { Mark } from "@/components/logo";
import { AuthError, GithubButton } from "@/components/github-button";

export const metadata: Metadata = { title: "Sign in" };

export default async function Login({ searchParams }: PageProps<"/login">) {
  const { next, error } = await searchParams;
  return (
    <div className="mx-auto max-w-sm px-6 py-20">
      <Mark size={36} />
      <h1 className="mt-6 text-2xl font-semibold">Sign in to Tollvex</h1>
      <div className="mt-8">
        <AuthError error={error} />
        <GithubButton next={typeof next === "string" ? next : undefined} />
        <AuthForm mode="login" next={typeof next === "string" ? next : undefined} />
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
