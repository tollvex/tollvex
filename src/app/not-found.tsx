import { Lead, PageHead } from "@/components/page-head";
import { ButtonLink } from "@/components/ui";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-6xl px-6 py-24">
      <PageHead title="This page is not here">
        <Lead>The link may be old, or the tool may be gone.</Lead>
        <div className="mt-8 flex flex-wrap gap-3">
          <ButtonLink href="/market">Browse the tools</ButtonLink>
          <ButtonLink href="/" variant="ghost">
            Go home
          </ButtonLink>
        </div>
      </PageHead>
    </div>
  );
}
