/**
 * Moving a balance from a chain's old (Groth16) vault into its new
 * (post-quantum) vault, one note per transaction, through the move router
 * (contracts/src/pq/GloamVaultMigrate.sol):
 *
 *   router.migrate((unshield proof, root, nullifier, asset, amount),
 *                  (shield proof, newCommitment, newAmount))
 *
 * The old note's unshield pays an escrow address the router derives from the
 * whole move (router.escrowFor: the chain, the note spent and the note made),
 * never the router itself: the recipient is a public input of the proof, so a
 * copied proof can't be sent with another new note, and a proof sent alone
 * leaves the money at that escrow, which only this move can open. In the same
 * transaction the router opens the escrow and deposits what arrived into the
 * new vault with shieldBound under a commitment to a FRESH secret. Either both
 * happen or neither does. The old vault keeps its cash-out fee on the way out
 * (router.arrivalFor, the same formula as moveAmount, read live).
 *
 * Every note moves whole, so nothing is left behind in the old vault: a note of
 * 0 holds nothing and is skipped, and a note whose asset the new vault does not
 * take is listed as such (it can still be cashed out of the old vault).
 */
import { encodeFunctionData, zeroHash, type Address, type Hex } from "viem";
import { cashOutFee } from "./constants.js";
import type { PoseidonMerklePath } from "./merkle.js";
import { makeBoundNotePoseidon, noteCommitmentPoseidon, noteNullifierPoseidon, type BoundNote } from "./note.js";
import { fieldToHex, hexToField, toField } from "./poseidon.js";
import type { Prover } from "./prove.js";
import { fieldToBytes32 } from "./proof.js";
import { buildPoseidonUnshieldWitness } from "./witness.js";

const SPEND = {
  type: "tuple",
  components: [
    { name: "proof", type: "bytes" },
    { name: "root", type: "bytes32" },
    { name: "nullifier", type: "bytes32" },
    { name: "asset", type: "address" },
    { name: "amount", type: "uint256" },
  ],
} as const;

const DEPOSIT = {
  type: "tuple",
  components: [
    { name: "proof", type: "bytes" },
    { name: "commitment", type: "bytes32" },
    { name: "amount", type: "uint256" },
  ],
} as const;

