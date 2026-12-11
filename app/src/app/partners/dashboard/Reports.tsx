"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { SealDots } from "@/components/ui/SealDots";
import { ArrowUpRight } from "@/components/ui/ArrowUpRight";
import { PartnerBreakdown, SOURCE_LABEL } from "@/components/partners/PartnerBreakdown";
import { partnerNet } from "@/lib/partnerNetworks";
import { portal, PortalError, type Activity, type Stats } from "./client";
import { ChartSkeleton, DayBars, fmtDay } from "./charts";
import { RelayCsv } from "./RelayCsv";
import { ago, ArrowIcon, Card, fmtInt, fmtTokenText, fmtUnits, fmtUsd, fullDate, LockIcon, Notice } from "./ui";

export type Tier = "mainnet" | "testnet";

/** How far back day figures go: as long as the day counters are kept (lib/partners STATS_DAYS_MAX). */
export const KEPT_DAYS = 120;

const KIND_LABEL: Record<Activity["kind"], string> = {
  private_payment: "Private payment",
  cash_out: "Cash out",
  deposit: "Deposit",
  private_swap: "Private swap",
};

const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const plural = (n: number, one: string, many: string) => `${fmtInt(n)} ${n === 1 ? one : many}`;
/** A scale label: short ($1.2K), cents only under $10. */
const axisUsd = (n: number) =>
  n === 0 ? "$0" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: n < 10 ? 2 : 1 }).format(n);

type Range = { from: string; to: string };
type Group = "day" | "week";

/** One bar: a UTC day, or a week from its Monday (UTC). */
type Bucket = { day: string; volume: number; pp: number; co: number; dep: number; sw: number; feeCount: number; feeUsd: number };

/** The Monday (UTC) of the week a day is in. */
function weekOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return isoDay(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS);
}

/** The range's days as bars, by day or added up by week. Days with nothing still get their bar. */
function buckets(days: Stats["daily"], fees: { day: string; count: number; usd: number }[], group: Group): Bucket[] {
  const out = new Map<string, Bucket>();
  const at = (day: string) => {
    const key = group === "week" ? weekOf(day) : day;
    let b = out.get(key);
    if (!b) out.set(key, (b = { day: key, volume: 0, pp: 0, co: 0, dep: 0, sw: 0, feeCount: 0, feeUsd: 0 }));
    return b;
  };
  for (const d of days) {
    const b = at(d.day);
    b.volume += d.volumeUsd + d.swapVolumeUsd;
    b.pp += d.privatePayments;
    b.co += d.cashOuts;
    b.dep += d.deposits;
    b.sw += d.swaps;
  }
  for (const f of fees) {
    const b = at(f.day);
    b.feeCount += f.count;
    b.feeUsd += f.usd;
  }
  return [...out.values()].sort((a, b) => a.day.localeCompare(b.day));
}
type Preset = "7" | "30" | "90" | "year";

const PRESETS: [Preset, string][] = [
  ["7", "Last 7 days"],
  ["30", "Last 30 days"],
  ["90", "Last 90 days"],
  ["year", "This year"],
];

/** Today (UTC) and the first day still kept. */
function keptBounds(now = Date.now()): { today: string; earliest: string } {
  return { today: isoDay(now), earliest: isoDay(now - (KEPT_DAYS - 1) * DAY_MS) };
}

function presetRange(p: Preset, now = Date.now()): Range {
  const to = isoDay(now);
  const earliest = isoDay(now - (KEPT_DAYS - 1) * DAY_MS);
  if (p === "year") {
    const jan1 = `${to.slice(0, 4)}-01-01`;
    return { from: jan1 > earliest ? jan1 : earliest, to };
  }
  return { from: isoDay(now - (Number(p) - 1) * DAY_MS), to };
}

/** Mainnet or testnet: the two are never added together. */
export function TierSwitch({ tier, onTier }: { tier: Tier; onTier: (t: Tier) => void }) {
  return (
    <div role="radiogroup" aria-label="Network" className="inline-flex rounded-full bg-surface-2 p-1 text-[13px]">
      {(["mainnet", "testnet"] as const).map((t) => (
        <button
          key={t}
          type="button"
          role="radio"
          aria-checked={tier === t}
          onClick={() => onTier(t)}
          className={`h-8 rounded-full px-3.5 transition-colors ${tier === t ? "bg-panel font-medium text-foreground shadow-card" : "text-mute hover:text-foreground"}`}
        >
          {t === "mainnet" ? "Mainnet" : "Testnet"}
        </button>
      ))}
    </div>
  );
}

