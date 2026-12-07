/**
 * Post-quantum vaults in the app (EF warning on BN254, 6 Dec 2026).
 *
 * Each EVM chain gets a new vault whose proofs are hash-based. The addresses
 * live in the SDK (PQ_VAULTS in packages/sdk/src/pq.ts), empty until Duke
 * deploys. The app uses them only while NEXT_PUBLIC_PQ_VAULTS is 1, true, on
 * or yes (read at build time in the browser); off by default.
 *
 * With the switch on and a chain's new vault filled in, that network's `pool`
 * IS the new vault: deposits, sends, cash outs, the tree, proofs and the relay
 * all follow it, and its proofs are post-quantum (`proofSystem: "pq"`). The old
 * vault stays as `legacyVault`: its notes keep proving with Groth16, to move
 * across (lib/vaultMove) or cash out. Deposits reopen on that network only
 * (lib/depositsPause).
 *
 * Swaps and private name claims go through routers bound to the old vault, so
 * new ones are off on a network that moved until their routers move too.
 */
import { pqVaultFor, type ProofSystem } from "@gloamtrade/sdk";
import type { Address } from "viem";

export type { ProofSystem };

const ON = new Set(["1", "true", "on", "yes"]);

/** Whether the app uses the new vaults at all. Read when called, so a test can flip it before loading the network list. */
export function pqVaultsOn(): boolean {
  return ON.has((process.env.NEXT_PUBLIC_PQ_VAULTS ?? "").trim().toLowerCase());
}

/** The old vault of a network that moved: its notes prove with Groth16. */
export type LegacyVault = { pool: Address; deployBlock: bigint; proofSystem: "groth16" };

/** What a network gains from its new vault. */
export type PqFields = {
  /** How this network's vault (`pool`) checks proofs. */
  proofSystem: ProofSystem;
  /** The vault this network used before its new one, while notes may sit there; null when it has not moved. */
  legacyVault: LegacyVault | null;
  /** The router that moves a note from `legacyVault` into `pool` in one transaction; null when it has not moved. */
  moveRouter: Address | null;
};

/**
 * A network as the app uses it: pointed at its new vault when the switch is on
 * and the vault is filled in, unchanged (Groth16, no legacy vault) otherwise.
 */
export function withPqVault<N extends { chainId: number; pool: Address | null; deployBlock: bigint | null; testnet: boolean }>(
  net: N,
  on: boolean = pqVaultsOn()
): N & PqFields {
  const pq = on && net.pool && net.deployBlock !== null ? pqVaultFor(net.chainId) : null;
  if (!pq || !net.pool || net.deployBlock === null || pq.pool.toLowerCase() === net.pool.toLowerCase()) {
    return { ...net, proofSystem: "groth16", legacyVault: null, moveRouter: null };
  }
  return {
    ...net,
    pool: pq.pool,
    deployBlock: pq.deployBlock,
    proofSystem: "pq",
    legacyVault: { pool: net.pool, deployBlock: net.deployBlock, proofSystem: "groth16" },
    moveRouter: pq.router,
  };
}

/**
 * True when `chainId`'s vault is the new one in this build. Lib code keyed by
 * chain id (swap routers, the name registrar) uses it to keep new swaps and
 * claims off the old routers.
 */
export function movedToPq(chainId: number, on: boolean = pqVaultsOn()): boolean {
  return on && pqVaultFor(chainId) !== null;
}

/** The proof system of a vault on a chain, by address: the new vault is post-quantum, any other Groth16. */
export function proofSystemFor(net: { chainId: number; pool: string | null; proofSystem?: ProofSystem; legacyVault?: LegacyVault | null }, pool?: string | null): ProofSystem {
  const p = (pool ?? net.pool)?.toLowerCase();
  if (!p) return "groth16";
  if (net.legacyVault && net.legacyVault.pool.toLowerCase() === p) return "groth16";
  if (net.pool && net.pool.toLowerCase() === p) return net.proofSystem ?? "groth16";
  return "groth16";
}

/**
 * Gas a post-quantum proof check adds over Groth16 on a vault call, for the
 * chains where the app gives the wallet a fixed limit (lib/shield gasFor). An
 * estimate until the verifier's gas is measured on each chain: the wallet pays
 * only for the gas used, so headroom costs nothing.
 */
export const PQ_VERIFY_GAS = 10_000_000n;
