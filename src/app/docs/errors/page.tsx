import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { Doc, docMeta, H, Table } from "@/components/docs/parts";
import { MAX_BATCH } from "@/lib/gateway";

export const metadata = docMeta("/docs/errors");

const c = (status: number, code: string) => (
  <span key={code}>
    <code>{code}</code>
    <span className="mt-1 block text-[13px] text-dim">HTTP {status}</span>
  </span>
);

export default function Errors() {
  return (
    <Doc href="/docs/errors">
      <H id="shape">Error format</H>
      <p>
        A failed request has a status of 400 or higher and this body. Branch on <code>code</code>, which stays the same, and show or log <code>message</code>, which may change.
      </p>
      <CodeBlock
        title="400 Bad Request"
        code={`{
  "error": {
    "code": "invalid_input",
    "message": "missing required field \\"city\\""
  }
}`}
      />
      <p>Failed calls never count against your limits.</p>

      <H id="codes">Error codes</H>
      <h3>Your request</h3>
      <Table
        head={["Code", "What to do"]}
        rows={[
          [c(400, "invalid_input"), "The input does not fit the tool's schema. The message names the field."],
          [c(400, "invalid_json"), "The body is not valid JSON. Check quotes and the content type."],
          [c(400, "invalid_request"), "The body is JSON but has the wrong shape. The message says what is missing."],
          [c(400, "batch_too_large"), `Send at most ${MAX_BATCH} calls in a batch.`],
          [c(400, "own_service"), "You cannot send a request to your own service."],
          [c(404, "not_found"), "There is no tool or service with that slug. Search the catalog for the right one."],
          [c(404, "model_not_found"), <>There is no model with that id. See <Link href="/docs/models#list">Available models</Link>.</>],
          [c(409, "already_requested"), "You already have an open request for this service. Wait for the answer."],
        ]}
      />
      <h3>Your key</h3>
      <Table
        head={["Code", "What to do"]}
        rows={[
          [c(401, "missing_api_key"), <>Send <code>Authorization: Bearer tvx_...</code>.</>],
          [c(401, "invalid_api_key"), "The key is wrong or revoked. Create a new one in the dashboard."],
          [c(403, "scope_denied"), <>The key may not use this tool or the models. <Link href="/docs/authentication#limit">Change its limits</Link>.</>],
          [c(403, "email_not_verified"), "Verify your email address first."],
        ]}
      />
      <h3>Limits</h3>
      <Table
        head={["Code", "What to do"]}
        rows={[
          [c(429, "daily_limit_reached"), "A daily limit of your account, or the shared Claude pool, is used up. Wait for the reset."],
          [c(429, "key_limit_reached"), "This key reached its own daily limit. Wait, or raise it in the dashboard."],
          [c(429, "upstream_quota_reached"), "This tool has a small quota that everyone shares, and it is used up for today."],
          [c(429, "service_busy"), "The provider has many requests today. Try again tomorrow."],
        ]}
      />
      <h3>Tollvex or the source</h3>
      <Table
        head={["Code", "What to do"]}
        rows={[
          [c(502, "upstream_error"), "The tool or its source failed. The message says why. Try again a little later."],
          [c(502, "empty_answer"), <>The model spent all its tokens on thinking. Try again with a higher <code>max_tokens</code>.</>],
          [c(503, "no_provider"), "No provider is available for this model. Choose another."],
          [c(504, "upstream_error"), "A model provider did not answer in time. Try again."],
          [c(500, "internal_error"), <>Something broke on our side. Try again, and look at the <Link href="/status">status page</Link> if it keeps happening.</>],
        ]}
      />
      <p>
        When a model provider refuses a request, <code>upstream_error</code> can also come with that provider&apos;s own status, such as 400.
      </p>

      <H id="retry">When to retry</H>
      <ul>
        <li>
          <strong>5xx:</strong> yes, two or three times, with a longer pause each time.
        </li>
        <li>
          <strong>429:</strong> not in a loop. Limits reset at 00:00 UTC, and <code>GET /api/v1/usage</code> gives the exact time in <code>resets_at</code>.
        </li>
        <li>
          <strong>Other 4xx:</strong> no. The same request fails the same way, so fix it first.
        </li>
      </ul>
      <p>
        There is a ready-made example in <Link href="/docs/code#errors">Call from code</Link>.
      </p>

      <H id="mcp">Errors over MCP</H>
      <p>
        A tool that fails returns a normal MCP result with <code>isError</code> set to <code>true</code> and the text <code>code: message</code>, with the same codes as above. That way
        your agent can read what went wrong and correct itself.
      </p>
    </Doc>
  );
}
