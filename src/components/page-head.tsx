import type { ReactNode } from "react";
import { HeadScene } from "./landing/dot-scene";
import { ButtonLink } from "./ui";

/** The top of every page: one big title, one short paragraph, and on wide screens an object in dots. */
export function PageHead({ title, scene, children }: { title: string; scene?: "FRIDGE" | "STEP_PLUG" | "STEP_GLOBE"; children?: ReactNode }) {
  return (
    <div className={scene ? "grid items-center gap-10 lg:grid-cols-[1.3fr_1fr]" : ""}>
      <div className="min-w-0">
        <h1 className="text-balance text-5xl font-bold leading-[1] tracking-[-0.045em] sm:text-6xl">{title}</h1>
        {children}
      </div>
      {scene && (
        <div data-solid="round" className="hidden h-[400px] lg:block">
          <HeadScene scene={scene} />
        </div>
      )}
    </div>
  );
}

export const Lead = ({ children }: { children: ReactNode }) => <p className="mt-5 max-w-xl text-lg leading-relaxed text-muted">{children}</p>;

export const SectionTitle = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <h2 className={`text-balance text-3xl font-bold tracking-[-0.03em] sm:text-4xl ${className}`}>{children}</h2>
);

/** The main call to action: sign up, or the dashboard for people who already have an account. */
export function KeyButton({ className = "" }: { className?: string }) {
  return (
    <>
      <ButtonLink href="/signup" className={`when-out ${className}`}>
        Get your key <span aria-hidden="true">→</span>
      </ButtonLink>
      <ButtonLink href="/dashboard" prefetch={false} className={`when-in ${className}`}>
        Open your dashboard <span aria-hidden="true">→</span>
      </ButtonLink>
    </>
  );
}
