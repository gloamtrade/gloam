import { NextResponse } from "next/server";
import { readCappedBody } from "@/lib/cspReport";
import { questAddress, verifyLink } from "@/lib/starknetPrivacy/quest";
import { questEnabled, questLinkRate, storeQuestLink } from "@/lib/starknetPrivacy/questServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const NO_STORE = { "Cache-Control": "no-store" };
const MAX_BODY = 4 * 1024;

const refuse = (status: number, error: string, extra: Record<string, string> = {}, headers: Record<string, string> = {}) =>
  NextResponse.json({ error, ...extra }, { status, headers: { ...NO_STORE, ...headers } });

/**
 * Link a Starknet Quest wallet to a Gloam private account on Starknet, for the
 * Gloam quest (GET /api/starknet/quest reads the link). POST { wallet, account,
 * publicKey, signature: [r, s] }: the account's own key signs
 * linkMessageHash(wallet, account) in the page, which proves it holds the
 * account (lib/starknetPrivacy/quest verifyLink). The first link wins on both
 * sides: the same pair again answers 200, a wallet or an account already linked
 * to another answers 409 already_linked. Same-origin pages only, per IP 10 a
 * minute and 60 a day. Nothing goes on chain.
 *
 * Off unless STARKNET_QUEST_ENABLED is "1".
 */
export async function POST(req: Request) {
  if (!questEnabled()) return refuse(404, "off");
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return refuse(403, "forbidden");
  const rate = await questLinkRate(req);
  if (!rate.allowed) return refuse(429, "rate_limited", {}, { "Retry-After": String(rate.retryAfterSec) });

  let body: { wallet?: unknown; account?: unknown; publicKey?: unknown; signature?: unknown };
  try {
    const text = await readCappedBody(req, MAX_BODY);
    if (text === null) return refuse(413, "too_large");
    body = JSON.parse(text) as typeof body;
  } catch {
    return refuse(400, "bad_request");
  }
  if (!body || typeof body !== "object") return refuse(400, "bad_request");
  const wallet = questAddress(body.wallet);
  const account = questAddress(body.account);
  if (!wallet || !account) return refuse(400, "bad_request");
  if (wallet === account) return refuse(400, "same_account");
  if (!verifyLink(body)) return refuse(400, "bad_signature");

  try {
    const r = await storeQuestLink(wallet, account);
    if (!r.ok) return refuse(409, "already_linked", r.taken === "account" ? { taken: "account", linked: r.linked } : { taken: "wallet" });
  } catch {
    return refuse(503, "unavailable");
  }
  return NextResponse.json({ ok: true, wallet }, { headers: NO_STORE });
}
