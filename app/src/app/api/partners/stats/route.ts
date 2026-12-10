import type { NextRequest } from "next/server";
import { ApiError, portal, sessionWallet } from "@/lib/partnersApi";
import { getPartnerByOwner, isTier, lastDays, readPartnerStats, STATS_DAYS, STATS_DAYS_MAX } from "@/lib/partners";
import { PRIVATE_PAYMENTS_NOT_MATCHED, SWAPS_NOT_MATCHED } from "@/lib/partnerBackfill";
import { MAINNET_ENABLED } from "@/lib/networks";
import { readFeesCharged, readFeesDaily } from "@/lib/partnerFees";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Volume and fees charged for the signed-in partner, and only theirs, for
 * one tier (?tier=mainnet, the default, or testnet; never added together): totals,
 * by kind, by source (API key, link, matched on chain), by network, by asset, the
 * vault's own fee, the last 14 days (?days= up to 120, as long as day counters
 * are kept), and the latest 50 cash outs, deposits and swaps. Private payments show only as counts per day,
 * never one by one, so no hidden payment can be tied to an invoice.
 * feesCharged: the partner's interface fees, each counted once its own private
 * payment landed, with the amount the client reported (lib/partnerFees);
 * feesDaily: the same, per UTC day over those days (the portal's Reports).
 */
export async function GET(req: NextRequest) {
  return portal(async () => {
    const partner = await getPartnerByOwner(sessionWallet(req));
    if (!partner) throw new ApiError(404, "no_account", "Create your partner account first.");
    const q = new URL(req.url).searchParams;
    const asked = Number(q.get("days"));
    const days = Number.isInteger(asked) && asked >= 1 && asked <= STATS_DAYS_MAX ? asked : STATS_DAYS;
    const tier = isTier(q.get("tier")) ? (q.get("tier") as "mainnet" | "testnet") : "mainnet";
    const [stats, feesCharged, feesDaily] = await Promise.all([
      readPartnerStats(partner.id, { recent: 50, days, tier, forPartner: true }),
      readFeesCharged(partner.id, tier),
      readFeesDaily(partner.id, tier, lastDays(days)),
    ]);
    // Where the counts come from: the testnets, plus the mainnets once a mainnet pool is in.
    return {
      data: {
        ...stats,
        days,
        charged: false,
        feesCharged,
        feesDaily,
        network: MAINNET_ENABLED ? "mainnet and testnet" : "testnet",
        notMatched: { privatePayments: PRIVATE_PAYMENTS_NOT_MATCHED, swaps: SWAPS_NOT_MATCHED },
      },
    };
  });
}
