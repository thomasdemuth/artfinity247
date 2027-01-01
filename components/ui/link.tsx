"use client";

// next/link for the public pages: loads the next page when someone points at, focuses or touches a link, not as soon as
// the link scrolls into view. Lists show dozens of links, and every early load runs a function on Vercel (an /art visit
// was 54 extra calls). Clicking works the same. `prefetch` can still be set by hand.
import NextLink from "next/link";
import { forwardRef, useState, type ComponentProps } from "react";

const Link = forwardRef<HTMLAnchorElement, ComponentProps<typeof NextLink>>(function Link({ prefetch, onMouseEnter, onFocus, onTouchStart, ...rest }, ref) {
  const [wanted, setWanted] = useState(false);
  return (
    <NextLink
      ref={ref}
      prefetch={prefetch ?? (wanted ? null : false)}
      onMouseEnter={(e) => { setWanted(true); onMouseEnter?.(e); }}
      onFocus={(e) => { setWanted(true); onFocus?.(e); }}
      onTouchStart={(e) => { setWanted(true); onTouchStart?.(e); }}
      {...rest}
    />
  );
});

export default Link;
