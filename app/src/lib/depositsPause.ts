/**
 * Deposits into the EVM vaults are paused from the app, the bring-in API and the
 * gas station while the vaults' proofs move off BN254 (Ethereum Foundation
 * warning, 6 Dec 2026). Nothing on chain changed: the limits are as they were,
 * and private payments, swaps and cash out keep working for money already
 * inside. Solana and Starknet don't use these vaults and stay open. Testnets
 * stay open for testing.
 *
 * Reopen: set NEXT_PUBLIC_DEPOSITS_OPEN=1 on Vercel and redeploy (it is read at
 * build time in the browser), or delete this pause.
 *
 * A network whose vault is the new, post-quantum one (lib/pqVaults: the switch
 * NEXT_PUBLIC_PQ_VAULTS on and its new vault filled in) takes deposits again:
 * they go into the new vault. The pause stays on every network that has not moved.
 */

export const DEPOSITS_PAUSED_TITLE = "Deposits are paused for now";
export const DEPOSITS_PAUSED_MESSAGE =
  "Deposits are paused for now. Your private balance, payments and cash out work as usual.";

/** Whether a new deposit into this EVM network's vault is refused right now. */
export function depositsPaused(net: { testnet: boolean; proofSystem?: "groth16" | "pq" }): boolean {
  if (net.proofSystem === "pq") return false;
  return !net.testnet && process.env.NEXT_PUBLIC_DEPOSITS_OPEN !== "1";
}
