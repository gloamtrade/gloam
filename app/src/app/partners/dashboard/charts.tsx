"use client";

import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";

export type DayValue = { day: string; value: number };

export function fmtDay(day: string, opts: { weekday?: boolean; year?: boolean } = {}): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    weekday: opts.weekday ? "short" : undefined,
    year: opts.year ? "numeric" : undefined,
    timeZone: "UTC",
  });
}

/**
 * The top of the scale: the smallest round number at or above the highest bar,
 * so the half line is round too. Counts stay whole numbers.
 */
export function niceMax(v: number, whole: boolean): number {
  if (!(v > 0)) return whole ? 2 : 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const steps = whole ? [1, 2, 4, 6, 8, 10] : [1, 2, 3, 4, 5, 6, 8, 10];
  for (const m of steps) {
    const top = whole ? Math.max(2, Math.round(m * p)) : m * p;
    if (top >= v) return top;
  }
  return 10 * p;
}

const H = 176;

/**
 * One measure per UTC day, as bars on one scale from zero: a line at the top of
 * the scale and one at half, labelled on the left; the first, middle and last
 * day under it. Hover a day's column, or focus the chart and use the arrow keys,
 * to read that day; `detail` adds lines under its value. One series, so no legend:
 * the card's title names it. The same days are in the By day table below.
 */
export function DayBars({
  data,
  format,
  axis = format,
  whole = false,
  label,
  detail,
  unit = "day",
}: {
  data: DayValue[];
  format: (v: number) => string;
  /** The scale's labels, when shorter than `format`. */
  axis?: (v: number) => string;
  /** Counts: the scale stays in whole numbers. */
  whole?: boolean;
  /** What the chart shows, for screen readers. */
  label: string;
  detail?: (i: number) => ReactNode;
  /** Each bar a UTC day, or a week (its `day` is the week's Monday). */
  unit?: "day" | "week";
}) {
  const [at, setAt] = useState<number | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  const n = data.length;
  const peak = Math.max(0, ...data.map((d) => d.value));
  const top = niceMax(peak, whole);
  const total = data.reduce((a, d) => a + d.value, 0);
  const gap = n > 60 ? 1 : n > 31 ? 2 : 4;
  const thin = n > 45;
  const d = at != null ? data[at] : null;
  const side =
    at == null ? undefined : at < n / 2 ? { left: `calc(${((at + 1) / n) * 100}% + 8px)` } : { right: `calc(${(1 - at / n) * 100}% + 8px)` };
  const peakDay = data.find((x) => x.value === peak && peak > 0);

  function pick(clientX: number) {
    const r = plot.current?.getBoundingClientRect();
    if (!r || n === 0) return;
    setAt(Math.max(0, Math.min(n - 1, Math.floor(((clientX - r.left) / r.width) * n))));
  }

  function onKey(e: KeyboardEvent<HTMLDivElement>) {
    if (n === 0) return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const step = e.key === "ArrowRight" ? 1 : -1;
      setAt((i) => Math.max(0, Math.min(n - 1, (i ?? (step > 0 ? -1 : n)) + step)));
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setAt(e.key === "Home" ? 0 : n - 1);
    } else if (e.key === "Escape") setAt(null);
  }

  const week = unit === "week";
  const summary = `${label}: ${format(total)} over ${n} ${week ? (n === 1 ? "week" : "weeks") : n === 1 ? "day" : "days"}${
    peakDay ? `, most ${week ? "in the week of" : "on"} ${fmtDay(peakDay.day)} with ${format(peakDay.value)}` : ""
  }. Use the arrow keys to read each ${week ? "week" : "day"}.`;

  return (
    <div className="flex gap-3">
      <div className="tnum relative w-[52px] shrink-0 text-right text-[11.5px] text-mute" style={{ height: H }} aria-hidden>
        {peak > 0 && <span className="absolute right-0 top-0 -translate-y-1/2">{axis(top)}</span>}
        {peak > 0 && <span className="absolute right-0 top-1/2 -translate-y-1/2">{axis(top / 2)}</span>}
        <span className="absolute bottom-0 right-0 translate-y-1/2">{axis(0)}</span>
      </div>
      <div className="min-w-0 flex-1">
        <div
          ref={plot}
          role="img"
          tabIndex={0}
          aria-label={summary}
          onMouseMove={(e) => pick(e.clientX)}
          onMouseLeave={() => setAt(null)}
          onKeyDown={onKey}
          onBlur={() => setAt(null)}
          className="relative cursor-crosshair rounded-[2px] outline-none focus-visible:ring-2 focus-visible:ring-foreground/30 focus-visible:ring-offset-4 focus-visible:ring-offset-panel"
          style={{ height: H }}
        >
          <div className="absolute inset-x-0 top-0 border-t border-dashed border-line" aria-hidden />
          <div className="absolute inset-x-0 top-1/2 border-t border-dashed border-line" aria-hidden />
          <div className="absolute inset-x-0 bottom-0 border-t border-line-strong" aria-hidden />
          <div className="absolute inset-0 flex items-end" style={{ gap }} aria-hidden>
            {data.map((x, i) => {
              const pct = top > 0 ? (x.value / top) * 100 : 0;
              return (
                <div key={x.day} className={`relative flex h-full min-w-0 flex-1 items-end justify-center ${at === i ? "bg-surface/70" : ""}`}>
                  <span
                    className={`block w-full max-w-[28px] transition-colors ${thin ? "rounded-t-[1px]" : "rounded-t-[4px]"} ${
                      at === i ? "bg-foreground" : "bg-foreground/50"
                    }`}
                    style={{ height: x.value > 0 ? `max(${pct}%, 2px)` : "0px" }}
                  />
                </div>
              );
            })}
          </div>
          {peak === 0 && (
            <p className="absolute inset-0 grid place-items-center text-[13px] text-mute" aria-hidden>
              Nothing counted on these days yet
            </p>
          )}
          {d && (
            <div
              role="status"
              className="pointer-events-none absolute top-0 z-10 w-max max-w-[220px] rounded-xl border border-line bg-panel px-3 py-2 text-[12px] leading-relaxed text-soft shadow-pop"
              style={side}
            >
              <span className="block text-mute">{week ? `Week of ${fmtDay(d.day)}` : fmtDay(d.day, { weekday: true })}</span>
              <span className="tnum block text-[14px] text-foreground">{format(d.value)}</span>
              {detail?.(at!)}
            </div>
          )}
        </div>
        <div className="relative mt-2 flex justify-between text-[11.5px] text-mute" aria-hidden>
          <span>{data[0] ? fmtDay(data[0].day) : ""}</span>
          {n > 2 && <span className="absolute left-1/2 -translate-x-1/2">{fmtDay(data[Math.floor((n - 1) / 2)]!.day)}</span>}
          <span>{n > 1 ? fmtDay(data[n - 1]!.day) : ""}</span>
        </div>
      </div>
    </div>
  );
}

export function ChartSkeleton() {
  return (
    <div className="flex gap-3" aria-hidden>
      <div className="w-[52px] shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="rounded-xl bg-surface motion-safe:animate-pulse" style={{ height: H }} />
        <div className="mt-2 h-[14px]" />
      </div>
    </div>
  );
}