function KindBadge({ kind }: { kind: Activity["kind"] }) {
  const sealed = kind === "private_payment";
  return (
    <span
      aria-hidden
      className={`grid h-9 w-9 shrink-0 place-items-center rounded-full ${sealed ? "bg-sealed-soft text-sealed" : "bg-surface text-soft"}`}
    >
      {sealed ? <LockIcon size={13} /> : <ArrowIcon dir={kind === "cash_out" || kind === "private_swap" ? "out" : "in"} />}
    </span>
  );
}

export function ActivityList({ items }: { items: Activity[] }) {
  return (
    <ul className="divide-y divide-line">
      {items.map((a) => {
        const net = partnerNet(a.network);
        const pub = a.kind !== "private_payment";
        return (
          <li key={a.id} className="flex min-h-[68px] items-center gap-2.5 px-4 py-2.5 sm:gap-3 sm:px-6">
            <KindBadge kind={a.kind} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14.5px] text-foreground">{KIND_LABEL[a.kind]}</span>
              <span className="block truncate text-[12.5px] text-mute">
                {SOURCE_LABEL[a.source ?? "api"]} · {net.label} ·{" "}
                <time dateTime={new Date(a.ts).toISOString()} title={fullDate(a.ts)}>
                  {ago(a.ts)}
                </time>
              </span>
            </span>
            <span className="tnum hidden w-[150px] shrink-0 text-right text-[14px] sm:block">
              {pub ? (
                <span className="text-foreground">
                  {fmtUnits(a.amount, a.decimals)} <span className="text-mute">{a.symbol ?? ""}</span>
                </span>
              ) : (
                <span className="inline-flex items-center justify-end gap-2 text-mute">
                  <SealDots n={5} className="text-sealed" label="Amount hidden" />
                  <span className="text-[12px]">Hidden</span>
                </span>
              )}
            </span>
            <a
              href={net.explorerTx(a.txHash)}
              target="_blank"
              rel="noreferrer"
              aria-label={`View this ${KIND_LABEL[a.kind].toLowerCase()} on the explorer`}
              className="-mr-2 grid h-10 w-8 shrink-0 place-items-center rounded-full text-mute transition-colors hover:bg-surface hover:text-foreground sm:w-10"
            >
              <ArrowUpRight />
            </a>
          </li>
        );
      })}
    </ul>
  );
}

function StatCard({ label, value, sub, icon, loading }: { label: string; value: string; sub?: ReactNode; icon: ReactNode; loading: boolean }) {
  return (
    <div className="gl-card min-w-0 px-5 py-5 sm:px-6">
      <div className="flex items-start justify-between gap-3">
        <p className="text-[13.5px] text-soft">{label}</p>
        <span className="text-mute" aria-hidden>
          {icon}
        </span>
      </div>
      {loading ? (
        <>
          <div className="mt-4 h-8 w-28 rounded-lg bg-surface motion-safe:animate-pulse" />
          <div className="mt-3 h-3.5 w-40 rounded bg-surface motion-safe:animate-pulse" />
        </>
      ) : (
        <>
          <p title={value} className="tnum mt-3 truncate text-[30px] font-light leading-none tracking-[-0.025em] text-foreground">
            {value}
          </p>
          {sub && <p className="mt-3 line-clamp-2 text-[12.5px] leading-snug text-mute">{sub}</p>}
        </>
      )}
    </div>
  );
}

const icon = (d: string) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

