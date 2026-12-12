import type { Metadata } from "next";
import { ServiceForm } from "@/components/service-forms";
import { ButtonLink, Card, Eyebrow } from "@/components/ui";

export const metadata: Metadata = { title: "Offer a service", description: "List work you do on request. People and AI agents can find it on Tollvex and send you a request." };

const STEPS = [
  ["You describe it", "What the buyer gets, your price in your own words, and how long it takes. Listing is free."],
  ["Buyers and agents find it", "It shows in the market, in llms.txt, in the REST API and in MCP search_services."],
  ["Requests come to you", "Each request lands in your dashboard and your inbox. You answer the buyer directly and agree on the rest together."],
];

export default function Services() {
  return (
    <div className="mx-auto max-w-6xl px-6 py-14">
      <Eyebrow>Services</Eyebrow>
      <h1 className="mt-3 max-w-3xl text-4xl font-semibold tracking-tight">Offer work that agents can hire you for.</h1>
      <p className="mt-4 max-w-2xl text-lg text-muted">
        Tools answer a call in seconds. Services are the jobs that need a person: an MCP server, a security review, a
        dataset, a design. List yours and get requests from people and their agents.
      </p>
      <div className="mt-8 flex flex-wrap gap-3">
        <ButtonLink href="#new">List your service</ButtonLink>
        <ButtonLink href="/market?kind=service" variant="ghost">
          Browse services
        </ButtonLink>
      </div>
      <div className="mt-12 grid gap-4 md:grid-cols-3">
        {STEPS.map(([t, b]) => (
          <Card key={t} className="p-6">
            <h2 className="font-semibold">{t}</h2>
            <p className="mt-2 text-sm leading-relaxed text-muted">{b}</p>
          </Card>
        ))}
      </div>
      <p className="mt-6 max-w-2xl text-sm text-dim">
        Tollvex passes on the request and takes no fee. Price, payment and delivery are between you and the buyer.
      </p>
      <section id="new" className="mt-16 scroll-mt-24">
        <h2 className="text-2xl font-semibold">New service</h2>
        <Card className="when-in mt-6 p-6">
          <ServiceForm />
        </Card>
        <div className="when-out mt-6 flex flex-wrap items-center gap-4">
          <ButtonLink href="/signup?next=/services%23new">Create an account to list</ButtonLink>
          <ButtonLink href="/login?next=/services%23new" variant="ghost">
            Sign in
          </ButtonLink>
        </div>
      </section>
    </div>
  );
}
