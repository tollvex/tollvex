import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { Doc, docMeta, H, Note, Table } from "@/components/docs/parts";
import { baseUrl } from "@/lib/base-url";
import { MAX_PATTERNS } from "@/lib/keys";
import { endpoints } from "@/lib/endpoints";

export const metadata = docMeta("/docs/authentication");

export default async function Authentication() {
  const base = await baseUrl();
  const { apiUrl } = endpoints(base);
  return (
    <Doc href="/docs/authentication">
      <H id="send">Send your key</H>
      <p>
        Keys start with <code>tvx_</code>. Send yours in the <code>Authorization</code> header, for both REST and MCP:
      </p>
      <CodeBlock title="header" code="Authorization: Bearer tvx_..." />
      <p>
        If your client cannot set that header, <code>x-api-key: tvx_...</code> works too. Never put a key in a URL.
      </p>
      <p>To check that a key works, ask for its usage. This does not count as a call.</p>
      <CodeBlock title="curl" code={`curl ${apiUrl}/usage -H "Authorization: Bearer $TOLLVEX_API_KEY"`} />

      <H id="store">Keep it safe</H>
      <ul>
        <li>Anyone who has a key can use it, and their calls come out of your limits.</li>
        <li>Keep keys in environment variables or a secret store, not in code or in a repository.</li>
        <li>Do not ship a key in a website or an app that others can open. Call Tollvex from your server.</li>
        <li>Use one key per agent. If one leaks, you replace that one and the others keep working.</li>
      </ul>
      <Note title="You see a key once">
        Tollvex stores only a hash of it and cannot show it again. If you lose a key, create a new one and revoke the old one.
      </Note>

      <H id="limit">Limit a key</H>
      <p>
        A new key can do everything the API offers. In the{" "}
        <Link href="/dashboard" prefetch={false}>
          dashboard
        </Link>{" "}
        you can narrow it, either when you create it or later under <strong>Edit limits</strong>:
      </p>
      <Table
        head={["Setting", "What it does", "Outside it you get"]}
        rows={[
          [
            "Allowed tools",
            <>
              Up to {MAX_PATTERNS} slugs or patterns, such as <code>weather.*</code>. Empty means all tools.
            </>,
            <code key="c">403 scope_denied</code>,
          ],
          ["Daily limit", "Successful calls a day through this key, tools and models together", <code key="c">429 key_limit_reached</code>],
          ["Models", "Whether the key may use the AI models", <code key="c">403 scope_denied</code>],
        ]}
      />
      <p>
        An agent that only reports the weather needs <code>weather.*</code> and nothing else. With a limited key, <code>search_tools</code> over MCP lists only the tools the key may
        run, so the agent does not try the rest. To let a limited key send requests to people, add <code>services.request</code>.
      </p>

      <H id="revoke">Revoke a key</H>
      <p>
        Press <strong>Revoke</strong> next to the key in your dashboard. From then on, calls with it return <code>401 invalid_api_key</code>.
      </p>

      <H id="public">What works without a key</H>
      <p>
        Reading the catalog is open: listing and searching tools, models, services, reviews and status. Over MCP, <code>search_tools</code> and <code>search_services</code> are open
        too. Running a tool, using a model and sending a request need a key.
      </p>
    </Doc>
  );
}
