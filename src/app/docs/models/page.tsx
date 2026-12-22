import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { CodeTabs } from "@/components/docs/code-tabs";
import { Doc, docMeta, H, Table } from "@/components/docs/parts";
import { baseUrl } from "@/lib/base-url";
import { availableModels, modelRoutes, PROVIDERS } from "@/lib/models";
import { formatUsd } from "@/lib/money";
import { LIMITS } from "@/lib/quota";
import { endpoints } from "@/lib/endpoints";

export const metadata = docMeta("/docs/models");

const rate = (micros: number) => `$${(micros / 1e6).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;

export default async function Models() {
  const base = await baseUrl();
  const { apiUrl } = endpoints(base);
  const models = availableModels();
  const id = models[0]?.id ?? "gpt-oss-120b";
  return (
    <Doc href="/docs/models">
      <H id="chat">Chat completions</H>
      <p>
        Set your client&apos;s base URL to <code>{apiUrl}</code>, use your Tollvex key as the API key, and choose a model from the list below.
      </p>
      <CodeTabs
        label="Language"
        tabs={[
          {
            label: "Python",
            code: `import os
from openai import OpenAI

client = OpenAI(
    base_url="${apiUrl}",
    api_key=os.environ["TOLLVEX_API_KEY"],
)
r = client.chat.completions.create(
    model="${id}",
    messages=[{"role": "user", "content": "What is a qubit? One sentence."}],
)
print(r.choices[0].message.content)`,
          },
          {
            label: "JavaScript",
            code: `import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "${apiUrl}",
  apiKey: process.env.TOLLVEX_API_KEY,
});
const r = await client.chat.completions.create({
  model: "${id}",
  messages: [{ role: "user", content: "What is a qubit? One sentence." }],
});
console.log(r.choices[0].message.content);`,
          },
          {
            label: "curl",
            code: `curl ${apiUrl}/chat/completions \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{
  "model": "${id}",
  "messages": [{ "role": "user", "content": "What is a qubit? One sentence." }]
}'`,
          },
        ]}
      />
      <p>
        The answer has the usual OpenAI format, plus <code>tollvex.ai_cost_usd_micros</code>: what the call used of your AI allowance, in millionths of a dollar.
      </p>

      <H id="stream">Streaming</H>
      <p>
        Set <code>stream</code> to <code>true</code> to get the answer as it is written, as server-sent events that end with <code>data: [DONE]</code>.
      </p>
      <CodeBlock
        title="Python, with the client from above"
        code={`stream = client.chat.completions.create(
    model="${id}",
    messages=[{"role": "user", "content": "Explain entanglement to a child."}],
    stream=True,
)
for chunk in stream:
    if chunk.choices:
        print(chunk.choices[0].delta.content or "", end="", flush=True)`}
      />

      <H id="tools">Tools and images</H>
      <ul>
        <li>
          <strong>Tool calling</strong> uses the standard <code>tools</code> and <code>tool_choice</code> fields.
        </li>
        <li>
          <strong>Images</strong> work with the Claude models, as an <code>image_url</code> part with an https address or a base64 data URL (JPEG, PNG, GIF or WebP).
        </li>
        <li>
          <strong>Reasoning models</strong> think before they answer, and that uses output tokens too. If you get <code>empty_answer</code>, raise <code>max_tokens</code>.
        </li>
      </ul>

      <H id="list">Available models</H>
      <p>
        Rates are per million tokens and only decide how fast a call uses your allowance. The current list is always at <code>GET /v1/models</code>.
      </p>
      <Table
        head={["Model", "Served by", "Context", "Input", "Output"]}
        rows={models.map((m) => [
          <code key="m">{m.id}</code>,
          [...new Set(modelRoutes(m).map((r) => PROVIDERS[r.provider].label))].join(", "),
          m.contextWindow.toLocaleString("en-US"),
          rate(m.inputMicrosPer1M),
          rate(m.outputMicrosPer1M),
        ])}
      />
      <p>
        Where several providers are listed, Tollvex moves to the next one if the first is down. The response header <code>x-tollvex-provider</code> says which one answered.
      </p>

      <H id="cost">What a call uses</H>
      <p>
        Models and <code>skill.*</code> tools share an allowance of {formatUsd(LIMITS.aiMicrosPerUserDay)} a day per account. You never pay it; it is a limit, measured at the rates
        above. A smaller model gets you many more calls from the same allowance. The Claude models and skills also draw on a pool that everyone shares, so they can run out earlier in
        the day. See <Link href="/docs/limits">Limits</Link>.
      </p>
    </Doc>
  );
}
