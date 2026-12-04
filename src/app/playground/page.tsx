import type { Metadata } from "next";
import { getSessionUser } from "@/lib/auth";
import { availableModels } from "@/lib/models";
import { Playground } from "@/components/playground";
import { ButtonLink, Eyebrow } from "@/components/ui";

export const metadata: Metadata = {
  title: "Playground",
  description: "Chat with a model that calls Tollvex tools live: weather, prices, packages, papers and more.",
};

export default async function PlaygroundPage() {
  const user = await getSessionUser();
  // Open models first: they run on the free Workers AI quota; Claude shares a small daily pool.
  const models = availableModels()
    .filter((m) => m.provider !== "openrouter")
    .sort((a, b) => Number(a.provider === "anthropic") - Number(b.provider === "anthropic"))
    .map((m) => ({ id: m.id, name: m.name, note: m.provider === "anthropic" ? "· shared daily pool" : "" }));

  return (
    <div className="mx-auto max-w-4xl px-6 py-14">
      <Eyebrow>Playground</Eyebrow>
      <h1 className="mt-3 text-4xl font-semibold tracking-tight">Watch an agent use Tollvex</h1>
      <p className="mt-3 max-w-2xl text-muted">
        Ask a question that needs live data. The model searches the catalog, calls the tools it needs and answers
        with sources. Every step is shown, and it is the same API your own agent would call.
      </p>
      <div className="mt-8">
        {user?.email_verified_at ? (
          <Playground models={models} />
        ) : (
          <div className="rounded-xl border border-dashed border-line-strong p-8 text-sm text-muted">
            <p>{user ? "Verify your email to use the playground." : "Sign in to use the playground. It is free."}</p>
            <div className="mt-4 flex gap-3">
              {user ? (
                <ButtonLink href="/verify?next=/playground">Verify email</ButtonLink>
              ) : (
                <>
                  <ButtonLink href="/signup?next=/playground">Create a free account</ButtonLink>
                  <ButtonLink href="/login?next=/playground" variant="ghost">
                    Sign in
                  </ButtonLink>
                </>
              )}
            </div>
          </div>
        )}
      </div>
      <p className="mt-6 text-xs text-dim">
        Tool calls and model tokens count toward your daily free limits. Answers are AI-generated; check important
        facts.
      </p>
    </div>
  );
}
