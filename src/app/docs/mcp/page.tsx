import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { CodeTabs } from "@/components/docs/code-tabs";
import { Doc, docMeta, H, Note, Table } from "@/components/docs/parts";
import { baseUrl } from "@/lib/base-url";
import { endpoints } from "@/lib/endpoints";

export const metadata = docMeta("/docs/mcp");

export default async function Mcp() {
  const base = await baseUrl();
  const { mcpUrl } = endpoints(base);
  return (
    <Doc href="/docs/mcp">
      <p>
        The <a href="https://modelcontextprotocol.io">Model Context Protocol</a> is how agents talk to outside tools. Most agents can add a remote MCP server in their settings, and
        that is all Tollvex needs.
      </p>

      <H id="server">Server details</H>
      <Table
        head={["Setting", "Value"]}
        rows={[
          [
            "URL",
            <span key="v">
              <code>{mcpUrl}</code>. The long form <code>{base}/mcp</code> reaches the same server.
            </span>,
          ],
          ["Transport", "Streamable HTTP, stateless"],
          ["Authentication", <code key="v">Authorization: Bearer tvx_...</code>],
          ["Protocol versions", "2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05"],
        ]}
      />

      <H id="clients">Set up your client</H>
      <p>
        You need a key from your{" "}
        <Link href="/dashboard" prefetch={false}>
          dashboard
        </Link>
        . Examples that mention <code>TOLLVEX_API_KEY</code> read it from that environment variable.
      </p>
      <CodeTabs
        label="Client"
        tabs={[
          {
            label: "Claude Code",
            title: "shell",
            code: `claude mcp add --transport http tollvex ${mcpUrl} \\
  --header "Authorization: Bearer $TOLLVEX_API_KEY"`,
            note: "This adds it to the current project. Add --scope user to have it everywhere. Type /mcp inside Claude Code to see the connection.",
          },
          {
            label: "Codex",
            title: "~/.codex/config.toml",
            code: `[mcp_servers.tollvex]
url = "${mcpUrl}"
bearer_token_env_var = "TOLLVEX_API_KEY"`,
            note: "Codex reads the key from the environment variable, so it never sits in the file.",
          },
          {
            label: "Cursor",
            title: "~/.cursor/mcp.json",
            code: `{
  "mcpServers": {
    "tollvex": {
      "url": "${mcpUrl}",
      "headers": { "Authorization": "Bearer tvx_..." }
    }
  }
}`,
            note: "Replace the dots with your key. Use .cursor/mcp.json in a project folder to add it to that project only.",
          },
          {
            label: "VS Code",
            title: ".vscode/mcp.json",
            code: `{
  "inputs": [
    { "type": "promptString", "id": "tollvex-key", "description": "Tollvex API key", "password": true }
  ],
  "servers": {
    "tollvex": {
      "type": "http",
      "url": "${mcpUrl}",
      "headers": { "Authorization": "Bearer \${input:tollvex-key}" }
    }
  }
}`,
            note: "VS Code asks for the key, so it does not sit in the file.",
          },
          {
            label: "Claude Desktop",
            title: "claude_desktop_config.json",
            code: `{
  "mcpServers": {
    "tollvex": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "${mcpUrl}", "--header", "Authorization:\${TOLLVEX_AUTH}"],
      "env": { "TOLLVEX_AUTH": "Bearer tvx_..." }
    }
  }
}`,
            note: "This works for any client that can only start a local command. It uses the open source mcp-remote package and needs Node.js.",
          },
        ]}
      />

      <H id="tools">The five MCP tools</H>
      <p>
        Loading hundreds of tool definitions would fill an agent&apos;s context before it starts working. Tollvex gives it five instead, and the agent looks up the rest when it needs
        them.
      </p>
      <Table
        head={["Tool", "What it does", "Arguments"]}
        rows={[
          [
            <code key="t">search_tools</code>,
            "Finds tools and returns their slug, summary, input schema and example. No key needed.",
            <>
              <code>query</code>, <code>kind</code>, <code>category</code>, <code>limit</code> (15 by default, 50 at most)
            </>,
          ],
          [
            <code key="t">run_tool</code>,
            "Runs a tool and returns its output, its attribution and your limits.",
            <>
              <code>slug</code> (required), <code>input</code>
            </>,
          ],
          [<code key="t">get_usage</code>, "Shows today's usage, when the limits reset and what this key may do.", "None"],
          [
            <code key="t">search_services</code>,
            "Finds people who do work on request. No key needed.",
            <>
              <code>query</code>, <code>category</code>
            </>,
          ],
          [
            <code key="t">request_service</code>,
            "Sends a request to a provider.",
            <>
              <code>slug</code>, <code>message</code> (both required)
            </>,
          ],
        ]}
      />
      <Note title="A request reaches a real person" warn>
        <code>request_service</code> shows the provider your account email. The tool tells agents to show you the message and get your approval first.
      </Note>

      <H id="check">Check the connection</H>
      <p>Ask your agent:</p>
      <CodeBlock title="prompt" code="Use Tollvex to check my usage, then get the current weather in Lisbon." />
      <p>
        It should call <code>get_usage</code>, then <code>run_tool</code> with <code>weather.current</code>. To test the server without an agent, search the catalog directly:
      </p>
      <CodeBlock
        title="curl"
        code={`curl -X POST ${mcpUrl} \\
  -H "content-type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_tools","arguments":{"query":"weather","limit":2}}}'`}
      />

      <H id="trouble">Troubleshooting</H>
      <Table
        head={["What you see", "What to do"]}
        rows={[
          [
            <code key="a">missing_api_key</code>,
            <>
              The header did not arrive. Check that it is <code>Authorization</code>, with the word <code>Bearer</code> and a space before the key.
            </>,
          ],
          [<code key="a">invalid_api_key</code>, "The key is mistyped or revoked. An environment variable that is only set in another terminal is a common cause."],
          [
            <code key="a">scope_denied</code>,
            <>
              The key is limited. <Link href="/docs/authentication#limit">Widen it</Link> in the dashboard.
            </>,
          ],
          [<code key="a">405</code>, "You opened the address in a browser, or the client wants the older SSE transport. Choose Streamable HTTP."],
          ["The agent ignores Tollvex", "Name it in your prompt, or add a line to your agent's instructions that says when to use it."],
        ]}
      />
    </Doc>
  );
}
