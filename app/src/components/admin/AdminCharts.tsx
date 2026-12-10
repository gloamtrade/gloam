"use client";

/**
 * The overview's pieces: money moved in against out, one row per network and
 * the latest vault activity. Only what the chain already shows publicly is
 * counted: deposits and cash-outs carry amounts, private payments are counted,
 * never summed, because their amounts are hidden by design.
 */
import { useId, useState, type KeyboardEvent } from "react";
import { getNetwork, isNetworkKey, type GloamNetwork } from "@/lib/networks";
import { ELYSIUM_LOGO } from "@/lib/chainLogo";
import { ringsExplorerTx } from "@/lib/solanaRings/config";
import { snTxUrl, type AdminFeedRow } from "@/lib/starknetPrivacy/metrics";
import { ArrowUpRight } from "@/components/ui/ArrowUpRight";
import { useWidth } from "./charts";
import { fmtDay, fmtUsd, fmtUsdShort, fmtWhen, n } from "./format";
import { Empty } from "./ui";

function ago(ts: number): string {
  const s = Math.max(0, Math.round(Date.now() / 1000 - ts));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  return new Date(ts * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** Solana's mark: the file the bridge lists it under (Relay's id for Solana), light and dark. */
const SOLANA_MARK_ID = 792703809;

/** A chain's logo file pair, /brand/chains/<id>.png and <id>-dark.png. */
function LogoPair({ id, size, dark }: { id: number; size: number; dark: boolean }) {
  return (
    <span className="relative inline-block shrink-0 overflow-hidden rounded-full" style={{ width: size, height: size }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- small local logos */}
      <img src={`/brand/chains/${id}.png`} alt="" width={size} height={size} className={`h-full w-full object-cover ${dark ? "dark:hidden" : ""}`} />
      {dark && (
        // eslint-disable-next-line @next/next/no-img-element -- small local logos
        <img src={`/brand/chains/${id}-dark.png`} alt="" width={size} height={size} className="hidden h-full w-full object-cover dark:block" />
      )}
    </span>
  );
}

/** Starknet's mark, as the network menu shows it (its mark on its navy). */
const STARKNET_MARK = "/brand/networks/starknet.svg";

/** The chain's own logo, by family, so a testnet shows its mainnet's mark; "solana" and "starknet" for theirs. */
export function ChainMark({ net, size = 28 }: { net: GloamNetwork | "solana" | "starknet"; size?: number }) {
  if (net === "solana") return <LogoPair id={SOLANA_MARK_ID} size={size} dark />;
  if (net === "starknet" || net.family === "elysium") {
    return (
      <span className="relative inline-block shrink-0 overflow-hidden rounded-full" style={{ width: size, height: size }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- small local logos */}
        <img src={net === "starknet" ? STARKNET_MARK : ELYSIUM_LOGO} alt="" width={size} height={size} className="h-full w-full object-cover" />
      </span>
    );
  }
  const id = { robinhood: 4663, tempo: 4217, base: 8453, ethereum: 1, bnb: 56, arc: 5042 }[net.family];
  return <LogoPair id={id} size={size} dark={id !== 4217} />;
}

/* ------------------------------------------------------------ money moved */

export type MoneyDay = { day: string; inUsd: number; outUsd: number };

/** Rounds to the cent the way fmtUsd's Intl formatter does (1.005 shows as $1.01; toFixed and v * 100 disagree). */
const centFmt = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false });

/** Dollars as whole cents, as fmtUsd shows them, so sums of shown figures add up exactly. */
function cents(v: number): number {
  const [whole, frac = "00"] = centFmt.format(Math.abs(v)).split(".");
  const c = Number(whole) * 100 + Number(frac);
  return v < 0 ? -c : c;
}

/** Two dollar amounts added as they are shown, to the cent: fmtUsd of the sum is fmtUsd(a) plus fmtUsd(b). */
export function addCents(a: number, b: number): number {
  return (cents(a) + cents(b)) / 100;
}

/**
 * Money moved: cash in plus cash out, each window added to the cent, so the
 * figure is always exactly the two figures shown beside it (and the network
 * table's Total row, which shows the same two).
 */
