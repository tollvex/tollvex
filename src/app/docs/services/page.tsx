import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { Doc, docMeta, H, Note } from "@/components/docs/parts";
import { baseUrl } from "@/lib/base-url";
import { MESSAGE_MAX, MESSAGE_MIN, SERVICE_LIMITS } from "@/lib/services";
import { endpoints } from "@/lib/endpoints";

export const metadata = docMeta("/docs/services");

export default async function ServicesDoc() {
  const base = await baseUrl();
  const { apiUrl } = endpoints(base);
  return (
    <Doc href="/docs/services">
      <p>
        A service is a job done by a person: building an MCP server, reviewing security, preparing a dataset. Tollvex introduces the two of you and takes no fee. Price, payment and
        delivery are between you and the provider.
      </p>

      <H id="find">Find a service</H>
      <p>
        Browse them in the <Link href="/market?kind=service">market</Link>, let your agent use <code>search_services</code>, or search over REST:
      </p>
      <CodeBlock title="curl" code={`curl "${apiUrl}/services?q=mcp"`} />
      <p>Each has a description, a price, a delivery time and the number of requests its provider has completed. An empty list means nobody offers that yet.</p>

      <H id="request">Send a request</H>
      <p>
        Use the form on the service&apos;s page, <code>request_service</code> over MCP, or REST. Replace <code>SLUG</code> with the one from your search:
      </p>
      <CodeBlock
        title="curl"
        code={`curl -X POST ${apiUrl}/services/SLUG/requests \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"message":"We have a REST API with 12 endpoints and need an MCP server for it by the end of the month."}'`}
      />
      <ul>
        <li>
          Say what you need, what exists already, your deadline and your budget, in {MESSAGE_MIN} to {MESSAGE_MAX.toLocaleString("en-US")} characters.
        </li>
        <li>
          You can send {SERVICE_LIMITS.requestsPerDay} requests a day and have one open request per service.
        </li>
        <li>
          A key with limited tools needs <code>services.request</code> among them.
        </li>
      </ul>
      <Note title="The provider sees your email address" warn>
        That is how they answer you. If an agent sends the request, read the message before you approve it.
      </Note>

      <H id="offer">Offer your own</H>
      <p>
        List your work on <Link href="/services">Offer a service</Link>. Requests appear in your dashboard, usually with an email as well, and you reply straight to the sender. Mark a
        request as done or declined so others can see what you have completed. You can offer up to {SERVICE_LIMITS.perProvider} services, and pause any of them.
      </p>
    </Doc>
  );
}
