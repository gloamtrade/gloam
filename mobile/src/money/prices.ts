/**
 * Market prices in dollars for the tokens that aren't dollar stablecoins
 * (EURC, ETH, HYPE, BNB, $GLOAM), from CoinGecko by the same ids gloam.trade
 * lists (app/src/lib/tokens.ts). A token CoinGecko doesn't list yet has the
 * price id `mark:<address>`: gloam.trade's own marks (/api/token-marks, DEX
 * Screener's deepest pool), a fixed list that takes no input. Both are GETs, kept
 * a few minutes; a token with no price is simply left out of the balance until
 * one can be read.
 */
import { GLOAM_ORIGIN } from './config';

const API = 'https://api.coingecko.com/api/v3/simple/price';
const MARKS = `${GLOAM_ORIGIN}/api/token-marks`;
const FRESH_MS = 5 * 60_000;
/** A price older than this is not shown: the token leaves the balance until a fresh one is read. */
export const STALE_MS = 6 * 60 * 60_000;

/** Ids asked in the last read (CoinGecko leaves out ids it doesn't list; those aren't asked again until the read is old). */
let cache: { at: number; asked: Set<string>; prices: Record<string, { usd: number; at: number }> } = { at: 0, asked: new Set(), prices: {} };
let marks: { at: number; byAddress: Record<string, number> } = { at: 0, byAddress: {} };

/** gloam.trade's marks, by lowercase address: the same answer for everyone, so asking says nothing about a wallet. */
async function markPrices(ids: string[], now: number, get: typeof fetch): Promise<Record<string, number>> {
  if (!ids.length) return {};
  if (now - marks.at >= FRESH_MS) {
    try {
      const res = await get(MARKS, { headers: { Accept: 'application/json' } });
      const j = res.ok ? ((await res.json()) as { marks?: Record<string, unknown> }) : null;
      const next: Record<string, number> = {};
      for (const [a, v] of Object.entries(j?.marks ?? {})) if (typeof v === 'number' && Number.isFinite(v) && v > 0) next[a.toLowerCase()] = v;
      if (Object.keys(next).length) marks = { at: now, byAddress: next };
    } catch {
      // the last good marks stand
    }
  }
  const out: Record<string, number> = {};
  if (now - marks.at > STALE_MS) return out;
  for (const id of ids) {
    const v = marks.byAddress[id.slice('mark:'.length).toLowerCase()];
    if (v !== undefined) out[id] = v;
  }
  return out;
}

export async function usdPrices(ids: string[], now = Date.now(), get: typeof fetch = fetch): Promise<Record<string, number>> {
  const all = [...new Set(ids)].filter(Boolean).sort();
  const marked = await markPrices(all.filter((id) => id.startsWith('mark:')), now, get);
  const want = all.filter((id) => !id.startsWith('mark:'));
  if (!want.length) return marked;
  return { ...(await geckoPrices(want, now, get)), ...marked };
}

async function geckoPrices(want: string[], now: number, get: typeof fetch): Promise<Record<string, number>> {
  const fresh = now - cache.at < FRESH_MS;
  if (fresh && want.every((id) => cache.asked.has(id))) return pick(want, now);
  try {
    const res = await get(`${API}?ids=${encodeURIComponent(want.join(','))}&vs_currencies=usd`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return pick(want, now);
    const j = (await res.json()) as Record<string, { usd?: unknown }>;
    const prices = { ...cache.prices };
    for (const id of want) {
      const v = j?.[id]?.usd;
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) prices[id] = { usd: v, at: now };
    }
    cache = { at: now, asked: new Set([...(fresh ? cache.asked : []), ...want]), prices };
    return pick(want, now);
  } catch {
    return pick(want, now);
  }
}

/** The cached prices for `ids` that are young enough to show. */
function pick(ids: string[], now: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of ids) {
    const p = cache.prices[id];
    if (p && now - p.at <= STALE_MS) out[id] = p.usd;
  }
  return out;
}
