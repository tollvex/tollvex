import Link from "next/link";
import { CommandLine } from "@/components/code";
import { Cards, Doc, docMeta, H, Steps } from "@/components/docs/parts";
import { baseUrl } from "@/lib/base-url";
import { builtins } from "@/lib/catalog";
import { availableModels } from "@/lib/models";
import { FINANCE } from "@/lib/features";
import { LIMITS } from "@/lib/quota";

export const metadata = docMeta("/docs");

export default async function Introduction() {
  const base = await baseUrl();
  const tools = builtins().length;
  const models = availableModels().length;
  return (
    <Doc href="/docs">
      <p>
        An agent is only as useful as what it can reach. Normally each source means another account, another key and another client to maintain. Tollvex keeps those accounts for
        you and puts everything behind one API with one format.
      </p>

      <H id="what">What you get</H>
      <ul>
        <li>
          <strong>{tools} tools.</strong> Base onchain data (see <Link href="/base">Base</Link>), web search, news, research papers, weather,{FINANCE ? " finance," : ""} science, government records, security checks, developer data and more. Browse them in the{" "}
          <Link href="/market">market</Link>.
        </li>
        <li>
          <strong>{models} AI models</strong> behind an endpoint that works with any OpenAI client. See <Link href="/docs/models">AI models</Link>.
        </li>
        <li>
          <strong>Real quantum computers.</strong> Design a circuit on an exact simulator, then send it to IBM hardware. See <Link href="/docs/quantum">Quantum computing</Link>.
        </li>
        <li>
          <strong>People.</strong> For work no tool can do, your agent can ask someone who offers it. See <Link href="/docs/services">Services</Link>.
        </li>
      </ul>
      <p>
        It is free. Each account gets {LIMITS.toolCallsPerDay.toLocaleString("en-US")} tool calls a day and a daily AI allowance, and a call that fails never counts. The details
        are in <Link href="/docs/limits">Limits</Link>.
      </p>

      <H id="how">How it works</H>
      <p>Every tool works the same way, whatever it does:</p>
      <Steps>
        <li>
          <p>
            <strong>Find it.</strong> Your agent searches the catalog and gets back a name such as <code>weather.current</code>, a summary and the input it expects.
          </p>
        </li>
        <li>
          <p>
            <strong>Run it.</strong> It sends that input with your key. Tollvex checks it, calls the source and turns the answer into clean JSON.
          </p>
        </li>
        <li>
          <p>
            <strong>Use it.</strong> The answer names its source and license, says if it came from the cache, and shows what is left of today&apos;s limits.
          </p>
        </li>
      </Steps>
      <p>
        You can do this over <Link href="/docs/mcp">MCP</Link>, which agents speak natively, or over <Link href="/docs/code">plain HTTP</Link> from your own code. Both use the same
        key and the same limits.
      </p>

      <H id="paths">Pick your path</H>
      <Cards
        items={[
          { href: "/docs/quickstart", title: "Make your first call", body: "Create a key and get a real answer in about two minutes." },
          { href: "/docs/mcp", title: "Connect an agent", body: "Set up Claude Code, Codex, Cursor, VS Code or Claude Desktop." },
          { href: "/docs/quantum", title: "Run a quantum circuit", body: "Entangle two qubits, first simulated, then on real hardware." },
          { href: "/docs/api", title: "Read the API reference", body: "Every endpoint, with parameters and example answers." },
          { href: "/docs/models", title: "Use the AI models", body: "Point your OpenAI client at Tollvex and pick a model." },
          { href: "/docs/publish", title: "List your own API", body: "Let every agent on Tollvex find and call your endpoint." },
        ]}
      />

      <H id="agents">For agents reading this</H>
      <p>Agents can set themselves up. Paste this into Claude Code, Cursor, Codex or any other agent:</p>
      <CommandLine command={`Read ${base}/SKILL.md and connect Tollvex`} />
      <p>
        <a href="/SKILL.md">SKILL.md</a> holds the setup steps and the full catalog in one file. <a href="/llms.txt">llms.txt</a> is a short index, and{" "}
        <a href="/openapi.json">openapi.json</a> describes every tool as a typed operation.
      </p>
    </Doc>
  );
}