/** GloamVaultMigrate: the calls the app and the relay make, and its errors. */
export const VAULT_MOVE_ROUTER_ABI = [
  {
    type: "function",
    name: "migrate",
    stateMutability: "nonpayable",
    inputs: [
      { name: "s", ...SPEND },
      { name: "d", ...DEPOSIT },
    ],
    outputs: [{ name: "surplus", type: "uint256" }],
  },
  {
    type: "function",
    name: "escrowFor",
    stateMutability: "view",
    inputs: [
      { name: "nullifier", type: "bytes32" },
      { name: "asset", type: "address" },
      { name: "amountIn", type: "uint256" },
      { name: "commitment", type: "bytes32" },
      { name: "amountOut", type: "uint256" },
    ],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "arrivalFor",
    stateMutability: "view",
    inputs: [{ name: "amountIn", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  { type: "function", name: "from", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "to", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  { type: "function", name: "treasury", stateMutability: "view", inputs: [], outputs: [{ name: "", type: "address" }] },
  {
    type: "event",
    name: "Migrated",
    inputs: [
      { name: "nullifier", type: "bytes32", indexed: true },
      { name: "commitment", type: "bytes32", indexed: true },
      { name: "asset", type: "address", indexed: true },
      { name: "amountIn", type: "uint256", indexed: false },
      { name: "amountOut", type: "uint256", indexed: false },
      { name: "surplus", type: "uint256", indexed: false },
    ],
  },
  { type: "error", name: "InvalidAmount", inputs: [] },
  { type: "error", name: "EscrowUsed", inputs: [] },
  { type: "error", name: "EscrowNotOpened", inputs: [] },
  {
    type: "error",
    name: "ShortArrival",
    inputs: [
      { name: "arrived", type: "uint256" },
      { name: "wanted", type: "uint256" },
    ],
  },
  { type: "error", name: "Reentrancy", inputs: [] },
  { type: "error", name: "TokenCallFailed", inputs: [] },
  { type: "error", name: "NativeRefused", inputs: [] },
] as const;

/** The old note's side of a move: its unshield to the move's escrow. */
export type MoveSpend = { proof: Hex; root: Hex; nullifier: Hex; asset: Address; amount: bigint };
/** The new note's side: its shield proof binds `commitment` to exactly `amount`. */
export type MoveDeposit = { proof: Hex; commitment: Hex; amount: bigint };

/** What fixes a move's escrow address (router.escrowFor). */
export type MoveEscrowKey = { nullifier: Hex; asset: Address; amountIn: bigint; commitment: Hex; amountOut: bigint };
/** Reads router.escrowFor for a move (an eth_call). */
export type MoveEscrowReader = (key: MoveEscrowKey) => Promise<Address>;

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
  /** Where the old note's unshield pays (router.escrowFor of this move). */
  escrow: Address;
  /** The router call, ready to send (or to hand to the relay). */
  call: {
    to: Address;
    data: Hex;
    args: readonly [MoveSpend, MoveDeposit];
  };
};

function moveCall(router: Address, spend: MoveSpend, deposit: MoveDeposit): VaultMove["call"] {
  const args = [spend, deposit] as const;
  return { to: router, data: encodeFunctionData({ abi: VAULT_MOVE_ROUTER_ABI, functionName: "migrate", args }), args };
}

/**
 * Build one note's move: the new vault's shield proof (post-quantum) for a
 * fresh note, then the old vault's unshield proof (Groth16) to this move's
 * escrow, read from the router (`escrowFor`). `newSecret` is for tests; leave it
 * out and a fresh random secret is drawn.
 */
export async function buildVaultMove(args: {
  router: Address;
  secretHex: Hex;
  amount: bigint;
  asset: Address;
  /** The note's path in the OLD vault's tree. */
  path: PoseidonMerklePath;
  /** The old vault's cash-out fee right now (the router's arrivalFor uses the same formula). */
  feeBps: number;
  escrowFor: MoveEscrowReader;
  proveUnshield: Prover;
  proveShield: Prover;
  newSecret?: bigint;
}): Promise<VaultMove> {
  const fee = cashOutFee(args.amount, args.feeBps);
  const out = args.amount - fee;
  if (args.amount <= 0n || out <= 0n) throw new Error("This balance is empty, so there is nothing to move.");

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

  // The old note's nullifier, before its proof: the escrow depends on it.
  const oldSecret = hexToField(args.secretHex);
  const oldCommitment = await noteCommitmentPoseidon(oldSecret, args.amount, args.asset);
  const nullifier = fieldToBytes32(await noteNullifierPoseidon(oldSecret, oldCommitment));
  const escrow = await args.escrowFor({ nullifier, asset: args.asset, amountIn: args.amount, commitment: fresh.commitment, amountOut: out });
  if (!/^0x[0-9a-fA-F]{40}$/.test(escrow) || /^0x0{40}$/i.test(escrow)) throw new Error("Could not read where this move pays. Try again.");

  const w = await buildPoseidonUnshieldWitness({
    secretHex: args.secretHex,
    amount: args.amount,
    asset: args.asset,
    to: escrow,
    path: args.path,
  });
  if (!w.readyToProve) throw new Error(w.blocker ?? "This balance does not open with its key.");
  if (fieldToBytes32(w.publicInputs.nullifier).toLowerCase() !== nullifier.toLowerCase()) {
    throw new Error("This balance does not open with its key.");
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
  return {
    newNote: { ...fresh, amount: out, asset: args.asset },
    nullifier,
    root,
    amountIn: args.amount,
    fee,
    escrow,
    call: moveCall(
      args.router,
      { proof: unshield.proofBytes, root, nullifier, asset: args.asset, amount: args.amount },
      { proof: shield.proofBytes, commitment: fresh.commitment, amount: out }
    ),
  };
}

/**
 * Finish a move whose old-vault unshield landed on its own (someone sent the
 * public proof alone, or the move's own transaction was lost after it): the
 * money waits at the escrow, and only the same move opens it. The router skips
 * the unshield of a spent note, so this needs no proof of the old note, only a
 * fresh shield proof of the SAME new note (its secret is kept from the first try).
 */
export async function buildVaultMoveFinish(args: {
  router: Address;
  /** The old note's nullifier, asset and amount, as the first try named them. */
  nullifier: Hex;
  asset: Address;
  amountIn: bigint;
  /** The new note the first try made (its secret and amount). */
  fresh: { secretHex: Hex; amount: bigint };
  proveShield: Prover;
}): Promise<Pick<VaultMove, "call" | "nullifier"> & { commitment: Hex }> {
  const secret = hexToField(args.fresh.secretHex);
  const commitmentField = await noteCommitmentPoseidon(secret, args.fresh.amount, args.asset);
  const commitment = fieldToHex(commitmentField);
  const shield = await args.proveShield({
    commitment: commitmentField.toString(),
    amount: args.fresh.amount.toString(),
    asset: toField(BigInt(args.asset)).toString(),
    secret: secret.toString(),
  });
  return {
    nullifier: args.nullifier,
    commitment,
    call: moveCall(
      args.router,
      { proof: "0x", root: zeroHash, nullifier: args.nullifier, asset: args.asset, amount: args.amountIn },
      { proof: shield.proofBytes, commitment, amount: args.fresh.amount }
    ),
  };
}
