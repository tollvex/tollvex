import Link from "next/link";
import { Doc, docMeta, H, Table } from "@/components/docs/parts";
import { MAX_KEYS } from "@/lib/keys";
import { LIMITS } from "@/lib/quota";

export const metadata = docMeta("/docs/concepts");

export default function Concepts() {
  return (
    <Doc href="/docs/concepts">
      <H id="tools">Tools and slugs</H>
      <p>
        A <strong>tool</strong> is one thing an agent can do: look up the weather, search papers, run a circuit. Each has a unique name called a <strong>slug</strong>, made of a family
        and an action, such as <code>weather.current</code> or <code>quantum.run</code>.
      </p>
      <p>
        Every tool publishes an <strong>input schema</strong> (JSON Schema) and a working example. Tollvex fills in defaults and checks your input against the schema before it calls
        anything, so a mistake comes back at once as <code>invalid_input</code>.
      </p>
      <p>
        Tollvex runs most tools itself. Others are <Link href="/docs/publish">listed by users</Link>, and the market shows who is behind each one.
      </p>

      <H id="kinds">Kinds of tools</H>
      <p>The kind tells you what sort of answer to expect. All kinds are called the same way.</p>
      <Table
        head={["Kind", "What it is", "Example"]}
        rows={[
          [<code key="k">api</code>, "One lookup or action", <code key="e">weather.current</code>],
          [<code key="k">data</code>, "Datasets and records", <code key="e">earthquakes.recent</code>],
          [<code key="k">skill</code>, "A task done by Claude, such as a summary or a translation", <code key="e">skill.summarize_url</code>],
          [<code key="k">run</code>, "Several steps that end in a report with a table and CSV", <code key="e">run.package_health</code>],
        ]}
      />

      <H id="models">Models</H>
      <p>
        Models are separate from tools. You reach them through an OpenAI-compatible endpoint, with the same key. They use your AI allowance instead of your tool calls. See{" "}
        <Link href="/docs/models">AI models</Link>.
      </p>

      <H id="services">Services</H>
      <p>
        A <strong>service</strong> is work a person does on request, such as a security review. Your agent can find one and send a request, and the provider answers by email. See{" "}
        <Link href="/docs/services">Services</Link>.
      </p>

      <H id="keys">Accounts and keys</H>
      <p>
        An <strong>account</strong> is you: an email address with its own daily limits. A <strong>key</strong> is what your agents use. One account can have up to {MAX_KEYS} active
        keys. They share the account&apos;s limits, and each can be <Link href="/docs/authentication#limit">narrowed further</Link>.
      </p>

      <H id="calls">Calls and limits</H>
      <p>
        A <strong>call</strong> is one successful run of a tool. You have {LIMITS.toolCallsPerDay.toLocaleString("en-US")} a day, and they start again at 00:00 UTC. Failed calls are
        free. Skills and models count against a separate AI allowance. See <Link href="/docs/limits">Limits</Link>.
      </p>
    </Doc>
  );
}
