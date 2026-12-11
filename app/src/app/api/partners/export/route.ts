import { NextResponse, type NextRequest } from "next/server";
import { ApiError, portal, sessionWallet } from "@/lib/partnersApi";
import { activityCsv, dailyCsv, getPartnerByOwner, isTier, readPartnerStats, STATS_DAYS_MAX } from "@/lib/partners";
import { sentCsv, sentLines, sentRange } from "@/lib/partnerSent";
import { hitRateLimit } from "@/lib/mcpRemote/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// type=relay reads receipts it has not read before
export const maxDuration = 60;

/** Relay transaction files per wallet per minute: each may read receipts on chain. */
const RELAY_FILES_PER_MIN = 6;

/**
 * The signed-in partner's own figures for one tier as a spreadsheet, and no one else's.
 * ?type=daily (default): per day, network, source and kind, the last 120 days.
 * ?type=transactions: each counted cash out, deposit and swap (the latest 200),
 * public facts only. Private payments are never listed one by one: they are in the
 * daily counts only, and only for days that have ended (UTC). ?tier=mainnet
 * (default) or testnet.
 * ?type=relay: the Transactions CSV, one row per transaction the Gloam relay sent with
 * the partner's API keys (lib/partnerSent): date, network and chain id, vault, action,
 * hash, block, asset, amount, the vault's fee from its WithdrawFee log, and status.
 * For this month (UTC) unless ?month=YYYY-MM or ?from=YYYY-MM-DD&to=YYYY-MM-DD (both
 * days included). Reverted sends only with ?reverted=1.
 */
export async function GET(req: NextRequest) {
  return portal(async () => {
    const partner = await getPartnerByOwner(sessionWallet(req));
    if (!partner) throw new ApiError(404, "no_account", "Create your partner account first.");
    const q = new URL(req.url).searchParams;
    const type = q.get("type") ?? "daily";
    if (type !== "daily" && type !== "transactions" && type !== "relay") {
      throw new ApiError(400, "bad_type", 'type must be "daily", "transactions" or "relay".');
    }
    const tier = q.get("tier") ?? "mainnet";
    if (!isTier(tier)) throw new ApiError(400, "bad_tier", 'tier must be "mainnet" or "testnet".');
    if (type === "relay") {
      const range = sentRange(q);
      if (!range.ok) throw new ApiError(400, "bad_range", range.message);
      const wallet = sessionWallet(req).toLowerCase();
      if (!(await hitRateLimit(`wallet:${wallet}`, "partner-export-relay", RELAY_FILES_PER_MIN)).allowed) {
        throw new ApiError(429, "rate_limited", "Too many downloads this minute. Try again shortly.");
      }
      const { lines, pending } = await sentLines(partner.id, { from: range.from, to: range.to, tier, reverted: q.get("reverted") === "1" });
      return new NextResponse(sentCsv(lines), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="gloam-partner-${tier}-transactions-${range.label}.csv"`,
          "Cache-Control": "no-store",
          // sends whose receipt was not found yet: a later download reads them again
          "X-Gloam-Pending": String(pending),
        },
      });
    }
    // the partner's own view either way: no private payment listed, and today's not counted until the day ends
    const stats = await readPartnerStats(partner.id, type === "daily" ? { days: STATS_DAYS_MAX, tier, forPartner: true } : { recent: 200, days: 1, tier, forPartner: true });
    const csv = type === "daily" ? dailyCsv([{ id: partner.id, name: partner.name, daily: stats.daily }]) : activityCsv([{ id: partner.id, name: partner.name, recent: stats.recent }]);
    const date = new Date().toISOString().slice(0, 10);
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="gloam-partner-${tier}-${type}-${date}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  });
}
