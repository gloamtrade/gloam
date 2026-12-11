import type { NextRequest } from "next/server";
import { ApiError, jsonBody, limitPortalWrite, portal, sessionWallet } from "@/lib/partnersApi";
import { sameSiteJson } from "@/lib/partnersAuth";
import { getPartner, getPartnerByOwner, partnerView, type Partner } from "@/lib/partners";
import { clearLogo, decodeUpload, LOGO_MAX_BYTES, setLogo } from "@/lib/partnerLogo";
import { findLogo } from "@/lib/partnerLogoFetch";
import { hitRateLimit } from "@/lib/mcpRemote/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Logo searches per wallet per hour: each one reaches out to X and the partner's site. */
const LOGO_FETCHES_PER_HOUR = 12;
/** An upload as a data URL: the image's base64 and a little room. */
const UPLOAD_BODY_MAX = Math.ceil((LOGO_MAX_BYTES * 4) / 3) + 1024;

/**
 * The signed-in partner's logo (lib/partnerLogo):
 *   { action: "fetch", keepUpload?: true }  find it on the account's X profile, else its
 *                                           website (lib/partnerLogoFetch), and keep it. With
 *                                           keepUpload, an uploaded logo stays as it is.
 *                                           found: false keeps whatever was there.
 *   { action: "upload", image }             a PNG, JPEG, WebP or GIF as a data URL, at most
 *                                           256 KB and 4096 pixels a side, checked by its bytes
 *   { action: "remove" }                    back to the account's initials
 * Answers with the account as the portal shows it.
 */
export async function POST(req: NextRequest) {
  return portal(async (requestId) => {
    if (!sameSiteJson(req)) throw new ApiError(403, "bad_origin", "Change your logo from the Gloam site.");
    const wallet = sessionWallet(req);
    await limitPortalWrite(wallet);
    const body = await jsonBody(req, UPLOAD_BODY_MAX);
    const partner = await getPartnerByOwner(wallet);
    if (!partner) throw new ApiError(404, "no_account", "Create your partner account first.");
    const view = async (p: Partner) => partnerView((await getPartner(p.id)) ?? p);

    switch (body.action) {
      case "fetch": {
        if (body.keepUpload === true && partner.logo?.source === "upload") {
          return { data: { partner: partnerView(partner), found: false, kept: "upload" } };
        }
        if (!partner.x && !partner.website) {
          throw new ApiError(400, "no_profile", "Add your X profile or your website first.");
        }
        const rate = await hitRateLimit(`wallet:${wallet.toLowerCase()}`, "partner-logo-fetch", LOGO_FETCHES_PER_HOUR, Date.now(), 3600);
        if (!rate.allowed) throw new ApiError(429, "rate_limited", "Too many logo searches this hour. Upload one, or try again later.");
        const { found, tried } = await findLogo({ x: partner.x, website: partner.website });
        if (!found) {
          // codes only: never a handle, an address or a page
          console.info("partner_logo_not_found", requestId, tried.join(",").slice(0, 300));
          return { data: { partner: partnerView(partner), found: false } };
        }
        await setLogo(partner.id, found.bytes, found.source);
        return { data: { partner: await view(partner), found: true, source: found.source } };
      }
      case "upload": {
        const bytes = decodeUpload(body.image);
        await setLogo(partner.id, bytes, "upload");
        return { data: { partner: await view(partner), found: true, source: "upload" } };
      }
      case "remove": {
        await clearLogo(partner.id);
        return { data: { partner: await view(partner) } };
      }
      default:
        throw new ApiError(400, "bad_request", 'action must be "fetch", "upload" or "remove".');
    }
  });
}
