/** Cash-out fee, the same as gloam.trade (CASH_OUT_FEE_BPS = 50). Private payments between people are free. */
export const CASH_OUT_FEE_BPS = 50;
export const CASH_OUT_FEE_PERCENT = '0.5%';

export function cashOutFee(usd: number): number {
  return Math.round(usd * CASH_OUT_FEE_BPS) / 10_000;
}
