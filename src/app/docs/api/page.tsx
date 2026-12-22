import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { Doc, docMeta, Endpoint, H, Table } from "@/components/docs/parts";
import { baseUrl } from "@/lib/base-url";
import { CATEGORIES_CLIENT, KINDS, SERVICE_CATEGORIES } from "@/lib/categories";
import { MAX_BATCH } from "@/lib/gateway";
import { LIMITS } from "@/lib/quota";
import { MESSAGE_MAX, MESSAGE_MIN } from "@/lib/services";

export const metadata = docMeta("/docs/api");

const codes = (list: readonly string[]) =>
  list.map((c, i) => (
    <span key={c}>
      {i > 0 && ", "}
      <code>{c}</code>
    </span>
  ));

export default async function Api() {
  const base = await baseUrl();
  return (
    <Doc href="/docs/api">
      <H id="conventions">Conventions</H>
      <ul>
        <li>
          The base URL is <code>{base}</code>. All endpoints below start with <code>/api/v1</code>. The short host <code>https://api.tollvex.com/v1</code> is the same API:{" "}
          <code>https://api.tollvex.com/v1/tools</code> answers exactly like <code>{base}/api/v1/tools</code>.
        </li>
        <li>Requests and answers are JSON. Times are in UTC.</li>
        <li>
          Calls that need a key take <code>Authorization: Bearer tvx_...</code>. See <Link href="/docs/authentication">Authentication</Link>.
        </li>
        <li>
          Fields that end in <code>_usd_micros</code> are millionths of a dollar: 1,000,000 is $1.
        </li>
        <li>
          Each run has a <code>request_id</code>. Keep it in your logs; the dashboard and <code>/usage</code> show the same id.
        </li>
        <li>
          Errors share one format, described in <Link href="/docs/errors">Errors</Link>.
        </li>
        <li>
          Every endpoint allows cross-origin requests. Do not use that to put your key in a public web page.
        </li>
      </ul>
      <p>
        The same API is described for machines in <a href="/openapi.json">openapi.json</a>.
      </p>

      <H id="list-tools">List tools</H>
      <Endpoint method="GET" path="/api/v1/tools" open />
      <p>Returns the catalog. Without parameters you get all of it.</p>
      <Table
        head={["Query parameter", "Meaning"]}
        rows={[
          [<code key="p">q</code>, "Search words. Tools that match every word are returned; if there are none, those that match some."],
          [<code key="p">kind</code>, codes(KINDS)],
          [<code key="p">category</code>, codes(CATEGORIES_CLIENT)],
        ]}
      />
      <CodeBlock title="curl" code={`curl "${base}/api/v1/tools?q=earthquakes&category=geo"`} />
      <p>
        The answer is <code>{`{"data": [...]}`}</code>, a list of the objects described next.
      </p>

      <H id="get-tool">Get a tool</H>
      <Endpoint method="GET" path="/api/v1/tools/{slug}" open />
      <CodeBlock title="curl" code={`curl ${base}/api/v1/tools/earthquakes.recent`} />
      <CodeBlock
        title="200 OK"
        code={`{
  "data": {
    "slug": "earthquakes.recent",
    "name": "Recent earthquakes",
    "kind": "data",
    "category": "geo",
    "summary": "Earthquakes worldwide from the USGS live feed, by magnitude and period.",
    "description": "USGS GeoJSON summary feeds.",
    "seller": "Tollvex",
    "free": true,
    "rating": null,
    "attribution": "Credit: U.S. Geological Survey.",
    "input_schema": {
      "type": "object",
      "properties": {
        "min_magnitude": { "type": "string", "enum": ["significant", "4.5", "2.5", "1.0", "all"], "default": "4.5" },
        "period": { "type": "string", "enum": ["hour", "day", "week", "month"], "default": "day" },
        "limit": { "type": "integer", "default": 20, "minimum": 1, "maximum": 100 }
      }
    },
    "example_input": { "min_magnitude": "4.5", "period": "week", "limit": 5 }
  }
}`}
      />
      <p>Some tools have more fields:</p>
      <Table
        head={["Field", "Meaning"]}
        rows={[
          [<code key="f">rating</code>, <>Average and number of reviews, or <code>null</code> if there are none yet</>],
          [<code key="f">upstream_limits</code>, "Limits that come from the source"],
          [<code key="f">shared_daily_cap</code>, "Successful calls a day for all users together"],
          [<code key="u">user_daily_cap</code>, "The part of that one user may take"],
          [<code key="f">verified</code>, <>Only on tools listed by users. See <Link href="/docs/publish#badge">Verified badge</Link></>],
        ]}
      />

      <H id="run-tool">Run a tool</H>
      <Endpoint method="POST" path="/api/v1/tools/{slug}/run" />
      <Table
        head={["Body field", "Meaning"]}
        rows={[[<code key="p">input</code>, <>An object that fits the tool&apos;s <code>input_schema</code>. Defaults are filled in.</>]]}
      />
      <CodeBlock
        title="curl"
        code={`curl -X POST ${base}/api/v1/tools/weather.current/run \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"input":{"city":"Lisbon"}}'`}
      />
      <Table
        head={["Answer field", "Meaning"]}
        rows={[
          [<code key="f">request_id</code>, "Unique id of this call"],
          [<code key="f">resource</code>, "The tool that ran"],
          [<code key="f">output</code>, "What the tool returned. The shape depends on the tool"],
          [<code key="f">attribution</code>, <>Source and license, when there is one to name. See <Link href="/docs/attribution">Attribution</Link></>],
          [<><code>cached</code>, <code>cache_age_s</code></>, <>Present when the answer came from the cache. See <Link href="/docs/batching#cache">Cached answers</Link></>],
          [<code key="f">stale</code>, "Present when the source is down and this is the last good answer"],
          [<code key="f">latency_ms</code>, "How long the tool took"],
          [<code key="f">quota</code>, <>Your limits after this call, as in <a href="#usage">Get usage</a></>],
        ]}
      />

      <H id="batch">Run a batch</H>
      <Endpoint method="POST" path="/api/v1/batch" />
      <Table
        head={["Body field", "Meaning"]}
        rows={[[<code key="p">calls</code>, <>1 to {MAX_BATCH} objects, each with a <code>tool</code> and its <code>input</code></>]]}
      />
      <p>
        Returns <code>results</code> in the same order, and <code>quota</code>. Examples and rules are in <Link href="/docs/batching">Batches and caching</Link>.
      </p>

      <H id="reviews">Get reviews</H>
      <Endpoint method="GET" path="/api/v1/tools/{slug}/reviews" open />
      <Table head={["Query parameter", "Meaning"]} rows={[[<code key="p">limit</code>, "How many reviews, 1 to 100. The default is 20"]]} />
      <p>
        Returns the tool&apos;s <code>rating</code>, a <code>breakdown</code> per number of stars and the latest reviews in <code>data</code>. Only people who ran a tool can review it,
        once each, on its page in the market.
      </p>

      <H id="usage">Get usage</H>
      <Endpoint method="GET" path="/api/v1/usage" />
      <p>Shows today&apos;s limits, what the key you used may do, and your account&apos;s last 20 calls. It does not count as a call.</p>
      <CodeBlock title="curl" code={`curl ${base}/api/v1/usage -H "Authorization: Bearer $TOLLVEX_API_KEY"`} />
      <CodeBlock
        title="200 OK (shortened)"
        code={`{
  "quota": {
    "tool_calls": { "used": 8, "limit": ${LIMITS.toolCallsPerDay} },
    "ai_usd_micros": { "used": 67, "limit": ${LIMITS.aiMicrosPerUserDay} },
    "claude_pool_usd_micros": { "used": 0, "limit": ${LIMITS.claudeMicrosGlobalDay} },
    "resets_at": "2026-12-14T00:00:00.000Z"
  },
  "key": { "tools": ["weather.*", "web.read"], "models": false, "daily_limit": 200, "calls_today": 9 },
  "recent_usage": [
    {
      "request_id": "076b234b-2b29-4d96-8a90-8cba85c90e9f",
      "resource": "weather.current",
      "kind": "tool",
      "units": "1 call (cached)",
      "ai_cost_usd_micros": 0,
      "status": "ok",
      "error": null,
      "latency_ms": 4,
      "created_at": "2026-12-13T10:42:25.325Z"
    }
  ]
}`}
      />

      <H id="models">List models</H>
      <Endpoint method="GET" path="/api/v1/models" open />
      <p>
        An OpenAI-style list. Each model also has its <code>context_window</code>, the providers in <code>served_by</code>, and the <code>limit_rates</code> that count against your AI
        allowance.
      </p>

      <H id="chat">Create a chat completion</H>
      <Endpoint method="POST" path="/api/v1/chat/completions" />
      <p>
        Takes an OpenAI chat completions request: <code>model</code>, <code>messages</code>, and optionally <code>stream</code>, <code>max_tokens</code>, <code>tools</code> and{" "}
        <code>tool_choice</code>. See <Link href="/docs/models">AI models</Link>.
      </p>

      <H id="services">List services</H>
      <Endpoint method="GET" path="/api/v1/services" open />
      <Table
        head={["Query parameter", "Meaning"]}
        rows={[
          [<code key="p">q</code>, "Search words"],
          [<code key="p">category</code>, codes(SERVICE_CATEGORIES)],
        ]}
      />
      <p>
        Returns the newest first. <code>GET /api/v1/services/&#123;slug&#125;</code> returns one.
      </p>

      <H id="request-service">Request a service</H>
      <Endpoint method="POST" path="/api/v1/services/{slug}/requests" />
      <Table
        head={["Body field", "Meaning"]}
        rows={[[<code key="p">message</code>, `What you need, in ${MESSAGE_MIN} to ${MESSAGE_MAX.toLocaleString("en-US")} characters`]]}
      />
      <p>
        Answers with status 201 and the id of your request. The provider sees your account email. See <Link href="/docs/services">Services</Link>.
      </p>

      <H id="status">Get status</H>
      <Endpoint method="GET" path="/api/v1/status" open />
      <p>
        Says which tools are up, based on checks that run all day: <code>overall</code>, how many are <code>up</code>, and for each tool its <code>state</code>, uptime and latency. The{" "}
        <Link href="/status">status page</Link> shows the same data.
      </p>
    </Doc>
  );
}
