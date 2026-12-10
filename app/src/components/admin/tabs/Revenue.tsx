"use client";

/**
 * Revenue, top to bottom: four figures, revenue by day, revenue by source in
 * each window, volume and wallets in each window, the fees by asset, $GLOAM's
 * creator fees (not revenue) and every day as a table.
 */
import { shortAddress } from "@/lib/chain";
import { getNetwork } from "@/lib/networks";
import type { NetworkMetrics, Windowed } from "@/lib/onchainMetrics";
import { STARKNET_ADMIN_ON } from "@/lib/starknetPrivacy/metrics";
import { ArrowUpRight } from "@/components/ui/ArrowUpRight";
import { adminName, flowPricing, notInDollars } from "../data";
import { DayChart } from "../dayChart";
import { fmtAmount, fmtDay, fmtEth, fmtUsd, fmtUsdBig, fmtUsdShort, n } from "../format";
import { sideRevenueDays, type Side } from "../side";
import { BigFigures, DataTable, Note, Panel, PanelSkeleton } from "../ui";

const strong = (text: string) => (
  <span key="t" className="font-medium text-foreground">
    {text}
  </span>
);

export function RevenueTab({ side, bridgeFeeBps }: { side: Side; bridgeFeeBps: number | null }) {
  const { oc, nets, revenue, rev, creator, isMain, data } = side;
  if (!oc || !rev || !revenue) {
    // still reading, or read before revenue was kept: the shell says which
    return data ? (
      <Note>{isMain ? "Revenue" : "Fees"} appear after the next chain read. Press Refresh above.</Note>
    ) : (
      <PanelSkeleton label={`Reading ${isMain ? "revenue" : "fees"}`} />
    );
  }
  // Starknet's fees are in the totals; its own row says what they are, the cash-out row keeps the vaults' alone.
  const sn = STARKNET_ADMIN_ON ? side.starknet : null;
  const snFees = sn?.revenue.fees ?? { d1: 0, d7: 0, d30: 0, all: 0 };
  const noPrice = notInDollars(nets, (m) => adminName(getNetwork(m.key)));
  const word = isMain ? "Revenue" : "Fees";
  const since = isMain ? "Since launch" : "All time";
  const creatorErr = isMain ? (oc.creator && !("earnedEth" in oc.creator) ? oc.creator.error : (creator?.error ?? null)) : null;
  const bpsOf = (m: NetworkMetrics) => m.revenue?.feeBps;
  const feeLine = nets
    .map((m) => `${adminName(getNetwork(m.key))} ${bpsOf(m) == null ? "unknown" : `${((bpsOf(m) ?? 0) / 100).toFixed(2)}%`}`)
    .join(", ");
  const w = (v: Windowed | null | undefined, k: keyof Windowed) => (v ? fmtUsd(v[k]) : "Unknown");
  const days = sideRevenueDays(side);
  const daily = days
    .map((d) => {
      const c = creator?.daily.find((x) => x.day === d.day);
      return { ...d, creatorUsd: c?.usd ?? null, creatorEth: c?.eth ?? 0 };
    })
    .reverse();
  const range = days.length < 30 && isMain ? "since launch" : "last 30 days";
  const windows = (v: Windowed, fmt: (x: number) => string = fmtUsd) => [fmt(v.d1), fmt(v.d7), fmt(v.d30), fmt(v.all)];

  const feesByAsset = (
    <Panel title="Cash-out fees by asset" sub={`Fee now: ${feeLine || "no vault read"}`}>
      <DataTable
        headers={["Network", "Asset", "Earned", "USD", "Cash-outs", "Waiting", "Collected"]}
        rows={[
          ...nets.flatMap((m) =>
            (m.revenue?.feeRows ?? []).map((r) => [adminName(getNetwork(m.key)), r.symbol, fmtAmount(r.earned), fmtUsd(r.earnedUsd), n(r.count), r.owed == null ? "Unknown" : fmtAmount(r.owed), fmtAmount(r.collected)])
          ),
          ...(sn?.revenue.feeRows ?? []).map((r) => [sn!.label, r.symbol, fmtAmount(r.earned), fmtUsd(r.earnedUsd), n(r.count), "None", fmtAmount(r.collected)]),
        ]}
        empty="No cash-out fees yet"
        minWidth={600}
      />
      <Note>
        Waiting fees sit in the vault until someone calls collectFees(asset), which sends them to the fee recipient
        {nets[0]?.revenue?.feeRecipient ? ` ${shortAddress(nets[0].revenue.feeRecipient, 4)}` : ""}. Anyone can call it; the destination is fixed.
        {sn
          ? ` On ${sn.label} Gloam's relay is paid at once, on every add, private payment and cash-out and on money moved in or out of the chain, so nothing waits; its count is transactions that paid a fee.`
          : ""}
      </Note>
    </Panel>
  );

  return (
    <>
      <BigFigures
        items={[
          { label: isMain ? "Revenue, since launch" : "Fees, all time", value: fmtUsdBig(revenue.total.all), title: fmtUsd(revenue.total.all) },
          { label: `${word}, last 30 days`, value: fmtUsdBig(revenue.total.d30), title: fmtUsd(revenue.total.d30) },
          { label: "Waiting to collect", value: fmtUsdBig(rev.owedUsd), title: fmtUsd(rev.owedUsd) },
          { label: "Active wallets, 30 days", value: n(rev.users.d30) },
        ]}
      />

      <Panel title={`${word} by day`} sub={`Cash-out fees a day, ${range}, UTC`}>
        <DayChart
          days={days.map((d) => ({
            day: d.day,
            value: d.feesUsd,
            detail: [
              ["Deposits", fmtUsd(d.depositUsd)],
              ["Cash-outs", fmtUsd(d.cashoutUsd)],
              ["Transactions", n(d.txs)],
            ],
          }))}
          format={fmtUsd}
          axis={(v) => (v === 0 ? "$0" : fmtUsdShort(v))}
          caption={`${word} a day in dollars, ${range}`}
          empty={isMain ? "No fees since launch yet" : "No fees yet"}
        />
      </Panel>

      <Panel title="By source" sub="Windows end now: the last 24 hours, 7 days and 30 days">
        <DataTable
          headers={["Source", "24 hours", "7 days", "30 days", since, "How it is counted"]}
          rows={[
            [
              "Cash-out fees",
              fmtUsd(rev.fees.d1 - snFees.d1),
              fmtUsd(rev.fees.d7 - snFees.d7),
              fmtUsd(rev.fees.d30 - snFees.d30),
              fmtUsd(rev.fees.all - snFees.all),
              `Kept by the ${isMain ? "mainnet" : "testnet"} vaults on each cash-out (${feeLine || "no vault read"})`,
            ],
            ...(sn
              ? [
                  [
                    `${sn.label} relay fees`,
                    ...windows(snFees),
                    "Paid to Gloam's relay as charged: a flat fee on each add, private payment and cash-out, and on money moved in or out of the chain",
                  ],
                ]
              : []),
            ...(isMain
              ? [
                  [
                    "Bridge fee",
                    "",
                    "",
                    "",
                    "",
                    bridgeFeeBps ? `On, ${(bridgeFeeBps / 100).toFixed(2)}%. Paid out by the bridge, not read here` : "Off. Bridging and swaps charge nothing on top",
                  ],
                  ["Partner interface fees", "", "", "", "", "Paid by users to partners, not Gloam revenue. On the Partners tab"],
                ]
              : []),
            [strong("Total"), ...windows(revenue.total), ""],
          ]}
          minWidth={860}
          wrap={[5]}
          total
        />
        <Note>
          {isMain
            ? "Mainnet only, counted from the mainnet launch (21 Oct 2026, 13:00 UTC). "
            : "Testnet fees from testing are not revenue. "}
          {flowPricing(oc, isMain, rev.atToday)}
          {isMain && oc.prices.flowsAtTime ? ". Fees waiting to collect are at today's prices" : ""}
          {noPrice ? `. Not in dollars: ${noPrice}` : ""}.
        </Note>
      </Panel>

      <Panel title="Volume and wallets" sub="Deposits and cash-outs in dollars, and wallets that deposited or received a cash-out">
        <DataTable
          headers={["", "24 hours", "7 days", "30 days", since]}
          rows={[
            ["Deposits", ...windows(rev.depositVolume)],
            ["Cash-outs", ...windows(rev.cashoutVolume)],
            ["Active wallets", ...windows(rev.users, n)],
          ]}
          minWidth={560}
        />
      </Panel>

      {feesByAsset}

      {isMain && (
        <Panel title="$GLOAM creator fees" sub="Trading fees on the token's launchpad, Orynth. Not protocol revenue.">
          {creator ? (
            <>
              <DataTable
                headers={["", "ETH", "USD now"]}
                rows={[
                  [
                    "Earned since mainnet launch",
                    creator.sinceLaunchEth == null ? "Not read yet" : fmtEth(creator.sinceLaunchEth),
                    creator.sinceLaunchUsd == null ? "" : fmtUsd(creator.sinceLaunchUsd),
                  ],
                  ["Earned since the token launched", fmtEth(creator.earnedEth.all), w(creator.earnedUsd, "all")],
                  ["Claimed", fmtEth(creator.claimedEth), oc.prices.ethUsd ? fmtUsd(creator.claimedEth * oc.prices.ethUsd) : "Unknown"],
                  ["Waiting to claim", fmtEth(creator.unclaimedEth), oc.prices.ethUsd ? fmtUsd(creator.unclaimedEth * oc.prices.ethUsd) : "Unknown"],
                  ["Trades that paid a share", n(creator.trades), ""],
                ]}
                minWidth={420}
              />
              <Note>
                The token&apos;s 1% creator share of trades on Orynth, which goes to the creator wallet. It is real money, but it comes from trading $GLOAM,
                not from people using Gloam. Read from the Orynth fee vault{" "}
                <a
                  href={getNetwork("robinhood-mainnet").explorerAddress(creator.vault)}
                  target="_blank"
                  rel="noreferrer"
                  className="text-mute transition-colors hover:text-foreground"
                >
                  {shortAddress(creator.vault, 4)} <ArrowUpRight />
                </a>{" "}
                for the creator wallet {shortAddress(creator.creator, 4)}.
                {creator.catchingUp ? " Still reading its history; the next refresh continues." : ""}
                {creatorErr ? ` The last read failed (${creatorErr}); showing what was read before.` : ""}
              </Note>
            </>
          ) : (
            <p className="text-[14px] text-mute">{creatorErr ?? "Not read yet. Creator fees are read once Robinhood Chain mainnet is live."}</p>
          )}
        </Panel>
      )}

      <Panel title="Every day" sub={`${range[0]!.toUpperCase()}${range.slice(1)}, UTC days, newest first`}>
        <DataTable
          headers={
            isMain
              ? ["Day", "Revenue", "Deposits", "Cash-outs", "Transactions", "Active wallets", "Creator fees, not revenue"]
              : ["Day", "Cash-out fees", "Deposits", "Cash-outs", "Transactions", "Active wallets"]
          }
          rows={daily.map((d) =>
            isMain
              ? [
                  fmtDay(d.day),
                  fmtUsd(d.feesUsd),
                  fmtUsd(d.depositUsd),
                  fmtUsd(d.cashoutUsd),
                  n(d.txs),
                  n(d.wallets),
                  d.creatorUsd == null ? fmtEth(d.creatorEth) : fmtUsd(d.creatorUsd),
                ]
              : [fmtDay(d.day), fmtUsd(d.feesUsd), fmtUsd(d.depositUsd), fmtUsd(d.cashoutUsd), n(d.txs), n(d.wallets)]
          )}
          empty="No days yet"
          minWidth={isMain ? 820 : 620}
          dense
          label="Every day"
        />
        <Note>
          {isMain ? "Mainnet only, from the launch at 13:00 UTC on 21 Oct" : "Testnets only"}. Revenue is cash-out fees, a private swap&apos;s included
          {sn ? `, and the fees ${sn.label}'s relay was paid` : ""}. Deposits and cash-outs are dollar volume; transactions count deposits, private transfers,
          cash-outs and private swaps (one each).
          {isMain
            ? ` Creator fees on launch day include trades from before 13:00, and are placed in days by block${
                oc.prices.flowsAtTime ? "; each day's are priced at that day's average ETH price" : ""
              }.`
            : ""}
        </Note>
      </Panel>
    </>
  );
}
