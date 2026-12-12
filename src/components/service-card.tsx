import type { Service } from "@/lib/services";
import { HoverLink } from "./hover-link";
import { Pill } from "./ui";

export type ServiceCardItem = Pick<Service, "slug" | "name" | "provider" | "category" | "summary" | "price" | "turnaround" | "completed">;

export function ServiceCard({ s }: { s: ServiceCardItem }) {
  return (
    <HoverLink
      href={`/services/${s.slug}`}
      className="group flex min-w-0 flex-col rounded-xl border border-line bg-surface p-5 transition-colors hover:border-line-strong hover:bg-raised"
    >
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0 break-words font-medium group-hover:text-toll">{s.name}</span>
        <div className="flex shrink-0 gap-1.5">
          <Pill tone="toll">service</Pill>
          <Pill>{s.category}</Pill>
        </div>
      </div>
      <p className="mt-3 flex-1 break-words text-sm leading-relaxed text-muted">{s.summary}</p>
      <div className="mt-5 flex items-center justify-between gap-3 border-t border-line pt-3 text-xs">
        <span className="min-w-0 truncate text-dim">
          by <span className="text-muted">{s.provider}</span> · {s.turnaround}
          {s.completed > 0 && ` · ${s.completed} done`}
        </span>
        <span className="max-w-[45%] shrink-0 truncate font-mono text-toll">{s.price}</span>
      </div>
    </HoverLink>
  );
}
