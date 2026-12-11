/**
 * How often a wait for a transaction's receipt looks again, per chain, in ms.
 *
 * viem looks every 4 s on a chain that sets no block time, and none of Gloam's
 * chains set one. Most of them make a block every 0.1 to 0.5 s (read 11 December
 * 2026: Robinhood Chain about 0.1 s, Base 0.2 s, BNB Chain 0.45 s, Tempo and Arc
 * 0.5 s; Elysium is an Arbitrum Orbit chain like Robinhood Chain), so a send that
 * landed at once could sit unseen for up to 4 s more, once for every receipt a
 * flow waits for (a swap waits for up to four). There a receipt is looked for
 * every 250 ms. Ethereum and Sepolia make a block every 12 s: every 2 s, as their
 * clients already poll (lib/readTransport BLOCK_POLL_MS). Any other chain: every
 * second.
 *
 * Only how soon a receipt is seen changes: what counts as landed, and every
 * timeout, stay as they were.
 */
import { BLOCK_POLL_MS } from "./readTransport";

const FAST_MS = 250;
const DEFAULT_MS = 1_000;

/** Chains that make a block every half second or faster, mainnets and their testnets. */
export const FAST_RECEIPT_CHAINS: ReadonlySet<number> = new Set([
  4663, 46630, // Robinhood Chain
  99901, 99801, // Elysium
  8453, 84532, // Base
  4217, 42431, // Tempo
  56, // BNB Chain
  5042, // Arc
]);

/** How often to look for a receipt on `chainId` (unknown: every second). */
export function receiptPollMs(chainId: number | undefined | null): number {
  if (chainId == null) return DEFAULT_MS;
  const slow = BLOCK_POLL_MS[chainId];
  if (slow) return slow;
  return FAST_RECEIPT_CHAINS.has(chainId) ? FAST_MS : DEFAULT_MS;
}
