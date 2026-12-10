"use client";

/**
 * Bridge and swaps, top to bottom: four figures, money bridged and swapped by
 * day, the totals for 30 days and all time, where it came from, the steps
 * people took, every day and the newest requests. Wallets are never shown.
 */
import { relayChainName } from "@/lib/bridge";
import { ArrowUpRight } from "@/components/ui/ArrowUpRight";
import { DayChart } from "../dayChart";
import { agoMs, fmtAmount, fmtDay, fmtUsd, fmtUsdBig, fmtUsdShort, fmtWhen, n } from "../format";
import type { Side } from "../side";
import { BigFigures, DataTable, Note, Notice, Panel, PanelSkeleton } from "../ui";

const RELAY_FUNNEL: [string, string][] = [
  ["bridge_address_created", "Deposit addresses made"],
  ["bridge_arrived", "Bridges that arrived"],
  ["swap_review", "Swaps reviewed"],
  ["swap_submit", "Swaps sent from a wallet"],
  ["swap_success", "Swaps that landed"],
];

const STAGE: Record<"done" | "failed" | "refunded" | "pending", string> = { done: "Done", failed: "Failed", refunded: "Refunded", pending: "In flight" };

/** Money bridged in from other chains, and same-chain swaps of the gas coin. */
export function RelayTab({ side }: { side: Side }) {
  const counters = side.prod.counters;
  const dims = side.prod.dims;
  const relay = side.relay;
  const funnel = RELAY_FUNNEL.map(([k, label]) => [label, <span key="k" className="text-faint">{k}</span>, n(counters[k] ?? 0)]);
  const bySourceEvents = Object.entries(dims)
    .map(([key, v]) => {
      const m = /^(bridge_address_created|bridge_arrived)\|source=(.+)$/.exec(key);
      return m ? { event: m[1]!, source: m[2]!, v } : null;
    })
    .filter((x): x is { event: string; source: string; v: number } => x !== null);
  const sources = [...new Set(bySourceEvents.map((x) => x.source))];
  const eventRows = sources
    .map((src) => {
      const made = bySourceEvents.find((x) => x.source === src && x.event === "bridge_address_created")?.v ?? 0;
      const arrived = bySourceEvents.find((x) => x.source === src && x.event === "bridge_arrived")?.v ?? 0;
      return { src, made, arrived };
    })
    .sort((a, b) => b.arrived - a.arrived || b.made - a.made);

  const live = side.liveRelay;
  const off = relay && "enabled" in relay && !relay.enabled ? relay.reason : null;
  const failed = relay && "error" in relay ? relay.error : null;

  if (!side.data) return <PanelSkeleton label="Reading bridges and swaps" />;

  const funnelPanel = (
    <Panel title="Steps people took" sub="Product events, all time">
      <DataTable headers={["Step", "Event", "Count"]} rows={funnel} minWidth={420} />
      <Note>Counted only for visitors who accepted analytics. They carry the chain and token, never an amount, wallet or transaction.</Note>
    </Panel>
  );

  if (!live) {
    return (
      <>
        <Notice tone={failed ? "danger" : "info"}>
          {failed
            ? `The bridge's record didn't answer: ${failed}`
            : `Volume from the bridge is off. ${off ?? ""} Set RELAY_API_KEY on the server to tag new quotes as gloam.trade and read them back here. Until then, the counts below come from product events and carry no amounts.`}
        </Notice>
        <Panel title="By source chain" sub="Product events, all time">
          <DataTable headers={["Source", "Addresses made", "Arrived"]} rows={eventRows.map((r) => [r.src, n(r.made), n(r.arrived)])} empty="No bridge events yet" minWidth={360} />
        </Panel>
        {funnelPanel}
      </>
    );
  }

  const fees30 = live.last30.bridge.feeUsd + live.last30.swap.feeUsd;
  const feesAll = live.all.bridge.feeUsd + live.all.swap.feeUsd;
  const newest = live.recent.reduce((m, r) => Math.max(m, r.ts), 0);
  const totalsRow = (label: string, t30: { count: number; inUsd: number; feeUsd: number }, tAll: { count: number; inUsd: number; feeUsd: number }) => [
    label,
    n(t30.count),
    fmtUsd(t30.inUsd),
    fmtUsd(t30.feeUsd),
    n(tAll.count),
    fmtUsd(tAll.inUsd),
    fmtUsd(tAll.feeUsd),
  ];
  const sum = (a: { count: number; inUsd: number; feeUsd: number }, b: { count: number; inUsd: number; feeUsd: number }) => ({
    count: a.count + b.count,
    inUsd: a.inUsd + b.inUsd,
    feeUsd: a.feeUsd + b.feeUsd,
  });

  return (
    <>
      {live.historyError ? (
        <Notice tone="danger">
          The bridge&apos;s history didn&apos;t answer ({live.historyError}). These figures are what Gloam has on record so far, so the newest swaps may be missing.
        </Notice>
      ) : live.history === "v2" ? (
        <Notice tone="warn">
          Set RELAY_API_KEY_ID on the server. The history read this page uses is being retired (24 November 2026), and new swaps stop counting here without it.
        </Notice>
      ) : null}

      <BigFigures
        items={[
          { label: "Bridged in, 30 days", value: fmtUsdBig(live.last30.bridge.inUsd), title: fmtUsd(live.last30.bridge.inUsd) },
          { label: "Swapped, 30 days", value: fmtUsdBig(live.last30.swap.inUsd), title: fmtUsd(live.last30.swap.inUsd) },
          { label: "Finished, all time", value: n(live.all.bridge.count + live.all.swap.count) },
          { label: "Bridge fees paid, all time", value: fmtUsdBig(feesAll), title: fmtUsd(feesAll) },
        ]}
      />

      <Panel title="Bridged and swapped by day" sub="Dollars a day, finished requests, last 30 days, UTC">
        <DayChart
          days={live.daily.map((d) => ({
            day: d.day,
            value: d.bridgeUsd + d.swapUsd,
            detail: [
              ["Bridges", `${n(d.bridges)}, ${fmtUsd(d.bridgeUsd)}`],
              ["Swaps", `${n(d.swaps)}, ${fmtUsd(d.swapUsd)}`],
              ["Fees", fmtUsd(d.feeUsd)],
            ],
          }))}
          format={fmtUsd}
          axis={(v) => (v === 0 ? "$0" : fmtUsdShort(v))}
          caption="Dollars bridged and swapped a day, last 30 days"
          empty="No finished bridges or swaps in the last 30 days"
        />
      </Panel>

      <Panel title="Totals" sub="Finished requests: how many, their value and the fees users paid the bridge">
        <DataTable
          headers={["", "Count, 30 days", "Value, 30 days", "Fees, 30 days", "Count, all time", "Value, all time", "Fees, all time"]}
          rows={[
            totalsRow("Bridges", live.last30.bridge, live.all.bridge),
            totalsRow("Swaps", live.last30.swap, live.all.swap),
            totalsRow("Total", sum(live.last30.bridge, live.last30.swap), sum(live.all.bridge, live.all.swap)),
          ]}
          minWidth={820}
          total
        />
        <Note>
          {n(live.pending)} in flight, {n(live.refunded)} refunded and {n(live.failed)} failed, not counted above. Fees are paid by users to the bridge, not
          Gloam revenue: {fmtUsd(fees30)} in 30 days. Valued in dollars by the bridge when each request was made.
          {live.since ? ` Counted since ${fmtWhen(live.since)}.` : " Nothing counted yet."} Older bridges were never tagged, so they can&apos;t be recovered.
          {live.truncated ? " More requests exist than one refresh reads, so totals are a floor." : ""}
        </Note>
      </Panel>

      <Panel title="By source chain" sub="Where finished requests came from">
        <DataTable
          headers={["Source", "Kind", "Finished", "Value", "Fees"]}
          rows={live.bySource.map((r) => [relayChainName(r.chainId), r.kind === "swap" ? "Swap" : "Bridge", n(r.count), fmtUsd(r.inUsd), fmtUsd(r.feeUsd)])}
          empty="Nothing counted yet"
          minWidth={520}
        />
      </Panel>

      {funnelPanel}

      <Panel title="Every day" sub="Days with a finished bridge or swap, last 30 days, newest first">
        <DataTable
          headers={["Day", "Bridges", "Bridged", "Swaps", "Swapped", "Fees"]}
          rows={[...live.daily]
            .reverse()
            .filter((d) => d.bridges + d.swaps > 0)
            .map((d) => [fmtDay(d.day), n(d.bridges), fmtUsd(d.bridgeUsd), n(d.swaps), fmtUsd(d.swapUsd), fmtUsd(d.feeUsd)])}
          empty="No finished bridges or swaps in the last 30 days"
          minWidth={560}
          dense
          label="Every day"
        />
      </Panel>

      <Panel title="Newest requests" sub={`${newest ? `The last one ${agoMs(newest * 1000)}. ` : ""}Wallets are left out on purpose.`}>
        <DataTable
          headers={["Kind", "From", "Sent", "Received", "Status", "Tx", "When"]}
          rows={live.recent.map((r) => [
            r.kind === "swap" ? "Swap" : "Bridge",
            relayChainName(r.fromChainId),
            `${r.inAmount ? fmtAmount(r.inAmount) : ""} ${r.inSymbol}`.trim(),
            `${r.outAmount ? fmtAmount(r.outAmount) : ""} ${r.outSymbol}`.trim(),
            <span key="s" className={r.stage === "failed" || r.stage === "refunded" ? "text-danger" : r.stage === "done" ? "text-foreground" : "text-mute"}>
              {STAGE[r.stage]}
            </span>,
            r.tx ? (
              <a key="t" href={`https://relay.link/transaction/${r.tx}`} target="_blank" rel="noreferrer" className="text-mute transition-colors hover:text-foreground">
                {r.tx.slice(0, 10)}… <ArrowUpRight />
              </a>
            ) : (
              ""
            ),
            fmtWhen(r.ts),
          ])}
          empty="No requests yet"
          minWidth={760}
          dense
          label="Newest requests"
        />
      </Panel>
    </>
  );
}
