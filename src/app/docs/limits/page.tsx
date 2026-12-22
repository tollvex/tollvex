import Link from "next/link";
import { CodeBlock } from "@/components/code";
import { Doc, docMeta, H, Table } from "@/components/docs/parts";
import { baseUrl } from "@/lib/base-url";
import { builtins } from "@/lib/catalog";
import { MAX_BATCH } from "@/lib/gateway";
import { MAX_KEYS, MAX_PATTERNS } from "@/lib/keys";
import { formatUsd } from "@/lib/money";
import { LIMITS } from "@/lib/quota";
import { SERVICE_LIMITS } from "@/lib/services";
import { endpoints } from "@/lib/endpoints";

export const metadata = docMeta("/docs/limits");

export default async function Limits() {
  const base = await baseUrl();
  const { apiUrl } = endpoints(base);
  const shared = builtins().filter((t) => t.globalDailyLimit);
  return (
    <Doc href="/docs/limits">
      <H id="account">Account limits</H>
      <p>There is nothing to buy and no plan to choose. Every account has the same limits, and they start again at 00:00 UTC.</p>
      <Table
        head={["What", "Each day"]}
        rows={[
          ["Tool calls", `${LIMITS.toolCallsPerDay.toLocaleString("en-US")} successful calls`],
          [
            <>
              AI models and <code>skill.*</code> tools
            </>,
            `${formatUsd(LIMITS.aiMicrosPerUserDay)} of usage, measured at the provider's list price`,
          ],
        ]}
      />
      <p>
        The AI allowance is measured in dollars because models differ so much in cost. You never pay it. What each model uses is in{" "}
        <Link href="/docs/models#list">Available models</Link>.
      </p>

      <H id="shared">Shared limits</H>
      <p>Some sources give Tollvex a small quota, and everyone shares it. It can run out before your own limits do.</p>
      <Table
        head={["What", "Each day, for everyone"]}
        rows={[
          ["Claude models and skills", `${formatUsd(LIMITS.claudeMicrosGlobalDay)} of usage`],
          ...shared.map((t) => [
            <Link key={t.slug} href={`/market/${t.slug}`}>
              <code>{t.slug}</code>
            </Link>,
            `${t.globalDailyLimit} calls${t.userDailyLimit ? `, at most ${t.userDailyLimit} per user` : ""}`,
          ]),
        ]}
      />

      <H id="counts">What counts</H>
      <ul>
        <li>A successful tool call counts as one, whether the answer is fresh or cached.</li>
        <li>
          Each successful call in a <Link href="/docs/batching">batch</Link> counts as one.
        </li>
        <li>Models and skills use your AI allowance, not your tool calls. A cached skill answer uses nothing.</li>
        <li>Failed calls are free, whoever is at fault.</li>
        <li>Searching the catalog and checking your usage are free.</li>
      </ul>

      <H id="check">Check your usage</H>
      <p>
        Every answer carries a <code>quota</code> object. You can also ask at any time, over MCP with <code>get_usage</code>, in your{" "}
        <Link href="/dashboard" prefetch={false}>
          dashboard
        </Link>
        , or over REST:
      </p>
      <CodeBlock title="curl" code={`curl ${apiUrl}/usage -H "Authorization: Bearer $TOLLVEX_API_KEY"`} />
      <p>
        Past a limit you get <code>429 daily_limit_reached</code>, and the message says when it resets. To stop one agent from using everything, give its key{" "}
        <Link href="/docs/authentication#limit">its own daily limit</Link>.
      </p>

      <H id="other">Other limits</H>
      <Table
        head={["What", "Limit"]}
        rows={[
          ["Active keys per account", MAX_KEYS],
          ["Allowed tools on one key", `${MAX_PATTERNS} slugs or patterns`],
          ["Calls in one batch", MAX_BATCH],
          ["Service requests you can send", `${SERVICE_LIMITS.requestsPerDay} a day, and one open request per service`],
          ["Services you can offer", SERVICE_LIMITS.perProvider],
          ["Time an API listed by a user has to answer", "30 seconds"],
        ]}
      />
    </Doc>
  );
}
