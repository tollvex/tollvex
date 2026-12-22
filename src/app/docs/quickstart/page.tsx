import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { CodeTabs } from "@/components/docs/code-tabs";
import { Cards, Doc, docMeta, H, Note, Steps } from "@/components/docs/parts";
import { baseUrl } from "@/lib/base-url";
import { LIMITS } from "@/lib/quota";
import { endpoints } from "@/lib/endpoints";

export const metadata = docMeta("/docs/quickstart");

export default async function Quickstart() {
  const base = await baseUrl();
  const { mcpUrl, apiUrl } = endpoints(base);
  return (
    <Doc href="/docs/quickstart">
      <H id="account">Create an account</H>
      <p>
        <Link href="/signup">Sign up</Link> with an email address and a password. Tollvex sends you a 6-digit code; enter it to verify your email. There is no payment step.
      </p>

      <H id="key">Create a key</H>
      <Steps>
        <li>
          <p>
            Open your{" "}
            <Link href="/dashboard" prefetch={false}>
              dashboard
            </Link>{" "}
            and find <strong>Your keys</strong>.
          </p>
        </li>
        <li>
          <p>Name the key after the agent or app that will use it, then create it.</p>
        </li>
        <li>
          <p>Copy it right away. Tollvex stores only a hash, so the full key is shown once.</p>
        </li>
      </Steps>
      <p>Then keep it in an environment variable. Replace the dots with your key:</p>
      <CodeTabs
        label="Shell"
        tabs={[
          { label: "macOS and Linux", title: "shell", code: `export TOLLVEX_API_KEY="tvx_..."` },
          { label: "Windows", title: "PowerShell", code: `$env:TOLLVEX_API_KEY = "tvx_..."` },
        ]}
      />

      <H id="call">Make your first call</H>
      <p>Ask for the weather in Lisbon:</p>
      <CodeTabs
        label="Language"
        tabs={[
          {
            label: "curl",
            code: `curl -X POST ${apiUrl}/tools/weather.current/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"city":"Lisbon"}}'`,
          },
          {
            label: "PowerShell",
            code: `Invoke-RestMethod -Method Post \`
  -Uri "${apiUrl}/tools/weather.current/run" \`
  -Headers @{ Authorization = "Bearer $env:TOLLVEX_API_KEY" } \`
  -ContentType "application/json" \`
  -Body '{"input":{"city":"Lisbon"}}' | ConvertTo-Json -Depth 8`,
          },
          {
            label: "JavaScript",
            code: `const res = await fetch("${apiUrl}/tools/weather.current/run", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.TOLLVEX_API_KEY}\`,
    "content-type": "application/json",
  },
  body: JSON.stringify({ input: { city: "Lisbon" } }),
});
console.log(await res.json());`,
          },
          {
            label: "Python",
            code: `import os, requests

r = requests.post(
    "${apiUrl}/tools/weather.current/run",
    headers={"Authorization": f"Bearer {os.environ['TOLLVEX_API_KEY']}"},
    json={"input": {"city": "Lisbon"}},
)
print(r.json())`,
          },
        ]}
      />
      <p>The answer looks like this (shortened):</p>
      <CodeBlock
        title="200 OK"
        code={`{
  "request_id": "0b1437a6-6e87-4e93-a365-e34591efc8c3",
  "resource": "weather.current",
  "output": {
    "place": { "name": "Lisbon", "country": "Portugal", "latitude": 38.7078, "longitude": -9.1366 },
    "observed_for": "2026-12-13T10:00:00Z",
    "current": { "temperature_c": 9.4, "humidity_pct": 97.7, "wind_speed_ms": 2.2, "conditions": "fog" }
  },
  "attribution": "Weather data from MET Norway (CC BY 4.0). ...",
  "latency_ms": 1548,
  "quota": {
    "tool_calls": { "used": 1, "limit": ${LIMITS.toolCallsPerDay} },
    "resets_at": "2026-12-14T00:00:00.000Z"
  }
}`}
      />
      <ul>
        <li>
          <code>output</code> is what the tool returned. Its fields depend on the tool.
        </li>
        <li>
          <code>attribution</code> names the source and license. Keep it when you show the data.
        </li>
        <li>
          <code>quota</code> shows how much of your daily limits is used.
        </li>
      </ul>

      <H id="agent">Connect your agent</H>
      <p>For Claude Code, one command is enough:</p>
      <CodeBlock
        title="shell"
        code={`claude mcp add --transport http tollvex ${mcpUrl} \\
  --header "Authorization: Bearer $TOLLVEX_API_KEY"`}
      />
      <p>
        Then ask it something that needs live data, such as &ldquo;Use Tollvex to compare the weather in Lisbon and Oslo&rdquo;. Other clients are in{" "}
        <Link href="/docs/mcp#clients">Set up your client</Link>.
      </p>
      <Note title="No agent at hand?">
        Every tool has a page in the <Link href="/market">market</Link> where you can run it, and the <Link href="/playground">playground</Link> lets you watch a model pick and call
        tools.
      </Note>

      <H id="next">Next steps</H>
      <Cards
        items={[
          { href: "/docs/concepts", title: "Core concepts", body: "What a tool, a slug, a kind and a call are." },
          { href: "/docs/authentication", title: "Limit your key", body: "Give each agent only the tools it needs." },
          { href: "/docs/quantum", title: "Quantum computing", body: "From a simulated circuit to real hardware." },
          { href: "/docs/errors", title: "Handle errors", body: "Every code, and what to do about it." },
        ]}
      />
    </Doc>
  );
}
