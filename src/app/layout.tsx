import type { Metadata } from "next";
import { Geist_Mono, Instrument_Sans } from "next/font/google";
import { SESSION_SCRIPT } from "@/lib/session-script";
import { REPO } from "@/components/github-mark";
import { X_URL } from "@/components/x-mark";
import { HoverLink } from "@/components/hover-link";
import { SiteHeader } from "@/components/site-header";
import { SessionSync } from "@/components/session-sync";
import { CurrentField } from "@/components/landing/current-field";
import { Divide, DotScene } from "@/components/landing/dot-scene";
import { Logo } from "@/components/logo";
import { CleanHash } from "@/components/clean-hash";
import "./globals.css";

const instrument = Instrument_Sans({ variable: "--font-instrument", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

const OG = { url: "/og.png?v=base", width: 1200, height: 630, alt: "Tollvex: tools for AI agents on Base. One free key, MCP or REST." };

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_BASE_URL ?? "https://tollvex.com"),
  title: { default: "Tollvex: tools for AI agents on Base", template: "%s · Tollvex" },
  description:
    "Give your AI agent Base onchain data, hundreds of tools, AI models and a real quantum computer behind one free API key. MCP or REST.",
  // Each page's own title and description fill in the rest of the link preview.
  openGraph: { type: "website", siteName: "Tollvex", images: [OG] },
  twitter: { card: "summary_large_image", site: "@TollvexHQ", images: [OG] },
};

const FOOTER: { title: string; links: [label: string, href: string][] }[] = [
  { title: "Tools", links: [["Market", "/market"], ["Base", "/base"], ["Quantum", "/quantum"], ["Playground", "/playground"], ["Services", "/market?kind=service"]] },
  { title: "Build", links: [["Docs", "/docs"], ["SKILL.md", "/SKILL.md"], ["llms.txt", "/llms.txt"], ["OpenAPI", "/openapi.json"]] },
  { title: "Offer", links: [["List an API", "/sellers"], ["Offer a service", "/services"]] },
  { title: "Tollvex", links: [["GitHub", REPO], ["X", X_URL], ["Status", "/status"], ["Legal", "/legal"]] },
];

function Footer() {
  return (
    <footer className="mt-8">
      <Divide kind={1} />
      <div className="mx-auto max-w-6xl px-6">
        <div className="grid gap-10 md:grid-cols-[1.4fr_3fr]">
          <div>
            <Logo />
            <p className="mt-3 font-semibold tracking-tight">The toll-free road for AI agents on Base.</p>
            <p className="mt-3 max-w-xs text-sm leading-relaxed text-muted">
              Why Base? Agents there can pay per request with x402, carry an ERC-8004 identity, and land in a block every 200 ms.
            </p>
            <HoverLink href="/base#why-base" className="mt-3 inline-block text-sm font-medium text-toll hover:underline">
              Why we build on Base →
            </HoverLink>
          </div>
          <div className="grid grid-cols-2 gap-8 sm:grid-cols-4">
            {FOOTER.map((c) => (
              <div key={c.title}>
                <p className="text-sm font-semibold">{c.title}</p>
                <ul className="mt-3 space-y-2.5 text-sm text-muted">
                  {c.links.map(([label, href]) => (
                    <li key={href}>
                      {/^https:|\.(md|txt|json)$/.test(href) ? (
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
      <div className="relative h-[300px] md:h-[520px]">
        <div data-solid="soft" className="absolute inset-x-0 bottom-0 top-[22%]" />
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
        <CleanHash />
        <CurrentField />
        <SessionSync />
        <SiteHeader />
        <main className="flex-1">{children}</main>
        <Footer />
      </body>
    </html>
  );
}
