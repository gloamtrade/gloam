"use client";

/**
 * One figure a day as bars, drawn the way the Overview draws money moved: to
 * scale from zero on a straight axis, a few quiet gridlines, a tooltip on hover
 * or with the arrow keys, and the same days as a table under it on request.
 * One series, so no key: the panel's title says what the bars are.
 */
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { useWidth } from "./charts";
import { fmtDay } from "./format";
import { DataTable } from "./ui";

export type DayValue = {
  /** A UTC day, YYYY-MM-DD. */
  day: string;
  value: number;
  /** More lines for the tooltip: label and value. */
  detail?: [string, string][];
};

const H = 220;
const PAD_T = 12;
const PAD_B = 28;
const PAD_R = 4;

/** A round step for about `parts` gridlines: 1, 2 or 5 times a power of ten, at least 1 for counts. */
function niceStep(max: number, parts: number, whole: boolean): number {
  const raw = max / parts;
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  let step = 10 * p;
  for (const m of [1, 2, 5, 10]) {
    if (m * p >= raw) {
      step = m * p;
      break;
    }
  }
  return whole ? Math.max(1, step) : step;
}

/** A bar from the baseline up, its top corners rounded. */
function barPath(x: number, base: number, h: number, w: number): string {
  const r = Math.min(3, h, w / 2);
  const t = base - h;
  return `M${x},${base}V${t + r}Q${x},${t} ${x + r},${t}H${x + w - r}Q${x + w},${t} ${x + w},${t + r}V${base}Z`;
}

export function DayChart({
  days,
  format,
  axis,
  caption,
  empty,
  whole = false,
  table,
}: {
  days: DayValue[];
  /** The value in the tooltip: "$1,204.50", "12 people". */
  format: (v: number) => string;
  /** A gridline's label: "$1K", "12". */
  axis: (v: number) => string;
  /** What the chart shows, for a screen reader. */
  caption: string;
  /** Said in the chart's place when every day is zero. */
  empty: string;
  /** Counts: gridlines on whole numbers. */
  whole?: boolean;
  /** The same days as a table, behind "Show as a table". */
  table?: { headers: string[]; rows: ReactNode[][] };
}) {
  const [setWrap, width] = useWidth(640);
  const [pick, setPick] = useState<number | null>(null);
  const titleId = useId();

  const max = Math.max(0, ...days.map((d) => d.value));
  if (!days.length || max === 0) {
    return (
      <div className="grid place-items-center rounded-[12px] border border-dashed border-line-strong text-center text-[13px] text-mute" style={{ height: H }}>
        <span className="px-4">{empty}</span>
      </div>
    );
  }

  const step = niceStep(max, 4, whole);
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const padL = Math.max(32, 10 + 6.6 * Math.max(...ticks.map((t) => axis(t).length)));
  const plotW = Math.max(60, width - padL - PAD_R);
  const plotH = H - PAD_T - PAD_B;
  const base = PAD_T + plotH;
  const y = (v: number) => (Math.max(0, v) / top) * plotH;
  const band = plotW / days.length;
  const bw = Math.max(1.5, Math.min(18, band * 0.62));
  const last = days.length - 1;
  const every = Math.max(1, Math.ceil(days.length / Math.max(1, Math.floor(plotW / 60))));
  const labelled = (i: number) => i === last || (i % every === 0 && last - i >= Math.ceil(every * 0.75));

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      const d = e.key === "ArrowRight" ? 1 : -1;
      setPick((p) => Math.max(0, Math.min(last, (p ?? last) + d)));
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setPick(e.key === "Home" ? 0 : last);
    } else if (e.key === "Escape") {
      setPick(null);
    }
  };

  const h = pick != null ? days[pick] : null;
  // beside the picked bar, never over it: to its right, or to its left near the right edge
  const TIP_W = 196;
  const right = pick != null ? padL + band * (pick + 1) + 6 : 0;
  const tipLeft = pick == null ? 0 : right + TIP_W <= width ? right : Math.max(0, padL + band * pick - 6 - TIP_W);

  return (
    <div>
      <div ref={setWrap} className="relative" onPointerLeave={() => setPick(null)}>
        <svg
          viewBox={`0 0 ${width} ${H}`}
          width={width}
          height={H}
          role="img"
          aria-labelledby={titleId}
          tabIndex={0}
          onKeyDown={onKey}
          onBlur={() => setPick(null)}
          className="block h-auto max-w-full rounded-[6px] outline-none focus-visible:ring-2 focus-visible:ring-line-strong"
        >
          <title id={titleId}>{caption}</title>
          {ticks.map((t) => {
            const yy = base - y(t);
            return (
              <g key={t}>
                <line x1={padL} x2={width - PAD_R} y1={yy} y2={yy} stroke={t === 0 ? "var(--line-strong)" : "var(--line)"} strokeWidth={1} />
                <text x={padL - 10} y={yy} dy="0.32em" textAnchor="end" className="tnum" fontSize={11} fill="var(--faint)">
                  {axis(t)}
                </text>
              </g>
            );
          })}
          {days.map((d, i) => {
            const cx = padL + band * i + band / 2;
            const bh = d.value > 0 ? Math.max(1, y(d.value)) : 0;
            return (
              <g key={d.day} opacity={pick != null && pick !== i ? 0.4 : 1} className="transition-opacity duration-150 motion-reduce:transition-none">
                {bh > 0 && <path d={barPath(cx - bw / 2, base - 0.5, bh, bw)} fill="var(--chart-in)" />}
                {labelled(i) && (
                  <text x={cx} y={H - 8} textAnchor={i === last && i > 0 ? "end" : "middle"} fontSize={11} fill="var(--faint)">
                    {fmtDay(d.day)}
                  </text>
                )}
                <rect x={padL + band * i} y={PAD_T} width={band} height={plotH} fill="transparent" onPointerEnter={() => setPick(i)} onPointerDown={() => setPick(i)} />
              </g>
            );
          })}
        </svg>
        {h && (
          <div
            role="status"
            className="pointer-events-none absolute top-2 z-10 rounded-xl border border-line bg-panel px-3.5 py-3 text-[12.5px] shadow-pop"
            style={{ left: tipLeft, width: TIP_W }}
          >
            <p className="text-mute">{fmtDay(h.day)}</p>
            <p className="tnum mt-1.5 text-[15px] text-foreground">{format(h.value)}</p>
            {h.detail && h.detail.length > 0 && (
              <dl className="tnum mt-2 space-y-1 border-t border-line pt-2">
                {h.detail.map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-4">
                    <dt className="text-mute">{k}</dt>
                    <dd className="text-foreground">{v}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        )}
      </div>
      {table && (
        <details className="mt-4 text-[13px]">
          <summary className="w-fit cursor-pointer text-mute transition-colors hover:text-foreground">Show as a table</summary>
          <div className="mt-3">
            <DataTable headers={table.headers} rows={table.rows} minWidth={320} dense />
          </div>
        </details>
      )}
    </div>
  );
}
