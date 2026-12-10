"use client";

/** Testers, top to bottom: four figures, applications by day, and every application with the CSV. */
import { shortAddress } from "@/lib/chain";
import { useAdminResource } from "../data";
import { DayChart } from "../dayChart";
import { agoMs, fmtUsd, lastDays, n, utcDay } from "../format";
import { BigFigures, CsvLink, DataTable, LoadError, Note, Notice, Panel, PanelSkeleton } from "../ui";

export type TesterRow = {
  id: string;
  name: string;
  telegram: string;
  x: string | null;
  address: string;
  network: "both" | "tempo" | "robinhood";
  setup: string | null;
  note: string | null;
  paid?: boolean;
  createdAt: number;
};

export type TestersData = { backend: string; cap: number; applications: TesterRow[] };

export const TESTER_NETWORK: Record<TesterRow["network"], string> = { both: "Any", tempo: "Tempo", robinhood: "Robinhood Chain" };

const link = "underline decoration-line-strong underline-offset-4 hover:decoration-foreground";

export function TestersTab() {
  const res = useAdminResource<TestersData>("/api/testers", "Testers");
  if (res.err && !res.data) return <LoadError message={res.err} onRetry={res.reload} />;
  const data = res.data;
  if (!data) return <PanelSkeleton label="Loading testers" />;
  const apps = data.applications;
  const now = res.loadedAt;
  const paid = apps.filter((a) => a.paid !== false).length;
  const lastDay = apps.filter((a) => a.createdAt > now - 86_400_000).length;
  const newest = apps.reduce((m, a) => Math.max(m, a.createdAt), 0);
  const perDay = new Map<string, { all: number; paid: number }>();
  for (const a of apps) {
    const d = utcDay(a.createdAt);
    const c = perDay.get(d) ?? { all: 0, paid: 0 };
    perDay.set(d, { all: c.all + 1, paid: c.paid + (a.paid !== false ? 1 : 0) });
  }
  const days = lastDays(30, now).map((day) => ({ day, ...(perDay.get(day) ?? { all: 0, paid: 0 }) }));
  const byNet = (["robinhood", "tempo", "both"] as const).map((k) => `${TESTER_NETWORK[k]} ${n(apps.filter((a) => a.network === k).length)}`).join(", ");

  return (
    <>
      {res.err && <Notice tone="danger">{res.err}. Showing the last answer.</Notice>}

      <BigFigures
        items={[
          { label: "Applications", value: n(apps.length) },
          { label: "Paid spots", value: `${n(paid)} / ${n(data.cap)}` },
          { label: "Volunteers", value: n(apps.length - paid) },
          { label: "Rewards owed", value: fmtUsd(paid * 10) },
        ]}
      />
      <Note>
        {n(lastDay)} in the last 24 hours{newest ? `, the newest ${agoMs(newest, now)}` : ""}.{" "}
        {paid >= data.cap ? "Paid spots are full, so new testers are volunteers." : `${n(data.cap - paid)} paid spots left.`} Rewards are $10 a paid tester. By
        network: {byNet}.
      </Note>

      <Panel title="Applications by day" sub="Last 30 days, UTC">
        <DayChart
          days={days.map((d) => ({ day: d.day, value: d.all, detail: [["Paid spots", n(d.paid)], ["Volunteers", n(d.all - d.paid)]] }))}
          format={(v) => `${n(v)} ${v === 1 ? "application" : "applications"}`}
          axis={n}
          whole
          caption="Tester applications a day, last 30 days"
          empty="No applications in the last 30 days"
        />
      </Panel>

      <Panel title="Every application" sub="Newest first. The CSV has full addresses for paying rewards." action={<CsvLink href="/api/testers?format=csv">Download CSV</CsvLink>}>
        <DataTable
          headers={["Name", "Spot", "Telegram", "X", "EVM address", "Network", "Device and wallet", "Note", "Applied"]}
          rows={apps.map((a) => [
            a.name,
            a.paid !== false ? "Paid" : "Volunteer",
            <a key="t" href={`https://t.me/${a.telegram}`} target="_blank" rel="noreferrer" className={link}>
              @{a.telegram}
            </a>,
            a.x ? (
              <a key="x" href={`https://x.com/${a.x}`} target="_blank" rel="noreferrer" className={link}>
                @{a.x}
              </a>
            ) : (
              <span key="x" className="text-faint">
                None
              </span>
            ),
            <span key="a" title={a.address}>
              {shortAddress(a.address, 4)}
            </span>,
            TESTER_NETWORK[a.network] ?? a.network,
            a.setup ?? <span className="text-faint">None</span>,
            <span key="note" title={a.note ?? undefined} className="block max-w-[260px] truncate">
              {a.note ?? <span className="text-faint">None</span>}
            </span>,
            new Date(a.createdAt).toLocaleString("en-US"),
          ])}
          empty={data.backend === "none" ? "Tester storage is not configured (set Upstash Redis)." : "No applications yet"}
          minWidth={1180}
          label="Every application"
        />
        <Note>Approve Telegram join requests that match an application. Store: {data.backend}.</Note>
      </Panel>
    </>
  );
}
