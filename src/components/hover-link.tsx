"use client";

import Link, { useLinkStatus } from "next/link";
import { useState, type ComponentProps } from "react";

/** A thin bar at the top of the screen from the tap until the next page is ready. */
function Pending() {
  return useLinkStatus().pending ? <span aria-hidden className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 animate-pulse bg-toll" /> : null;
}

/**
 * A Link that prefetches only once the pointer is over it. Long lists (the market has hundreds of
 * cards) would otherwise prefetch every card that scrolls into view.
 */
export function HoverLink({ children, ...props }: Omit<ComponentProps<typeof Link>, "prefetch">) {
  const [active, setActive] = useState(false);
  return (
    <Link
      {...props}
      prefetch={active ? null : false}
      onMouseEnter={(e) => {
        setActive(true);
        props.onMouseEnter?.(e);
      }}
      onTouchStart={(e) => {
        setActive(true);
        props.onTouchStart?.(e);
      }}
    >
      {children}
      <Pending />
    </Link>
  );
}