export function movedTotal(cashIn: { all: number; d30: number; d1: number }, cashOut: { all: number; d30: number; d1: number }) {
  return { all: addCents(cashIn.all, cashOut.all), d30: addCents(cashIn.d30, cashOut.d30), d1: addCents(cashIn.d1, cashOut.d1) };
}

export type MovedRange = "30d" | "all";

export type MovedBucket = {
  /** The first day in the bucket. */
  from: string;
  /** The last day in the bucket; the same day for a day's bucket. */
  to: string;
  inUsd: number;
  outUsd: number;
};

/** The Monday a UTC day's week starts on. */
function weekOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(d.getTime() - back * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The bars to draw: the last 30 days one a day, or every day kept added up by
 * week (Monday to Sunday, UTC). A week cut short by the first day kept or by
 * today covers only its own days, and its label says which.
 */
export function movedBuckets(days: MoneyDay[], range: MovedRange): MovedBucket[] {
  if (range === "30d") return days.slice(-30).map((d) => ({ from: d.day, to: d.day, inUsd: d.inUsd, outUsd: d.outUsd }));
  const out: (MovedBucket & { week: string })[] = [];
  for (const d of days) {
    const week = weekOf(d.day);
    const last = out.at(-1);
    if (last && last.week === week) {
      last.to = d.day;
      last.inUsd += d.inUsd;
      last.outUsd += d.outUsd;
    } else {
      out.push({ week, from: d.day, to: d.day, inUsd: d.inUsd, outUsd: d.outUsd });
    }
  }
  return out.map(({ from, to, inUsd, outUsd }) => ({ from, to, inUsd, outUsd }));
}

function bucketLabel(b: MovedBucket): string {
  return b.from === b.to ? fmtDay(b.from) : `${fmtDay(b.from)} to ${fmtDay(b.to)}`;
}

/** A round step for about `parts` gridlines: 1, 2 or 5 times a power of ten. */
function niceStep(max: number, parts: number): number {
  const raw = max / parts;
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  for (const m of [1, 2, 5, 10]) if (m * p >= raw) return m * p;
  return 10 * p;
}

/** A bar from the baseline up, its top corners rounded. */
function barPath(x: number, base: number, h: number, w: number): string {
  const r = Math.min(3, h, w / 2);
  const t = base - h;
  return `M${x},${base}V${t + r}Q${x},${t} ${x + r},${t}H${x + w - r}Q${x + w},${t} ${x + w},${t + r}V${base}Z`;
}

/** A short key in the series color: identity never rides on text color alone. */
function Key({ series, children }: { series: "in" | "out"; children: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: series === "in" ? "var(--chart-in)" : "var(--chart-out)" }} />
      {children}
    </span>
  );
}

const CHART_H = 260;
const PAD_T = 12;
const PAD_B = 28;
const PAD_R = 4;

/**
 * Money in against money out: two bars side by side for each day or week,
 * drawn to scale from $0 on a straight axis, so a quiet day looks quiet and a
 * big one looks big. The tooltip and the table under it carry the values.
 */
