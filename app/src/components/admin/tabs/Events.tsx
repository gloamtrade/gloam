"use client";

/**
 * Product events, top to bottom: three figures, events by day, every kind of
 * event counted, the breakdowns and the newest events.
 */
import { MAINNET_DAY, NEW_EVENTS, dimValue, metaText } from "../data";
import { DayChart } from "../dayChart";
import { agoMs, fmtDay, n } from "../format";
import type { Side } from "../side";
import { BigFigures, DataTable, Note, Panel, PanelSkeleton } from "../ui";

const failedIn = (counters: Record<string, number>) => Object.entries(counters).reduce((a, [k, v]) => a + (/_failed$/.test(k) ? v : 0), 0);

export function EventsTab({ side }: { side: Side }) {
  const { isMain, prod, breakdowns } = side;
  if (!side.data) return <PanelSkeleton label="Reading product events" />;

  const counters = Object.entries(prod.counters).sort((a, b) => b[1] - a[1]);
  const backend = side.data.product?.backend;
  const days = prod.daily.filter((d) => !isMain || d.day >= MAINNET_DAY);
  const perDay = days.map((d) => ({ day: d.day, total: Object.values(d.counters).reduce((a, b) => a + b, 0), failed: failedIn(d.counters) }));
  const windowTotal = perDay.reduce((a, d) => a + d.total, 0);
  const windowFailed = perDay.reduce((a, d) => a + d.failed, 0);
  const newest = prod.recent.reduce((m, e) => Math.max(m, e.ts), 0);
  const span = `${n(days.length)} ${days.length === 1 ? "day" : "days"}`;

  return (
    <>
      <BigFigures
        items={[
          { label: isMain ? "Events, since launch" : "Events, all time", value: n(prod.total) },
          { label: `Last ${span}`, value: n(windowTotal) },
          { label: `Failed, last ${span}`, value: n(windowFailed) },
        ]}
      />

      <Panel title="Events by day" sub={`Every event a day, last ${span}, UTC${newest ? `. The newest ${agoMs(newest)}` : ""}`}>
        <DayChart
          days={perDay.map((d) => ({ day: d.day, value: d.total, detail: [["Failed", n(d.failed)]] }))}
          format={(v) => `${n(v)} ${v === 1 ? "event" : "events"}`}
          axis={n}
          whole
          caption={`Product events a day, last ${span}`}
          empty="No events in these days"
          table={{ headers: ["Day", "Events", "Failed"], rows: [...perDay].reverse().map((d) => [fmtDay(d.day), n(d.total), n(d.failed)]) }}
        />
      </Panel>

      <Panel title="Every event" sub={`${n(counters.length)} kinds, ${n(prod.total)} events, ${isMain ? "mainnet" : "testnets"}, most first`}>
        <DataTable
          headers={["Event", "Count"]}
          rows={counters.map(([k, v]) => [
            <span key="k" title={k}>
              {k}
              {NEW_EVENTS.includes(k) && <span className="ml-2 text-[11px] text-faint">new</span>}
            </span>,
            n(v),
          ])}
          empty="No events yet"
          minWidth={360}
          dense
          label="Every event"
        />
        <Note>
          {isMain
            ? "Events from mainnet only, counted for visitors who accepted analytics. Every event has carried its network since mainnet opened on 21 Oct 2026; per-day and per-field counts are split from that evening."
            : "Events from the testnets, counted for visitors who accepted analytics. Events from before networks were tagged (21 Oct 2026) count here."}{" "}
          An event whose name ends in _failed is a failure.
        </Note>
      </Panel>

      <Panel title="Breakdowns" sub="Kinds, networks and yes or no fields only. Events never carry amounts, names, addresses, labels, notes or proofs.">
        <DataTable
          headers={["Event", "Field", "Value", "Count"]}
          rows={breakdowns.flatMap((g) => g.list.map((r) => [g.event, r.field, dimValue(r.field, r.value), n(r.v)]))}
          empty="No breakdowns yet. They fill in as new events arrive."
          minWidth={560}
          dense
          label="Breakdowns"
        />
      </Panel>

      <Panel title="Newest events" sub="The latest events, newest first">
        <DataTable
          headers={["Event", "Path", "Details", "Time"]}
          rows={prod.recent.map((ev) => [ev.t, ev.path ?? "None", metaText(ev.meta), new Date(ev.ts).toLocaleString("en-US")])}
          empty={isMain ? "No mainnet events among the latest ones" : "No testnet events among the latest ones"}
          minWidth={720}
          wrap={[2]}
          dense
          label="Newest events"
        />
      </Panel>

      {backend === "memory" && (
        <Note>
          Events are kept in memory, so they reset on each deploy. Set <code className="rounded-md bg-surface px-1.5 py-0.5 text-foreground">UPSTASH_REDIS_REST_*</code> and
          redeploy for durable counts.
        </Note>
      )}
    </>
  );
}
