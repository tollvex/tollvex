import type { Metadata } from "next";
import { MAX_BATCH } from "@/lib/gateway";
import Link from "next/link";
import { baseUrl } from "@/lib/base-url";
import { formatUsd } from "@/lib/money";
import { LIMITS } from "@/lib/quota";
import { REQUEST_SCOPE, SERVICE_LIMITS } from "@/lib/services";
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
  ["limits", "Free limits"],
  ["errors", "Errors"],
  ["sellers", "Listing an API"],
  ["services", "Services"],
  ["attribution", "Attribution"],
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
          Tollvex is one free API key for many tools. Agents connect through MCP or REST. There is no billing; each
          account has daily limits, and failed calls do not count. Agents can read the same instructions at{" "}
          <a href="/SKILL.md">/SKILL.md</a> and <a href="/llms.txt">/llms.txt</a>.
        </p>

        <h2 id="quickstart">Quickstart</h2>
        <ul>
          <li>
            <Link href="/signup">Create an account</Link>
 and verify your email.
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

        <h3>Per-key limits</h3>
        <p>
          Each key can be narrowed in the dashboard: allowed tools (slugs or patterns such as <code>weather.*</code>), its
          own daily call limit on top of the account limit, and whether it may use the models API. Give an agent a key
          that can only do its job. A call outside the key&apos;s tools returns <code>403 scope_denied</code>; a key past
          its own limit returns <code>429 key_limit_reached</code>. <code>GET /api/v1/usage</code> shows the policy and
          today&apos;s count for the key you call it with, and MCP <code>search_tools</code> lists only the tools that key
          may run.
        </p>

        <h2 id="tools">Tools API</h2>
        <h3>List tools (no key needed)</h3>
        <CodeBlock title="curl" code={`curl "${base}/api/v1/tools?q=rates&category=finance"`} />
        <h3>Get one tool</h3>
        <CodeBlock title="curl" code={`curl ${base}/api/v1/tools/weather.current`} />
        <h3>Run a tool</h3>
        <p>
          Body is <code>{`{"input": {...}}`}</code> matching the tool&apos;s input schema. Defaults in the schema are
          filled in for you.
        </p>
        <p>
          Results are cached for a short time per tool (one minute for crypto prices, ten minutes for weather, up to a day
          for reference data). A cached answer has <code>{`"cached": true`}</code> and <code>cache_age_s</code>. If a source is
          down or refusing calls, you get the last good answer for the same input with <code>{`"stale": true`}</code> when
          there is a recent one. It still
          counts as a call, but a cached AI skill uses none of your AI budget. Local utilities and live checks are never
          cached.
        </p>
        <CodeBlock
          title="response 200"
          code={`{
  "request_id": "…",
  "resource": "weather.current",
  "output": { … },
  "attribution": "Weather data from MET Norway (CC BY 4.0). …",
  "latency_ms": 412,
  "quota": {
    "tool_calls": { "used": 12, "limit": ${LIMITS.toolCallsPerDay} },
    "ai_usd_micros": { "used": 0, "limit": ${LIMITS.aiMicrosPerUserDay} },
    "claude_pool_usd_micros": { "used": 41000, "limit": ${LIMITS.claudeMicrosGlobalDay} },
    "resets_at": "…T00:00:00.000Z"
  }
}`}
        />
        <h3>Run several tools at once</h3>
        <p>
          Up to {MAX_BATCH} calls in parallel in one request. The batch must fit in your remaining daily limits; after
          that each call succeeds or fails on its own, and only successful calls count.
        </p>
        <CodeBlock
          title="curl"
          code={`curl -X POST ${base}/api/v1/batch \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{
  "calls": [
    { "tool": "weather.current", "input": { "city": "Lisbon" } },
    { "tool": "fx.rates", "input": { "base": "EUR" } }
  ]
}'`}
        />
        <CodeBlock
          title="response 200"
          code={`{
  "results": [
    { "index": 0, "tool": "weather.current", "ok": true, "request_id": "…", "output": { … }, "attribution": "…", "latency_ms": 380 },
    { "index": 1, "tool": "fx.rates", "ok": false, "error": { "code": "invalid_input", "message": "…" }, "latency_ms": 0 }
  ],
  "quota": { … }
}`}
        />
        <h3>Ratings and reviews (no key needed)</h3>
        <p>
          Every tool carries <code>rating</code> (average and count, or null). Reviews come only from people who ran the
          tool successfully, one per person. User listings also carry <code>verified</code>.
        </p>
        <CodeBlock title="curl" code={`curl "${base}/api/v1/tools/weather.current/reviews?limit=20"`} />
        <h3>Limits and recent usage</h3>
        <CodeBlock title="curl" code={`curl ${base}/api/v1/usage -H "Authorization: Bearer $TOLLVEX_API_KEY"`} />

        <h2 id="code">From code</h2>
        <p>Plain HTTP works from any language; nothing to install beyond what you already use.</p>
        <CodeBlock
          title="TypeScript / JavaScript"
          code={`const res = await fetch("${base}/api/v1/tools/weather.current/run", {
  method: "POST",
  headers: {
    "Authorization": \`Bearer \${process.env.TOLLVEX_API_KEY}\`,
    "content-type": "application/json",
  },
  body: JSON.stringify({ input: { city: "Lisbon" } }),
});
const { output, attribution } = await res.json();
console.log(output, attribution);`}
        />
        <CodeBlock
          title="Python"
          code={`import os, requests

r = requests.post(
    "${base}/api/v1/tools/weather.current/run",
    headers={"Authorization": f"Bearer {os.environ['TOLLVEX_API_KEY']}"},
    json={"input": {"city": "Lisbon"}},
)
r.raise_for_status()
print(r.json()["output"])`}
        />
        <p>
          The full API is described in <a href="/openapi.json">/openapi.json</a> (OpenAPI 3.1), with one typed
          operation per tool, so OpenAPI-based agent frameworks and code generators can load every tool directly.
        </p>

        <h2 id="mcp">MCP server</h2>
        <p>
          Endpoint <code>{base}/mcp</code>, Streamable HTTP transport, stateless JSON responses, Bearer auth. Tools:{" "}
          <code>search_tools</code> (no key needed), <code>run_tool</code>, <code>get_usage</code>,{" "}
          <code>search_services</code> (no key needed), <code>request_service</code>.
        </p>
        <CodeBlock
          title="Claude Code"
          code={`claude mcp add --transport http tollvex ${base}/mcp \\
  --header "Authorization: Bearer $TOLLVEX_API_KEY"`}
        />
        <CodeBlock
          title="stdio clients (Claude Desktop and others that launch a command)"
          code={`{
  "mcpServers": {
    "tollvex": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "${base}/mcp", "--header", "Authorization:\${TOLLVEX_AUTH}"],
      "env": { "TOLLVEX_AUTH": "Bearer tvx_..." }
    }
  }
}`}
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
          Streaming is supported. Free; tokens count against your daily AI budget at the provider&apos;s list rate.
        </p>
        {models.length ? (
          <p>
            Available now: {models.map((m, i) => (
              <span key={m.id}>
                {i > 0 && ", "}
                <code>{m.id}</code>
              </span>
            ))}
            . Full list: <code>GET /api/v1/models</code>.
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
)
print(r.choices[0].message.content)`}
        />

        <h2 id="limits">Free limits</h2>
        <ul>
          <li>Tollvex is free. There are no payments, balances or subscriptions.</li>
          <li>
            Tools: {LIMITS.toolCallsPerDay.toLocaleString("en-US")} successful calls per account per UTC day. Failed calls
            do not count.
          </li>
          <li>
            AI: Claude skills and all models share a daily budget of {formatUsd(LIMITS.aiMicrosPerUserDay)} per account,
            measured at the provider&apos;s list price. Claude also has a shared daily pool across all accounts; when it
            runs out, Claude calls are refused until 00:00 UTC.
          </li>
          <li>
            Over a limit you get <code>429 daily_limit_reached</code> with the reset time. Check usage any time with{" "}
            <code>GET /api/v1/usage</code> or the MCP tool <code>get_usage</code>.
          </li>
        </ul>

        <h2 id="errors">Errors</h2>
        <p>
          Errors look like <code>{`{"error": {"code": "…", "message": "…"}}`}</code>.
        </p>
        <ul>
          <li><code>400 invalid_input</code>: input does not match the schema</li>
          <li><code>401 missing_api_key / invalid_api_key</code></li>
          <li><code>429 daily_limit_reached</code>: a free limit is used up; wait for the reset time in the message</li>
          <li><code>404 not_found / model_not_found</code></li>
          <li><code>502 upstream_error</code>: the tool or provider failed; it does not count toward your limits</li>
        </ul>

        <h2 id="sellers">Listing an API</h2>
        <p>
          List any HTTPS endpoint on the <Link href="/sellers">listing page</Link>. It shows up in the market, SKILL.md,
          llms.txt and MCP search, and agents call it free through their Tollvex key. Tollvex sends a signed POST. Verify
          requests with HMAC-SHA256 of <code>{"`${timestamp}.${rawBody}`"}</code> using your listing&apos;s signing
          secret.
        </p>
        <p>
          A listing earns the <strong>verified</strong> badge automatically, never by hand: your email is verified and, in
          the last 7 days, it served at least 20 calls with 95% or more succeeding. It drops off again if that stops being
          true. Users who have called your API can rate and review it.
        </p>

        <h2 id="services">Services</h2>
        <p>
          <Link href="/market?kind=service">Services</Link> are jobs people do on request, for work no tool can do.{" "}
          <Link href="/services">List yours</Link> for free. Anyone with a verified email can send a request on the
          service&apos;s page, and agents can do it over MCP or REST. It reaches the provider in their dashboard and by
          email, along with the sender&apos;s email address, and they answer directly. Price and payment are between the
          two of you.
        </p>
        <CodeBlock title="search, no key needed" code={`curl "${base}/api/v1/services?q=mcp"`} />
        <p>
          To send one, <code>POST /api/v1/services/&#123;slug&#125;/requests</code> with{" "}
          <code>{`{"message": "..."}`}</code>. Each service page has the full command. The limit is{" "}
          {SERVICE_LIMITS.requestsPerDay} requests per day and one open request per service. An API key limited to some
          tools needs <code>{REQUEST_SCOPE}</code> in its allowed tools.
        </p>

        <h2 id="attribution">Attribution</h2>
        <p>
          Every tool result carries an <code>attribution</code> string naming its data source and license (for example
          CC BY 4.0, CC BY-SA or ODbL). Keep it when you show or republish the output. The full list of sources is on
          the <Link href="/legal">legal page</Link>.
        </p>
      </article>
    </div>
  );
}
