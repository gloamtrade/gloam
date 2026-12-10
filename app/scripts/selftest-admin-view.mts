/**
 * Self-test: the admin's view helpers (components/admin). The week's change
 * is only shown when both weeks are really there, daily counts land on the
 * right UTC day, big figures keep their sign and size, a donut never shows
 * more than four slices, the mainnet/testnet split of product events
 * gives each side only its own events, the overview's money chart adds days
 * into weeks without losing or making up a dollar, and its table by network
 * puts the most held first.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-admin-view.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { claimSide, splitProduct, weekChange } from "../src/components/admin/data";
import { fmtUsd, fmtUsdBig, fmtUsdShort, lastDays, pctText, utcDay } from "../src/components/admin/format";
import { countPoints, dayPoints, markDays } from "../src/components/admin/series";
import { topSegments } from "../src/components/admin/charts";
import { addCents, byHeld, movedBuckets, movedTotal, rowMoved, type NetworkRow } from "../src/components/admin/AdminCharts";

let checks = 0;
const ok = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  checks++;
};

// weekChange: last 7 full days against the 7 before, today left out
ok(weekChange([]) === null, "no days, no change");
ok(weekChange(Array(14).fill(1)) === null, "14 days is one short: today is left out, so two full weeks need 15");
const flat = Array(15).fill(2);
ok(weekChange(flat) === 0, "the same every day is no change");
const doubled = [...Array(7).fill(1), ...Array(7).fill(2), 100];
ok(weekChange(doubled) === 100, "a week twice the one before is +100%, whatever today holds");
ok(weekChange([...Array(7).fill(0), ...Array(7).fill(5), 0]) === null, "an empty earlier week has no percentage");
ok(weekChange([...Array(7).fill(4), ...Array(7).fill(1), 0]) === -75, "a drop reads negative");
ok(weekChange([9, 9, 9, ...Array(7).fill(1), ...Array(7).fill(1), 0]) === 0, "only the last 15 days count");

// countPoints: one bucket per UTC day, oldest first, ending today
const now = Date.UTC(2026, 10, 10, 15, 0, 0);
const pts = countPoints(
  [now, now - 3_600_000, now - 86_400_000, Date.UTC(2026, 10, 9, 23, 59), Date.UTC(2026, 9, 1)],
  7,
  now,
  ["report", "reports"]
);
ok(pts.length === 7, "seven days");
ok(pts.at(-1)!.value === 2 && pts.at(-1)!.display === "2 reports", "two today");
ok(pts.at(-2)!.value === 2, "two yesterday, the one at 23:59 UTC included");
ok(pts.reduce((a, p) => a + p.value, 0) === 4, "a time outside the window is not counted");
ok(pts[0]!.axis === "4" && pts.at(-1)!.axis === "10", "axis shows the day of the month");
ok(countPoints([now], 3, now, ["entry", "entries"]).at(-1)!.display === "1 entry", "one is singular");
ok(lastDays(3, now).join() === "2026-11-08,2026-11-09,2026-11-10", "lastDays ends today");
ok(utcDay(Date.UTC(2026, 10, 10, 23, 59, 59)) === "2026-11-10", "utcDay is UTC");

// markDays: the days a failure fell on
const days = lastDays(7, now);
ok(markDays(pts, days, [Date.UTC(2026, 10, 8, 3)]).join() === "4", "a failure two days ago marks index 4");
ok(markDays(pts, days, [Date.UTC(2026, 9, 1)]).length === 0, "a failure outside the window marks nothing");

// dayPoints keeps the values as given
const dp = dayPoints([{ day: "2026-11-09", v: 3.5 }], (r) => r.v, fmtUsdShort);
ok(dp[0]!.value === 3.5 && dp[0]!.display === "$3.50" && dp[0]!.label === "Nov 9", "dayPoints carries the value, its words and the day");

// money words
ok(fmtUsdBig(1234.5) === "$1,234.50", "cents under $10k");
ok(fmtUsdBig(71734.12) === "$71,734", "whole dollars to $1M");
ok(fmtUsdBig(2_400_000) === "$2.4M", "compact from $1M");
ok(fmtUsdBig(null) === "Not priced", "no price is said");
ok(fmtUsdBig(0.004) === "<$0.01", "a sliver is not $0.00");
ok(fmtUsdShort(8400) === "$8.4K" && fmtUsdShort(840) === "$840", "short pill dollars");
ok(pctText(1, 300) === "<1%" && pctText(0, 5) === "0%" && pctText(1, 3) === "33%", "shares");

// topSegments: biggest three and the rest as Other, zeros dropped
const segs = topSegments(
  [
    { key: "a", label: "A", value: 5, display: "5" },
    { key: "b", label: "B", value: 0, display: "0" },
    { key: "c", label: "C", value: 9, display: "9" },
    { key: "d", label: "D", value: 1, display: "1" },
    { key: "e", label: "E", value: 2, display: "2" },
    { key: "f", label: "F", value: 3, display: "3" },
  ],
  (v) => String(v)
);
ok(segs.map((s) => s.key).join() === "c,a,f,other", "three biggest, then Other");
ok(segs[3]!.value === 3 && segs[3]!.display === "3", "Other holds the rest");
ok(topSegments([{ key: "x", label: "X", value: 0, display: "0" }], String).length === 0, "nothing to show when all are zero");

// splitProduct: mainnet counts come from the network breakdown, the testnets get the rest
const product = {
  backend: "memory" as const,
  totalEvents: 10,
  counters: { total: 10, app_view: 10 },
  dims: { "app_view|network=robinhood-mainnet": 6, "app_view|network=robinhood": 4 },
  daily: [{ day: "2026-11-09", counters: { app_view: 10, "mainnet:app_view": 6 } }],
  recent: [
    { t: "app_view", path: "/app", ref: null, meta: { network: "robinhood-mainnet" }, ts: 1, ua: null },
    { t: "app_view", path: "/app", ref: null, meta: { network: "robinhood" }, ts: 2, ua: null },
  ],
};
const main = splitProduct(product, "mainnet");
const test = splitProduct(product, "testnet");
ok(main.counters.app_view === 6 && test.counters.app_view === 4, "all-time counts split by network");
ok(main.daily[0]!.counters.app_view === 6 && test.daily[0]!.counters.app_view === 4, "a day after launch splits too");
ok(main.recent.length === 1 && test.recent.length === 1 && main.recent[0]!.ts === 1, "each side's recent events are its own");
ok(main.dims["app_view|network=robinhood-mainnet"] === 6 && !main.dims["app_view|network=robinhood"], "mainnet breakdowns hold mainnet networks only");

// claimSide: a day stored before the split is all testnet
const before = { day: "2026-10-10", link_created: 3, link_opened: 4, link_claimed: 2, claimer_sent: 1 } as never;
ok(claimSide(before, "mainnet").link_created === 0 && claimSide(before, "testnet").link_created === 3, "old days are testnet");

// movedBuckets: the last 30 days one a day, or every day by UTC week (Monday to Sunday)
{
  // Wed 21 Oct 2026 (launch) to Thu 10 Dec 2026: 51 days
  const days = Array.from({ length: 51 }, (_, i) => ({ day: utcDay(Date.UTC(2026, 9, 21) + i * 86_400_000), inUsd: i + 1, outUsd: i % 2 ? 0.5 : 0 }));
  const d30 = movedBuckets(days, "30d");
  ok(d30.length === 30 && d30[0]!.from === "2026-11-11" && d30.at(-1)!.to === "2026-12-10", "30 days is the last 30, one bar a day");
  ok(d30.every((b) => b.from === b.to), "a day's bar covers its own day");
  const weeks = movedBuckets(days, "all");
  ok(weeks[0]!.from === "2026-10-21" && weeks[0]!.to === "2026-10-25", "the first week starts on launch day and ends on Sunday");
  ok(weeks[1]!.from === "2026-10-26" && weeks[1]!.to === "2026-11-01", "the next is Monday to Sunday");
  ok(weeks.at(-1)!.from === "2026-12-07" && weeks.at(-1)!.to === "2026-12-10", "this week runs to today");
  ok(weeks.length === 8, "51 days from a Wednesday fill 8 weeks, the first and last cut short");
  const sum = (xs: { inUsd: number; outUsd: number }[]) => xs.reduce((a, x) => a + x.inUsd + x.outUsd, 0);
  ok(Math.abs(sum(weeks) - sum(days)) < 1e-9, "weeks add up to every day, no dollar lost or added");
  ok(weeks[0]!.inUsd === 1 + 2 + 3 + 4 + 5, "a week's in is its days' in");
  ok(movedBuckets([], "all").length === 0 && movedBuckets([], "30d").length === 0, "no days, no bars");
}

// byHeld: most held first, a pool that can't be read after the rest, then by money moved
{
  const row = (key: string, held: number | null, moved: number): NetworkRow => ({
    key,
    mark: "solana",
    name: key,
    held,
    inUsd: moved,
    outUsd: 0,
    deposits: 0,
    cashouts: 0,
    payments: 0,
    revenue: 0,
  });
  const sorted = [row("a", 10, 0), row("sol", null, 900), row("b", 500, 1), row("sn", null, 1000), row("c", 10, 5)].sort(byHeld).map((r) => r.key);
  ok(sorted.join(",") === "b,c,a,sn,sol", "held first, a tie by money moved, unreadable pools last by money moved");
}

// Cash in and cash out: the overview's two volume figures read the same totals as the network table's Total row
{
  const src = readFileSync(new URL("../src/components/admin/tabs/Overview.tsx", import.meta.url), "utf8");
  ok(/const cashIn = rev \? rev\.depositVolume : null;/.test(src) && /const cashOut = rev \? rev\.cashoutVolume : null;/.test(src), "cash in is deposits, cash out is cash-outs");
  ok(/label: `Cash in, \$\{since\}`, value: cashIn \? fmtUsd\(cashIn\.all\)/.test(src), "the Cash in figure is the all-time deposits, to the cent");
  ok(/label: `Cash out, \$\{since\}`, value: cashOut \? fmtUsd\(cashOut\.all\)/.test(src), "the Cash out figure is the all-time cash-outs, to the cent");
  ok(/inUsd: rev \? rev\.depositVolume\.all : null,\s*outUsd: rev \? rev\.cashoutVolume\.all : null,/.test(src), "the Total row reads the same two totals");
  ok(/Last 30 days \$\{fmtUsd\(w\.d30\)\} · last 24 hours \$\{fmtUsd\(w\.d1\)\}/.test(src), "under each: the last 30 days and the last 24 hours");
  ok(/const moved = cashIn && cashOut \? movedTotal\(cashIn, cashOut\) : null;/.test(src), "money moved is cash in plus cash out");
  ok(/label: `Money moved, \$\{since\}`, value: moved \? fmtUsd\(moved\.all\) : null, sub: recentLine\(moved\)/.test(src), "the Money moved figure, to the cent, with its 30 days and 24 hours");
  const order = ["Money moved", "Cash in", "Cash out", "Held now", "People"].map((l) => src.indexOf(`label: ${l === "Held now" || l === "People" ? `"${l}"` : `\`${l}, `}`));
  ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1]!)), "money moved, cash in, cash out, then held now and people");
  const charts = readFileSync(new URL("../src/components/admin/AdminCharts.tsx", import.meta.url), "utf8");
  ok(/"Held now", "Money moved", "Cash in", "Cash out", "Deposits"/.test(charts), "the table: Money moved, then Cash in and Cash out");
  ok(/<td className=\{cell\}>\{usd\(rowMoved\(f\)\)\}<\/td>\s*<td className=\{cell\}>\{usd\(f\.inUsd\)\}<\/td>\s*<td className=\{cell\}>\{usd\(f\.outUsd\)\}<\/td>/.test(charts), "each row and the total show money moved before cash in and cash out");
  ok(/fmtUsd\(addCents\(h\.inUsd, h\.outUsd\)\)/.test(charts) && /fmtUsd\(addCents\(b\.inUsd, b\.outUsd\)\)/.test(charts), "the chart's tooltip and table add Moved the same way");
  ok(/Cash in, deposits<\/Key>/.test(charts) && /Cash out, cash-outs<\/Key>/.test(charts), "the chart's legend matches");
}

// movedTotal: money moved is exactly the two shown figures added, window by window, to the cent
{
  const usd = (v: number) => fmtUsd(v);
  const cents = (txt: string) => Math.round(Number(txt.replace(/[$,]/g, "")) * 100);
  // under a cent shows as "<$0.01", not a number to add, so those parts are left out of the exact check
  const shown = (v: number) => v === 0 || v >= 0.01;
  const cases: [number, number][] = [
    [17052.86, 17211.64],
    [1.005, 2.005],
    [1.115, 2.675],
    [0.1, 0.2],
    [12278.064999, 12736.614999],
    [0, 0],
    [999999.995, 0.5],
    [0.07, 0.07],
  ];
  for (let i = 0; i < 400; i++) cases.push([Math.round(Math.random() * 1e8) / 1000, Math.round(Math.random() * 1e8) / 1000]);
  for (const [a, b] of cases) {
    if (![a, b, a / 3, b / 7].every(shown)) continue;
    const m = movedTotal({ all: a, d30: b, d1: a / 3 }, { all: b, d30: a, d1: b / 7 });
    ok(cents(usd(m.all)) === cents(usd(a)) + cents(usd(b)), `all: ${usd(a)} + ${usd(b)} shows as ${usd(m.all)}`);
    ok(cents(usd(m.d30)) === cents(usd(b)) + cents(usd(a)), `30 days: ${usd(b)} + ${usd(a)}`);
    ok(cents(usd(m.d1)) === cents(usd(a / 3)) + cents(usd(b / 7)), `24 hours: ${usd(a / 3)} + ${usd(b / 7)}`);
  }
  ok(movedTotal({ all: 17052.86, d30: 1, d1: 0 }, { all: 17211.64, d30: 2, d1: 0 }).all === 34264.5, "the fixture's figures: $34,264.50");
}

// rowMoved: each network row's money moved, and the Total row's, which is exactly the top figure
{
  const cents = (txt: string) => Math.round(Number(txt.replace(/[$,]/g, "")) * 100);
  const fig = (inUsd: number | null, outUsd: number | null) => ({ inUsd, outUsd });
  ok(rowMoved(fig(null, 5)) === null && rowMoved(fig(5, null)) === null, "a row with no dollar price has none");
  ok(rowMoved(fig(0, 0)) === 0, "nothing moved is $0");
  const rows: [number, number][] = [
    [2046.34, 1376.93],
    [12278.064999, 12736.614999],
    [1534.76, 1721.16],
    [852.645, 1032.705],
    [341.06, 344.23],
    [1.005, 1.115],
  ];
  for (let i = 0; i < 300; i++) rows.push([Math.round(Math.random() * 1e8) / 1000, Math.round(Math.random() * 1e8) / 1000]);
  for (const [a, b] of rows) {
    const m = rowMoved(fig(a, b))!;
    ok(cents(fmtUsd(m)) === cents(fmtUsd(a)) + cents(fmtUsd(b)), `row: ${fmtUsd(a)} + ${fmtUsd(b)} shows as ${fmtUsd(m)}`);
  }
  // the Total row reads the same two totals as the top figures, so its money moved is the top figure, to the cent
  for (const [a, b] of rows) {
    const top = movedTotal({ all: a, d30: 0, d1: 0 }, { all: b, d30: 0, d1: 0 }).all;
    ok(rowMoved(fig(a, b)) === top && fmtUsd(rowMoved(fig(a, b))!) === fmtUsd(top), `Total row ${fmtUsd(top)} is the top Money moved`);
  }
  ok(addCents(17052.86, 17211.64) === 34264.5, "the fixture's total: $34,264.50");
  const src = readFileSync(new URL("../src/components/admin/tabs/Overview.tsx", import.meta.url), "utf8");
  ok(/inUsd: rev \? rev\.depositVolume\.all : null,\s*outUsd: rev \? rev\.cashoutVolume\.all : null,/.test(src) && /const cashIn = rev \? rev\.depositVolume : null;/.test(src), "the Total row and the top figures read the same two totals");
}

console.log(`selftest-admin-view: ${checks} checks passed`);
