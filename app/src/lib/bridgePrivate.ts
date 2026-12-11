"use client";

/**
 * Bringing money in straight to the private balance (app/api/bridge/private):
 * the browser makes the note and its shield proof for the exact amount, Relay
 * makes the deposit on arrival, and this settles the note once the vault
 * shows it. The note is saved before the wallet is asked, out of the balance
 * until it lands (sweepPending), so a closed tab never loses it:
 * reconcileClaims (lib/claimSweep) settles it on the next visit.
 *
 * The proof is the network's vault's kind (lib/pqVaults): Groth16 on an old
 * vault, post-quantum (about 60 KB) on a new one. The note names that vault
 * (`pool`), so its later proofs are the same kind.
 */
import type { Address, Hex } from "viem";
import { appClaimEnv, type ClaimEnv } from "./claimSweep";
import { allNetworks, type GloamNetwork } from "./networks";
import { makeBoundNotePoseidon } from "./notePoseidon";
import { proveShieldInBrowser } from "./proveClient";
import type { ProofSystem } from "./pqVaults";
import { HASH_SCHEME, updateLocalNote, type LocalNote } from "./shield";
import { walletDepositSecret } from "./walletNotes";

/** A note for exactly `amount` of `asset` in this network's vault, and the proof that binds it. */
export async function prepareBridgeNote(
  amount: bigint,
  asset: Address,
  network: GloamNetwork,
  owner: Address,
  opts: { prove?: boolean } = {}
): Promise<{ note: LocalNote; proof: Hex }> {
  if (!network.pool) throw new Error("This network has no vault yet.");
  const n = await makeBoundNotePoseidon(amount, asset, await walletDepositSecret(network));
  // `prove: false` (a post-quantum swap's refund note): the note alone, its proof a
  // placeholder; the proof is made from the note's secret if a refund is ever wanted
  // (or, for a note whose proof is made while other work runs, with proveBridgeNote)
  const proofBytes =
    opts.prove === false ? (`0x${"00".repeat(64)}` as Hex) : await proveBridgeNote(n, amount, asset, network.proofSystem);
  const note: LocalNote = {
    id: `${Date.now()}-${n.commitment.slice(0, 10)}`,
    chainId: network.chainId,
    pool: network.pool,
    asset,
    amountWei: amount.toString(),
    commitment: n.commitment,
    secret: n.secret,
    nullifier: n.nullifier,
    bound: true,
    scheme: HASH_SCHEME,
    from: owner,
    createdAt: Date.now(),
    status: "open",
    source: "local",
  };
  return { note, proof: proofBytes };
}

/**
 * The shield proof that binds a note to its amount and asset: what prepareBridgeNote proves.
 * `system` is the vault's (the network's proofSystem); left out, the network the app is on.
 */
export async function proveBridgeNote(
  n: { commitment: string; secret: string },
  amount: bigint,
  asset: Address,
  system?: ProofSystem
): Promise<Hex> {
  const { proofBytes } = await proveShieldInBrowser(
    {
      commitment: BigInt(n.commitment).toString(),
      amount: amount.toString(),
      asset: BigInt(asset).toString(),
      secret: BigInt(n.secret).toString(),
    },
    system ? { system } : undefined
  );
  return proofBytes;
}

/** What settling a note reads: its vault, whether the commitment is in, and where. */
export type SettleEnv = Pick<ClaimEnv, "chainId" | "pool" | "leafIndexOf"> & { chain: Pick<ClaimEnv["chain"], "isCommitmentSeen"> };

/**
 * The vault the note was made for, on its own chain: the network the app is on
 * when it is that one, else the network that holds that vault (the page may
 * have switched while the money was on its way). Null when no network here has it.
 */
function envFor(note: LocalNote): SettleEnv | null {
  const same = (n: { chainId: number; pool: Address | null }) =>
    n.chainId === note.chainId && Boolean(n.pool) && n.pool!.toLowerCase() === note.pool.toLowerCase();
  const here = appClaimEnv();
  if (same(here)) return here;
  const net = allNetworks().find(same);
  return net ? appClaimEnv(undefined, net) : null;
}

/** Count the note once its vault holds its commitment. Returns false while it hasn't landed. */
export async function settleBridgeNote(note: LocalNote, txHash: string | null, env: SettleEnv | null = envFor(note)): Promise<boolean> {
  // Only the vault the note was made for can show it.
  if (!env || env.chainId !== note.chainId || !env.pool || env.pool.toLowerCase() !== note.pool.toLowerCase()) return false;
  const seen = await env.chain.isCommitmentSeen(note.commitment).catch(() => false);
  if (!seen) return false;
  const leafIndex = await env.leafIndexOf(note.commitment).catch(() => undefined);
  // on disk before it shows as landed; a write that fails leaves it for reconcileClaims
  await updateLocalNote(note.id, {
    sweepPending: false,
    ...(leafIndex != null ? { leafIndex } : {}),
    ...(txHash && /^0x[0-9a-fA-F]{64}$/.test(txHash) ? { txHash: txHash as Hex } : {}),
  }).catch(() => undefined);
  return true;
}
