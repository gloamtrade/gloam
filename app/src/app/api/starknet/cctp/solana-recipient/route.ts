import { NextResponse } from "next/server";
import { SCREEN_BLOCKED_MESSAGE } from "@/lib/screening";
import { screenOtherChainAddresses } from "@/lib/screeningServer";
import { STARKNET_ENABLED, starknetCashOutSolana } from "@/lib/starknetPrivacy/config";
import { starknetCctp } from "@/lib/starknetPrivacy/cctp";
import { cctpLookRate } from "@/lib/starknetPrivacy/cctpServer";
import { solanaRecipientState } from "@/lib/starknetPrivacy/cctpOutSolanaServer";
import { serverConfig } from "@/lib/starknetPrivacy/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const NO_STORE = { "Cache-Control": "no-store" };
const refuse = (status: number, code: string, message: string) => NextResponse.json({ ok: false, error: { code, message } }, { status, headers: NO_STORE });

/**
 * POST { to: <a Solana address> }: what a cash out from Starknet to that address
 * needs (lib/starknetPrivacy/cctpOutSolanaServer): whether it is a wallet
 * Circle can deliver to, its USDC token account, and whether that account
 * exists yet (when it doesn't, Circle opens it for a higher fee). The page
 * derives the account itself too and refuses an answer that differs. The
 * address rides in the body, never the URL, so it stays out of request logs.
 * The page asks this before anything is proved or signed, so it is also where
 * the address is screened first (screenOtherChainAddresses: OFAC's Solana
 * addresses): a listed one gets 403 "screened" and the neutral line, and
 * Solana isn't asked. The relay screens the burn again before it sends.
 */
export function GET() {
  return NextResponse.json(
    { ok: false, error: { code: "method_not_allowed", message: "Send the address in a POST body, not the URL." } },
    { status: 405, headers: { ...NO_STORE, Allow: "POST" } },
  );
}

export async function POST(req: Request) {
  if (!STARKNET_ENABLED) return refuse(404, "off", "Starknet is not on here.");
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return refuse(403, "forbidden", "Forbidden.");
  const cfg = serverConfig();
  if (!starknetCctp(cfg.network) || cfg.network !== "mainnet" || !starknetCashOutSolana()) return refuse(503, "cctp_off", "Cashing out to Solana isn't on here.");
  const body = (await req.json().catch(() => null)) as { to?: unknown } | null;
  const to = (typeof body?.to === "string" ? body.to : "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(to)) return refuse(400, "bad_address", "That isn't a Solana address.");
  if (!(await cctpLookRate(req))) return refuse(429, "rate_limited", "Too many requests. Try again in a little while.");
  if (!(await screenOtherChainAddresses([to]))) return refuse(403, "screened", SCREEN_BLOCKED_MESSAGE);
  const state = await solanaRecipientState(to);
  if (!state.ok) return refuse(state.code === "unavailable" ? 502 : 422, state.code, state.message);
  return NextResponse.json(state, { headers: NO_STORE });
}
