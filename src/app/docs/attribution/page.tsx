import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { Doc, docMeta, H } from "@/components/docs/parts";

export const metadata = docMeta("/docs/attribution");

export default function Attribution() {
  return (
    <Doc href="/docs/attribution">
      <H id="field">The attribution field</H>
      <p>
        Much of the data behind the tools is open, but open often means &ldquo;free if you name us&rdquo;. When a source asks for credit, the answer has an <code>attribution</code> field
        with the source and its license:
      </p>
      <CodeBlock
        title="response (shortened)"
        code={`{
  "output": { ... },
  "attribution": "Weather data from MET Norway (CC BY 4.0). Geocoding: Photon (Nominatim as fallback), data © OpenStreetMap contributors (ODbL)."
}`}
      />

      <H id="rules">What to do with it</H>
      <ul>
        <li>
          <strong>Keep it with the data.</strong> If you show or publish an answer, show the attribution near it. A small line of text is enough in most cases.
        </li>
        <li>
          <strong>Follow the license.</strong> Some licenses ask for more than credit. ODbL, for example, has conditions for databases you build from the data.
        </li>
        <li>
          <strong>Do not train AI models</strong> on the outputs.
        </li>
        <li>
          <strong>Tell your agent.</strong> SKILL.md and the MCP server already ask agents to keep the attribution. Say it in your own prompt too if you publish what they write.
        </li>
      </ul>
      <p>
        The <Link href="/legal">legal page</Link> lists every source with its license, and the terms of Tollvex itself.
      </p>
    </Doc>
  );
}
