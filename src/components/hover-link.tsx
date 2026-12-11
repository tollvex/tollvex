"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";

/**
 * A Link that prefetches only once the pointer is over it. Long lists (the market has hundreds of
 * cards) would otherwise prefetch every card that scrolls into view, each a request to the Worker.
 */
export function HoverLink(props: Omit<ComponentProps<typeof Link>, "prefetch">) {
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
    />
  );
}
