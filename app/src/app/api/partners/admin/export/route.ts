import { NextResponse, type NextRequest } from "next/server";
import { isAdminAuthenticated } from "@/lib/adminAuth";
import { ApiError, portal } from "@/lib/partnersApi";
import { activityCsv, dailyCsv, getPartner, isTier, listPartners, readPartnerStats, STATS_DAYS_MAX, type Partner } from "@/lib/partners";
import { sentCsv, sentLines, sentRange } from "@/lib/partnerSent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Admin only, GET ?id=<partner id | all>&type=daily|transactions&tier=mainnet|testnet:
 * the partner figures for one tier as a spreadsheet. daily: per day, network, source
 * and kind, the last 120 days. transactions: each counted transaction (the latest
 * 200 per partner), public facts only. Testnet rows carry no dollar figures.
 * relay (one partner's id only): the partner's own Transactions CSV, what the relay sent
 * with its keys (lib/partnerSent), with ?month= or ?from=&to= and ?reverted=1 as the
 * partner's portal takes them.
 */
export async function GET(req: NextRequest) {
  return portal(async () => {
    if (!(await isAdminAuthenticated())) throw new ApiError(401, "unauthorized", "Admin session required.");
    const q = new URL(req.url).searchParams;
    const type = q.get("type") ?? "daily";
    if (type !== "daily" && type !== "transactions" && type !== "relay") {
      throw new ApiError(400, "bad_type", 'type must be "daily", "transactions" or "relay".');
    }
    const rawTier = q.get("tier") ?? "mainnet";
    if (!isTier(rawTier)) throw new ApiError(400, "bad_tier", 'tier must be "mainnet" or "testnet".');
    const id = q.get("id") ?? "all";
    if (type === "relay") {
      if (id === "all") throw new ApiError(400, "bad_request", "The relay transactions file is one partner's: send its id.");
      const p = await getPartner(id);
      if (!p) throw new ApiError(404, "not_found", "No partner with that id.");
      const range = sentRange(q);
      if (!range.ok) throw new ApiError(400, "bad_range", range.message);
      const { lines, pending } = await sentLines(p.id, { from: range.from, to: range.to, tier: rawTier, reverted: q.get("reverted") === "1" });
      return new NextResponse(sentCsv(lines), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="gloam-partners-${p.id}-${rawTier}-relay-${range.label}.csv"`,
          "Cache-Control": "no-store",
          "X-Gloam-Pending": String(pending),
        },
      });
    }
    let partners: Partner[];
    if (id === "all") partners = await listPartners();
    else {
      const p = await getPartner(id);
      if (!p) throw new ApiError(404, "not_found", "No partner with that id.");
      partners = [p];
    }
    const rows = await Promise.all(
      partners.map(async (p) => ({
        id: p.id,
        name: p.name,
        ...(await readPartnerStats(p.id, type === "daily" ? { days: STATS_DAYS_MAX, tier: rawTier } : { recent: 200, days: 1, tier: rawTier })),
      }))
    );
    const csv = type === "daily" ? dailyCsv(rows) : activityCsv(rows);
    const date = new Date().toISOString().slice(0, 10);
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="gloam-partners-${id === "all" ? "all" : id}-${rawTier}-${type}-${date}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  });
}
