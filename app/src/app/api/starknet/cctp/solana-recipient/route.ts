import { NextResponse } from "next/server";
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
 * GET ?to=<a Solana address>: what a cash out from Starknet to that address
 * needs (lib/starknetPrivacy/cctpOutSolanaServer): whether it is a wallet
 * Circle can deliver to, its USDC token account, and whether that account
 * exists yet (when it doesn't, Circle opens it for a higher fee). The page
 * derives the account itself too and refuses an answer that differs.
 */
export async function GET(req: Request) {
  if (!STARKNET_ENABLED) return refuse(404, "off", "Starknet is not on here.");
  const cfg = serverConfig();
  if (!starknetCctp(cfg.network) || cfg.network !== "mainnet" || !starknetCashOutSolana()) return refuse(503, "cctp_off", "Cashing out to Solana isn't on here.");
  const to = (new URL(req.url).searchParams.get("to") ?? "").trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(to)) return refuse(400, "bad_address", "That isn't a Solana address.");
  if (!(await cctpLookRate(req))) return refuse(429, "rate_limited", "Too many requests. Try again in a little while.");
  const state = await solanaRecipientState(to);
  if (!state.ok) return refuse(state.code === "unavailable" ? 502 : 422, state.code, state.message);
  return NextResponse.json(state, { headers: NO_STORE });
}
