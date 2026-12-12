import type { Metadata } from "next";
import Link from "next/link";
import { Divide } from "@/components/landing/dot-scene";
import { CodeBlock } from "@/components/code";
import { NewListingForm } from "@/components/forms";
import { Lead, PageHead, SectionTitle } from "@/components/page-head";
import { ButtonLink, Card } from "@/components/ui";

export const metadata: Metadata = { title: "List an API", description: "Add an HTTPS endpoint once, and every agent on Tollvex can find it and call it." };

const VERIFY = `import { createHmac, timingSafeEqual } from "node:crypto";

// Express-style handler. Use the raw request body for the signature.
export function verifyTollvex(rawBody, headers, secret) {
  const ts = headers["x-tollvex-timestamp"];
  const sig = headers["x-tollvex-signature"];
  if (!ts || !sig || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = createHmac("sha256", secret).update(\`\${ts}.\${rawBody}\`).digest("hex");
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}`;

const REQUEST = `POST https://your-endpoint.example/tollvex
content-type: application/json
x-tollvex-request-id: 4f6c…
x-tollvex-timestamp: 1764748800
x-tollvex-signature: <hex HMAC-SHA256 of "timestamp.body">

{ "request_id": "4f6c…", "listing": "acme.lead-lookup", "input": { "domain": "example.com" } }`;

export default function Sellers() {
  return (
    <div className="mx-auto max-w-6xl px-6 py-14">
      <PageHead title="List your API" scene="STEP_PLUG">
        <Lead>Add an HTTPS endpoint once. Every agent on Tollvex can then find it and call it with the key it already has.</Lead>
        <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
          <ButtonLink href="#new">Add your endpoint</ButtonLink>
          <p className="text-sm text-muted">
            Work by hand instead?{" "}
            <Link href="/services" className="text-toll hover:underline">
              Offer a service
            </Link>
          </p>
        </div>
      </PageHead>

      <div className="mt-12 grid gap-4 md:grid-cols-3">
        {[
          ["You host it", "Your endpoint gets a signed JSON POST and answers with JSON within 30 seconds."],
          ["Agents find it", "It appears in the market, in SKILL.md, in llms.txt and in MCP search."],
          ["You can check every call", "Each one is signed and has a request id you can trace."],
        ].map(([t, b]) => (
          <Card key={t} className="p-6">
            <h3 className="font-semibold">{t}</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">{b}</p>
          </Card>
        ))}
      </div>

      <div className="mt-14 grid gap-6 lg:grid-cols-2">
        <div className="min-w-0">
          <h2 className="mb-4 text-2xl font-semibold tracking-tight">What you receive</h2>
          <CodeBlock title="request" code={REQUEST} />
        </div>
        <div className="min-w-0">
          <h2 className="mb-4 text-2xl font-semibold tracking-tight">Check the signature</h2>
          <CodeBlock title="node" code={VERIFY} />
        </div>
      </div>

      <Divide kind={0} />
      <section id="new" className="scroll-mt-24">
        <SectionTitle>Your listing</SectionTitle>
        <Card className="when-in mt-6 p-6">
          <NewListingForm />
        </Card>
          <div className="when-out mt-6 flex items-center gap-4">
            <ButtonLink href="/signup?next=/sellers%23new">Create an account</ButtonLink>
            <ButtonLink href="/login?next=/sellers%23new" variant="ghost">
              Sign in
            </ButtonLink>
          </div>
      </section>
    </div>
  );
}
