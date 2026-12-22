import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { Doc, docMeta, H } from "@/components/docs/parts";
import { baseUrl } from "@/lib/base-url";
import { MAX_BATCH } from "@/lib/gateway";
import { endpoints } from "@/lib/endpoints";

export const metadata = docMeta("/docs/batching");

export default async function Batching() {
  const base = await baseUrl();
  const { apiUrl } = endpoints(base);
  return (
    <Doc href="/docs/batching">
      <H id="batch">Run a batch</H>
      <p>When an agent needs several independent answers, send them together. They run in parallel, so the batch takes about as long as its slowest call.</p>
      <CodeBlock
        title="curl"
        code={`curl -X POST ${apiUrl}/batch \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{
  "calls": [
    { "tool": "weather.current", "input": { "city": "Lisbon" } },
    { "tool": "earthquakes.recent", "input": { "period": "day" } }
  ]
}'`}
      />
      <CodeBlock
        title="200 OK (shortened)"
        code={`{
  "results": [
    { "index": 0, "tool": "weather.current", "ok": true, "request_id": "...", "output": { ... }, "attribution": "...", "latency_ms": 380 },
    { "index": 1, "tool": "earthquakes.recent", "ok": true, "request_id": "...", "output": { ... }, "attribution": "...", "latency_ms": 212 }
  ],
  "quota": { ... }
}`}
      />

      <H id="rules">Batch rules</H>
      <ul>
        <li>A batch holds 1 to {MAX_BATCH} calls.</li>
        <li>
          Results come back in the order you sent them. Check <code>ok</code> on each: one that fails has an <code>error</code> and does not stop the others.
        </li>
        <li>The request itself returns 200 even if every call in it failed.</li>
        <li>The whole batch must fit in what is left of your daily limits. If it does not, nothing runs and you get a 429.</li>
        <li>Only the calls that succeed are counted.</li>
      </ul>

      <H id="cache">Cached answers</H>
      <p>
        If the same question was answered a moment ago, you get that answer right away. How long an answer is kept depends on the tool: five minutes for earthquakes, ten minutes for
        current weather, up to a day for reference data. Local utilities, live checks and tools listed by users are never cached.
      </p>
      <p>
        A cached answer says so. <code>cache_age_s</code> is its age in seconds:
      </p>
      <CodeBlock title="response (shortened)" code={`{ "output": { ... }, "cached": true, "cache_age_s": 42, "latency_ms": 8 }`} />
      <p>
        It counts as a normal call. The exception is a cached <code>skill.*</code> answer, which uses none of your AI allowance.
      </p>

      <H id="stale">Stale answers</H>
      <p>
        When a source is down, Tollvex returns the last good answer to the same question, if it has a recent one, and adds <code>{`"stale": true`}</code>. If freshness matters, look at{" "}
        <code>cache_age_s</code> and tell the user. Without a recent answer you get <code>502 upstream_error</code>; see <Link href="/docs/errors">Errors</Link>.
      </p>
    </Doc>
  );
}
