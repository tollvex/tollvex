"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { DOC_PAGES, DOCS, OLD_ANCHORS } from "@/lib/docs-nav";

type Hit = { href: string; title: string; page?: string };

function find(q: string): Hit[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  const titles: Hit[] = [];
  const sections: Hit[] = [];
  const rest: Hit[] = [];
  for (const p of DOC_PAGES) {
    if (has(p.title)) titles.push({ href: p.href, title: p.title });
    else if (has(`${p.title} ${p.lead} ${p.words ?? ""}`)) rest.push({ href: p.href, title: p.title });
    for (const [id, title] of p.sections) if (has(title)) sections.push({ href: `${p.href}#${id}`, title, page: p.title });
  }
  return [...titles, ...sections, ...rest].slice(0, 12);
}

function NavBody({ onPick }: { onPick?: () => void }) {
  const path = usePathname();
  const router = useRouter();
  const [q, setQ] = useState("");
  const hits = q.trim() ? find(q) : null;
  const picked = () => {
    setQ("");
    onPick?.();
  };
  return (
    <>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (!hits?.length) return;
          router.push(hits[0].href);
          picked();
        }}
      >
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setQ("")}
          placeholder="Search the docs"
          aria-label="Search the docs"
          className="h-10 w-full rounded-lg border border-line-strong bg-bg px-3 text-base outline-none placeholder:text-dim focus:border-toll lg:h-9 lg:text-sm"
        />
      </form>
      {hits ? (
        <div className="mt-4" aria-live="polite">
          {hits.length ? (
            <ul className="space-y-0.5">
              {hits.map((h) => (
                <li key={h.href}>
                  <Link href={h.href} onClick={picked} className="block rounded-lg px-3 py-2 text-sm hover:bg-raised hover:text-toll lg:-mx-3">
                    <span className="font-medium">{h.title}</span>
                    {h.page && <span className="block text-xs text-dim">{h.page}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted">
              Nothing in the docs. Looking for a tool?{" "}
              <Link href={`/market?q=${encodeURIComponent(q.trim())}`} className="text-toll hover:underline">
                Search the market
              </Link>
              .
            </p>
          )}
        </div>
      ) : (
        <nav aria-label="Documentation" className="mt-6 space-y-6">
          {DOCS.map((g) => (
            <div key={g.group}>
              <p className="text-sm font-semibold">{g.group}</p>
              <ul className="mt-2 space-y-0.5">
                {g.pages.map((p) => {
                  const here = path === p.href;
                  return (
                    <li key={p.href}>
                      <Link
                        href={p.href}
                        onClick={picked}
                        aria-current={here ? "page" : undefined}
                        className={`block rounded-lg px-3 py-2 text-sm transition-colors lg:-mx-3 lg:py-1.5 ${here ? "bg-toll-soft font-medium text-toll" : "text-muted hover:text-fg"}`}
                      >
                        {p.title}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
      )}
    </>
  );
}

/** Sidebar on wide screens; on small ones a button that names the current page and opens the same list. */
export function DocsNav() {
  const path = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const here = DOC_PAGES.find((p) => p.href === path);

  useEffect(() => {
    const to = path === "/docs" ? OLD_ANCHORS[window.location.hash.slice(1)] : undefined;
    if (to) router.replace(to);
  }, [path, router]);

  return (
    <>
      <div className="lg:hidden">
        <button
          ref={button}
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls="docs-menu"
          className="flex h-12 w-full cursor-pointer items-center justify-between rounded-xl border border-line-strong bg-bg px-4 text-left font-medium"
        >
          <span>
            <span className="text-dim">Docs / </span>
            {here?.title ?? "Menu"}
          </span>
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className={`size-4 text-dim transition-transform ${open ? "rotate-180" : ""}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="m4 6 4 4 4-4" />
          </svg>
        </button>
        <div
          id="docs-menu"
          hidden={!open}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            setOpen(false);
            button.current?.focus();
          }}
          className="mt-2 rounded-xl border border-line-strong bg-bg p-4"
        >
          <NavBody onPick={() => setOpen(false)} />
        </div>
      </div>
      <div className="sticky top-[92px] hidden max-h-[calc(100vh-108px)] overflow-y-auto pb-8 pl-3 pr-4 lg:block [scrollbar-width:thin]">
        <NavBody />
      </div>
    </>
  );
}

/** "On this page", with the section being read marked. */
export function OnThisPage({ sections }: { sections: [id: string, title: string][] }) {
  const [on, setOn] = useState(sections[0]?.[0]);
  useEffect(() => {
    let raf = 0;
    const look = () => {
      raf = 0;
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      let now = sections[0]?.[0];
      for (const [id] of sections) {
        const el = document.getElementById(id);
        if (el && (atEnd ? el.getBoundingClientRect().top < window.innerHeight : el.getBoundingClientRect().top < 140)) now = id;
      }
      setOn(now);
    };
    const later = () => void (raf ||= requestAnimationFrame(look));
    look();
    window.addEventListener("scroll", later, { passive: true });
    window.addEventListener("resize", later);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", later);
      window.removeEventListener("resize", later);
    };
  }, [sections]);
  return (
    <nav aria-label="On this page" className="sticky top-[92px] hidden max-h-[calc(100vh-108px)] overflow-y-auto pb-8 text-sm xl:block">
      <p className="font-semibold">On this page</p>
      <ul className="mt-2.5 border-l border-line">
        {sections.map(([id, title]) => (
          <li key={id}>
            <a
              href={`#${id}`}
              aria-current={on === id ? "location" : undefined}
              className={`-ml-px block border-l py-1 pl-3 transition-colors ${on === id ? "border-toll text-toll" : "border-transparent text-muted hover:text-fg"}`}
            >
              {title}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
