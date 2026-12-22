"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { GithubMark, REPO } from "./github-mark";
import { X_URL, XMark } from "./x-mark";
import { HoverLink } from "./hover-link";
import { Logo } from "./logo";

const NAV: [label: string, href: string][] = [
  ["Base", "/base"],
  ["Quantum", "/quantum"],
  ["Market", "/market"],
  ["Playground", "/playground"],
  ["Docs", "/docs"],
  ["List an API", "/sellers"],
  ["Services", "/services"],
];

const KEY = "items-center justify-center rounded-xl bg-toll font-medium text-ink transition-colors hover:bg-fg";
const QUIET = "items-center justify-center rounded-xl border border-line-strong font-medium transition-colors hover:border-muted";

/**
 * A glass bar that floats over the page. On phones it holds the logo and a menu button, and grows
 * downwards when opened. Same markup for everyone; CSS shows the signed-in or signed-out half
 * (session-sync.tsx).
 */
export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const outside = (e: PointerEvent) => {
      if (!bar.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("pointerdown", outside);
    };
  }, [open]);

  return (
    // The header keeps its height while the bar inside it grows, so opening the menu moves nothing.
    <header className="pointer-events-none sticky top-0 z-40 h-[76px] px-3 pt-3 sm:px-4">
      <div
        ref={bar}
        className={`pointer-events-auto mx-auto max-w-[1120px] rounded-2xl border border-line-strong/60 shadow-[0_8px_30px_-12px_rgb(11_12_20/0.18)] backdrop-blur-xl transition-colors duration-200 ${open ? "bg-white/95" : "bg-white/70"}`}
      >
        <div className="flex h-[62px] items-center justify-between gap-6 pl-5 pr-3 lg:grid lg:grid-cols-[1fr_auto_1fr]">
          <div className="flex" onClick={close}>
            <Logo />
          </div>
          <nav aria-label="Main" className="hidden items-center gap-7 text-sm font-medium text-muted lg:flex">
            {NAV.map(([label, href]) => (
              <Link key={href} href={href} className="transition-colors hover:text-toll">
                {label}
              </Link>
            ))}
          </nav>
          <div className="hidden items-center justify-end gap-5 text-sm lg:flex">
            <a href={X_URL} target="_blank" rel="noopener" aria-label="Tollvex on X" className="text-muted transition-colors hover:text-toll">
              <XMark />
            </a>
            <a href={REPO} target="_blank" rel="noopener" aria-label="Tollvex on GitHub" className="text-muted transition-colors hover:text-toll">
              <GithubMark />
            </a>
            <Link href="/login" className="when-out font-medium text-muted transition-colors hover:text-toll">
              Sign in
            </Link>
            <Link href="/signup" className={`when-out inline-flex h-10 px-4 ${KEY}`}>
              Get your key
            </Link>
            <HoverLink href="/dashboard" className={`when-in inline-flex h-10 px-4 ${QUIET}`}>
              Dashboard
            </HoverLink>
          </div>
          <button
            ref={button}
            type="button"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-controls="site-menu"
            aria-label={open ? "Close menu" : "Open menu"}
            className="relative h-11 w-11 cursor-pointer rounded-xl lg:hidden"
          >
            {[-7, 0, 7].map((y, i) => (
              <span
                key={y}
                aria-hidden="true"
                className="absolute left-[9px] top-1/2 -mt-px h-[2px] w-[26px] rounded bg-fg transition duration-200 motion-reduce:transition-none"
                style={{ transform: open ? ["rotate(45deg)", "scaleX(0)", "rotate(-45deg)"][i] : `translateY(${y}px)` }}
              />
            ))}
          </button>
        </div>
        <div
          id="site-menu"
          inert={!open}
          className={`grid transition-[grid-template-rows,visibility] duration-300 ease-out motion-reduce:transition-none lg:hidden ${open ? "visible grid-rows-[1fr]" : "invisible grid-rows-[0fr]"}`}
        >
          <div className="max-h-[calc(100svh-100px)] overflow-y-auto">
            <nav aria-label="Menu" className="px-5 pb-5" onClick={close}>
              {NAV.map(([label, href]) => (
                <Link key={href} href={href} className="block border-t border-line py-3.5 text-lg font-semibold tracking-tight hover:text-toll">
                  {label}
                </Link>
              ))}
              <a href={REPO} target="_blank" rel="noopener" className="flex items-center justify-between border-t border-line py-3.5 text-lg font-semibold tracking-tight hover:text-toll">
                GitHub
                <GithubMark />
              </a>
              <a href={X_URL} target="_blank" rel="noopener" className="flex items-center justify-between border-t border-line py-3.5 text-lg font-semibold tracking-tight hover:text-toll">
                X
                <XMark />
              </a>
              <div className="flex gap-3 border-t border-line pt-5">
                <Link href="/login" className={`when-out flex h-12 flex-1 ${QUIET}`}>
                  Sign in
                </Link>
                <Link href="/signup" className={`when-out flex h-12 flex-1 ${KEY}`}>
                  Get your key
                </Link>
                <HoverLink href="/dashboard" className={`when-in flex h-12 flex-1 ${KEY}`}>
                  Dashboard
                </HoverLink>
              </div>
            </nav>
          </div>
        </div>
      </div>
    </header>
  );
}
