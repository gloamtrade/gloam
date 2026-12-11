"use client";

/**
 * The overview, top to bottom: money moved, cash in and cash out (shielded
 * volume), then held now, people and revenue; money moved in against out; one row per network
 * and the latest vault activity. Everything else sits in the other tabs, and
 * the rest of the detail under "More figures", closed.
 */
import { useState, type ReactNode } from "react";
import { getNetwork, solanaSlot } from "@/lib/networks";
import { SOLANA_RINGS_ENABLED } from "@/lib/solanaRings/config";
import { solAccountUrl, solDeposited, type SolanaMetrics } from "@/lib/solanaRings/metrics";
import { snAccountUrl, snDeposited, STARKNET_ADMIN_ON, type StarknetMetrics } from "@/lib/starknetPrivacy/metrics";
import { shortAddress } from "@/lib/chain";
import { HowItWorks } from "@/components/ui/HowItWorks";
import { ArrowUpRight } from "@/components/ui/ArrowUpRight";
import { MovedChart, NetworkTable, RecentActivity, byHeld, movedBuckets, movedTotal, type MovedRange, type NetworkFigures, type NetworkRow } from "../AdminCharts";
import { MAINNET_DAY, adminName, flowPricing, type Tab } from "../data";
import { fmtAmount, fmtDay, fmtUsd, fmtUsdBig, fmtWhen, n } from "../format";
import { sideMoneyDays, type Side } from "../side";
import { BarChart, DataTable, Note, Notice, Panel } from "../ui";
import { PeopleOff } from "./Wallets";

type Go = (t: Tab) => void;

type Figure = {
  label: string;
  value: string | null;
  title?: string;
  /** A small line under the numeral, such as the last 30 days. */
  sub?: string | null;
};

/**
 * The headline figures: a small label, a big light numeral, and at most one
 * small line under it. Six of them: one a row on a phone, two a row from sm,
 * and from xl two even rows of three (money moved, cash in, cash out; held
 * now, people, revenue).
 */
function Figures({ items }: { items: Figure[] }) {
  return (
    <section
      aria-label="Headline figures"
      className="grid grid-cols-1 gap-px overflow-hidden rounded-[18px] border border-line bg-line shadow-card sm:grid-cols-2 xl:grid-cols-3"
    >
      {items.map((f) => (
        <div key={f.label} className="min-w-0 bg-panel px-5 py-6 sm:px-6 sm:py-7">
          <p className="text-[13px] leading-snug text-mute">{f.label}</p>
          {f.value == null ? (
            <span role="status" aria-label={`${f.label}: loading`} className="gl-skeleton mt-4 block h-[40px] w-36" />
          ) : (
            <p title={f.title} className="tnum mt-3 truncate text-[38px] font-light leading-none tracking-[-0.035em] text-foreground sm:text-[40px] xl:text-[44px]">
              {f.value}
            </p>
          )}
          {f.sub !== undefined &&
            (f.sub == null ? (
              <span aria-hidden className="gl-skeleton mt-3 block h-[14px] w-48" />
            ) : (
              <p className="tnum mt-3 text-[13px] leading-snug text-mute">{f.sub}</p>
            ))}
        </div>
      ))}
    </section>
  );
}

/** "Last 30 days $1,204.50 · last 24 hours $80.00": the recent part of a volume, at a glance. */
function recentLine(w: { d30: number; d1: number } | null): string | null {
  return w ? `Last 30 days ${fmtUsd(w.d30)} · last 24 hours ${fmtUsd(w.d1)}` : null;
}