export function Reports({ tier, onSignedOut, onGone }: { tier: Tier; onSignedOut: () => void; onGone: () => void }) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [preset, setPreset] = useState<Preset | null>("30");
  const [range, setRange] = useState<Range>(() => presetRange("30"));
  const [draft, setDraft] = useState<Range>(range);
  const [rangeErr, setRangeErr] = useState<string | null>(null);
  const [group, setGroup] = useState<Group>("day");
  // the days a range can cover, read again with each load so a tab left open past midnight (UTC) moves on
  const [bounds, setBounds] = useState(keptBounds);

  const load = useCallback(async () => {
    setLoading(true);
    setBounds(keptBounds());
    try {
      setStats(await portal<Stats>(`/stats?tier=${tier}&days=${KEPT_DAYS}`));
      setErr(null);
    } catch (e) {
      if (e instanceof PortalError && e.status === 401) return onSignedOut();
      if (e instanceof PortalError && e.code === "no_account") return onGone();
      setErr(e instanceof PortalError ? e.message : "Could not load your figures.");
    } finally {
      setLoading(false);
    }
  }, [onGone, onSignedOut, tier]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(t);
  }, [load]);

  const { today, earliest } = bounds;

  function choose(p: Preset) {
    const r = presetRange(p);
    setPreset(p);
    setRange(r);
    setDraft(r);
    setRangeErr(null);
  }

  function apply(e: FormEvent) {
    e.preventDefault();
    const { from, to } = draft;
    if (!from || !to) return setRangeErr("Pick both days.");
    if (from > to) return setRangeErr("From must be on or before To.");
    if (to > today) return setRangeErr("To can be today at the latest.");
    if (from < earliest) return setRangeErr(`Day figures go back ${KEPT_DAYS} days, to ${fmtDay(earliest, { year: true })}.`);
    setRangeErr(null);
    setPreset(null);
    setRange({ from, to });
  }

  const shown = stats && stats.tier === tier ? stats : null;
  const testnet = tier === "testnet";
  const view = useMemo(() => {
    if (!shown) return null;
    const days = shown.daily.filter((d) => d.day >= range.from && d.day <= range.to);
    const fees = (shown.feesDaily?.daily ?? []).filter((d) => d.day >= range.from && d.day <= range.to);
    const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);
    const from = Date.parse(`${range.from}T00:00:00Z`);
    const to = Date.parse(`${range.to}T00:00:00Z`) + DAY_MS;
    return {
      days,
      fees,
      volume: sum(days, (d) => d.volumeUsd + d.swapVolumeUsd),
      pp: sum(days, (d) => d.privatePayments),
      co: sum(days, (d) => d.cashOuts),
      dep: sum(days, (d) => d.deposits),
      sw: sum(days, (d) => d.swaps),
      feeCount: sum(fees, (d) => d.count),
      feeUsd: sum(fees, (d) => d.usd),
      // the earliest days of the range may be missing fees when the fee log no longer reaches them
      feesPartial: shown.feesDaily ? !shown.feesDaily.complete : false,
      recent: shown.recent.filter((a) => a.ts >= from && a.ts < to),
      bars: buckets(days, fees, group),
    };
  }, [shown, range, group]);

  const busy = loading && !view;
  const per = group === "week" ? "week (UTC, from Monday)" : "UTC day";
  const txCount = view ? view.pp + view.co + view.dep + view.sw : 0;

  return (
    <div className="space-y-6">
      <section aria-label="Date range" className="space-y-4">
        <p className="tnum inline-flex h-10 items-center gap-2.5 rounded-xl bg-surface px-3.5 text-[13.5px] text-soft">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden className="text-mute">
            <rect x="3.5" y="5" width="17" height="15.5" rx="3" />
            <path d="M3.5 10h17M8 3v4M16 3v4" />
          </svg>
          {fmtDay(range.from, { year: true })} to {fmtDay(range.to, { year: true })}
          <span className="text-mute">(UTC)</span>
        </p>
        <form onSubmit={apply} className="flex flex-wrap items-end gap-3" noValidate>
          <label className="block">
            <span className="block text-[13px] text-mute">From</span>
            <input
              type="date"
              className="gl-input tnum mt-1.5 h-11 w-[170px] text-[14px]"
              min={earliest}
              max={today}
              value={draft.from}
              aria-invalid={Boolean(rangeErr)}
              onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))}
            />
          </label>
          <label className="block">
            <span className="block text-[13px] text-mute">To</span>
            <input
              type="date"
              className="gl-input tnum mt-1.5 h-11 w-[170px] text-[14px]"
              min={earliest}
              max={today}
              value={draft.to}
              aria-invalid={Boolean(rangeErr)}
              onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))}
            />
          </label>
          <button type="submit" className="btn btn-ink h-11 px-5 text-[14px]">
            Apply
          </button>
        </form>
        {rangeErr && (
          <p role="alert" className="text-[13px] text-danger">
            {rangeErr}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] text-mute">Quick select</span>
          {PRESETS.map(([p, label]) => (
            <button
              key={p}
              type="button"
              aria-pressed={preset === p}
              onClick={() => choose(p)}
              className={`h-9 rounded-full border px-3.5 text-[13px] transition-colors ${
                preset === p ? "border-foreground bg-foreground text-background" : "border-line bg-panel text-soft hover:border-line-strong hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
          <span className="flex-1" aria-hidden />
          <div role="radiogroup" aria-label="Bars" className="inline-flex rounded-full bg-surface-2 p-1 text-[13px]">
            {(["day", "week"] as const).map((g) => (
              <button
                key={g}
                type="button"
                role="radio"
                aria-checked={group === g}
                onClick={() => setGroup(g)}
                className={`h-8 rounded-full px-3.5 transition-colors ${group === g ? "bg-panel font-medium text-foreground shadow-card" : "text-mute hover:text-foreground"}`}
              >
                {g === "day" ? "By day" : "By week"}
              </button>
            ))}
          </div>
        </div>
      </section>

      {err && <Notice tone="danger">{err}</Notice>}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <StatCard
          label="Volume"
          loading={busy}
          icon={icon("M12 3.5v17M16.5 7.5c0-1.7-2-3-4.5-3s-4.5 1.3-4.5 3 2 2.6 4.5 3 4.5 1.4 4.5 3.3-2 3.2-4.5 3.2-4.5-1.4-4.5-3.2")}
          value={testnet ? "Not priced" : fmtUsd(view?.volume ?? 0)}
          sub={testnet ? "Testnet: counted, never valued." : "Cash outs, deposits and swap inputs, priced when counted."}
        />
        <StatCard
          label="Transactions"
          loading={busy}
          icon={icon("M13 3.5L5 13.5h6.5L11 20.5l8-10h-6.5z")}
          value={fmtInt(txCount)}
          sub={view ? `${plural(view.pp, "private payment", "private payments")}, ${plural(view.co + view.dep, "cash out or deposit", "cash outs and deposits")}${view.sw ? `, ${plural(view.sw, "swap", "swaps")}` : ""}` : undefined}
        />
        <StatCard
          label="Fees earned"
          loading={busy}
          icon={icon("M4 16.5l5-5 3.5 3.5 7.5-7.5M15 7.5h5v5")}
          value={testnet ? fmtInt(view?.feeCount ?? 0) : fmtUsd(view?.feeUsd ?? 0)}
          sub={
            view
              ? `${testnet ? "Testnet fees, counted, not valued" : `${plural(view.feeCount, "fee", "fees")} landed in your Gloam app`}${view.feesPartial ? ". The earliest days may be missing some" : ""}.`
              : undefined
          }
        />
      </div>

      <p className="text-[12.5px] leading-relaxed text-mute">
        Private payments are counted per day, once the day (UTC) has ended, so none can be tied to a moment.
      </p>

      <Card title={`Volume by ${group}`} action={<span className="text-[12.5px] text-mute">USD, per {per}</span>}>
        {busy ? (
          <ChartSkeleton />
        ) : testnet ? (
          <p className="py-10 text-center text-[13.5px] text-mute">Test tokens have no price, so testnet volume is counted, not valued. Transactions by day shows the counts.</p>
        ) : (
          <DayBars
            label={`Volume by ${group}`}
            unit={group}
            data={view!.bars.map((d) => ({ day: d.day, value: d.volume }))}
            format={fmtUsd}
            axis={axisUsd}
            detail={(i) => {
              const d = view!.bars[i]!;
              return (
                <>
                  <span className="block">{plural(d.co + d.dep, "cash out or deposit", "cash outs and deposits")}</span>
                  {d.sw > 0 && <span className="block">{plural(d.sw, "private swap", "private swaps")}</span>}
                </>
              );
            }}
          />
        )}
      </Card>

      <Card title={`Transactions by ${group}`} action={<span className="text-[12.5px] text-mute">Count, per {per}</span>}>
        {busy ? (
          <ChartSkeleton />
        ) : (
          <DayBars
            label={`Transactions by ${group}`}
            unit={group}
            whole
            data={view!.bars.map((d) => ({ day: d.day, value: d.pp + d.co + d.dep + d.sw }))}
            format={(v) => fmtInt(v)}
            detail={(i) => {
              const d = view!.bars[i]!;
              return (
                <>
                  <span className="block">{plural(d.pp, "private payment", "private payments")}</span>
                  <span className="block">
                    {plural(d.co, "cash out", "cash outs")}, {plural(d.dep, "deposit", "deposits")}
                  </span>
                  {d.sw > 0 && <span className="block">{plural(d.sw, "private swap", "private swaps")}</span>}
                </>
              );
            }}
          />
        )}
      </Card>

      <Card title={`Fees earned by ${group}`} action={<span className="text-[12.5px] text-mute">{testnet ? "Count" : "USD"}, per {per}</span>}>
        {busy ? (
          <ChartSkeleton />
        ) : (
          <DayBars
            label={`Fees earned by ${group}`}
            unit={group}
            whole={testnet}
            data={view!.bars.map((d) => ({ day: d.day, value: testnet ? d.feeCount : d.feeUsd }))}
            format={testnet ? (v) => fmtInt(v) : fmtUsd}
            axis={testnet ? undefined : axisUsd}
            detail={(i) => <span className="block">{plural(view!.bars[i]!.feeCount, "fee", "fees")}</span>}
          />
        )}
      </Card>

      <Card
        title="Public activity in this range"
        flush
        action={<span className="text-[12.5px] text-mute">{loading ? "Checking…" : "Latest 50"}</span>}
        foot="Only what the chain already shows is listed one by one: cash outs, deposits and swaps. Fees arrive in your Gloam app as private payments."
      >
        {busy ? (
          <div className="h-[204px] motion-safe:animate-pulse" aria-busy="true" />
        ) : view!.recent.length === 0 ? (
          <div className="px-5 py-12 text-center sm:px-6">
            <p className="text-[15px] text-foreground">Nothing listed in this range</p>
            <p className="mx-auto mt-1.5 max-w-[46ch] text-[13.5px] leading-relaxed text-mute">
              Cash outs, deposits and swaps from your keys and links show here once they land.
            </p>
          </div>
        ) : (
          <ActivityList items={view!.recent} />
        )}
      </Card>

      <RelayCsv tier={tier} range={range} />

      {shown && view && (
        <section aria-labelledby="all-time" className="space-y-4 pt-4">
          <div>
            <h2 id="all-time" className="text-[17px] font-medium text-foreground">
              Breakdown
            </h2>
            <p className="mt-1 text-[13.5px] text-mute">Where it came from, by kind and by token are all time. By day follows the range above.</p>
          </div>
          <PartnerBreakdown
            stats={{ ...shown, daily: view.days }}
            days={view.days.length}
            dayTitle={`By day, ${fmtDay(range.from)} to ${fmtDay(range.to)} (UTC)`}
            notMatched={shown.notMatched}
            csv={{ daily: `/api/partners/export?type=daily&tier=${tier}`, transactions: `/api/partners/export?type=transactions&tier=${tier}` }}
          />
          {(shown.feesCharged?.byToken.length ?? 0) > 0 && (
            <Card
              title="Fees charged by token"
              flush
              foot="All time. Each fee is counted once its private payment to you landed, with the amount your user's app reported: a private payment's amount is hidden on chain."
            >
              <div className="overflow-x-auto">
                <table className="tnum w-full text-left text-[14px]">
                  <thead className="border-b border-line bg-surface">
                    <tr>
                      {["Token", "Network", "On", "Fees", "Amount"].map((h) => (
                        <th key={h} className={`px-4 py-3 text-[12.5px] font-medium text-mute sm:px-6 ${h === "Network" ? "max-sm:hidden" : ""}`}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {shown.feesCharged.byToken.map((a) => (
                      <tr key={`${a.chainId}-${a.asset}-${a.kind}`} className="border-b border-line last:border-0">
                        <td className="h-[52px] px-4 text-foreground sm:px-6">
                          {a.symbol}
                          <span className="block text-[12px] text-mute sm:hidden">{partnerNet(a.network as never).label}</span>
                        </td>
                        <td className="px-4 text-soft max-sm:hidden sm:px-6">{partnerNet(a.network as never).label}</td>
                        <td className="px-4 text-soft sm:px-6">{KIND_LABEL[a.kind]}</td>
                        <td className="px-4 text-soft sm:px-6">{fmtInt(a.count)}</td>
                        <td className="px-4 text-foreground sm:px-6">
                          {fmtTokenText(a.amount)}
                          {a.usd != null && <span className="block text-[12px] text-mute">{fmtUsd(a.usd)}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </section>
      )}
    </div>
  );
}
