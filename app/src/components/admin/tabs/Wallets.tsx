"use client";

/**
 * Wallets, top to bottom: four figures, people by day, what they did and the
 * depositors read from the chain. People are counted one way
 * (lib/peopleStore): no address is kept, so there is nothing to list, only how
 * many.
 */
import { getNetwork } from "@/lib/networks";
import type { PeopleSide } from "@/lib/peopleStore";
import { MAINNET_DAY } from "../data";
import { DayChart } from "../dayChart";
import { fmtDay, fmtWhen, n } from "../format";
import type { Side } from "../side";
import { BigFigures, DataTable, Note, Notice, Panel } from "../ui";

const PEOPLE_ROWS: [keyof PeopleSide["byAction"], string][] = [
  ["connect", "Connected a wallet"],
  ["claim", "Claimed a payment"],
  ["deposit", "Deposited"],
  ["send", "Sent privately"],
  ["swap", "Swapped privately"],
  ["cashout", "Cashed out"],
  ["payroll", "Ran payroll"],
  ["request", "Paid a request"],
];

/** The setup line when people aren't being counted yet. */
export function PeopleOff() {
  return (
    <Notice tone="warn">
      Counting people is off. Set <code className="text-foreground">GLOAM_RELAY_MEMO_SECRET</code> or <code className="text-foreground">GLOAM_METRICS_SALT</code> on
      Vercel to a random secret of 32 or more characters (<code className="text-foreground">openssl rand -hex 32</code>) and redeploy. Keep it the same from then
      on: a new one counts everyone again.
    </Notice>
  );
}

export function WalletsTab({ side }: { side: Side }) {
  const people = side.data?.people;
  const { isMain, nets, nameOf, claim } = side;
  const claims = claim.totals.link_claimed;
  const mixedClaims = claim.mixed?.link_claimed ?? 0;
  const s = people?.[side.env];
  const since = people?.since
    ? new Date(people.since).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })
    : null;
  const daily = (s?.daily ?? []).filter((d) => !isMain || d.day >= MAINNET_DAY);
  const depositors = nets
    .flatMap((m) => m.topDepositors.map((u) => ({ ...u, key: m.key, label: nameOf(m) })))
    .sort((a, b) => b.deposits - a.deposits || b.lastTs - a.lastTs);
  // before the first read every figure waits; once read, a side with no counting says so
  const fig = (v: number | undefined) => (!side.data ? null : s ? n(v) : "Not counted");

  return (
    <>
      {people && !people.configured && <PeopleOff />}
      {people?.error && <Notice tone="danger">{people.error}</Notice>}

      <BigFigures
        items={[
          { label: isMain ? "People, since launch" : "People, all time", value: fig(s?.all) },
          { label: "Today", value: fig(s?.today) },
          { label: "Last 7 days", value: fig(s?.d7) },
          { label: "Last 30 days", value: fig(s?.d30) },
        ]}
      />

      <Panel title="People by day" sub="Different wallets a day, UTC">
        {side.data ? (
          <DayChart
            days={daily.map((d) => ({ day: d.day, value: d.people }))}
            format={(v) => `${n(v)} ${v === 1 ? "person" : "people"}`}
            axis={n}
            whole
            caption="Different wallets a day"
            empty="No days counted yet"
            table={{ headers: ["Day", "People"], rows: [...daily].reverse().map((d) => [fmtDay(d.day), n(d.people)]) }}
          />
        ) : (
          <div role="status" aria-label="Reading" className="gl-skeleton h-[220px] rounded-[12px]" />
        )}
        <Note>
          Today counts since 00:00 UTC; 7 and 30 days are UTC days, today included. A wallet counts once a day, a few minutes after it acts. Recording demos are
          not counted.
        </Note>
      </Panel>

      <Panel title="What they did" sub="Different wallets, all time">
        <DataTable
          headers={["Action", "Wallets"]}
          rows={s ? PEOPLE_ROWS.map(([k, label]) => [label, n(s.byAction[k] ?? 0)]) : []}
          empty={side.data ? "Not counted yet" : "Reading"}
          minWidth={320}
        />
        {s && (
          <Note>
            Wallets that received a cash-out: <span className="tnum text-soft">{n(s.byAction.cashout_to)}</span>, read from the chain. Not added to people, since
            one person can cash out to several addresses; with them, people would be <span className="tnum text-soft">{n(s.allWithCashoutTo)}</span>.
          </Note>
        )}
      </Panel>

      <Panel title="Depositors" sub="Wallets that deposited into a current vault, most deposits first. A wallet used on two networks shows twice.">
        <DataTable
          headers={["#", "Network", "Address", "Deposits", "Last deposit", ""]}
          rows={depositors.map((u, i) => [
            String(i + 1),
            u.label,
            <span key="addr" className="text-[13px] text-foreground">
              {u.address}
            </span>,
            n(u.deposits),
            fmtWhen(u.lastTs),
            <a
              key="ex"
              href={getNetwork(u.key).explorerAddress(u.address)}
              target="_blank"
              rel="noreferrer"
              className="text-mute underline decoration-line-strong underline-offset-4 transition-colors hover:text-foreground hover:decoration-foreground"
            >
              Explorer
            </a>,
          ])}
          empty={side.data ? "No depositors yet" : "Reading"}
          minWidth={760}
          dense
          label="Depositors"
        />
      </Panel>

      <Note>
        Different wallets, {isMain ? "mainnet only" : "testnets only"}, counted one way: each address becomes a keyed hash that goes into a HyperLogLog, so no
        address is stored and there is no list to show, only how many. Counts are estimates, exact or nearly so at this size. The app counts connects and actions
        {since ? ` since ${since} UTC` : " once counting is on"}; depositors are also read from the chain{isMain ? " since launch" : ""}.
        {claims + mixedClaims > 0
          ? ` Claim-link claims in the last 14 days: ${n(claims)}${mixedClaims ? `, plus ${n(mixedClaims)} on launch day from either network` : ""}. Those count claims, not people, and include claims from before wallets were counted.`
          : ""}
      </Note>
    </>
  );
}
