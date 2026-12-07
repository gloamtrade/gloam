"use client";

import { useState, type ReactNode } from "react";

const FILTERS = [
  { key: "all", label: "All" },
  { key: "Announcement", label: "Announcements" },
  { key: "Research", label: "Research" },
] as const;

type FilterKey = (typeof FILTERS)[number]["key"];

/**
 * The post list on /research with its kind filter. The rows are rendered on
 * the server, each tagged with data-kind; picking a kind only sets data-filter
 * on the list, and CSS hides the other rows.
 */
export function PostFilter({ title, children }: { title: string; children: ReactNode }) {
  const [filter, setFilter] = useState<FilterKey>("all");

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <h2 id="recent-posts" className="text-[24px] tracking-[-0.015em] text-foreground">
          {title}
        </h2>
        <div role="group" aria-label="Show posts" className="-mr-1 flex flex-wrap gap-1.5">
          {FILTERS.map((f) => {
            const on = f.key === filter;
            return (
              <button
                key={f.key}
                type="button"
                aria-pressed={on}
                onClick={() => setFilter(f.key)}
                className={`post-filter ${on ? "post-filter-on" : ""}`}
              >
                {f.label}
              </button>
            );
          })}
        </div>
      </div>
      <ul data-filter={filter} className="post-list mt-10 flex flex-col gap-12 sm:gap-14">
        {children}
      </ul>
    </>
  );
}
