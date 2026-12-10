"use client";

/**
 * The admin's building blocks: panels, a row of big figures, a switch, tables,
 * funnel bars, notices and loading states. Tokens only, so light and dark both hold.
 */
import { isValidElement, type ReactNode } from "react";

export type BigFigure = { label: string; value: string | null; title?: string };

/**
 * A few figures in a row, as on the Overview: a small label and a big light
 * numeral, nothing else. One a row on a phone, two on a tablet, all of them on
 * a wide screen. A null value is still loading.
 */
export function BigFigures({ items, label = "Headline figures" }: { items: BigFigure[]; label?: string }) {
  const wide = items.length >= 4 ? "xl:grid-cols-4" : items.length === 3 ? "lg:grid-cols-3" : "";
  const odd = items.length % 2 === 1;
  return (
    <section aria-label={label} className={`grid grid-cols-1 gap-px overflow-hidden rounded-[18px] border border-line bg-line shadow-card sm:grid-cols-2 ${wide}`}>
      {items.map((f, i) => (
        <div key={f.label} className={`min-w-0 bg-panel px-5 py-6 sm:px-6 sm:py-7 ${odd && i === items.length - 1 ? "sm:col-span-2 lg:col-span-1" : ""}`}>
          <p className="truncate text-[13px] leading-snug text-mute">{f.label}</p>
          {f.value == null ? (
            <span role="status" aria-label={`${f.label}: loading`} className="gl-skeleton mt-4 block h-[40px] w-36" />
          ) : (
            <p title={f.title ?? f.value} className="tnum mt-3 truncate text-[38px] font-light leading-none tracking-[-0.035em] text-foreground sm:text-[44px]">
              {f.value}
            </p>
          )}
        </div>
      ))}
    </section>
  );
}

