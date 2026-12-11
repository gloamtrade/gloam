import type { NextRequest } from "next/server";
import { isAdminAuthenticated } from "@/lib/adminAuth";
import { activeKeyCounts } from "@/lib/apiKeys";
import { ApiError, jsonBody, portal } from "@/lib/partnersApi";
import { sameSiteJson } from "@/lib/partnersAuth";
import { getPartner, isTier, listPartners, migrationNotes, partnerView, readAllPartnerTotals, setApprovedName, setHidden, setRelayApproved } from "@/lib/partners";
import { kvBackend } from "@/lib/partnersKv";
import { linkCodeState, listLinkCodesFor } from "@/lib/partnerLinks";
import { countAddresses, getPartnerAddressesFor } from "@/lib/partnerAddresses";
import { removePartner } from "@/lib/partnerRemove";
import { deletePartner } from "@/lib/partnerDelete";
import { readAllFeesCharged } from "@/lib/partnerFees";
import { setLogo } from "@/lib/partnerLogo";
import { findLogo } from "@/lib/partnerLogoFetch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Admin only, GET ?tier=mainnet|testnet: every partner, their keys, link codes and
 * receiving addresses, and what they brought in on that tier by source, plus the
 * program's totals. Mainnet and testnet are never added together. The store is
 * read in batches, a fixed number of round trips however many partners there are.
 * An account an admin hid (a test account) is listed with hidden: true and left
 * out of the program's totals.
 */
export async function GET(req: NextRequest) {
  return portal(async () => {
    if (!(await isAdminAuthenticated())) throw new ApiError(401, "unauthorized", "Admin session required.");
    const raw = new URL(req.url).searchParams.get("tier") ?? "mainnet";
    const tier = isTier(raw) ? raw : "mainnet";
    const backend = kvBackend();
    if (backend === "none") {
      return { data: { backend, tier, partners: [], totals: null } };
    }
    const partners = await listPartners();
    const ids = partners.map((p) => p.id);
    const now = Date.now();
    const [totals, keys, codes, addrs] = await Promise.all([
      readAllPartnerTotals(ids, tier, new Set(partners.filter((p) => p.hidden).map((p) => p.id))),
      activeKeyCounts(ids),
      listLinkCodesFor(ids, now),
      getPartnerAddressesFor(ids),
    ]);
    // after the totals, which may have just migrated a partner and written its note
    const notes = await migrationNotes(ids);
    const fees = await readAllFeesCharged(ids, tier);
    return {
      data: {
        backend,
        tier,
        partners: partners.map((p, i) => ({
          ...partnerView(p),
          hidden: p.hidden === true,
          activeKeys: keys[p.id] ?? 0,
          liveCodes: codes[i]!.filter((c) => linkCodeState(c, now) === "live").length,
          addresses: countAddresses(addrs[i]!),
          totals: totals.byPartner[p.id] ?? null,
          migration: notes[i],
          feesCharged: fees[p.id] ?? null,
        })),
        totals: totals.program,
      },
    };
  });
}

/**
 * Admin only:
 *   { id, relayApproved: boolean }  an approved account's payment messages use the
 *                                   relay's larger message budget (lib/relay/server, relayMemo)
 *   { id, approveName: boolean }    the account's current name shows in links as
 *                                   "From <name> · Gloam partner"; a later rename needs this again
 *   { id, remove: true }            removes the account for good (lib/partnerRemove): its keys and
 *                                   link codes stop working at once, its addresses and approvals go,
 *                                   and it leaves the list and the totals
 *   { id, delete: true }            deletes the account for good (lib/partnerDelete): the record, its keys,
 *                                   link codes, profile and logo, activity, transaction log and counters,
 *                                   and every index entry that names it; the wallet can sign up again.
 *                                   A second call, or an unknown id, is a 404
 *   { id, hidden: boolean }         hides the account from the list's default view and the program's
 *                                   totals (a test account), or shows it again; nothing else changes
 *   { id, refreshLogo: true }       finds the account's logo on its X profile or website again
 *                                   (lib/partnerLogoFetch); a logo the partner uploaded is kept
 */
export async function POST(req: NextRequest) {
  return portal(async () => {
    if (!sameSiteJson(req)) throw new ApiError(403, "bad_origin", "Change partners from the Gloam site.");
    if (!(await isAdminAuthenticated())) throw new ApiError(401, "unauthorized", "Admin session required.");
    const body = await jsonBody(req);
    if (typeof body.id !== "string") {
      throw new ApiError(400, "bad_request", "Send { id, relayApproved }, { id, approveName }, { id, hidden }, { id, refreshLogo: true }, { id, remove: true } or { id, delete: true }.");
    }
    if (typeof body.relayApproved === "boolean") {
      const partner = await setRelayApproved(body.id, body.relayApproved);
      if (!partner) throw new ApiError(404, "not_found", "No partner with that id.");
      return { data: { partner: partnerView(partner) } };
    }
    if (typeof body.approveName === "boolean") {
      const partner = await setApprovedName(body.id, body.approveName, typeof body.name === "string" ? body.name : undefined);
      if (!partner) throw new ApiError(404, "not_found", "No partner with that id.");
      return { data: { partner: partnerView(partner) } };
    }
    if (typeof body.hidden === "boolean") {
      const partner = await setHidden(body.id, body.hidden);
      if (!partner) throw new ApiError(404, "not_found", "No partner with that id.");
      return { data: { partner: { ...partnerView(partner), hidden: partner.hidden === true } } };
    }
    if (body.refreshLogo === true) {
      const partner = await getPartner(body.id);
      if (!partner) throw new ApiError(404, "not_found", "No partner with that id.");
      if (partner.logo?.source === "upload") return { data: { partner: partnerView(partner), found: false, kept: "upload" } };
      if (!partner.x && !partner.website) throw new ApiError(400, "no_profile", "This partner has no X profile or website to look at.");
      const { found } = await findLogo({ x: partner.x, website: partner.website });
      if (!found) return { data: { partner: partnerView(partner), found: false } };
      await setLogo(partner.id, found.bytes, found.source);
      const next = (await getPartner(partner.id)) ?? partner;
      return { data: { partner: partnerView(next), found: true, source: found.source } };
    }
    if (body.remove === true) {
      const removed = await removePartner(body.id);
      if (!removed) throw new ApiError(404, "not_found", "No partner with that id.");
      return { data: { removed } };
    }
    if (body.delete === true) {
      const deleted = await deletePartner(body.id);
      if (!deleted) throw new ApiError(404, "not_found", "No partner with that id.");
      return { data: { deleted } };
    }
    throw new ApiError(
      400,
      "bad_request",
      "Send { id, relayApproved: true | false }, { id, approveName: true | false }, { id, hidden: true | false }, { id, refreshLogo: true }, { id, remove: true } or { id, delete: true }."
    );
  });
}
