import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Link from "next/link";
import { SESSION_SCRIPT } from "@/lib/session-script";
import { HoverLink } from "@/components/hover-link";
import { SessionSync } from "@/components/session-sync";
import { Logo } from "@/components/logo";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "Tollvex — quantum-ready tools for AI agents", template: "%s · Tollvex" },
  description:
    "Quantum-ready tools for AI agents: run circuits on real IBM quantum computers, draw true quantum randomness, simulate circuits and check post-quantum crypto, plus hundreds of free tools and models behind one API key. MCP and REST, no billing.",
};

/** Same markup for everyone; CSS shows the signed-in or signed-out half (session-sync.tsx). */
function Header() {
  return (
    <header className="sticky top-0 z-40 border-b border-line bg-bg/85 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-8 px-6">
        <Logo />
        <nav className="hidden items-center gap-6 text-sm text-muted md:flex">
          <Link href="/quantum" className="text-toll hover:text-fg">Quantum</Link>
          <Link href="/market" className="hover:text-fg">Market</Link>
          <Link href="/playground" className="hover:text-fg">Playground</Link>
          <Link href="/docs" className="hover:text-fg">Docs</Link>
          <Link href="/sellers" className="hover:text-fg">List an API</Link>
          <a href="/SKILL.md" className="font-mono text-xs hover:text-fg">SKILL.md</a>
        </nav>
        <div className="ml-auto flex items-center gap-3 text-sm">
          <HoverLink
            href="/dashboard"
            className="when-in flex items-center gap-2 rounded-md border border-line-strong px-3 h-9 hover:border-muted"
          >
            <span className="text-muted">Dashboard</span>
          </HoverLink>
          <Link href="/login" className="when-out text-muted hover:text-fg">Sign in</Link>
          <Link href="/signup" className="when-out rounded-md bg-toll px-3 h-9 inline-flex items-center font-medium text-ink hover:bg-[#ffc24d]">
            Get API key
          </Link>
        </div>
      </div>
      <nav className="flex gap-5 overflow-x-auto border-t border-line px-6 py-2 text-sm text-muted md:hidden">
        <Link href="/quantum" className="text-toll hover:text-fg">Quantum</Link>
        <Link href="/market" className="hover:text-fg">Market</Link>
        <Link href="/playground" className="hover:text-fg">Playground</Link>
        <Link href="/docs" className="hover:text-fg">Docs</Link>
        <Link href="/sellers" className="whitespace-nowrap hover:text-fg">List an API</Link>
        <a href="/SKILL.md" className="font-mono text-xs leading-5 hover:text-fg">SKILL.md</a>
      </nav>
    </header>
  );
}

function Footer() {
  return (
    <footer className="mt-24 border-t border-line">
      <div className="stripes h-1.5 opacity-80" />
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-6 py-10 text-sm text-dim md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          <Logo />
          <span>Quantum-ready tools for AI agents.</span>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <Link href="/market" className="hover:text-fg">Market</Link>
          <Link href="/docs" className="hover:text-fg">Docs</Link>
          <Link href="/sellers" className="hover:text-fg">List an API</Link>
          <Link href="/services" className="hover:text-fg">Offer a service</Link>
          <a href="/llms.txt" className="font-mono hover:text-fg">llms.txt</a>
          <HoverLink href="/status" className="hover:text-fg">Status</HoverLink>
          <Link href="/legal" className="hover:text-fg">Legal</Link>
        </div>
      </div>
    </footer>
  );
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: SESSION_SCRIPT }} />
      </head>
      <body className="flex min-h-full flex-col">
        <SessionSync />
        <Header />
        <main className="flex-1">{children}</main>
        <Footer />
      </body>
    </html>
  );
}
