import type { Metadata } from "next";
import { Geist_Mono, Instrument_Sans } from "next/font/google";
import Link from "next/link";
import { SESSION_SCRIPT } from "@/lib/session-script";
import { HoverLink } from "@/components/hover-link";
import { SessionSync } from "@/components/session-sync";
import { DotScene } from "@/components/landing/dot-scene";
import { Logo } from "@/components/logo";
import "./globals.css";

const instrument = Instrument_Sans({ variable: "--font-instrument", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  title: { default: "Tollvex: one key for every tool", template: "%s · Tollvex" },
  description:
    "Give your AI agent hundreds of tools, AI models and a real quantum computer behind one free API key. MCP or REST.",
};

/** Same markup for everyone; CSS shows the signed-in or signed-out half (session-sync.tsx). */
function Header() {
  return (
    <header className="sticky top-0 z-40 border-b border-line/70 bg-bg/80 backdrop-blur-md">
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
            className="when-in flex items-center gap-2 rounded-full border border-line-strong px-3 h-9 hover:border-muted"
          >
            <span className="text-muted">Dashboard</span>
          </HoverLink>
          <Link href="/login" className="when-out text-muted hover:text-fg">Sign in</Link>
          <Link href="/signup" className="when-out rounded-full bg-toll px-3 h-9 inline-flex items-center font-medium text-ink hover:bg-fg">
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

const FOOTER: { title: string; links: [label: string, href: string][] }[] = [
  { title: "Tools", links: [["Market", "/market"], ["Quantum", "/quantum"], ["Playground", "/playground"], ["Services", "/market?kind=service"]] },
  { title: "Build", links: [["Docs", "/docs"], ["SKILL.md", "/SKILL.md"], ["llms.txt", "/llms.txt"], ["OpenAPI", "/openapi.json"]] },
  { title: "Offer", links: [["List an API", "/sellers"], ["Offer a service", "/services"]] },
  { title: "Tollvex", links: [["Status", "/status"], ["Legal", "/legal"]] },
];

function Footer() {
  return (
    <footer className="mt-24">
      <div className="mx-auto max-w-6xl px-6">
        <div className="grid gap-10 border-t border-line pt-12 md:grid-cols-[1.4fr_3fr]">
          <div>
            <Logo />
            <p className="mt-3 text-sm text-muted">One key for every tool.</p>
          </div>
          <div className="grid grid-cols-2 gap-8 sm:grid-cols-4">
            {FOOTER.map((c) => (
              <div key={c.title}>
                <p className="text-sm font-semibold">{c.title}</p>
                <ul className="mt-3 space-y-2.5 text-sm text-muted">
                  {c.links.map(([label, href]) => (
                    <li key={href}>
                      {/\.(md|txt|json)$/.test(href) ? (
                        <a href={href} className="hover:text-toll">{label}</a>
                      ) : (
                        <HoverLink href={href} className="hover:text-toll">{label}</HoverLink>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="h-[300px] md:h-[520px]">
        <DotScene scene="HORIZON" cell={7} />
      </div>
    </footer>
  );
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${instrument.variable} ${geistMono.variable} h-full antialiased`} suppressHydrationWarning>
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
