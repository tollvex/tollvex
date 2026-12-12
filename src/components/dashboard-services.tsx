import Link from "next/link";
import { changeServiceStatus, closeServiceRequest } from "@/app/actions";
import type { OwnService, RequestStatus, ServiceRequest } from "@/lib/services";
import { DeleteServiceButton, ServiceForm } from "./service-forms";
import { Card, Pill } from "./ui";

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const TONE: Record<RequestStatus, "toll" | "ok" | "default"> = { open: "toll", done: "ok", declined: "default" };

function CloseButton({ id, status, label }: { id: string; status: "done" | "declined"; label: string }) {
  return (
    <form action={closeServiceRequest}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={status} />
      <button className="cursor-pointer text-xs text-muted hover:text-fg">{label}</button>
    </form>
  );
}

function Request({ r, received }: { r: ServiceRequest; received?: boolean }) {
  return (
    <li className="p-4 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="font-medium">{r.service}</span>
        <Pill tone={TONE[r.status]}>{r.status}</Pill>
        <time className="text-xs text-dim">{day(r.createdAt)}</time>
        {received && r.status === "open" && (
          <div className="ml-auto flex gap-4">
            <CloseButton id={r.id} status="done" label="Mark done" />
            <CloseButton id={r.id} status="declined" label="Decline" />
          </div>
        )}
      </div>
      <p className="mt-2 whitespace-pre-line break-words text-muted">{r.message}</p>
      {received && (
        <a href={`mailto:${r.buyer}?subject=${encodeURIComponent(`Re: ${r.service}`)}`} className="mt-2 inline-block break-all text-toll">
          Reply to {r.buyer}
        </a>
      )}
    </li>
  );
}

function RequestList({ title, list, received }: { title: string; list: ServiceRequest[]; received?: boolean }) {
  if (!list.length) return null;
  return (
    <>
      <h3 className="mt-8 font-semibold">{title}</h3>
      <Card className="mt-3">
        <ul className="divide-y divide-line">
          {list.map((r) => (
            <Request key={r.id} r={r} received={received} />
          ))}
        </ul>
      </Card>
    </>
  );
}

export function DashboardServices({ services, received, sent }: { services: OwnService[]; received: ServiceRequest[]; sent: ServiceRequest[] }) {
  return (
    <section id="services" className="scroll-mt-24">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Your services</h2>
          <p className="mt-1 text-sm text-muted">Work you do on request.</p>
        </div>
        <Link href="/services#new" className="shrink-0 text-sm text-toll">
          + Offer a service
        </Link>
      </div>
      {services.length === 0 ? (
        <p className="mt-4 text-sm text-dim">None yet.</p>
      ) : (
        <Card className="mt-4 divide-y divide-line">
          {services.map((s) => (
            <div key={s.id} className="p-4 text-sm">
              <div className="flex flex-wrap items-center gap-4">
                {s.status === "live" ? (
                  <Link href={`/services/${s.slug}`} className="font-medium hover:text-toll">
                    {s.name}
                  </Link>
                ) : (
                  <span className="font-medium">{s.name}</span>
                )}
                <Pill tone={s.status === "live" ? "ok" : "default"}>{s.status}</Pill>
                <div className="ml-auto flex gap-4">
                  {s.status !== "blocked" && (
                    <form action={changeServiceStatus}>
                      <input type="hidden" name="id" value={s.id} />
                      <input type="hidden" name="status" value={s.status === "live" ? "paused" : "live"} />
                      <button className="cursor-pointer text-xs text-muted hover:text-fg">{s.status === "live" ? "Pause" : "Resume"}</button>
                    </form>
                  )}
                  <DeleteServiceButton id={s.id} name={s.name} />
                </div>
              </div>
              {s.status !== "blocked" && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-dim hover:text-fg">Edit</summary>
                  <div className="pt-4">
                    <ServiceForm v={s} />
                  </div>
                </details>
              )}
            </div>
          ))}
        </Card>
      )}
      <RequestList title="Requests you received" list={received} received />
      <RequestList title="Requests you sent" list={sent} />
    </section>
  );
}