/** Two or three choices in a pill, one picked: a range, or mainnet and testnet. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  full = false,
}: {
  value: T;
  options: { id: T; label: string; dot?: string }[];
  onChange: (v: T) => void;
  label: string;
  /** Fill the row, each choice an equal share (the drawer's). */
  full?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`${full ? "flex w-full" : "inline-flex shrink-0"} rounded-full bg-surface-2 p-1 text-[13px]`}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          onClick={() => onChange(o.id)}
          className={`inline-flex h-8 items-center justify-center gap-2 whitespace-nowrap rounded-full px-3.5 transition-colors ${full ? "flex-1" : ""} ${
            value === o.id ? "bg-panel font-medium text-foreground shadow-card" : "text-mute hover:text-foreground"
          }`}
        >
          {o.dot && <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${o.dot}`} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Panel({
  title,
  sub,
  children,
  action,
  id,
}: {
  title: string;
  /** One quiet line under the title. */
  sub?: ReactNode;
  children: ReactNode;
  action?: ReactNode;
  id?: string;
}) {
  return (
    <section id={id} className="gl-card min-w-0 scroll-mt-24 p-5 sm:p-6">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h2 className="text-[16px] leading-snug tracking-[-0.01em] text-foreground">{title}</h2>
          {sub && <p className="mt-1 text-[13px] leading-snug text-mute">{sub}</p>}
        </div>
        {action && <div className="flex shrink-0 flex-wrap items-center gap-1.5">{action}</div>}
      </div>
      {children}
    </section>
  );
}

type Tone = "info" | "warn" | "danger";

/** A one-line state across the page: a warning, an error, or plain information, with an optional way out ("Try again"). */
export function Notice({ tone = "info", children, role, action }: { tone?: Tone; children: ReactNode; role?: "alert" | "status"; action?: ReactNode }) {
  const cls =
    tone === "danger" ? "bg-danger-soft text-danger" : tone === "warn" ? "bg-warn-soft text-warn" : "bg-surface text-soft";
  return (
    <div role={role ?? (tone === "danger" ? "alert" : undefined)} className={`flex gap-3 rounded-[14px] px-4 py-3 text-[14px] leading-relaxed ${cls}`}>
      <span aria-hidden className="mt-[0.55em] h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-80" />
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** A tab whose read failed: what went wrong, and a button that reads it again. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Notice
      tone="danger"
      action={
        <button type="button" onClick={onRetry} className="font-medium underline decoration-current/40 underline-offset-4 hover:decoration-current">
          Try again
        </button>
      }
    >
      {message}
    </Notice>
  );
}

/** A line that says what is loading. */
export function Loading({ label }: { label: string }) {
  return (
    <p className="flex items-center gap-2.5 rounded-[14px] bg-surface px-4 py-3 text-[14px] text-mute" role="status">
      <span className="livedot h-2 w-2 rounded-full bg-foreground/60" />
      {label}
    </p>
  );
}

/** A row of figures and a panel, held in place while a tab's data loads. */
export function PanelSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" className="space-y-5">
      <span className="sr-only">{label}</span>
      <div className="gl-skeleton h-[118px] rounded-[18px] sm:h-[132px]" aria-hidden />
      <div className="gl-skeleton h-[320px] rounded-[18px]" aria-hidden />
    </div>
  );
}

/** Nothing to show yet, said plainly, in the space the content would take. */
export function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-[96px] place-items-center rounded-[14px] border border-dashed border-line-strong px-4 py-6 text-center text-[14px] text-mute">
      {children}
    </div>
  );
}

/** Horizontal bars for a funnel or a breakdown: label and count, then the bar. */
export function BarChart({ rows }: { rows: { k: string; v: number; pct: number; sub?: string }[] }) {
  if (rows.length === 0) return <Empty>No data</Empty>;
  return (
    <ul className="space-y-4">
      {rows.map((r) => (
        <li key={r.k}>
          <div className="mb-1.5 flex items-baseline justify-between gap-3 text-[13px]">
            <span className="min-w-0 truncate text-soft">
              {r.k}
              {r.sub && <span className="ml-2 text-[12px] text-faint">{r.sub}</span>}
            </span>
            <span className="tnum shrink-0 text-foreground">{r.v.toLocaleString("en-US")}</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-2">
            <div
              className="h-full rounded-full bg-foreground transition-[width] duration-500 motion-reduce:transition-none"
              style={{ width: `${Math.max(r.pct, r.v > 0 ? 3 : 0)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Looks like a figure: a count, dollars, a share, or a "less than" one of those. */
const NUMERIC = /^(?:[<>~]?\s?[-+]?\$?[\d,]+(?:\.\d+)?(?:[KMB%]|\s?(?:ETH|GLOAM))?(?:\s\(\d[\d,]*\))?|Not priced|Unknown|#\d+)$/;

function isNumericCell(cell: ReactNode): boolean | null {
  if (cell === "" || cell == null) return null;
  if (typeof cell === "number") return true;
  if (typeof cell === "string") return NUMERIC.test(cell.trim());
  if (isValidElement(cell)) return false;
  return false;
}

/** Rows a table shows before it scrolls inside its own box. */
const TABLE_FIT = 12;

/**
 * A table that scrolls inside its own box: sideways on a narrow screen, and
 * down once it holds more than a dozen rows, its head staying in view. Columns
 * that hold only figures line up on the right. A last row of totals (`total`)
 * sits under a stronger line.
 */
export function DataTable({
  headers,
  rows,
  empty,
  minWidth = 480,
  dense = false,
  wrap = [],
  total = false,
  label,
}: {
  headers: string[];
  rows: ReactNode[][];
  empty?: string;
  minWidth?: number;
  dense?: boolean;
  /** Columns of prose that wrap instead of running on. */
  wrap?: number[];
  /** The last row is a total. */
  total?: boolean;
  /** What the table is, for a screen reader, when its panel's title doesn't say it. */
  label?: string;
}) {
  if (rows.length === 0) return <Empty>{empty ?? "No rows"}</Empty>;
  const numeric = headers.map((_, j) => {
    let any = false;
    for (const r of rows) {
      const v = isNumericCell(r[j]);
      if (v === false) return false;
      if (v) any = true;
    }
    return any && j > 0;
  });
  const tall = rows.length > TABLE_FIT;
  // a tall table scrolls on its own, so a keyboard can reach it and a screen reader names it
  const scroller = tall ? { tabIndex: 0, role: "region", "aria-label": label ?? "Table, scrolls" } : {};
  return (
    <div {...scroller} className={`overflow-x-auto rounded-[14px] border border-line ${tall ? "max-h-[min(560px,70vh)] overflow-y-auto overscroll-contain" : ""}`}>
      <table className="tnum w-full text-left text-[13.5px]" style={{ minWidth }} aria-label={label}>
        <thead className={`border-b border-line bg-surface ${tall ? "sticky top-0 z-[1]" : ""}`}>
          <tr>
            {headers.map((h, i) => (
              <th key={`${h}-${i}`} scope="col" className={`t-label whitespace-nowrap bg-surface px-4 py-2.5 font-medium ${numeric[i] ? "text-right" : ""}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr
              key={i}
              className={`border-b border-line transition-colors last:border-0 ${total && i === rows.length - 1 ? "border-t border-t-line-strong bg-surface font-medium [&>td]:text-foreground" : "hover:bg-surface"}`}
            >
              {row.map((cell, j) => (
                <td
                  key={j}
                  className={`px-4 text-soft ${wrap.includes(j) ? "min-w-[240px] whitespace-normal leading-snug" : "whitespace-nowrap"} ${
                    dense ? "h-10 py-1.5" : "h-12 py-2"
                  } ${numeric[j] ? "text-right" : ""} ${j === 0 ? "text-foreground" : ""}`}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A quiet note under a panel's content. */
export function Note({ children }: { children: ReactNode }) {
  return <p className="mt-4 max-w-[90ch] text-[13px] leading-relaxed text-mute">{children}</p>;
}

/** A download or export link in a panel's header. */
export function CsvLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="btn btn-ghost btn-sm" download>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
        <path d="M8 2.5v8M4.5 7.5 8 11l3.5-3.5M3 13.5h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {children}
    </a>
  );
}
