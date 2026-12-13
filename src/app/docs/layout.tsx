import type { ReactNode } from "react";
import { DocsNav } from "@/components/docs/nav";

export default function DocsLayout({ children }: { children: ReactNode }) {
  return (
    <div data-solid="text" className="mx-auto grid max-w-[1200px] gap-8 px-6 py-8 lg:grid-cols-[208px_minmax(0,1fr)] lg:gap-14 lg:py-12">
      <div className="min-w-0">
        <DocsNav />
      </div>
      {children}
    </div>
  );
}
