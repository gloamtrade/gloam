/**
 * Moving a balance from a chain's old (Groth16) vault into its new
 * (post-quantum) vault, one note per transaction, through the move router:
 *
 *   router.migrate(unshield proof, root, nullifier, asset, amount,
 *                  newCommitment, newAmount, shield proof)
 *
 * The router spends the old note with an unshield whose recipient is the router
 * itself (the recipient is a public input of the proof, so nobody can redirect
 * it), then deposits what arrived into the new vault with shieldBound under a
 * commitment to a FRESH secret, in the same transaction. Either both happen or
 * neither does. The old vault keeps its cash-out fee on the way out, so the new
 * note holds `amount - fee` (moveAmount), read live from the old vault.
 *
 * Every note moves whole, so nothing is left behind in the old vault: a note of
 * 0 holds nothing and is skipped, and a note whose asset the new vault does not
 * take is listed as such (it can still be cashed out of the old vault).
 */
import { encodeFunctionData, type Address, type Hex } from "viem";
import { cashOutFee } from "./constants.js";
import type { PoseidonMerklePath } from "./merkle.js";
import { makeBoundNotePoseidon, noteCommitmentPoseidon, noteNullifierPoseidon, type BoundNote } from "./note.js";
import { fieldToHex, toField } from "./poseidon.js";
import type { Prover } from "./prove.js";
import { fieldToBytes32 } from "./proof.js";
import { buildPoseidonUnshieldWitness } from "./witness.js";

export const VAULT_MOVE_ROUTER_ABI = [
  {
    type: "function",
    name: "migrate",
    stateMutability: "nonpayable",
    inputs: [
      { name: "unshieldProof", type: "bytes" },
      { name: "root", type: "bytes32" },
      { name: "nullifier", type: "bytes32" },
      { name: "asset", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "newCommitment", type: "bytes32" },
      { name: "newAmount", type: "uint256" },
      { name: "shieldProof", type: "bytes" },
    ],
    outputs: [],
  },
] as const;

/** What lands in the new vault when `amount` leaves the old one at `feeBps`. */
export function moveAmount(amount: bigint, feeBps: number): bigint {
  return amount - cashOutFee(amount, feeBps);
}

export type MoveNoteInput = { amount: bigint; asset: Address };

/**
 * Sort notes into what moves, what holds nothing, and what the new vault does
 * not take. `takes(asset)` says whether the new vault lists an asset (its live
 * deposit limit is above 0).
 */
export function planVaultMove<T extends MoveNoteInput>(
  notes: readonly T[],
  takes: (asset: Address) => boolean,
  feeBps: number
): { move: T[]; empty: T[]; unlisted: T[]; total: Map<string, { in: bigint; out: bigint }> } {
  const move: T[] = [];
  const empty: T[] = [];
  const unlisted: T[] = [];
  const total = new Map<string, { in: bigint; out: bigint }>();
  for (const n of notes) {
    if (n.amount <= 0n || moveAmount(n.amount, feeBps) <= 0n) {
      empty.push(n);
      continue;
    }
    if (!takes(n.asset)) {
      unlisted.push(n);
      continue;
    }
    move.push(n);
    const key = n.asset.toLowerCase();
    const t = total.get(key) ?? { in: 0n, out: 0n };
    total.set(key, { in: t.in + n.amount, out: t.out + moveAmount(n.amount, feeBps) });
  }
  return { move, empty, unlisted, total };
}

export type VaultMove = {
  /** The new note in the new vault: keep its secret before anything is sent. */
  newNote: BoundNote & { amount: bigint; asset: Address };
  /** The old note's spend. */
  nullifier: Hex;
  root: Hex;
  amountIn: bigint;
  fee: bigint;
  /** The router call, ready to send (or to hand to the relay). */
  call: {
    to: Address;
    data: Hex;
    args: readonly [Hex, Hex, Hex, Address, bigint, Hex, bigint, Hex];
  };
};

/**
 * Build one note's move: the old vault's unshield proof (Groth16, to the
 * router) and the new vault's shield proof (post-quantum) for a fresh note.
 * `newSecret` is for tests; leave it out and a fresh random secret is drawn.
 */
export async function buildVaultMove(args: {
  router: Address;
  secretHex: Hex;
  amount: bigint;
  asset: Address;
  /** The note's path in the OLD vault's tree. */
  path: PoseidonMerklePath;
  /** The old vault's cash-out fee right now (readCashOutFeeBps). */
  feeBps: number;
  proveUnshield: Prover;
  proveShield: Prover;
  newSecret?: bigint;
}): Promise<VaultMove> {
  const fee = cashOutFee(args.amount, args.feeBps);
  const out = args.amount - fee;
  if (args.amount <= 0n || out <= 0n) throw new Error("This balance is empty, so there is nothing to move.");
  const w = await buildPoseidonUnshieldWitness({
    secretHex: args.secretHex,
    amount: args.amount,
    asset: args.asset,
    to: args.router,
    path: args.path,
  });
  if (!w.readyToProve) throw new Error(w.blocker ?? "This balance does not open with its key.");

  let fresh: BoundNote;
  if (args.newSecret !== undefined) {
    const secretField = toField(args.newSecret);
    const commitmentField = await noteCommitmentPoseidon(secretField, out, args.asset);
    const nullifierField = await noteNullifierPoseidon(secretField, commitmentField);
    fresh = {
      secret: fieldToHex(secretField),
      commitment: fieldToHex(commitmentField),
      nullifier: fieldToHex(nullifierField),
      secretField,
      commitmentField,
      nullifierField,
    };
  } else {
    fresh = await makeBoundNotePoseidon(out, args.asset);
  }

  // Shield first: it is the cheap one, and a fresh note that fails to prove leaves nothing spent.
  const shield = await args.proveShield({
    commitment: fresh.commitmentField.toString(),
    amount: out.toString(),
    asset: toField(BigInt(args.asset)).toString(),
    secret: fresh.secretField.toString(),
  });
  const unshield = await args.proveUnshield(w.circomInput);

  const root = fieldToBytes32(w.publicInputs.root);
  const nullifier = fieldToBytes32(w.publicInputs.nullifier);
  const callArgs = [unshield.proofBytes, root, nullifier, args.asset, args.amount, fresh.commitment, out, shield.proofBytes] as const;
  return {
    newNote: { ...fresh, amount: out, asset: args.asset },
    nullifier,
    root,
    amountIn: args.amount,
    fee,
    call: {
      to: args.router,
      data: encodeFunctionData({ abi: VAULT_MOVE_ROUTER_ABI, functionName: "migrate", args: callArgs }),
      args: callArgs,
    },
  };
}
