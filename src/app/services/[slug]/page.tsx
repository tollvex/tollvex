import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { getSessionUser } from "@/lib/auth";
import { baseUrl } from "@/lib/base-url";
import { getService, MESSAGE_MAX, MESSAGE_MIN } from "@/lib/services";
import { CodeBlock } from "@/components/code";
import { ServiceRequestForm } from "@/components/service-forms";
import { ButtonLink, Card, Pill } from "@/components/ui";
import { endpoints } from "@/lib/endpoints";

const load = cache(async (slug: string) => {
  const user = await getSessionUser();
  return { user, found: await getService(slug, user?.id) };
});

export async function generateMetadata({ params }: PageProps<"/services/[slug]">) {
  const { found } = await load((await params).slug);
  return found ? { title: found.service.name, description: found.service.summary } : { title: "Service not found" };
}

export default async function ServicePage({ params }: PageProps<"/services/[slug]">) {
  const { slug } = await params;
  const { user, found } = await load(slug);
  if (!found) notFound();
  const { service: s, own } = found;
  const base = await baseUrl();
  const { apiUrl } = endpoints(base);
  const next = encodeURIComponent(`/services/${s.slug}#request`);
  const box = "rounded-xl border border-dashed border-line-strong p-5 text-sm text-muted";
  const facts = [
    ["Provider", s.provider],
    ["Delivery", s.turnaround],
    ["Completed requests", String(s.completed)],
  ];

  return (
    <div className="mx-auto max-w-6xl px-6 py-14">
      <Link href="/market?kind=service" className="text-sm text-dim hover:text-fg">
        ← Services
      </Link>
      <div className="mt-6 grid gap-10 lg:grid-cols-[1fr_340px]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="min-w-0 break-words text-4xl font-bold tracking-[-0.04em] sm:text-5xl">{s.name}</h1>
            <Pill>{s.category}</Pill>
          </div>
          <p className="mt-3 break-words text-lg text-muted">{s.summary}</p>
          <p className="mt-6 max-w-2xl whitespace-pre-line break-words leading-relaxed">{s.description}</p>

          <section id="request" className="scroll-mt-24">
            <h2 className="mb-4 mt-12 text-2xl font-semibold tracking-tight">Request this service</h2>
            {own ? (
              <p className={box}>
                This is your service.{" "}
                <Link href="/dashboard#services" className="text-toll">
                  Manage it in the dashboard
                </Link>
                .
              </p>
            ) : !user ? (
              <div className="flex flex-wrap gap-3">
                <ButtonLink href={`/signup?next=${next}`}>Create an account</ButtonLink>
                <ButtonLink href={`/login?next=${next}`} variant="ghost">
                  Sign in
                </ButtonLink>
              </div>
            ) : !user.email_verified_at ? (
              <p className={box}>
                <Link href={`/verify?next=${next}`} className="text-toll">
                  Verify your email
                </Link>{" "}
                first, so the provider can answer you.
              </p>
            ) : (
              <ServiceRequestForm slug={s.slug} min={MESSAGE_MIN} max={MESSAGE_MAX} />
            )}
          </section>

          <h2 className="mb-4 mt-12 text-2xl font-semibold tracking-tight">Or let your agent ask</h2>
          <CodeBlock
            title="curl"
            code={`curl -X POST ${apiUrl}/services/${s.slug}/requests \\
  -H "Authorization: Bearer $TOLLVEX_API_KEY" \\
  -H "content-type: application/json" \\
  -d '{"message":"Describe what you need, your deadline and your budget."}'`}
          />
        </div>

        <aside className="lg:sticky lg:top-24 lg:self-start">
          <Card className="p-6">
            <p className="text-sm text-muted">Price</p>
            <p className="mt-1 break-words font-mono text-2xl text-toll">{s.price}</p>
            <dl className="mt-6 space-y-3 border-t border-line pt-4 text-sm">
              {facts.map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4">
                  <dt className="text-dim">{k}</dt>
                  <dd className="min-w-0 break-words text-right">{v}</dd>
                </div>
              ))}
            </dl>
            {s.url && (
              <a href={s.url} target="_blank" rel="ugc nofollow noopener noreferrer" className="mt-4 block truncate border-t border-line pt-4 text-sm text-toll">
                {new URL(s.url).hostname} ↗
              </a>
            )}
            <p className="mt-4 border-t border-line pt-4 text-xs leading-relaxed text-dim">
              Done by the provider, not by Tollvex. You agree on scope and payment with them. Providers mark their own requests as completed.
            </p>
          </Card>
        </aside>
      </div>
    </div>
  );
}
