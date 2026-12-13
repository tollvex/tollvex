import Link from "next/link";
import { Doc, docMeta, H, Steps, Table } from "@/components/docs/parts";
import { REPO } from "@/components/github-mark";
import { builtins } from "@/lib/catalog";
import { availableModels } from "@/lib/models";

export const metadata = docMeta("/docs/how-it-works");

export default function HowItWorks() {
  const tools = builtins();
  const credited = tools.filter((t) => t.attribution).length;
  return (
    <Doc href="/docs/how-it-works">
      <p>
        Most answers on Tollvex come from someone else: a weather service, a public database, an AI lab, IBM. Tollvex does not hide that. This page shows where answers come from and
        what happens on the way.
      </p>

      <H id="call">The path of a call</H>
      <Steps>
        <li>
          <p>
            <strong>Your key is checked.</strong> Tollvex looks up the key, what it may use and today&apos;s limits.
          </p>
        </li>
        <li>
          <p>
            <strong>Your input is checked.</strong> Defaults are filled in and the input has to fit the tool&apos;s schema. A mistake stops here, before anything is called.
          </p>
        </li>
        <li>
          <p>
            <strong>The cache is asked.</strong> If the same question was answered a moment ago, you get that answer, marked with its age.
          </p>
        </li>
        <li>
          <p>
            <strong>The source is called.</strong> Tollvex uses its own account there when one is needed, and turns the reply into clean JSON.
          </p>
        </li>
        <li>
          <p>
            <strong>You get one format.</strong> The output, its source and license, how long it took, and what is left of today&apos;s limits.
          </p>
        </li>
      </Steps>

      <H id="sources">Where answers come from</H>
      <Table
        head={["What", "Who does the work"]}
        rows={[
          ["Data tools", "Public and commercial sources, such as OpenAlex, NOAA and SEC EDGAR"],
          ["Utilities", "Tollvex itself: hashing, statistics, dates, conversions and more"],
          ["Circuit simulator", "Tollvex itself, on ordinary servers"],
          ["Quantum jobs", "IBM quantum processors, through the IBM Quantum Platform"],
          ["Quantum random numbers", "The Australian National University"],
          ["Skills", "Claude, with instructions written by Tollvex"],
          [`${availableModels().length} AI models`, "The companies that run them, named on the models page"],
          ["Community tools", "The users who listed them, on their own servers"],
        ]}
      />
      <p>
        {credited} of the {tools.length} built-in tools return a credit with every answer, and each tool&apos;s page in the <Link href="/market">market</Link> names its source. The{" "}
        <Link href="/legal#sources">full list</Link> has them all in one place.
      </p>

      <H id="adds">What Tollvex adds</H>
      <ul>
        <li>
          <strong>One key.</strong> You do not open an account with every source, or keep a key for each.
        </li>
        <li>
          <strong>One format.</strong> Each tool has a schema, a working example and the same <Link href="/docs/errors">errors</Link>, whatever the source speaks.
        </li>
        <li>
          <strong>Search made for agents.</strong> Over <Link href="/docs/mcp">MCP</Link> an agent sees five tools and looks up the rest, so the catalog does not fill its context.
        </li>
        <li>
          <strong>Answers when a source is down.</strong> If a recent answer to the same question exists, you get it, clearly <Link href="/docs/batching#stale">marked as stale</Link>.
        </li>
        <li>
          <strong>Constant testing.</strong> Every five minutes the next few tools are called with their own example. The results are on the <Link href="/status">status page</Link>,
          including the failures.
        </li>
        <li>
          <strong>Quantum without the setup.</strong> Tollvex translates your circuit to the gates of the chip, picks qubits with low error rates and sends the job.
        </li>
        <li>
          <strong>Control over each agent.</strong> A key can be <Link href="/docs/authentication#limit">limited</Link> to certain tools and a number of calls a day.
        </li>
      </ul>

      <H id="not">What it does not do</H>
      <ul>
        <li>It does not own the data. The license of the source still applies, so keep the credit when you publish an answer.</li>
        <li>It cannot be more accurate than its sources, or more available when no recent answer exists.</li>
        <li>It does not make quantum computers faster than ordinary ones. Today&apos;s chips are small and noisy; they are for learning and experiments.</li>
        <li>It does not vouch for community tools. Their page shows who listed them.</li>
      </ul>

      <H id="check">Check it yourself</H>
      <ul>
        <li>
          The <Link href="/quantum#proof">quantum page</Link> shows a real IBM job next to the simulation, with the job id to look it up.
        </li>
        <li>
          The <Link href="/status">status page</Link> shows which tools work right now.
        </li>
        <li>
          The <a href={REPO}>source code</a> is public.
        </li>
      </ul>
    </Doc>
  );
}