export function MovedChart({ buckets, caption, empty }: { buckets: MovedBucket[]; caption: string; empty: string }) {
  const [setWrap, width] = useWidth(640);
  const [pick, setPick] = useState<number | null>(null);
  const titleId = useId();

  const max = Math.max(0, ...buckets.map((b) => Math.max(b.inUsd, b.outUsd)));
  const step = niceStep(max, 4);
  const top = max > 0 ? Math.ceil(max / step) * step : step * 4;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const padL = Math.max(36, 10 + 6.6 * Math.max(...ticks.map((t) => fmtUsdShort(t).length)));
  const plotW = Math.max(60, width - padL - PAD_R);
  const plotH = CHART_H - PAD_T - PAD_B;
  const base = PAD_T + plotH;
  const y = (v: number) => (Math.max(0, v) / top) * plotH;
  const band = buckets.length ? plotW / buckets.length : plotW;
  const gap = band > 10 ? 2 : 1;
  const bw = Math.max(1.5, Math.min(18, (band * 0.72 - gap) / 2));
  const last = buckets.length - 1;
  const every = Math.max(1, Math.ceil(buckets.length / Math.max(1, Math.floor(plotW / 60))));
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

  if (!buckets.length || max === 0) {
    return (
      <div className="grid place-items-center rounded-[12px] border border-dashed border-line-strong text-center text-[13px] text-mute" style={{ height: CHART_H }}>
        <span className="px-4">{empty}</span>
      </div>
    );
  }

  const h = pick != null ? buckets[pick] : null;
  // beside the picked bars, never over them: to their right, or to their left near the right edge
  const TIP_W = 200;
  const right = pick != null ? padL + band * (pick + 1) + 8 : 0;
  const tipLeft = pick == null ? 0 : right + TIP_W <= width ? right : Math.max(0, padL + band * pick - 8 - TIP_W);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-mute">
        <Key series="in">Cash in, deposits</Key>
        <Key series="out">Cash out, cash-outs</Key>
      </div>
      <div ref={setWrap} className="relative" onPointerLeave={() => setPick(null)}>
        <svg
          viewBox={`0 0 ${width} ${CHART_H}`}
          width={width}
          height={CHART_H}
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
                  {t === 0 ? "$0" : fmtUsdShort(t)}
                </text>
              </g>
            );
          })}
          {buckets.map((b, i) => {
            const cx = padL + band * i + band / 2;
            const hi = b.inUsd > 0 ? Math.max(1, y(b.inUsd)) : 0;
            const ho = b.outUsd > 0 ? Math.max(1, y(b.outUsd)) : 0;
            return (
              <g key={b.from} opacity={pick != null && pick !== i ? 0.4 : 1} className="transition-opacity duration-150 motion-reduce:transition-none">
                {hi > 0 && <path d={barPath(cx - gap / 2 - bw, base - 0.5, hi, bw)} fill="var(--chart-in)" />}
                {ho > 0 && <path d={barPath(cx + gap / 2, base - 0.5, ho, bw)} fill="var(--chart-out)" />}
                {labelled(i) && (
                  <text x={cx} y={CHART_H - 8} textAnchor={i === last && i > 0 ? "end" : "middle"} fontSize={11} fill="var(--faint)">
                    {fmtDay(b.from)}
                  </text>
                )}
                <rect
                  x={padL + band * i}
                  y={PAD_T}
                  width={band}
                  height={plotH}
                  fill="transparent"
                  onPointerEnter={() => setPick(i)}
                  onPointerDown={() => setPick(i)}
                />
              </g>
            );
          })}
        </svg>
        {h && (
          <div
            role="status"
            className="pointer-events-none absolute top-2 z-10 w-[200px] rounded-xl border border-line bg-panel px-3.5 py-3 text-[12.5px] shadow-pop"
            style={{ left: tipLeft }}
          >
            <p className="text-mute">{bucketLabel(h)}</p>
            <dl className="tnum mt-2 space-y-1">
              <div className="flex items-center justify-between gap-4">
                <dt className="inline-flex items-center gap-2 text-mute">
                  <span aria-hidden className="h-2 w-2 rounded-[2px]" style={{ background: "var(--chart-in)" }} />
                  Cash in
                </dt>
                <dd className="text-foreground">{fmtUsd(h.inUsd)}</dd>
              </div>
              <div className="flex items-center justify-between gap-4">
                <dt className="inline-flex items-center gap-2 text-mute">
                  <span aria-hidden className="h-2 w-2 rounded-[2px]" style={{ background: "var(--chart-out)" }} />
                  Cash out
                </dt>
                <dd className="text-foreground">{fmtUsd(h.outUsd)}</dd>
              </div>
              <div className="flex items-center justify-between gap-4 border-t border-line pt-2">
                <dt className="text-mute">Moved</dt>
                <dd className="font-medium text-foreground">{fmtUsd(addCents(h.inUsd, h.outUsd))}</dd>
              </div>
            </dl>
          </div>
        )}
      </div>
      <details className="mt-4 text-[13px]">
        <summary className="w-fit cursor-pointer text-mute transition-colors hover:text-foreground">Show as a table</summary>
        <div className="mt-3 max-h-[360px] overflow-x-auto overflow-y-auto rounded-xl border border-line">
          <table className="tnum w-full min-w-[420px] text-left text-[13.5px]">
            <thead className="sticky top-0 border-b border-line bg-surface">
              <tr>
                {["When", "Cash in", "Cash out", "Moved"].map((t, i) => (
                  <th key={t} scope="col" className={`t-label px-4 py-2.5 font-medium ${i ? "text-right" : ""}`}>
                    {t}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...buckets].reverse().map((b) => (
                <tr key={b.from} className="border-b border-line last:border-0">
                  <td className="px-4 py-2.5 text-soft">{bucketLabel(b)}</td>
                  <td className="px-4 py-2.5 text-right text-soft">{fmtUsd(b.inUsd)}</td>
                  <td className="px-4 py-2.5 text-right text-soft">{fmtUsd(b.outUsd)}</td>
                  <td className="px-4 py-2.5 text-right text-foreground">{fmtUsd(addCents(b.inUsd, b.outUsd))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/* ------------------------------------------------------------- by network */

export type NetworkFigures = {
  /** Dollars held now; null where it can't be read (a pool shared with other apps). */
  held: number | null;
  inUsd: number | null;
  outUsd: number | null;
  deposits: number;
  cashouts: number;
  payments: number;
  revenue: number | null;
};

export type NetworkRow = NetworkFigures & {
  key: string;
  mark: GloamNetwork | "solana" | "starknet";
  name: string;
};

/**
 * A row's money moved: its cash in plus its cash out, added to the cent like
 * the top figure, so the Total row's is exactly "Money moved, since launch".
 * Null when either part has no dollar price.
 */
export function rowMoved(f: Pick<NetworkFigures, "inUsd" | "outUsd">): number | null {
  return f.inUsd == null || f.outUsd == null ? null : addCents(f.inUsd, f.outUsd);
}

/** Most held first; a network whose holdings can't be read after the rest, by money moved. */
export function byHeld(a: NetworkRow, b: NetworkRow): number {
  if (a.held != null && b.held != null && a.held !== b.held) return b.held - a.held;
  if ((a.held == null) !== (b.held == null)) return a.held == null ? 1 : -1;
  return (b.inUsd ?? 0) + (b.outUsd ?? 0) - ((a.inUsd ?? 0) + (a.outUsd ?? 0));
}

const NET_COLS = ["Held now", "Money moved", "Cash in", "Cash out", "Deposits", "Cash-outs", "Private payments", "Revenue"] as const;

function figureCells(f: NetworkFigures, strong: boolean) {
  const cell = `h-12 whitespace-nowrap px-4 text-right ${strong ? "text-foreground" : "text-soft"}`;
  const usd = (v: number | null) => (v == null ? <span className="text-faint">Not priced</span> : fmtUsd(v));
  return (
    <>
      <td className={cell}>
        {f.held == null ? (
          <span className="text-faint" title="Held in a pool every app on this chain shares, so Gloam's part can't be read">
            Shared pool
          </span>
        ) : (
          fmtUsd(f.held)
        )}
      </td>
      <td className={cell}>{usd(rowMoved(f))}</td>
      <td className={cell}>{usd(f.inUsd)}</td>
      <td className={cell}>{usd(f.outUsd)}</td>
      <td className={cell}>{n(f.deposits)}</td>
      <td className={cell}>{n(f.cashouts)}</td>
      <td className={cell}>{n(f.payments)}</td>
      <td className={cell}>{usd(f.revenue)}</td>
    </>
  );
}

/** One row per network, figures right-aligned, the total last. Scrolls sideways inside its own box on a narrow screen. */
export function NetworkTable({ rows, total, empty }: { rows: NetworkRow[]; total: NetworkFigures | null; empty: string }) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <div className="overflow-x-auto rounded-[14px] border border-line">
      <table className="tnum w-full min-w-[1000px] text-[13.5px]">
        <thead className="border-b border-line bg-surface">
          <tr>
            <th scope="col" className="t-label sticky left-0 bg-surface px-4 py-2.5 text-left font-medium">
              Network
            </th>
            {NET_COLS.map((c) => (
              <th key={c} scope="col" className="t-label whitespace-nowrap px-4 py-2.5 text-right font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-line last:border-0">
              <th scope="row" className="sticky left-0 h-12 whitespace-nowrap bg-panel px-4 text-left font-normal text-foreground">
                <span className="inline-flex items-center gap-2.5">
                  <ChainMark net={r.mark} size={20} />
                  {r.name}
                </span>
              </th>
              {figureCells(r, false)}
            </tr>
          ))}
        </tbody>
        {total && (
          <tfoot className="border-t border-line-strong bg-surface">
            <tr className="font-medium">
              <th scope="row" className="sticky left-0 h-12 bg-surface px-4 text-left font-medium text-foreground">
                Total
              </th>
              {figureCells(total, true)}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

/* ------------------------------------------------------- recent activity */

const FEED_KIND: Record<AdminFeedRow["kind"], string> = {
  deposit: "Deposit",
  cashout: "Cash-out",
  transfer: "Private payment",
  trade: "Private swap",
  opened: "Account opened",
};

/** Where a feed row happened: its network's name and its transaction on an explorer. */
function feedPlace(r: AdminFeedRow, name: (n: GloamNetwork) => string, solanaName: string, starknetName: string): { where: string; txUrl: string } {
  if (r.network === "solana") return { where: solanaName, txUrl: ringsExplorerTx(r.tx, "mainnet") };
  if (r.network === "starknet") return { where: starknetName, txUrl: snTxUrl(r.tx) };
  const net = getNetwork(isNetworkKey(r.network) ? r.network : "robinhood");
  return { where: name(net), txUrl: net.explorerTx(r.tx) };
}

/** The asset a public row moved: from the row, or the symbol after the amount on a snapshot read before rows carried it. */
function rowAsset(r: AdminFeedRow): string {
  if (r.asset) return r.asset;
  if (r.kind !== "deposit" && r.kind !== "cashout") return "";
  return /^[\d.,<>]+\s(.+)$/.exec(r.detail)?.[1] ?? "";
}

/** The newest vault transactions: when, what, where, the asset and its dollars. Private payments show neither. */
export function RecentActivity({
  rows,
  name,
  solanaName = "Solana",
  starknetName = "Starknet",
  limit = 8,
}: {
  rows: AdminFeedRow[];
  name: (n: GloamNetwork) => string;
  solanaName?: string;
  starknetName?: string;
  limit?: number;
}) {
  if (!rows.length) return <Empty>No vault activity yet</Empty>;
  const head = "t-label whitespace-nowrap px-4 py-2.5 font-medium";
  return (
    <div className="overflow-x-auto rounded-[14px] border border-line">
      <table className="tnum w-full min-w-[600px] text-[13.5px]">
        <thead className="border-b border-line bg-surface">
          <tr>
            <th scope="col" className={`${head} text-left`}>When</th>
            <th scope="col" className={`${head} text-left`}>What</th>
            <th scope="col" className={`${head} text-left`}>Network</th>
            <th scope="col" className={`${head} text-left`}>Asset</th>
            <th scope="col" className={`${head} text-right`}>USD</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, limit).map((r) => {
            const { where, txUrl } = feedPlace(r, name, solanaName, starknetName);
            const hidden = r.kind === "transfer" || r.kind === "trade";
            const what = "title" in r ? r.title : FEED_KIND[r.kind];
            return (
              <tr key={`${r.network}-${r.tx}-${r.block}-${r.kind}`} className="border-b border-line last:border-0">
                <td className="h-11 whitespace-nowrap px-4 text-mute" title={r.ts ? fmtWhen(r.ts) : undefined}>
                  {r.ts ? ago(r.ts) : `${r.network === "solana" ? "Slot" : "Block"} ${r.block}`}
                </td>
                <td className="whitespace-nowrap px-4">
                  <a href={txUrl} target="_blank" rel="noreferrer" className="text-foreground transition-colors hover:text-mute">
                    {what} <ArrowUpRight />
                  </a>
                </td>
                <td className="whitespace-nowrap px-4 text-soft">{where}</td>
                <td className="whitespace-nowrap px-4 text-soft">{hidden ? <span className="text-faint">Hidden</span> : rowAsset(r)}</td>
                <td className="whitespace-nowrap px-4 text-right text-foreground">
                  {hidden ? (
                    <span className="text-faint">Hidden</span>
                  ) : r.kind === "opened" ? (
                    ""
                  ) : r.usd != null ? (
                    fmtUsd(r.usd)
                  ) : r.usd === null ? (
                    <span className="text-faint">Not priced</span>
                  ) : (
                    ""
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
