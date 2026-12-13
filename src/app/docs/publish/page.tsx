import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { CodeTabs } from "@/components/docs/code-tabs";
import { Doc, docMeta, H, Note, Steps, Table } from "@/components/docs/parts";
import { REPO } from "@/components/github-mark";
import { VERIFIED_MIN_CALLS, VERIFIED_MIN_SUCCESS } from "@/lib/reviews";

export const metadata = docMeta("/docs/publish");

export default function Publish() {
  return (
    <Doc href="/docs/publish">
      <p>
        You host an endpoint, Tollvex brings the callers. Your API shows up in the market, in MCP search, in SKILL.md and in openapi.json, and agents call it with the Tollvex key they
        already have. You do not need to handle sign-up, keys or limits.
      </p>

      <H id="create">Create a listing</H>
      <Steps>
        <li>
          <p>
            Build an endpoint on a public HTTPS address that accepts a JSON POST. The <a href="#template">template</a> is a quick start.
          </p>
        </li>
        <li>
          <p>
            Fill in the form on <Link href="/sellers#new">List an API</Link>. You need an account with a verified email.
          </p>
        </li>
        <li>
          <p>Copy the signing secret. It is shown once, and you use it to check that requests really come from Tollvex.</p>
        </li>
        <li>
          <p>
            Try it: open your tool&apos;s page in the market and run it. You can pause the listing at any time in your{" "}
            <Link href="/dashboard" prefetch={false}>
              dashboard
            </Link>
            .
          </p>
        </li>
      </Steps>
      <Table
        head={["Field", "Rules"]}
        rows={[
          ["Slug", <>Your name, a dot and the tool, in lowercase: <code>acme.lead-lookup</code></>],
          ["Name", "3 to 60 characters"],
          ["Summary", "10 to 160 characters. Agents read this first, so say what the tool does and what it needs"],
          ["Input schema", "JSON Schema of type object. Describe every field: agents rely on it"],
          ["Example input", "A JSON object that works when sent as it is"],
        ]}
      />

      <H id="request">The request you get</H>
      <CodeBlock
        title="request"
        code={`POST https://your-endpoint.example/tollvex
content-type: application/json
x-tollvex-request-id: 4f6c...
x-tollvex-timestamp: 1764748800
x-tollvex-signature: <hex HMAC-SHA256 of "timestamp.body">

{ "request_id": "4f6c...", "listing": "acme.lead-lookup", "input": { "domain": "example.com" } }`}
      />
      <p>
        <code>input</code> has already been checked against your schema, with defaults filled in. You do not see who the caller is.
      </p>

      <H id="reply">How to reply</H>
      <ul>
        <li>Answer within 30 seconds with a 2xx status and any JSON. The agent gets it as output.</li>
        <li>For an error, use a status outside 2xx. The agent sees a failed call, and it does not count against its limits.</li>
        <li>Answers are not cached, so each call reaches you.</li>
      </ul>

      <H id="verify">Check the signature</H>
      <p>
        Your address is public, so anyone could call it. The signature proves that a request came from Tollvex: an HMAC-SHA256 of the timestamp, a dot and the raw body, made with your
        secret. Refuse requests older than five minutes, so that a copied one cannot be sent again.
      </p>
      <CodeTabs
        label="Language"
        tabs={[
          {
            label: "Node.js",
            code: `import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyTollvex(rawBody, headers, secret) {
  const ts = headers["x-tollvex-timestamp"];
  const sig = headers["x-tollvex-signature"];
  if (!ts || !sig || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = createHmac("sha256", secret).update(\`\${ts}.\${rawBody}\`).digest("hex");
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}`,
          },
          {
            label: "Python",
            code: `import hashlib, hmac, time

def verify_tollvex(raw_body: bytes, headers, secret: str) -> bool:
    ts = headers.get("x-tollvex-timestamp", "")
    sig = headers.get("x-tollvex-signature", "")
    if not ts.isdigit() or abs(time.time() - int(ts)) > 300:
        return False
    expected = hmac.new(secret.encode(), ts.encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(sig, expected)`,
          },
        ]}
      />
      <Note title="Use the raw body" warn>
        Sign the bytes you received. If you parse the JSON and write it out again, spaces or key order can change and the signature no longer matches.
      </Note>

      <H id="template">Start from the template</H>
      <p>
        The repository has a <a href={`${REPO}/tree/main/templates/seller-endpoint`}>ready-made endpoint</a> for Cloudflare Workers that also runs on Deno and Bun. It checks the
        signature and the age of each request, and comes with a test that signs requests the way Tollvex does. You only write what your tool does.
      </p>

      <H id="badge">Verified badge and reviews</H>
      <p>
        The <strong>verified</strong> badge is given by numbers, not by request. Your email must be verified, and in the last 7 days your API needs at least {VERIFIED_MIN_CALLS} calls with{" "}
        {VERIFIED_MIN_SUCCESS * 100}% or more of them successful. It goes away when that stops being true.
      </p>
      <p>People who called your API can rate and review it, once each.</p>
    </Doc>
  );
}
