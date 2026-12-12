import type { Metadata } from "next";
import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { NewListingForm } from "@/components/forms";
import { ButtonLink, Card, Eyebrow } from "@/components/ui";

export const metadata: Metadata = { title: "List your API on Tollvex" };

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
      <Eyebrow>List your API</Eyebrow>
      <h1 className="mt-3 max-w-3xl text-4xl font-semibold tracking-tight">
        Turn any HTTPS endpoint into a tool every agent can find.
      </h1>
      <p className="mt-4 max-w-2xl text-lg text-muted">
        Tollvex is free for agents. You list an endpoint once; Tollvex handles discovery, API keys, rate limits and
        usage logs, and agents call it through one key, over MCP or REST.
      </p>

      <p className="mt-3 text-sm text-dim">
        No API, but work you do for others?{" "}
        <Link href="/services" className="text-toll">
          List a service instead
        </Link>
        .
      </p>

      <div className="mt-12 grid gap-4 md:grid-cols-3">
        {[
          ["You host it", "Your endpoint receives a signed JSON POST and answers with JSON within 30 seconds."],
          ["Agents find it", "Your listing shows up in the market, in SKILL.md, in llms.txt and in MCP search_tools."],
          ["You see every call", "Each call is signed and carries a request id, so you can verify it came from Tollvex and trace it."],
        ].map(([t, b]) => (
          <Card key={t} className="p-6">
            <h3 className="font-semibold">{t}</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">{b}</p>
          </Card>
        ))}
      </div>

      <div className="mt-14 grid gap-6 lg:grid-cols-2">
        <div className="min-w-0">
          <h2 className="mb-3 text-lg font-semibold">What your endpoint receives</h2>
          <CodeBlock title="request" code={REQUEST} />
        </div>
        <div className="min-w-0">
          <h2 className="mb-3 text-lg font-semibold">Verify the signature</h2>
          <CodeBlock title="node" code={VERIFY} />
        </div>
      </div>

      <section id="new" className="mt-16 scroll-mt-24">
        <h2 className="text-2xl font-semibold">New listing</h2>
        <Card className="when-in mt-6 p-6">
          <NewListingForm />
        </Card>
          <div className="when-out mt-6 flex items-center gap-4">
            <ButtonLink href="/signup?next=/sellers%23new">Create an account to list</ButtonLink>
            <ButtonLink href="/login?next=/sellers%23new" variant="ghost">
              Sign in
            </ButtonLink>
          </div>
      </section>
    </div>
  );
}
