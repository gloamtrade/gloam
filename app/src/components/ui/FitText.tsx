"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * One line of money that is never cut and never wraps: when the amount is
 * wider than its column (a big balance on a 320px phone, millions of a small
 * token), its size steps down until it fits, never below `min` pixels. It
 * refits when its column resizes and when the text changes. Below `min`, the
 * line clips rather than spill past the screen.
 */
export function FitText({
  className = "",
  min = 18,
  children,
}: {
  className?: string;
  min?: number;
  children: ReactNode;
}) {
  const line = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = line.current;
    if (!el) return;
    const fit = () => {
      el.style.fontSize = "";
      const over = el.scrollWidth / el.clientWidth;
      if (over > 1) {
        const size = parseFloat(getComputedStyle(el).fontSize);
        el.style.fontSize = `${Math.max(min, Math.floor((size / over) * 0.98))}px`;
      }
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(el.parentElement ?? el);
    const text = new MutationObserver(fit);
    text.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      resize.disconnect();
      text.disconnect();
    };
  }, [min]);
  return (
    <p ref={line} data-fit-text="" className={`${className} overflow-hidden whitespace-nowrap`}>
      {children}
    </p>
  );
}
