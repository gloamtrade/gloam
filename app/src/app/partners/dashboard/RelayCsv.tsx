"use client";

import { useMemo, useState } from "react";
import { Card } from "./ui";

/** The last 13 UTC months, newest first, as "2026-12" and "December 2026". */
function lastMonths(now = Date.now()): { value: string; label: string }[] {
  const d = new Date(now);
  const out: { value: string; label: string }[] = [];
  for (let i = 0; i < 13; i++) {
    const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1);
    out.push({
      value: new Date(t).toISOString().slice(0, 7),
      label: new Date(t).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" }),
    });
  }
  return out;
}

/**
 * The Transactions CSV: one row per transaction the Gloam relay sent with the
 * partner's keys, for a month or the range picked above (GET /api/partners/export?type=relay).
 */
export function RelayCsv({ tier, range }: { tier: "mainnet" | "testnet"; range: { from: string; to: string } }) {
  const months = useMemo(() => lastMonths(), []);
  const [pick, setPick] = useState<string>(months[0]!.value);
  const [reverted, setReverted] = useState(false);
  const q = new URLSearchParams({ type: "relay", tier });
  if (pick === "range") {
    q.set("from", range.from);
    q.set("to", range.to);
  } else q.set("month", pick);
  if (reverted) q.set("reverted", "1");

  return (
    <Card
      title="Transactions CSV"
      foot="Payments, cash outs and swaps the Gloam relay sent with your API keys, one row each by transaction hash, with the vault's fee as its WithdrawFee log shows it. A payment's token and amount stay private. Dates are UTC."
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-[200px] flex-col gap-1.5 text-[13px] text-mute">
          Period
          <select className="gl-input h-10" value={pick} onChange={(e) => setPick(e.target.value)}>
            {months.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
            <option value="range">
              The range above ({range.from} to {range.to})
            </option>
          </select>
        </label>
        <label className="flex h-10 items-center gap-2 text-[13.5px] text-soft">
          <input type="checkbox" checked={reverted} onChange={(e) => setReverted(e.target.checked)} className="h-4 w-4 accent-[var(--sealed)]" />
          Include reverted
        </label>
        <span className="flex-1" aria-hidden />
        <a href={`/api/partners/export?${q.toString()}`} className="btn btn-ink btn-sm" download>
          Download CSV
        </a>
      </div>
    </Card>
  );
}
