import type { Metadata } from "next";
import Link from "next/link";
import { baseUrl } from "@/lib/base-url";
import { formatUsd, SELLER_SHARE, SIGNUP_CREDIT_MICROS } from "@/lib/money";
import { availableModels } from "@/lib/models";
import { CodeBlock } from "@/components/code";
import { Eyebrow } from "@/components/ui";

export const metadata: Metadata = { title: "Docs" };

const TOC = [
  ["quickstart", "Quickstart"],
  ["auth", "Authentication"],
  ["tools", "Tools API"],
  ["mcp", "MCP server"],
  ["models", "Models API"],
  ["billing", "Billing"],
  ["x402", "x402 (USDC)"],
  ["errors", "Errors"],
  ["sellers", "Selling"],
];

export default async function Docs() {
  const base = await baseUrl();
  const models = availableModels();

  return (
    <div className="mx-auto grid max-w-6xl gap-12 px-6 py-14 lg:grid-cols-[200px_1fr]">
      <nav className="hidden lg:block">
        <div className="sticky top-24 space-y-2 text-sm">
          {TOC.map(([id, label]) => (
            <a key={id} href={`#${id}`} className="block text-muted hover:text-fg">
              {label}
            </a>
          ))}
        </div>
      </nav>

      <article className="prose-doc min-w-0 max-w-3xl">
        <Eyebrow>Documentation</Eyebrow>
        <h1 className="mt-3 text-4xl font-semibold tracking-tight">Tollvex docs</h1>
        <p className="mt-4">
          Tollvex is one API key and one prepaid balance for many tools. Agents connect through MCP or REST. Each
          successful call debits its listed price; failed calls are free. Agents can read the same instructions at{" "}
          <Link href="/SKILL.md">/SKILL.md</Link> and <Link href="/llms.txt">/llms.txt</Link>.
        </p>

        <h2 id="quickstart">Quickstart</h2>
        <ul>
          <li>
            <Link href="/signup">Create an account</Link>
            {SIGNUP_CREDIT_MICROS > 0 && <> and verify your email ({formatUsd(SIGNUP_CREDIT_MICROS)} free credit)</>}.
          </li>
          <li>
            Create an API key in the <Link href="/dashboard">dashboard</Link> and export it as{" "}
            <code>TOLLVEX_API_KEY</code>.
          </li>
          <li>Make a call:</li>
        </ul>
        <CodeBlock
          title="shell"
          code={`curl -X POST ${base}/api/v1/tools/weather.current/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"city":"Lisbon"}}'`}
        />

        <h2 id="auth">Authentication</h2>
        <p>
          Send your key as <code>Authorization: Bearer tvx_…</code> (or <code>x-api-key: tvx_…</code>). Keys are shown
          once when created; Tollvex stores only a hash. Revoke a key from the dashboard at any time.
        </p>

        <h2 id="tools">Tools API</h2>
        <h3>List tools (no key needed)</h3>
        <CodeBlock title="GET" code={`GET ${base}/api/v1/tools?q=search&category=finance`} />
        <h3>Get one tool</h3>
        <CodeBlock title="GET" code={`GET ${base}/api/v1/tools/{slug}`} />
        <h3>Run a tool</h3>
        <p>
          Body is <code>{`{"input": {...}}`}</code> matching the tool&apos;s input schema. Defaults in the schema are
          filled in for you.
        </p>
        <CodeBlock
          title="response 200"
          code={`{
  "request_id": "…",
  "resource": "weather.current",
  "output": { … },
  "cost_usd_micros": 500,
  "balance_usd_micros": 99500,
  "latency_ms": 412
}`}
        />
        <p>
          Money is always integer <strong>micro-dollars</strong>: <code>1000000</code> = $1.00.
        </p>
        <h3>Balance and recent usage</h3>
        <CodeBlock title="GET" code={`GET ${base}/api/v1/balance`} />

        <h2 id="mcp">MCP server</h2>
        <p>
          Endpoint <code>{base}/mcp</code>, Streamable HTTP transport, stateless JSON responses, Bearer auth. Tools:{" "}
          <code>search_tools</code> (free, no key), <code>run_tool</code> (billed), <code>get_balance</code> (free).
        </p>
        <CodeBlock
          title="Claude Code"
          code={`claude mcp add --transport http tollvex ${base}/mcp \\
  --header "Authorization: Bearer $TOLLVEX_API_KEY"`}
        />
        <CodeBlock
          title="mcp.json (Cursor, Windsurf, Cline…)"
          code={`{
  "mcpServers": {
    "tollvex": {
      "url": "${base}/mcp",
      "headers": { "Authorization": "Bearer tvx_..." }
    }
  }
}`}
        />

        <h2 id="models">Models API</h2>
        <p>
          OpenAI-compatible <code>POST /api/v1/chat/completions</code> with base URL <code>{base}/api/v1</code>.
          Streaming is supported. Billed per token from the usage the provider reports.
        </p>
        {models.length ? (
          <p>
            Available now: {models.map((m, i) => (
              <span key={m.id}>
                {i > 0 && ", "}
                <code>{m.id}</code>
              </span>
            ))}
            . Full list with prices: <code>GET /api/v1/models</code>.
          </p>
        ) : (
          <p>No model routes are enabled on this deployment yet.</p>
        )}
        <CodeBlock
          title="python"
          code={`import os
from openai import OpenAI

client = OpenAI(base_url="${base}/api/v1", api_key=os.environ["TOLLVEX_API_KEY"])
r = client.chat.completions.create(
    model="${models[0]?.id ?? "claude-haiku-5-5"}",
    messages=[{"role": "user", "content": "Hello"}],
)`}
        />

        <h2 id="billing">Billing</h2>
        <ul>
          <li>Prepaid balance, or pay per call with USDC over x402. No subscriptions.</li>
          <li>Tools: listed price per successful call. Non-2xx upstream responses and timeouts are not billed.</li>
          <li>
            Models: per token, at the listed input/output rates. Because tokens are known only after the response, a
            long completion can take the balance slightly below zero; new calls are refused until you top up.
          </li>
          <li>Top up with USDC from the dashboard, or over x402 (below). Card payments are not live yet.</li>
        </ul>

        <h2 id="x402">Pay with x402 (USDC)</h2>
        <p>
          Tollvex speaks <a href="https://docs.x402.org">x402</a> v2: exact scheme, USDC via EIP-3009 on Base, Polygon,
          Arbitrum and Avalanche. Payments go straight to Tollvex&apos;s address and the payer needs no gas.
        </p>
        <ul>
          <li>
            <strong>Per call, no account:</strong> call <code>POST /api/v1/tools/{"{slug}"}/run</code> without a key. You
            get <code>402</code> with a <code>PAYMENT-REQUIRED</code> header; resend with <code>PAYMENT-SIGNATURE</code>.
            The payment settles only if the tool succeeds, and the response carries <code>PAYMENT-RESPONSE</code> with the
            transaction. Minimum per-call charge is $0.001.
          </li>
          <li>
            <strong>Top-up:</strong> <code>POST /api/v1/topup?amount=5</code> with your API key, then pay the 402 the same
            way. The balance is credited once per on-chain transaction. Networks and limits: <code>GET /api/v1/topup</code>.
          </li>
        </ul>

        <h2 id="errors">Errors</h2>
        <p>
          Errors look like <code>{`{"error": {"code": "…", "message": "…"}}`}</code>.
        </p>
        <ul>
          <li><code>400 invalid_input</code>: input does not match the schema</li>
          <li><code>401 missing_api_key / invalid_api_key</code></li>
          <li><code>402 insufficient_balance</code>: top up, then retry</li>
          <li><code>404 not_found / model_not_found</code></li>
          <li><code>502 upstream_error</code>: the tool or provider failed; you were not charged</li>
        </ul>

        <h2 id="sellers">Selling</h2>
        <p>
          List any HTTPS endpoint with a price per call on the <Link href="/sellers">sellers page</Link>. Tollvex sends
          a signed POST, bills the caller on a 2xx response, and credits you {Math.round(SELLER_SHARE * 100)}%. Verify
          requests with HMAC-SHA256 of <code>{"`${timestamp}.${rawBody}`"}</code> using your listing&apos;s signing
          secret.
        </p>
      </article>
    </div>
  );
}
