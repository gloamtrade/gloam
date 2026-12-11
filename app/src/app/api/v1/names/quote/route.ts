import { ApiError, jsonBody, requireKeyEnv, withApiKey } from "@/lib/partnersApi";
import { keyEnvForNetwork } from "@/lib/apiKeys";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { isQuoteId, namesAnyChainOn } from "@/lib/namesAnyChain";
import { QuoteRefused, deskConfig, makeNameQuote, quotePartnerFor, readNameQuote, readQuoteInput } from "@/lib/namesDeskServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY_BYTES = 8_192;
/** Name quotes a minute per partner account (all its keys) and per IP. */
const PER_MINUTE = 20;

function ready() {
  if (!namesAnyChainOn()) throw new ApiError(404, "off", "Names from other chains are not open.");
  const c = deskConfig();
  if (!c.ok) throw new ApiError(503, "not_ready", "Names from other chains are not open yet.");
  return c.config;
}

/**
 * A Gloam name priced in a token on another chain, for a partner's app:
 * { name, years, tag, holder, chainId, asset }. The partner's flat fee per private
 * payment, when set and approved with a Gloam address for fees on that network, is
 * added in the same token at the quote's prices and reaches the partner once the
 * name lands. A live key quotes the mainnets. The user then pays `amountWei` of
 * `asset` privately to `payTo` with `note` as the payment's private note, before
 * `expiresAt`. Read the outcome with GET ?id=.
 */
export async function POST(req: Request) {
  return withApiKey(req, async ({ key, partner }) => {
    const cfg = ready();
    const body = await jsonBody(req, MAX_BODY_BYTES);
    for (const [who, bucket] of [
      [`partner|${partner.id}`, "api-names-quote"],
      [clientIp(req), "api-names-quote-ip"],
    ] as const) {
      const rl = await hitRateLimit(who, bucket, PER_MINUTE, Date.now(), 60);
      if (!rl.allowed) throw new ApiError(429, "rate_limited", `At most ${PER_MINUTE} name quotes a minute. Retry in ${rl.retryAfterSec} seconds.`);
    }
    try {
      const input = await readQuoteInput(body as never, cfg);
      requireKeyEnv(key, keyEnvForNetwork(input.net), input.net.label);
      const quote = await makeNameQuote(cfg, input, quotePartnerFor(partner, input.net, "api"));
      return { data: quote, status: 201 };
    } catch (e) {
      if (e instanceof QuoteRefused) throw new ApiError(e.status, e.code, e.message);
      throw e;
    }
  });
}

/** ?id=nq_… : the quote and where it is. */
export async function GET(req: Request) {
  return withApiKey(req, async () => {
    const cfg = ready();
    const id = new URL(req.url).searchParams.get("id");
    if (!isQuoteId(id)) throw new ApiError(400, "bad_id", "That is not a quote id.");
    const quote = await readNameQuote(cfg, id);
    if (!quote) throw new ApiError(404, "not_found", "No such quote.");
    return { data: quote };
  });
}
