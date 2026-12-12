import type { Metadata } from "next";
import { availableModels } from "@/lib/models";
import { Playground } from "@/components/playground";
import { Lead, PageHead } from "@/components/page-head";
import { ButtonLink } from "@/components/ui";

export const metadata: Metadata = {
  title: "Playground",
  description: "Ask a question and watch a model call live Tollvex tools to answer it.",
};

export default function PlaygroundPage() {
  // Open models first: they run on the free Workers AI quota; Claude shares a small daily pool.
  const models = availableModels()
    .filter((m) => m.provider !== "openrouter")
    .sort((a, b) => Number(a.provider === "anthropic") - Number(b.provider === "anthropic"))
    .map((m) => ({ id: m.id, name: m.name, note: m.provider === "anthropic" ? "· shared daily pool" : "" }));

  return (
    <div className="mx-auto max-w-4xl px-6 py-14">
      <PageHead title="Watch an agent work">
        <Lead>Ask something that needs live data. The model finds the right tools, calls them and shows you every step.</Lead>
      </PageHead>
      <div className="mt-8">
        <div className="when-in">
          <Playground models={models} />
        </div>
        <div className="when-out rounded-xl border border-dashed border-line-strong p-8 text-sm text-muted">
          <p>Sign in to try it. It is free.</p>
          <div className="mt-4 flex gap-3">
            <ButtonLink href="/signup?next=/playground">Create an account</ButtonLink>
            <ButtonLink href="/login?next=/playground" variant="ghost">
              Sign in
            </ButtonLink>
          </div>
        </div>
      </div>
      <p className="mt-6 text-xs text-dim">
        Questions use your daily limits. Answers are written by AI, so check what matters.
      </p>
    </div>
  );
}
