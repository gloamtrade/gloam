import { NextResponse } from "next/server";
import { isQuestStep, questAddress } from "@/lib/starknetPrivacy/quest";
import { questAnswer, questCheckRate, questEnabled, questSettings } from "@/lib/starknetPrivacy/questServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Starknet Quest's check for the Gloam quest (its "custom_api" task):
 * GET ?addr=<the wallet connected on Starknet Quest>&step=open|deposit.
 * Starknet Quest asks this from its own servers and passes the task when the
 * answer matches "eligible":true. Otherwise the answer names what is missing:
 * {"eligible":false,"step":"link"} (no Gloam account linked to that wallet,
 * POST /api/starknet/quest/link), "open" or "deposit". It never names the
 * linked account or an amount (lib/starknetPrivacy/questServer).
 *
 * Off unless STARKNET_QUEST_ENABLED is "1".
 */
export async function GET(req: Request) {
  if (!questEnabled()) return NextResponse.json({ error: "off" }, { status: 404, headers: NO_STORE });
  const url = new URL(req.url);
  const wallet = questAddress(url.searchParams.get("addr"));
  const step = url.searchParams.get("step");
  if (!wallet || !isQuestStep(step)) return NextResponse.json({ eligible: false, error: "bad_request" }, { status: 400, headers: NO_STORE });
  const rate = await questCheckRate(req);
  if (!rate.allowed) {
    return NextResponse.json({ eligible: false, step, error: "rate_limited" }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(rate.retryAfterSec) } });
  }
  const settings = questSettings();
  if (!settings) return NextResponse.json({ eligible: false, step, error: "off" }, { status: 503, headers: NO_STORE });
  const answer = await questAnswer(wallet, step, settings);
  return NextResponse.json(answer.body, { status: answer.status, headers: NO_STORE });
}
