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
 *
 * A chain born post-quantum (the SDK's isPqOnlyChain: Arc) never had a Groth16
 * vault: its `pool` is its post-quantum vault from the start, whatever the
 * switch says, with no legacy vault and no move router.
 */
import { PQ_VAULTS, isPqOnlyChain, pqVaultFor, type ProofSystem, type PqVaultInput } from "@gloamtrade/sdk";
import type { Address } from "viem";

export type { ProofSystem };

const ON = new Set(["1", "true", "on", "yes"]);

/** Whether the app uses the new vaults at all. Read when called, so a test can flip it before loading the network list. */
export function pqVaultsOn(): boolean {
  return ON.has((process.env.NEXT_PUBLIC_PQ_VAULTS ?? "").trim().toLowerCase());
}

/**
 * Development only: NEXT_PUBLIC_PQ_VAULTS_DEV, a JSON table shaped like the
 * SDK's PQ_VAULTS ({"46630": {"pool": "0x...", "deployBlock": 1, "router": "0x..."}}),
 * for a local check of the move before anything is deployed (the recording
 * demo). A production build never reads it.
 */
function devTable(): Record<number, PqVaultInput> | null {
  if (process.env.NODE_ENV === "production") return null;
  const raw = process.env.NEXT_PUBLIC_PQ_VAULTS_DEV;
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, PqVaultInput>;
    if (!parsed || typeof parsed !== "object") return null;
    const out: Record<number, PqVaultInput> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!/^[0-9]+$/.test(k) || !v || typeof v !== "object") continue;
      out[Number(k)] = { pool: v.pool ?? null, deployBlock: v.deployBlock ?? null, router: v.router ?? null };
    }
    return out;
  } catch {
    return null;
  }
}

/** The new vaults this build knows: the SDK's table (with the development table over it outside production). */
export function pqTable(): Record<number, PqVaultInput> {
  const dev = devTable();
  return dev ? { ...PQ_VAULTS, ...dev } : PQ_VAULTS;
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
  // Born post-quantum (Arc): its one vault proves post-quantum, with nothing older to move from.
  if (isPqOnlyChain(net.chainId)) return { ...net, proofSystem: "pq", legacyVault: null, moveRouter: null };
  const pq = on && net.pool && net.deployBlock !== null ? pqVaultFor(net.chainId, pqTable()) : null;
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
 * chain id (swap routers, the name registrar, the gas a vault call asks for)
 * uses it to keep new swaps and claims off the old routers. Always true on a
 * chain born post-quantum (Arc), which has no other vault.
 */
export function movedToPq(chainId: number, on: boolean = pqVaultsOn()): boolean {
  if (isPqOnlyChain(chainId)) return true;
  return on && pqVaultFor(chainId, pqTable()) !== null;
}

/**
 * A network that moved, pointed back at its old vault (Groth16, nothing older):
 * for reading that vault's tree, spends and fee, and proving its notes. Null
 * when the network has not moved.
 */
export function oldVaultNetwork<N extends { pool: Address | null; deployBlock: bigint | null } & PqFields>(net: N): N | null {
  const old = net.legacyVault;
  if (!old) return null;
  return { ...net, pool: old.pool, deployBlock: old.deployBlock, proofSystem: "groth16", legacyVault: null, moveRouter: null };
}

/** One vault a network serves: its address, the block it was deployed at, and whether it is the old one a move left behind. */
export type ServedVault = { pool: Address; deployBlock: bigint; legacy: boolean };

/**
 * Every vault a network serves, the current one first: its own (`pool`), then,
 * once it moved, the old one (`legacyVault`), whose notes can still be paid out
 * or sent. Whatever reads what happened on a network (partner counts, the
 * on-chain match) reads both.
 */
export function vaultsOf(net: { pool: Address | null; deployBlock: bigint | null; legacyVault?: LegacyVault | null }): ServedVault[] {
  const out: ServedVault[] = [];
  if (net.pool && net.deployBlock !== null) out.push({ pool: net.pool, deployBlock: net.deployBlock, legacy: false });
  if (net.legacyVault) out.push({ pool: net.legacyVault.pool, deployBlock: net.legacyVault.deployBlock, legacy: true });
  return out;
}

/**
 * Every move router this build knows (the SDK's PQ_VAULTS): a note one of them
 * puts into a new vault is a moved note, never anyone's deposit.
 */
export function everyMoveRouter(): Address[] {
  return Object.values(pqTable())
    .map((v) => v?.router)
    .filter((r): r is string => typeof r === "string" && /^0x[0-9a-fA-F]{40}$/.test(r)) as Address[];
}

/**
 * The proof system of a vault on a chain, by address: the new vault is
 * post-quantum, any other Groth16. Every vault on a chain born post-quantum (Arc) is post-quantum.
 */
export function proofSystemFor(net: { chainId: number; pool: string | null; proofSystem?: ProofSystem; legacyVault?: LegacyVault | null }, pool?: string | null): ProofSystem {
  const p = (pool ?? net.pool)?.toLowerCase();
  if (!p) return "groth16";
  if (isPqOnlyChain(net.chainId)) return "pq";
  if (net.legacyVault && net.legacyVault.pool.toLowerCase() === p) return "groth16";
  if (net.pool && net.pool.toLowerCase() === p) return net.proofSystem ?? "groth16";
  return "groth16";
}

/**
 * Gas a post-quantum proof check adds over Groth16 on a vault call: on the
 * chains where the app gives the wallet a fixed limit (lib/shield gasFor, never
 * above the chain's per-transaction cap) and in the most the relay pays for a
 * cash out (lib/relay/server sendGasMost). On a Base fork with the real
 * verifiers (DEPLOY-PQ.md, pq-core 242c9133, 8 Dec) a whole vault call took:
 * deposit 5.7M, cash out 8.9M, private send 10.2M, move 6.1M (Tempo up to
 * 11.8M); Groth16 calls take 0.4M to 2M. Earlier verifiers needed 17.6M for a
 * private send, so the room stays wide. The wallet pays only for the gas used,
 * so headroom costs nothing.
 */
export const PQ_VERIFY_GAS = 16_000_000n;
