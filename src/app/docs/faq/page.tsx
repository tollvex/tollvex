import Link from "next/link";
import { Doc, docMeta, H } from "@/components/docs/parts";
import { REPO } from "@/components/github-mark";
import { LIMITS } from "@/lib/quota";

export const metadata = docMeta("/docs/faq");

export default function Faq() {
  return (
    <Doc href="/docs/faq">
      <H id="general">General</H>
      <h3>Is it really free?</h3>
      <p>
        Yes. There is nothing to buy and no card to enter. <Link href="/docs/limits">Daily limits</Link> keep the costs within what Tollvex can carry.
      </p>
      <h3>Do I need accounts with the data sources?</h3>
      <p>No. Your Tollvex key is the only one you need.</p>
      <h3>Is Tollvex a wrapper around other APIs?</h3>
      <p>
        For most tools, yes: the data comes from sources that know their field, and each answer names them. What Tollvex adds is one key, one format, search for agents, caching and
        constant testing. Some tools, such as the circuit simulator, run on Tollvex itself. See <Link href="/docs/how-it-works">How Tollvex works</Link>.
      </p>
      <h3>Is there an SDK?</h3>
      <p>
        You do not need one. Agents connect over <Link href="/docs/mcp">MCP</Link>, and from code it is <Link href="/docs/code">one HTTP request</Link>. For the AI models, use the OpenAI
        client you already have.
      </p>
      <h3>Can I see the source code?</h3>
      <p>
        Yes, it is <a href={REPO}>on GitHub</a>. You can report a problem there too.
      </p>

      <H id="calls">Calls and limits</H>
      <h3>What happens after {LIMITS.toolCallsPerDay.toLocaleString("en-US")} calls?</h3>
      <p>
        You get <code>429 daily_limit_reached</code> until 00:00 UTC. Nothing is charged.
      </p>
      <h3>Why did I get the same answer twice?</h3>
      <p>
        It came from the cache, which is marked with <code>cached</code> and its age. See <Link href="/docs/batching#cache">Cached answers</Link>.
      </p>
      <h3>A tool fails. Is it me?</h3>
      <p>
        A <code>400</code> is about your input, and the message says which field. A <code>502</code> means the source had a problem; the <Link href="/status">status page</Link> shows
        whether it is down for everyone.
      </p>

      <H id="quantum">Quantum</H>
      <h3>Is it a real quantum computer?</h3>
      <p>
        <code>quantum.run</code> is: it sends your circuit to an IBM quantum processor. <code>quantum.simulate</code> and <code>quantum.algorithms</code> are simulations on ordinary
        servers. Each answer says in <code>source</code> which one it was.
      </p>
      <h3>Why can I run so few jobs?</h3>
      <p>
        IBM gives Tollvex a small free amount of machine time, and everyone shares it. The simulator has no such cap. See <Link href="/docs/quantum#limits">Hardware limits</Link>.
      </p>

      <H id="data">Data and privacy</H>
      <h3>What does Tollvex store about my calls?</h3>
      <p>
        A log with the tool, time, status and duration, which you can see in your dashboard. The <Link href="/legal#privacy">privacy section</Link> has the full list.
      </p>
      <h3>Where does my input go?</h3>
      <p>
        To the source that answers it. A tool listed by a user sends your input to that user&apos;s server, without telling them who you are, so do not send secrets to tools you do not
        trust.
      </p>
    </Doc>
  );
}
