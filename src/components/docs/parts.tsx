import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { DOC_PAGES } from "@/lib/docs-nav";
import { OnThisPage } from "./nav";

const pageOf = (href: string) => {
  const i = DOC_PAGES.findIndex((p) => p.href === href);
  if (i < 0) throw new Error(`${href} is not in docs-nav.ts`);
  return { page: DOC_PAGES[i], prev: DOC_PAGES[i - 1], next: DOC_PAGES[i + 1] };
};

export const docMeta = (href: string): Metadata => {
  const { page } = pageOf(href);
  return { title: href === "/docs" ? "Docs" : `${page.title} · Docs`, description: page.lead };
};

/** One documentation page: title, text, what comes before and after it, and its sections on the right. */
export function Doc({ href, children }: { href: string; children: ReactNode }) {
  const { page, prev, next } = pageOf(href);
  return (
    <div className="grid gap-12 xl:grid-cols-[minmax(0,1fr)_176px]">
      <div className="min-w-0">
        <article className="docs">
          <h1>{page.title}</h1>
          <p className="docs-lead">{page.lead}</p>
          {children}
        </article>
        <nav aria-label="Previous and next page" className="mt-16 grid gap-3 border-t border-line pt-8 sm:grid-cols-2">
          {prev ? (
            <Link href={prev.href} className="rounded-xl border border-line p-4 transition-colors hover:border-toll">
              <span className="text-sm text-dim">Previous</span>
              <span className="mt-0.5 block font-medium">{prev.title}</span>
            </Link>
          ) : (
            <span className="hidden sm:block" />
          )}
          {next && (
            <Link href={next.href} className="rounded-xl border border-line p-4 transition-colors hover:border-toll sm:text-right">
              <span className="text-sm text-dim">Next</span>
              <span className="mt-0.5 block font-medium">{next.title}</span>
            </Link>
          )}
        </nav>
      </div>
      <OnThisPage sections={page.sections} />
    </div>
  );
}

/** A section heading. Its id and text must also be in docs-nav.ts. */
export const H = ({ id, children }: { id: string; children: ReactNode }) => (
  <h2 id={id}>
    <a href={`#${id}`}>{children}</a>
  </h2>
);

export const Note = ({ title, warn = false, children }: { title: string; warn?: boolean; children: ReactNode }) => (
  <div className={`rounded-xl border p-4 text-[15px] leading-relaxed ${warn ? "border-warn/40 bg-warn/5" : "border-toll/25 bg-toll-soft"}`}>
    <p className={`font-semibold ${warn ? "text-warn!" : "text-toll!"}`}>{title}</p>
    <div className="mt-1 text-muted">{children}</div>
  </div>
);

export function Steps({ children }: { children: ReactNode }) {
  return <ol className="docs-steps">{children}</ol>;
}

/** A table that scrolls sideways by itself on narrow screens. */
export function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-bg" tabIndex={0} role="region" aria-label={head.join(", ")}>
      <table>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const Endpoint = ({ method, path, open = false }: { method: "GET" | "POST"; path: string; open?: boolean }) => (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-line bg-bg px-3.5 py-2.5">
    <span className={`font-mono text-[12px] font-semibold ${method === "GET" ? "text-ok" : "text-toll"}`}>{method}</span>
    <span className="min-w-0 break-all font-mono text-[13px]">{path}</span>
    <span className="ml-auto text-[13px] text-dim">{open ? "No key needed" : "Key needed"}</span>
  </div>
);

export function Cards({ items }: { items: { href: string; title: string; body: string }[] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {items.map((c) => (
        <Link key={c.href} href={c.href} className="group rounded-xl border border-line bg-bg p-5 no-underline! transition-colors hover:border-toll">
          <span className="font-semibold text-fg group-hover:text-toll">{c.title}</span>
          <span className="mt-1.5 block text-[15px] leading-relaxed text-muted">{c.body}</span>
        </Link>
      ))}
    </div>
  );
}
