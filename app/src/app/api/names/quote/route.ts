import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { isQuoteId, namesAnyChainOn } from "@/lib/namesAnyChain";
import { QuoteRefused, deskConfig, makeNameQuote, quotePartnerFor, readNameQuote, readQuoteInput } from "@/lib/namesDeskServer";
import { resolveLinkCode } from "@/lib/partnerLinks";
import { logSafe } from "@/lib/logSafe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Quotes one person can ask for: a minute, and a day. */
const PER_MINUTE = 6;
const PER_DAY = 40;
/** Quotes for one Gloam address a day, from anywhere. */
const PER_TAG_DAY = 20;
/** Status reads a minute (the card polls one quote every few seconds). */
const READS_PER_MINUTE = 40;
const MAX_BODY_BYTES = 8_192;

const fail = (status: number, code: string, error: string) => NextResponse.json({ ok: false, code, error }, { status });
const OFF = () => fail(404, "off", "Names from other chains are not open.");

/**
 * A name on Robinhood Chain, priced in a token on another chain (lib/namesAnyChain):
 * { name, years, tag, holder, chainId, asset, partnerCode? }. `tag` is the Gloam
 * address the name points at and a refund goes to; `holder` the wallet that will
 * hold it. A partner's live link code adds the partner's fee to the quote. The answer
 * says what to pay, to which Gloam address, with which private note, by when.
 * Nothing is moved here.
 */
export async function POST(req: Request) {
  if (!namesAnyChainOn()) return OFF();
  const c = deskConfig();
  if (!c.ok) return fail(503, "not_ready", "Names from other chains are not open yet.");
  const ip = clientIp(req);
  const now = Date.now();
  for (const [limit, bucket, window] of [
    [PER_MINUTE, "names-quote", 60],
    [PER_DAY, "names-quote-day", 86_400],
  ] as const) {
    const rl = await hitRateLimit(ip, bucket, limit, now, window);
    if (!rl.allowed) return fail(429, "rate_limited", "Too many quotes. Try again in a little while.");
  }
  const text = await req.text().catch(() => "");
  if (text.length > MAX_BODY_BYTES) return fail(413, "too_large", "The request is too large.");
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
    if (!body || typeof body !== "object") throw new Error();
  } catch {
    return fail(400, "bad_request", "Send the name, years, Gloam address, wallet, network and token as JSON.");
  }
  try {
    const input = await readQuoteInput(body as never, c.config);
    // counted per address, under a hash of it (the limiter folds case, and an address is case-sensitive)
    const tagId = createHash("sha256").update(input.tag).digest("hex");
    const perTag = await hitRateLimit(tagId, "names-quote-tag", PER_TAG_DAY, now, 86_400);
    if (!perTag.allowed) return fail(429, "rate_limited", "Too many quotes for this Gloam address today.");
    let partner = null;
    if (body.partnerCode !== undefined && body.partnerCode !== null && body.partnerCode !== "") {
      const r = await resolveLinkCode(body.partnerCode);
      if (r) partner = quotePartnerFor(r.partner, input.net, "link");
    }
    const quote = await makeNameQuote(c.config, input, partner);
    return NextResponse.json({ ok: true, quote });
  } catch (e) {
    if (e instanceof QuoteRefused) return fail(e.status, e.code, e.message);
    console.error("gloam_names_quote_failed", logSafe(e));
    return fail(503, "unavailable", "Could not make a quote right now. Try again shortly.");
  }
}

/** ?id=nq_… : where a quote is (open, paid, registered, refunding, refunded, expired). */
export async function GET(req: Request) {
  if (!namesAnyChainOn()) return OFF();
  const c = deskConfig();
  if (!c.ok) return fail(503, "not_ready", "Names from other chains are not open yet.");
  const rl = await hitRateLimit(clientIp(req), "names-quote-read", READS_PER_MINUTE, Date.now(), 60);
  if (!rl.allowed) return fail(429, "rate_limited", "Too many requests. Slow down and retry.");
  const id = new URL(req.url).searchParams.get("id");
  if (!isQuoteId(id)) return fail(400, "bad_id", "That is not a quote id.");
  try {
    const quote = await readNameQuote(c.config, id);
    if (!quote) return fail(404, "not_found", "No such quote.");
    return NextResponse.json({ ok: true, quote }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("gloam_names_quote_read_failed", logSafe(e));
    return fail(503, "unavailable", "Could not read this quote right now.");
  }
}
