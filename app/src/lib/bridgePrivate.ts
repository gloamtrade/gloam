"use client";

/**
 * Bringing money in straight to the private balance (app/api/bridge/private):
 * the browser makes the note and its shield proof for the exact amount, Relay
 * makes the deposit on arrival, and this settles the note once the vault
 * shows it. The note is saved before the wallet is asked, out of the balance
 * until it lands (sweepPending), so a closed tab never loses it:
 * reconcileClaims (lib/claimSweep) settles it on the next visit.
 */
import type { Address, Hex } from "viem";
import { appClaimEnv } from "./claimSweep";
import type { GloamNetwork } from "./networks";
import { makeBoundNotePoseidon } from "./notePoseidon";
import { proveShieldInBrowser } from "./proveClient";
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
  const proofBytes = opts.prove === false ? (`0x${"00".repeat(64)}` as Hex) : await proveBridgeNote(n, amount, asset);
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

/** The shield proof that binds a note to its amount and asset: what prepareBridgeNote proves. */
export async function proveBridgeNote(n: { commitment: string; secret: string }, amount: bigint, asset: Address): Promise<Hex> {
  const { proofBytes } = await proveShieldInBrowser({
    commitment: BigInt(n.commitment).toString(),
    amount: amount.toString(),
    asset: BigInt(asset).toString(),
    secret: BigInt(n.secret).toString(),
  });
  return proofBytes;
}

/** Count the note once the vault holds its commitment. Returns false while it hasn't landed. */
export async function settleBridgeNote(note: LocalNote, txHash: string | null): Promise<boolean> {
  const env = appClaimEnv();
  const seen = await env.chain.isCommitmentSeen(note.commitment).catch(() => false);
  if (!seen) return false;
  const leafIndex = await env.leafIndexOf(note.commitment).catch(() => undefined);
  updateLocalNote(note.id, {
    sweepPending: false,
    ...(leafIndex != null ? { leafIndex } : {}),
    ...(txHash && /^0x[0-9a-fA-F]{64}$/.test(txHash) ? { txHash: txHash as Hex } : {}),
  });
  return true;
}