/** 30 days or all: the chart's range. */
function RangeSwitch({ value, onChange }: { value: MovedRange; onChange: (r: MovedRange) => void }) {
  return (
    <div role="radiogroup" aria-label="Range" className="inline-flex rounded-full bg-surface-2 p-1 text-[12.5px]">
      {(
        [
          ["30d", "30 days"],
          ["all", "All"],
        ] as const
      ).map(([id, label]) => (
        <button
          key={id}
          type="button"
          role="radio"
          aria-checked={value === id}
          onClick={() => onChange(id)}
          className={`inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3.5 transition-colors ${
            value === id ? "bg-panel font-medium text-foreground shadow-card" : "text-mute hover:text-foreground"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** "Nov 23, 2026": the day wallet adds on Solana started being counted. */
function sinceDay(ts: number | null): string | null {
  return ts ? new Date(ts * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : null;
}

/** What the notes say about Solana's figures, once, in plain words. */
function solanaNote(sol: SolanaMetrics): string {
  const since = sinceDay(sol.addsSince);
  return ` ${sol.label}: deposits are money added from a wallet plus money brought in from another chain by a Gloam private account. Adds Gloam's relay paid the fee for are read from its history; adds a wallet paid for itself are counted ${since ? `since ${since}` : "from the day this shipped"}, nothing before, since the chain can't tell them from another app's. Private payments are counted per transaction. Net in is everything put in, less everything taken out, fees included: what Gloam's users hold there sits in a pool shared with other apps, so it can't be read, and it is not in the held totals. ${sol.revenue.feeBps ? `Revenue is the ${sol.revenue.feeBps / 100}% fee each cash out sends Gloam's treasury right after it. Gloam's own money (what the treasury adds, and a cash out to the treasury, which pays no fee) is in net in only.` : `Gloam charges no fee on ${sol.label}.`}`;
}

/** What the notes say about Starknet's figures, once, in plain words. */
function starknetNote(sn: StarknetMetrics): string {
  return ` ${sn.label}: read from the history of Gloam's relay, which sends every pool transaction there, from its first. Deposits are money a private account put into the pool, a bring-in when Circle minted it there from another chain first. Private payments are counted per transaction. A cash-out to another chain through Circle counts the amount burned for it, with no wallet. Fees are what the relay was paid, as charged. Net in is put in, less taken out (cash-outs and the fees inside the proofs): what Gloam's users hold there sits in a pool every Starknet app shares, so it can't be read, and it is not in the held totals.`;
}

export function OverviewTab({ side }: { side: Side; go: Go }) {
  const { agg, rev, revenue, oc, nets, nameOf, isMain, money, noPrice, heldNoPrice, data } = side;
  const sol = SOLANA_RINGS_ENABLED ? side.solana : null;
  const sn = STARKNET_ADMIN_ON ? side.starknet : null;
  const [range, setRange] = useState<MovedRange>("30d");

  // moves from an old vault to its network's new one: left out of every figure (lib/onchainMetrics mergedView)
  const moves = nets.reduce((a, m) => a + (m.moves ?? 0), 0);
  const since = isMain ? "since launch" : "all time";
  const people = data?.people?.[side.env];
  // Shielded volume: deposits in and cash-outs out, both vaults of a network together, moves left out.
  // The same numbers as the network table's Total row.
  const cashIn = rev ? rev.depositVolume : null;
  const cashOut = rev ? rev.cashoutVolume : null;
  // Money moved is the two added to the cent, so it is always exactly what Cash in and Cash out show.
  const moved = cashIn && cashOut ? movedTotal(cashIn, cashOut) : null;

  const moneyDays = sideMoneyDays(side).map((d) => ({ day: d.day, inUsd: d.depositUsd, outUsd: d.cashoutUsd }));
  const buckets = movedBuckets(moneyDays, range);
  const firstDay = moneyDays[0]?.day;
  const rangeSub =
    range === "30d"
      ? "Cash in and cash out by day, last 30 days, UTC"
      : isMain && firstDay === MAINNET_DAY
        ? `Cash in and cash out by week, since launch on ${fmtDay(MAINNET_DAY)}, UTC weeks from Monday`
        : `Cash in and cash out by week${firstDay ? ` from ${fmtDay(firstDay)}` : ""}, UTC weeks from Monday`;

  // One row per network, both vaults of a network that moved counted together; Solana and Starknet where they are read.
  const evmRows: NetworkRow[] = nets.map((m) => ({
    key: m.key,
    mark: getNetwork(m.key),
    name: nameOf(m),
    held: m.heldUsd,
    inUsd: m.revenue ? m.revenue.depositVolume.all : null,
    outUsd: m.revenue ? m.revenue.cashoutVolume.all : null,
    deposits: m.deposits,
    cashouts: m.cashouts,
    payments: m.transfers,
    revenue: m.revenue ? m.revenue.fees.all : null,
  }));
  const sideRows: NetworkRow[] = [...(sol ? [sol] : []), ...(sn ? [sn] : [])].map((x) => ({
    key: x.key,
    mark: x.key,
    name: x.label,
    held: null,
    inUsd: x.revenue.depositVolume.all,
    outUsd: x.revenue.cashoutVolume.all,
    deposits: x.deposits,
    cashouts: x.cashouts,
    payments: x.transfers,
    revenue: x.revenue.fees.all,
  }));
  const rows = [...evmRows, ...sideRows].sort(byHeld);
  const total: NetworkFigures | null = agg
    ? {
        held: agg.heldUsd,
        inUsd: rev ? rev.depositVolume.all : null,
        outUsd: rev ? rev.cashoutVolume.all : null,
        deposits: agg.deposits,
        cashouts: agg.cashouts,
        payments: agg.transfers,
        revenue: rev ? rev.fees.all : null,
      }
    : null;

  return (
    <>
      {data?.people && !data.people.configured && <PeopleOff />}
      {data?.people?.error && <Notice tone="danger">{data.people.error}</Notice>}

      <Figures
        items={[
          { label: `Money moved, ${since}`, value: moved ? fmtUsd(moved.all) : null, sub: recentLine(moved) },
          { label: `Cash in, ${since}`, value: cashIn ? fmtUsd(cashIn.all) : null, sub: recentLine(cashIn) },
          { label: `Cash out, ${since}`, value: cashOut ? fmtUsd(cashOut.all) : null, sub: recentLine(cashOut) },
          { label: "Held now", value: agg ? fmtUsdBig(agg.heldUsd) : null, title: agg ? fmtUsd(agg.heldUsd) : undefined },
          { label: "People", value: !data ? null : people ? n(people.all) : "Not counted" },
          {
            label: isMain ? "Revenue, since launch" : "Testnet fees, all time",
            value: revenue ? fmtUsdBig(revenue.total.all) : null,
            title: revenue ? fmtUsd(revenue.total.all) : undefined,
          },
        ]}
      />

      <Panel title="Money moved" sub={rangeSub} action={<RangeSwitch value={range} onChange={setRange} />}>
        {rev ? (
          <MovedChart
            buckets={buckets}
            caption={`Cash in and cash out by ${range === "30d" ? "day, last 30 days" : "week"}, in dollars, ${money}`}
            empty={range === "30d" ? "Nothing moved in the last 30 days" : "Nothing moved yet"}
          />
        ) : (
          <div role="status" aria-label="Reading the chains" className="gl-skeleton h-[300px] rounded-[12px]" />
        )}
        <Note>
          Cash in is deposits into the vaults, cash out is cash-outs from them. {oc ? flowPricing(oc, isMain, rev?.atToday) : "Priced once the chains are read"}
          {noPrice ? `. Not in dollars: ${noPrice}` : ""}. Private payment amounts stay hidden and a private swap stays inside the vault, so neither is in it.
        </Note>
      </Panel>

      <Panel title="By network" sub="Old and new vaults together, most held first">
        {agg ? (
          <NetworkTable rows={rows} total={total} empty={isMain ? "No mainnet vault read yet" : "No testnet vault read yet"} />
        ) : (
          <div role="status" aria-label="Reading the chains" className="gl-skeleton h-[240px] rounded-[14px]" />
        )}
        <Note>
          Held now is at today&apos;s prices{heldNoPrice ? `; ${heldNoPrice} have no dollar price and are left out` : ""}. Money moved, cash in, cash out and revenue are{" "}
          {since}, priced as in the chart. Money moved is cash in plus cash out; revenue is the vaults&apos; cash-out fees
          {sn ? ` and what ${sn.label}'s relay was paid` : ""}. A network that moved to its post-quantum vault counts its old vault with it
          {moves ? `; the ${n(moves)} ${moves === 1 ? "move" : "moves"} from old to new are not deposits or cash-outs` : ""}.
          {sol || sn ? ` ${[sol?.label, sn?.label].filter(Boolean).join(" and ")} keep money in a pool shared with other apps, so what Gloam's users hold there can't be read.` : ""}
        </Note>
      </Panel>

      <Panel title="Recent activity" sub="The newest vault transactions. Private payments carry no public amount.">
        {oc ? (
          <RecentActivity rows={side.recentTx} name={adminName} solanaName={sol?.label} starknetName={sn?.label} />
        ) : (
          <div role="status" aria-label="Reading the chains" className="gl-skeleton h-[200px] rounded-[14px]" />
        )}
      </Panel>

      <MoreFigures side={side} sol={sol} sn={sn} moves={moves} />
    </>
  );
}

/**
 * The detail behind the figures, closed until asked for: claim links, the
 * funnel, the last 14 days, what each vault holds by asset and every network
 * figure with its vault addresses.
 */
function MoreFigures({ side, sol, sn, moves }: { side: Side; sol: SolanaMetrics | null; sn: StarknetMetrics | null; moves: number }) {
  const { agg, oc, nets, nameOf, isMain, money, claim, funnel, days, peopleByDay, heldNoPrice } = side;
  // Solana's column sits right after Base and Starknet's right after it, as in the network menu.
  const solAt = sol ? solanaSlot(nets.map((m) => m.key)) : nets.length;
  const sides: (SolanaMetrics | StarknetMetrics)[] = [...(sol ? [sol] : []), ...(sn ? [sn] : [])];
  const byNetwork = (
    f: (m: (typeof nets)[number]) => ReactNode,
    total: (c: NonNullable<typeof agg>) => ReactNode,
    solCell: (s: SolanaMetrics | StarknetMetrics) => ReactNode = () => ""
  ): ReactNode[] => [
    ...nets.slice(0, solAt).map((m) => f(m)),
    ...sides.map((x) => solCell(x)),
    ...nets.slice(solAt).map((m) => f(m)),
    agg ? total(agg) : "",
  ];
  const columns = [...nets.slice(0, solAt).map(nameOf), ...sides.map((x) => x.label), ...nets.slice(solAt).map(nameOf)];
  const link = (href: string, text: ReactNode, key: string) => (
    <a key={key} href={href} target="_blank" rel="noreferrer" className="text-mute transition-colors hover:text-foreground">
      {text} <ArrowUpRight />
    </a>
  );

  return (
    <details className="group pt-4">
      <summary className="flex w-fit cursor-pointer list-none items-baseline gap-3 [&::-webkit-details-marker]:hidden">
        <span className="text-[15px] font-medium tracking-[-0.005em] text-foreground">More figures</span>
        <span className="text-[13px] text-mute group-open:hidden">Claim links, the funnel, the last 14 days, held by asset and every network figure</span>
        <span className="hidden text-[13px] text-mute group-open:inline">Hide</span>
      </summary>
      <div className="mt-4 space-y-4">
        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
          <Panel title="Claim links, last 14 days" sub={claim.mixed ? "Launch day before counting by network is listed apart" : "Totals only, counted without cookies or ids"}>
            <BarChart rows={claim.steps} />
            {claim.mixed && (
              <Note>
                Launch day before counting by network: {n(claim.mixed.link_created)} made, {n(claim.mixed.link_claimed)} claimed, either network, not added here.
              </Note>
            )}
            <HowItWorks
              title="How claim links are counted"
              items={[
                "Totals only, counted without cookies or ids.",
                "Claimed can run ahead of made: claims count every claim link or code, while made counts only links made in this app whose payment landed (payroll links since 21 Oct; codes from the SDK, agents or before 13 Oct are not counted).",
                "Opened counts each link once per browser, so a link opened in a chat app and again in a wallet counts twice.",
                "Counting by network started on launch day at 17:43 UTC; launch-day counts from before that could be either network, so they are listed apart and not added to either total.",
                "Everything before launch day is Testnet.",
              ]}
            />
          </Panel>
          <Panel title="Funnel" sub="Event counts, not unique people, except first deposits">
            <BarChart rows={funnel} />
            <Note>First deposits are unique wallets read from the chain. Recording demo sessions are not counted.</Note>
          </Panel>
        </div>

        <Panel title="Claim links by day" sub="UTC days, newest first">
          <DataTable
            headers={["Day", "Made", "Opened", "Claimed", "Claimer paid"]}
            rows={claim.rows.map((d) => [
              d.label ? (
                <span key="d" className="text-mute">
                  {fmtDay(d.day)}, {d.label}
                </span>
              ) : (
                fmtDay(d.day)
              ),
              n(d.link_created),
              n(d.link_opened),
              n(d.link_claimed),
              n(d.claimer_sent),
            ])}
            empty="No claim links yet"
            minWidth={420}
            dense
          />
        </Panel>

        <Panel title="Last 14 days" sub="UTC days, newest first">
          <DataTable
            headers={["Day", "People", "Active wallets", "Deposits", "Transfers", "Cash-outs", "App views", "Connects", "Proofs"]}
            rows={days.map((d) => [
              fmtDay(d.day),
              peopleByDay.has(d.day) ? n(peopleByDay.get(d.day)) : "",
              n(d.chain?.activeWallets),
              n(d.chain?.deposits),
              n(d.chain?.transfers),
              n(d.chain?.cashouts),
              n(d.ev.app_view),
              n(d.ev.wallet_connect),
              n(d.ev.proof_created),
            ])}
            empty="No days yet"
            minWidth={680}
            dense
          />
          <Note>People are different wallets that connected, claimed, deposited or used the app that day. Active wallets deposited or received a cash-out that day.</Note>
        </Panel>

        <Panel title="Held by asset" sub="What each network's vaults hold now, and what moved through them">
          <DataTable
            headers={["Network", "Asset", "Held now", "USD", "Deposited", "Cashed out"]}
            rows={[
              ...nets.flatMap((m) =>
                m.assets.map((a) => [nameOf(m), a.symbol, a.held == null ? "Unknown" : fmtAmount(a.held), fmtUsd(a.heldUsd), `${fmtAmount(a.deposited)} (${a.depositCount})`, `${fmtAmount(a.cashedOut)} (${a.cashoutCount})`])
              ),
              ...(sol?.assets ?? []).map((a) => [sol!.label, a.symbol, "Shared pool", "", `${fmtAmount(solDeposited(a))} (${a.addCount + a.bringCount})`, `${fmtAmount(a.cashedOut)} (${a.cashoutCount})`]),
              ...(sn?.assets ?? [])
                .filter((a) => a.addCount + a.bringCount + a.cashoutCount > 0)
                .map((a) => [sn!.label, a.symbol, "Shared pool", "", `${fmtAmount(snDeposited(a))} (${a.addCount + a.bringCount})`, `${fmtAmount(a.cashedOut)} (${a.cashoutCount})`]),
            ]}
            empty="Nothing held or moved yet"
            dense
          />
          <Note>
            Held now is at today&apos;s prices. Dollar stablecoins count as $1
            {heldNoPrice ? `; ${heldNoPrice} have no dollar price and are left out of dollar totals` : ""}. ETH{" "}
            {oc?.prices.ethUsd ? `at ${fmtUsd(oc.prices.ethUsd)}` : "is not priced right now"}; stock tokens at live equity marks
            {oc?.prices.stocks === "live" ? "" : ", not available right now"}. Deposited and cashed out are token amounts, counts in brackets; private swaps are not in
            them.
          </Note>
        </Panel>

        <Panel title="By network, in detail" sub="Vaults in use, old and new together">
          <DataTable
            headers={["", ...columns, "Total"]}
            rows={[
              ["Deposits", ...byNetwork((m) => n(m.deposits), (c) => n(c.deposits), (x) => n(x.deposits))],
              ["Private transfers", ...byNetwork((m) => n(m.transfers), (c) => n(c.transfers), (x) => n(x.transfers))],
              ["Cash-outs", ...byNetwork((m) => n(m.cashouts), (c) => n(c.cashouts), (x) => n(x.cashouts))],
              ["Private swaps and trades", ...byNetwork((m) => n(m.trades), (c) => n(c.trades))],
              ["Payment messages", ...byNetwork((m) => n(m.memos), (c) => n(c.memos))],
              ...(sides.length ? [["Accounts opened", ...byNetwork(() => "", () => n(sides.reduce((a, x) => a + x.accountsOpened, 0)), (x) => n(x.accountsOpened))]] : []),
              ["Depositor wallets", ...byNetwork((m) => n(m.depositors), (c) => n(c.depositors), (x) => n(x.depositors))],
              ["Active wallets", ...byNetwork((m) => n(m.activeWallets), (c) => n(c.activeWallets), (x) => n(x.activeWallets))],
              ["Held (priced)", ...byNetwork((m) => fmtUsd(m.heldUsd), (c) => fmtUsd(c.heldUsd), (x) => `Net in ${fmtUsd(x.netInUsd)}`)],
              ["First activity", ...byNetwork((m) => fmtWhen(m.firstActivity), (c) => fmtWhen(c.firstActivity), (x) => fmtWhen(x.firstActivity))],
              ["Last activity", ...byNetwork((m) => fmtWhen(m.lastActivity), (c) => fmtWhen(c.lastActivity), (x) => fmtWhen(x.lastActivity))],
              ["Vault since", ...byNetwork((m) => fmtWhen(m.vaultSince), () => "")],
              [
                "Vault",
                ...byNetwork(
                  (m) => link(getNetwork(m.key).explorerAddress(m.pool), shortAddress(m.pool, 4), "v"),
                  () => "",
                  (x) => (x.relays[0] ? link(x.key === "solana" ? solAccountUrl(x.relays[0]) : snAccountUrl(x.relays[0]), `Relay ${shortAddress(x.relays[0], 4)}`, "v") : "")
                ),
              ],
              ...(nets.some((m) => m.legacyPool)
                ? [["Old vault", ...byNetwork((m) => (m.legacyPool ? link(getNetwork(m.key).explorerAddress(m.legacyPool), shortAddress(m.legacyPool, 4), "o") : ""), () => "")]]
                : []),
              [
                "Read to block",
                ...byNetwork(
                  (m) => `#${m.scannedTo}`,
                  () => "",
                  (x) => (x.key === "solana" ? (x.lastSlot ? `Slot #${x.lastSlot}` : "") : x.lastBlock ? `Latest move #${x.lastBlock}` : "")
                ),
              ],
            ]}
            empty={isMain ? "No mainnet vault read yet" : "No testnet vault read yet"}
            dense
          />
          <Note>
            Vaults in use, {money}. A network that moved to its post-quantum vault counts its old vault with it
            {moves ? `; the ${n(moves)} ${moves === 1 ? "move" : "moves"} from old to new are not deposits or cash-outs and are left out` : ""}. Active wallets
            deposited or received a cash-out; transfers and trades carry no wallet. The total counts a wallet used on both networks once.
            {sol ? solanaNote(sol) : ""}
            {sn ? starknetNote(sn) : ""}
          </Note>
        </Panel>
      </div>
    </details>
  );
}
