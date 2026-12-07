"use client";

import { useEffect, useState } from "react";

type Item = { id: string; label: string };

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

/** How far below the top of the window a heading counts as the one being read. */
const READ_LINE = 140;

/**
 * The post's contents, beside the body on wide screens: one link per section
 * heading in the body, the section being read in ink. The headings are read
 * from the page, so a post needs nothing extra to get one.
 */
export function PostToc({ bodyId }: { bodyId: string }) {
  const [items, setItems] = useState<Item[]>([]);
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    const body = document.getElementById(bodyId);
    if (!body) return;
    const heads = Array.from(body.querySelectorAll<HTMLHeadingElement>(":scope > h2"));
    const taken = new Set<string>();
    const list = heads.map((h) => {
      const label = (h.textContent ?? "").trim();
      let id = h.id || slugify(label) || "section";
      for (let n = 2; taken.has(id); n++) id = `${slugify(label)}-${n}`;
      taken.add(id);
      h.id = id;
      return { id, label };
    });
    let frame = 0;
    const update = () => {
      frame = 0;
      let current: string | null = list[0]?.id ?? null;
      for (const h of heads) {
        if (h.getBoundingClientRect().top <= READ_LINE) current = h.id;
        else break;
      }
      setActive(current);
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };
    const first = window.requestAnimationFrame(() => {
      setItems(list);
      update();
    });
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      window.cancelAnimationFrame(first);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [bodyId]);

  if (items.length < 2) return null;

  return (
    <nav aria-label="On this page" className="post-toc">
      <ol className="flex flex-col gap-1">
        {items.map((it) => (
          <li key={it.id}>
            <a
              href={`#${it.id}`}
              aria-current={active === it.id ? "true" : undefined}
              className="post-toc-link"
            >
              {it.label}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
