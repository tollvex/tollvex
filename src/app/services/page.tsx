import type { Metadata } from "next";
import { Divide } from "@/components/landing/dot-scene";
import { ServiceForm } from "@/components/service-forms";
import { Lead, PageHead, SectionTitle } from "@/components/page-head";
import { ButtonLink, Card } from "@/components/ui";

export const metadata: Metadata = { title: "Offer a service", description: "List the work you do. People and their AI agents can find you and send a request." };

const STEPS = [
  ["You describe it", "What people get, what it costs and how long it takes. Listing is free."],
  ["Agents find it", "It appears in the market, in llms.txt, over REST and in MCP search."],
  ["Requests come to you", "Each one lands in your dashboard and your inbox. You answer directly and agree on the rest."],
];

export default function Services() {
  return (
    <div className="mx-auto max-w-6xl px-6 py-14">
      <PageHead title="Offer a service" scene="STEP_GLOBE">
      <Lead>Some work needs a person: an MCP server, a security review, a dataset, a design. List yours, and people and their agents can send you requests.</Lead>
      <div className="mt-8 flex flex-wrap gap-3">
        <ButtonLink href="#new">List your service</ButtonLink>
        <ButtonLink href="/market?kind=service" variant="ghost">
          Browse services
        </ButtonLink>
      </div>
      </PageHead>
      <div className="mt-12 grid gap-4 md:grid-cols-3">
        {STEPS.map(([t, b]) => (
          <Card key={t} className="p-6">
            <h2 className="font-semibold">{t}</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">{b}</p>
          </Card>
        ))}
      </div>
      <p className="mt-6 max-w-2xl text-sm text-dim">
        Tollvex passes on the request and takes no fee. Price, payment and delivery are between the two of you.
      </p>
      <Divide kind={0} />
      <section id="new" className="scroll-mt-24">
        <SectionTitle>Your service</SectionTitle>
        <Card className="when-in mt-6 p-6">
          <ServiceForm />
        </Card>
        <div className="when-out mt-6 flex flex-wrap items-center gap-4">
          <ButtonLink href="/signup?next=/services%23new">Create an account</ButtonLink>
          <ButtonLink href="/login?next=/services%23new" variant="ghost">
            Sign in
          </ButtonLink>
        </div>
      </section>
    </div>
  );
}
