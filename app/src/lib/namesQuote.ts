/**
 * The price of a Gloam name in another chain's token, for names from any chain
 * (lib/namesAnyChain). Pure: the server reads the prices and the registry
 * (lib/namesDeskServer) and hands them in.
 *
 * The registry charges $GLOAM (priceOf). A quote turns that into the token the
 * person pays with: the $GLOAM price in dollars, a margin, then the token's
 * price in dollars. The token amount is fixed for the quote's ten minutes. The
 * margin covers $GLOAM and the token moving in that time, so the desk can still
 * buy back what it spent. If the registry's own $GLOAM price is higher than the
 * quote's when the name is registered (the owner changed prices), the payment
 * is refunded instead of the desk paying the difference.
 */

/** Paid in a dollar stablecoin: only $GLOAM moves while the quote is open. */
export const MARGIN_BPS_STABLE = 200;
/** Paid in a token that moves too (ETH, HYPE, CLOAK): both sides can move. */
export const MARGIN_BPS_VOLATILE = 500;
/** No quote is made past this many dollars: a price that far off is a broken feed, not a name. */
export const MAX_QUOTE_USD = 2_000;
/** A payment worth less than this is not refunded on its own: the refund's proof and gas would cost more. */
export const REFUND_FLOOR_USD = 0.25;

/** A positive finite dollar price as an exact fraction num/den, from its 16 significant digits. */
export function usdFraction(usd: number): { num: bigint; den: bigint } | null {
  if (!Number.isFinite(usd) || usd <= 0) return null;
  const [mant, expRaw] = usd.toExponential(15).split("e");
  const exp = Number(expRaw);
  const digits = BigInt(mant!.replace(".", ""));
  // mant has 15 digits after the point: value = digits * 10^(exp - 15)
  const shift = exp - 15;
  return shift >= 0 ? { num: digits * 10n ** BigInt(shift), den: 1n } : { num: digits, den: 10n ** BigInt(-shift) };
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** The smallest step an amount is rounded up to: cents for a dollar stablecoin, at most 6 decimals otherwise. */
export function amountStep(decimals: number, stable: boolean): bigint {
  const keep = stable ? 2 : 6;
  return decimals > keep ? 10n ** BigInt(decimals - keep) : 1n;
}

const roundUp = (wei: bigint, step: bigint) => ceilDiv(wei, step) * step;

export type QuoteInput = {
  /** The registry's price for the name and years, in $GLOAM wei (18 decimals). */
  gloamWei: bigint;
  /** Dollars per $GLOAM. */
  gloamUsd: number;
  /** Dollars per payment token. 1 for a dollar stablecoin. */
  assetUsd: number;
  decimals: number;
  stable: boolean;
  /** The partner's flat fee per private payment, in US cents (0 to 100), or 0. */
  feeCents: number;
};

export type QuoteAmounts = {
  /** For the name, margin included. */
  nameWei: bigint;
  /** The partner's fee in the same token. */
  feeWei: bigint;
  /** What to pay in all. */
  amountWei: bigint;
  /** The name part in dollars, at the quote's prices. */
  usd: number;
  feeUsd: number;
};

/** The token amounts for a name, or a plain reason there is no quote. */
export function quoteAmounts(q: QuoteInput): QuoteAmounts | { problem: string } {
  if (q.gloamWei <= 0n) return { problem: "The registry has no price for this name." };
  const g = usdFraction(q.gloamUsd);
  const a = usdFraction(q.stable ? 1 : q.assetUsd);
  if (!g) return { problem: "There is no $GLOAM price right now. Try again in a minute." };
  if (!a) return { problem: "There is no price for this token right now. Try another one." };
  if (!Number.isInteger(q.decimals) || q.decimals < 0 || q.decimals > 36) return { problem: "This token is not supported." };
  const margin = BigInt(10_000 + (q.stable ? MARGIN_BPS_STABLE : MARGIN_BPS_VOLATILE));
  const unit = 10n ** BigInt(q.decimals);
  const step = amountStep(q.decimals, q.stable);
  // tokens = gloamWei / 1e18 * gloamUsd * margin / 1e4 / assetUsd, in the token's smallest unit
  const nameWei = roundUp(ceilDiv(q.gloamWei * g.num * a.den * margin * unit, 10n ** 18n * g.den * a.num * 10_000n), step);
  const cents = Number.isInteger(q.feeCents) && q.feeCents > 0 && q.feeCents <= 100 ? BigInt(q.feeCents) : 0n;
  const feeWei = cents === 0n ? 0n : roundUp(ceilDiv(cents * a.den * unit, 100n * a.num), step);
  const usd = (Number(q.gloamWei) / 1e18) * q.gloamUsd;
  if (!(usd > 0) || usd > MAX_QUOTE_USD) return { problem: "This name can't be quoted right now. Try again later." };
  return { nameWei, feeWei, amountWei: nameWei + feeWei, usd, feeUsd: Number(cents) / 100 };
}

/** The least of a token worth refunding on its own (REFUND_FLOOR_USD), or null when the token has no price. */
export function refundFloorWei(assetUsd: number | null, decimals: number, stable: boolean): bigint | null {
  const a = usdFraction(stable ? 1 : assetUsd ?? NaN);
  if (!a) return null;
  const floor = usdFraction(REFUND_FLOOR_USD)!;
  return ceilDiv(floor.num * a.den * 10n ** BigInt(decimals), floor.den * a.num);
}

/** A token amount as text, for messages: at most `max` decimals, no trailing zeros. */
export function tokenText(wei: bigint, decimals: number, max = 6): string {
  const unit = 10n ** BigInt(decimals);
  const whole = wei / unit;
  let frac = (wei % unit).toString().padStart(decimals, "0").slice(0, Math.min(max, decimals));
  frac = frac.replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}
