"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import type { Badge } from "@/lib/contestGallery";

/**
 * The entry pages' lists (/contest/entries, /contest/writers/entries): every
 * entry as a card, with a search box (name, handle or title) and, for the
 * writing contest, Threads and Articles. Only what a card shows comes to the
 * browser; the post itself is on the entry's own page.
 */

export type VideoCard = {
  n: number;
  name: string;
  handle: string;
  network: string;
  poster: string | null;
  length: string | null;
  badge: Badge;
};

export type WritingCard = {
  n: number;
  title: string;
  name: string;
  handle: string;
  kind: "thread" | "article";
  lead: string;
  size: string;
  badge: Badge;
};

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

function Search({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <label className="relative block w-full sm:max-w-[360px]">
      <span className="sr-only">{label}</span>
      <svg aria-hidden width="15" height="15" viewBox="0 0 24 24" fill="none" className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-mute">
        <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="2" />
        <path d="m16 16 4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={label}
        className="gl-input h-11 w-full rounded-full pl-10 text-[15px]"
        autoComplete="off"
        spellCheck={false}
      />
    </label>
  );
}

function BadgeChip({ badge, onMedia = false }: { badge: Badge; onMedia?: boolean }) {
  if (!badge) return null;
  const tone =
    badge.tone === "winner"
      ? "bg-sealed text-panel"
      : onMedia
        ? "bg-panel/90 text-foreground backdrop-blur-sm"
        : "bg-sealed-soft text-sealed";
  return <span className={`inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-[12px] font-medium ${tone}`}>{badge.label}</span>;
}

function Empty({ q }: { q: string }) {
  return <p className="py-16 text-center text-[15px] text-mute">Nothing matches “{q}”.</p>;
}

export function VideoGallery({ items, base, search = true, four = false }: { items: VideoCard[]; base: string; search?: boolean; four?: boolean }) {
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const t = norm(q.trim().replace(/^@/, ""));
    return t ? items.filter((i) => norm(`${i.name} ${i.handle} ${i.network} #${i.n}`).includes(t)) : items;
  }, [items, q]);
  return (
    <div>
      {search && (
        <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <Search value={q} onChange={setQ} label="Search by name or handle" />
          <p className="tnum text-[14px] text-mute" aria-live="polite">
            {shown.length === items.length ? `${items.length} films` : `${shown.length} of ${items.length}`}
          </p>
        </div>
      )}
      {shown.length === 0 ? (
        <Empty q={q} />
      ) : (
        <ul className={`grid grid-cols-1 gap-x-5 gap-y-9 sm:grid-cols-2 ${four ? "lg:grid-cols-4" : "lg:grid-cols-3"}`}>
          {shown.map((v) => (
            <li key={v.n} className="min-w-0">
              <Link href={`${base}/${v.n}`} className="group block rounded-[18px] outline-none focus-visible:ring-2 focus-visible:ring-foreground/40">
                <div className="relative aspect-video overflow-hidden rounded-[16px] bg-surface">
                  {v.poster ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={v.poster}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03] motion-reduce:transition-none"
                    />
                  ) : (
                    <span className="grid h-full place-items-center text-[13px] text-mute">No longer on X</span>
                  )}
                  {v.poster && (
                    <span aria-hidden className="absolute inset-0 grid place-items-center">
                      <span className="grid h-12 w-12 place-items-center rounded-full bg-panel/85 text-foreground opacity-90 backdrop-blur-sm transition-transform group-hover:scale-110">
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                          <path d="M8 5.5v13l10.5-6.5L8 5.5Z" />
                        </svg>
                      </span>
                    </span>
                  )}
                  {v.length && <span className="tnum absolute bottom-2.5 right-2.5 rounded-full bg-panel/85 px-2 py-0.5 text-[12px] text-foreground backdrop-blur-sm">{v.length}</span>}
                  {v.badge && (
                    <span className="absolute left-2.5 top-2.5">
                      <BadgeChip badge={v.badge} onMedia />
                    </span>
                  )}
                </div>
                <div className="mt-3 flex items-baseline justify-between gap-3">
                  <p className="min-w-0 truncate text-[15.5px] text-foreground">{v.name}</p>
                  <p className="tnum shrink-0 text-[13px] text-mute">#{v.n}</p>
                </div>
                <p className="mt-0.5 truncate text-[13.5px] text-mute">
                  @{v.handle} · {v.network}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const KINDS = [
  ["all", "All"],
  ["thread", "Threads"],
  ["article", "Articles"],
] as const;

export function WritingGallery({ items, base, search = true }: { items: WritingCard[]; base: string; search?: boolean }) {
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<(typeof KINDS)[number][0]>("all");
  const shown = useMemo(() => {
    const t = norm(q.trim().replace(/^@/, ""));
    return items.filter((i) => (kind === "all" || i.kind === kind) && (!t || norm(`${i.title} ${i.name} ${i.handle} #${i.n}`).includes(t)));
  }, [items, q, kind]);
  return (
    <div>
      {search && (
        <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <Search value={q} onChange={setQ} label="Search by title, name or handle" />
          <div className="flex items-center gap-4">
            <div role="tablist" aria-label="Kind" className="inline-flex rounded-full bg-surface p-1">
              {KINDS.map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={kind === k}
                  onClick={() => setKind(k)}
                  className={`rounded-full px-3.5 py-1.5 text-[13.5px] transition-colors ${kind === k ? "bg-panel text-foreground shadow-card" : "text-mute hover:text-foreground"}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <p className="tnum hidden text-[14px] text-mute sm:block" aria-live="polite">
              {shown.length}
            </p>
          </div>
        </div>
      )}
      {shown.length === 0 ? (
        <Empty q={q} />
      ) : (
        <ul className={`${search ? "" : "mt-6 "}divide-y divide-line border-y border-line`}>
          {shown.map((w) => (
            <li key={w.n}>
              <Link
                href={`${base}/${w.n}`}
                className="group grid grid-cols-[1fr_auto] gap-x-6 gap-y-2 py-6 outline-none focus-visible:bg-surface sm:py-7"
              >
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-mute">
                    <span>{w.kind === "article" ? "X Article" : "Thread"}</span>
                    <span aria-hidden>·</span>
                    <span className="tnum">{w.size}</span>
                    {w.badge && <BadgeChip badge={w.badge} />}
                  </p>
                  <h3 className="mt-2 text-balance text-[19px] leading-snug tracking-[-0.01em] text-foreground transition-colors group-hover:text-soft sm:text-[22px]">
                    {w.title || "Untitled"}
                  </h3>
                  {w.lead && <p className="mt-2 line-clamp-2 max-w-[70ch] text-[15px] leading-relaxed text-mute">{w.lead}</p>}
                  <p className="mt-3 text-[14px] text-soft">
                    {w.name} <span className="text-mute">@{w.handle}</span>
                  </p>
                </div>
                <p className="tnum pt-0.5 text-[13px] text-mute">#{w.n}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
