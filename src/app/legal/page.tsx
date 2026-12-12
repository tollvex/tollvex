import type { Metadata } from "next";
import { HoverLink } from "@/components/hover-link";
import { builtins } from "@/lib/catalog";
import { availableModels } from "@/lib/models";
import { Eyebrow } from "@/components/ui";

export const metadata: Metadata = { title: "Legal, sources and licenses" };

const UPDATED = "2026-12-12";

export default function Legal() {
  const tools = builtins();
  const models = availableModels();
  const hasLlama = models.some((m) => m.id.startsWith("llama"));

  // One row per distinct attribution, with the tools that use it.
  const sources = new Map<string, string[]>();
  for (const t of tools) {
    if (!t.attribution) continue;
    sources.set(t.attribution, [...(sources.get(t.attribution) ?? []), t.slug]);
  }

  return (
    <div className="mx-auto max-w-3xl px-6 py-14">
      <article className="prose-doc">
        <Eyebrow>Legal</Eyebrow>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight">Terms, sources and licenses</h1>
        <p className="mt-4 text-sm text-dim">Last updated {UPDATED}.</p>

        <h2 id="terms">Terms of use</h2>
        <ul>
          <li>Tollvex is a free service, provided as is, without any warranty of availability, accuracy or fitness.</li>
          <li>
            Use is limited per account per day. Do not create several accounts to get around the limits, and do not use
            Tollvex to overload the upstream services it calls.
          </li>
          <li>
            Data returned by a tool belongs to its source and stays under the source&apos;s license. Keep the{" "}
            <code>attribution</code> field when you show or republish a result, and follow share-alike terms (CC BY-SA,
            ODbL) where they apply.
          </li>
          <li>Do not use Tollvex outputs to train or fine-tune AI models.</li>
          <li>
            Do not use Tollvex for anything illegal, for spam, for tracking or profiling people, or in ways that break
            the usage policies of the model providers listed below.
          </li>
          <li>Tollvex may suspend keys or accounts that break these terms.</li>
          <li>
            APIs listed by other users are run by those users. Tollvex forwards the call and does not control or vouch
            for what they return.
          </li>
          <li>
            Services are offered and delivered by other users. Tollvex only passes on your request: the agreement, the
            payment and the result are between you and the provider. Tollvex may remove listings that are misleading,
            illegal or spam.
          </li>
        </ul>

        <h2 id="ai">AI-generated content</h2>
        <p>
          Skills and model routes return text written by AI models. It can be wrong, incomplete or out of date, and it
          may not reflect the views of the model provider. Check facts before you rely on them, and tell your own users
          when they are talking to or reading output from an AI.
        </p>

        <h2 id="models">Model notices</h2>
        <ul>
          <li>
            Claude models and Claude-based skills are provided by Anthropic. Use is subject to the{" "}
            <a href="https://www.anthropic.com/legal/aup">Anthropic Usage Policy</a>.
          </li>
          {hasLlama && (
            <li>
              <strong>Built with Llama.</strong> Llama 3.3 is licensed under the{" "}
              <a href="https://github.com/meta-llama/llama-models/blob/main/models/llama3_3/LICENSE">
                Llama 3.3 Community License
              </a>
              , Copyright © Meta Platforms, Inc. All Rights Reserved. Use is subject to the{" "}
              <a href="https://www.llama.com/llama3_3/use-policy">Llama 3.3 Acceptable Use Policy</a>.
            </li>
          )}
          <li>gpt-oss-120b by OpenAI, Apache License 2.0.</li>
          <li>Gemma 4 by Google DeepMind, Apache License 2.0.</li>
          <li>Open models run on Cloudflare Workers AI.</li>
        </ul>

        <h2 id="sources">Data sources</h2>
        <p>
          Each first-party tool and the credit it returns with every result. Tools not listed here compute their result
          locally.
        </p>
        <ul>
          {[...sources.entries()].map(([text, slugs]) => (
            <li key={text}>
              {text}{" "}
              <span className="text-dim">
                ({slugs.map((s, i) => (
                  <span key={s}>
                    {i > 0 && ", "}
                    <HoverLink href={`/market/${s}`}>
                      <code>{s}</code>
                    </HoverLink>
                  </span>
                ))}
                )
              </span>
            </li>
          ))}
        </ul>
        <p>
          Tollvex is not affiliated with or endorsed by any of these sources. Source names are used only to credit
          them.
        </p>

        <h2 id="privacy">Privacy</h2>
        <p>
          Tollvex stores your email, a hash of your password and API keys, and a log of your calls (tool, time, status,
          latency) to enforce limits and show your usage. Tool inputs are sent to the upstream service that answers
          them. If you offer or request a service, Tollvex also stores the listing and the request, and the provider sees
          your email address with your request so they can answer you. Tollvex does not sell personal data.
        </p>
      </article>
    </div>
  );
}
