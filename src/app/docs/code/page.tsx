import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { CodeTabs } from "@/components/docs/code-tabs";
import { Doc, docMeta, H } from "@/components/docs/parts";
import { baseUrl } from "@/lib/base-url";
import { endpoints } from "@/lib/endpoints";

export const metadata = docMeta("/docs/code");

export default async function Code() {
  const base = await baseUrl();
  const { apiUrl } = endpoints(base);
  return (
    <Doc href="/docs/code">
      <H id="request">One request</H>
      <p>
        Every tool runs through the same address: <code>POST /v1/tools/&#123;slug&#125;/run</code>, with the tool&apos;s input under <code>input</code>. This gets today&apos;s
        earthquakes:
      </p>
      <CodeTabs
        label="Language"
        tabs={[
          {
            label: "JavaScript",
            title: "tollvex.mjs",
            code: `export async function run(tool, input) {
  const res = await fetch(\`${apiUrl}/tools/\${tool}/run\`, {
    method: "POST",
    headers: {
      Authorization: \`Bearer \${process.env.TOLLVEX_API_KEY}\`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ input }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(\`\${body.error.code}: \${body.error.message}\`);
  return body;
}

const { output, attribution } = await run("earthquakes.recent", { min_magnitude: "4.5", period: "day" });
console.log(output, attribution);`,
          },
          {
            label: "Python",
            title: "tollvex.py",
            code: `import os, requests

def run(tool, input):
    r = requests.post(
        f"${apiUrl}/tools/{tool}/run",
        headers={"Authorization": f"Bearer {os.environ['TOLLVEX_API_KEY']}"},
        json={"input": input},
        timeout=60,
    )
    body = r.json()
    if not r.ok:
        raise RuntimeError(f"{body['error']['code']}: {body['error']['message']}")
    return body

result = run("earthquakes.recent", {"min_magnitude": "4.5", "period": "day"})
print(result["output"], result.get("attribution"))`,
          },
          {
            label: "curl",
            code: `curl -X POST ${apiUrl}/tools/earthquakes.recent/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"min_magnitude":"4.5","period":"day"}}'`,
          },
        ]}
      />
      <p>
        To find a tool&apos;s input, open its page in the <Link href="/market">market</Link> or ask for it: <code>GET /v1/tools/earthquakes.recent</code> returns the schema and a working
        example.
      </p>

      <H id="errors">Handle errors</H>
      <p>
        Check the status first. An error has a stable <code>code</code> to branch on and a <code>message</code> for people. Only some are worth another try:
      </p>
      <CodeBlock
        title="JavaScript"
        code={`async function runWithRetry(tool, input, tries = 3) {
  for (let i = 1; ; i++) {
    const res = await fetch(\`${apiUrl}/tools/\${tool}/run\`, {
      method: "POST",
      headers: {
        Authorization: \`Bearer \${process.env.TOLLVEX_API_KEY}\`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ input }),
    });
    const body = await res.json();
    if (res.ok) return body;
    // 5xx: the source had a problem. Anything else fails again the same way.
    if (res.status < 500 || i === tries) throw new Error(\`\${body.error.code}: \${body.error.message}\`);
    await new Promise((done) => setTimeout(done, 1000 * 2 ** i));
  }
}`}
      />
      <p>
        Do not retry a <code>429</code> in a loop. It means a daily limit is used up, and the message says when it resets. All codes are in <Link href="/docs/errors">Errors</Link>.
      </p>

      <H id="openapi">Generate a client</H>
      <p>
        <a href="/openapi.json">openapi.json</a> is an OpenAPI 3.1 description with one typed operation per tool. Agent frameworks can load it as a toolset, and generators can turn it
        into types. For TypeScript, for example:
      </p>
      <CodeBlock title="shell" code={`npx openapi-typescript ${base}/openapi.json -o tollvex.d.ts`} />
    </Doc>
  );
}
