/**
 * Market prices in dollars for the tokens that aren't dollar stablecoins
 * (EURC, ETH, HYPE, BNB, $GLOAM), from CoinGecko by the same ids gloam.trade
 * lists (app/src/lib/tokens.ts). A GET, kept a few minutes; a token with no
 * price is simply left out of the balance until one can be read.
 */
const API = 'https://api.coingecko.com/api/v3/simple/price';
const FRESH_MS = 5 * 60_000;

let cache: { at: number; prices: Record<string, number> } = { at: 0, prices: {} };

export async function usdPrices(ids: string[], now = Date.now(), get: typeof fetch = fetch): Promise<Record<string, number>> {
  const want = [...new Set(ids)].filter(Boolean).sort();
  if (!want.length) return {};
  const missing = want.filter((id) => !(id in cache.prices));
  if (now - cache.at < FRESH_MS && !missing.length) return pick(cache.prices, want);
  try {
    const res = await get(`${API}?ids=${encodeURIComponent(want.join(','))}&vs_currencies=usd`, { headers: { Accept: 'application/json' } });
    if (!res.ok) return pick(cache.prices, want);
    const j = (await res.json()) as Record<string, { usd?: unknown }>;
    const next: Record<string, number> = { ...cache.prices };
    for (const id of want) {
      const v = j?.[id]?.usd;
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) next[id] = v;
    }
    cache = { at: now, prices: next };
    return pick(next, want);
  } catch {
    return pick(cache.prices, want);
  }
}

function pick(all: Record<string, number>, ids: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of ids) if (all[id] !== undefined) out[id] = all[id];
  return out;
}
