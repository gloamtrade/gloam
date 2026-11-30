"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The brand page's section index: a glass pill that stays under the header
 * and marks the section in view with the ink pill, the same pill as the one
 * primary action. On phones it scrolls sideways and keeps the current one in sight.
 */
export function BrandIndex({ sections }: { sections: readonly (readonly [string, string])[] }) {
  const [active, setActive] = useState<string>(sections[0]?.[0] ?? "");
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const els = sections
      .map(([id]) => document.getElementById(id))
      .filter((el): el is HTMLElement => !!el);
    if (!els.length) return;
    const io = new IntersectionObserver(
      (entries) => {
        const hit = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
        if (hit) setActive(hit.target.id);
      },
      { rootMargin: "-30% 0px -60% 0px" },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [sections]);

  useEffect(() => {
    const list = listRef.current;
    const link = list?.querySelector<HTMLElement>(`[data-id="${active}"]`);
    if (!list || !link) return;
    const left = link.offsetLeft - (list.clientWidth - link.clientWidth) / 2;
    list.scrollTo({ left, behavior: "smooth" });
  }, [active]);

  return (
    <nav aria-label="Brand sections" className="pointer-events-none sticky top-[72px] z-40 flex justify-center px-4">
      <ul
        ref={listRef}
        className="brand-index pointer-events-auto relative flex max-w-full gap-0.5 overflow-x-auto whitespace-nowrap rounded-full p-1"
      >
        {sections.map(([id, label]) => {
          const on = id === active;
          return (
            <li key={id}>
              <a
                href={`#${id}`}
                data-id={id}
                aria-current={on ? "true" : undefined}
                className={`inline-flex h-9 items-center rounded-full px-3.5 text-[13px] transition-colors duration-200 ${
                  on ? "bg-foreground text-background" : "text-soft hover:text-foreground"
                }`}
              >
                {label}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
