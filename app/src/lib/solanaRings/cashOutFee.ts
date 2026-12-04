/**
 * The cash-out fee on Solana: the same 0.5% as the vaults on every other chain
 * (lib/cashOutFee CASH_OUT_FEE_BPS), taken from what is cashed out.
 *
 * Privacy Rings has no fee in its pool and the SDK refuses a withdrawal that
 * pays anyone but its one recipient, so a cash out is two withdrawals: the
 * amount less the fee to where it goes (first, so the money lands before
 * anything else), then the fee to Gloam's Solana fee address. Both are public
 * like every cash out, so the fee is countable from the chain (metrics, and
 * DefiLlama by that address).
 *
 * Off until NEXT_PUBLIC_SOLANA_FEE_RECIPIENT holds a Solana address: then a
 * cash out sends all of it to where it goes and nothing to Gloam.
 *
 * Checked by scripts/selftest-solana-rings.mts.
 */
import { isAddress, type Address } from "@solana/kit";
import { CASH_OUT_FEE_BPS } from "@/lib/cashOutFee";

/** Gloam's Solana fee address, or null (no fee) when unset or not a Solana address. */
export function feeRecipientFrom(raw: string | undefined): Address | null {
  const v = raw?.trim();
  return v && isAddress(v) ? (v as Address) : null;
}

export const SOLANA_FEE_RECIPIENT: Address | null = feeRecipientFrom(process.env.NEXT_PUBLIC_SOLANA_FEE_RECIPIENT);

/** The fee in bps while it is on, else 0. */
export const SOLANA_CASH_OUT_FEE_BPS = SOLANA_FEE_RECIPIENT ? CASH_OUT_FEE_BPS : 0;

/**
 * How `amount` (smallest units) is split: `out` to where it goes, `fee` to
 * Gloam, rounded down like the vaults' withdrawFee. No fee when it is off,
 * when it rounds to nothing, or when the cash out goes to the fee address
 * itself.
 */
export function cashOutSplit(
  amount: bigint,
  to?: string,
  recipient: Address | null = SOLANA_FEE_RECIPIENT,
  bps: number = CASH_OUT_FEE_BPS
): { out: bigint; fee: bigint } {
  if (amount <= 0n || recipient === null || to === recipient) return { out: amount, fee: 0n };
  const fee = (amount * BigInt(bps)) / 10_000n;
  return fee > 0n && fee < amount ? { out: amount - fee, fee } : { out: amount, fee: 0n };
}
