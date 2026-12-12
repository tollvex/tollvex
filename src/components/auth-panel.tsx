"use client";

import { useSearchParams } from "next/navigation";
import { AuthForm } from "./auth-form";
import { AuthError, GithubButton } from "./github-button";

type Props = { mode: "login" | "signup"; github: boolean };

/** Reads ?next= and ?error= in the browser, so the page around it can be prerendered. */
export function AuthPanel(p: Props) {
  const sp = useSearchParams();
  return <AuthPanelView {...p} next={sp.get("next") ?? undefined} error={sp.get("error") ?? undefined} />;
}

export function AuthPanelView({ mode, github, next, error }: Props & { next?: string; error?: string }) {
  return (
    <>
      <AuthError error={error} />
      {github && <GithubButton next={next} />}
      <AuthForm mode={mode} next={next} />
    </>
  );
}
