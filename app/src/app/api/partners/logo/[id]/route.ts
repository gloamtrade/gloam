import { NextResponse, type NextRequest } from "next/server";
import { isAdminAuthenticated } from "@/lib/adminAuth";
import { ApiError, portal, sessionWallet } from "@/lib/partnersApi";
import { getPartnerByOwner, isPartnerId } from "@/lib/partners";
import { readLogo } from "@/lib/partnerLogo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The signed-in wallet's own account id, or null (signed out, or no account). */
async function ownId(req: NextRequest): Promise<string | null> {
  try {
    return (await getPartnerByOwner(sessionWallet(req)))?.id ?? null;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

/**
 * A partner's logo (lib/partnerLogo), for its own portal and for a Gloam admin,
 * nobody else. Served as the type its bytes were checked to be, never sniffed by
 * the browser, with a policy that runs nothing, so an image can never act as a page
 * on gloam.trade. With ?v= the logo's current version, it is cached for good (a new
 * logo has a new version).
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  return portal(async () => {
    const { id } = await ctx.params;
    if (!isPartnerId(id)) throw new ApiError(404, "not_found", "No logo here.");
    if ((await ownId(req)) !== id && !(await isAdminAuthenticated())) throw new ApiError(404, "not_found", "No logo here.");
    const logo = await readLogo(id);
    if (!logo) throw new ApiError(404, "not_found", "No logo here.");
    const v = new URL(req.url).searchParams.get("v");
    return new NextResponse(new Uint8Array(logo.bytes), {
      status: 200,
      headers: {
        "Content-Type": logo.meta.type,
        "Content-Length": String(logo.bytes.length),
        "Cache-Control": v === logo.meta.version ? "private, max-age=31536000, immutable" : "private, no-cache",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Disposition": 'inline; filename="logo"',
        "Cross-Origin-Resource-Policy": "same-origin",
      },
    });
  });
}
