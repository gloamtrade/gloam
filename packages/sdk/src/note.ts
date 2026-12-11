/**
 * Poseidon note scheme. Matches the circom circuits + NoteLibPoseidon.sol.
 *   commitment = Poseidon(secret, amount, asset)
 *   nullifier  = Poseidon(secret, commitment)
 */

import type { Address, Hex } from "viem";
import { FIELD_PRIME, NATIVE_ASSET } from "./constants.js";
import {
  fieldToHex,
  hexToField,
  poseidon2,
  poseidon3,
  toField,
} from "./poseidon.js";

export const POSEIDON_PROOF_LAYOUT_VERSION = 2;

export interface BoundNote {
  secret: Hex;
  commitment: Hex;
  nullifier: Hex;
  secretField: bigint;
  commitmentField: bigint;
  nullifierField: bigint;
}

export async function randomSecretField(): Promise<bigint> {
  const bytes = new Uint8Array(31); // stay under the field
  crypto.getRandomValues(bytes);
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  return toField(v);
}

export async function noteCommitmentPoseidon(
  secret: bigint,
  amount: bigint,
  asset: Address = NATIVE_ASSET
): Promise<bigint> {
  return poseidon3(secret, amount, toField(BigInt(asset)));
}

export async function noteNullifierPoseidon(
  secret: bigint,
  commitment: bigint
): Promise<bigint> {
  return poseidon2(secret, commitment);
}

// ── where a new note's secret comes from ─────────────────────────────────────

/**
 * What a new note's secret is for, so a source can make it again later.
 *
 *   deposit  a note added from outside the vault (a deposit, a move into a new
 *            vault): the source hands out its next index for that vault.
 *   output   output `k` of the spend of the note whose nullifier is `spent`.
 *            The vault takes a nullifier once, so (spent, k) never repeats.
 *            k = 0 is a private send's first output when it stays with the
 *            sender (a cash-out split, a move, a sweep), 1 its change, 2 and 3
 *            a private swap's refund and output notes.
 */
export type NoteSecretRequest =
  | { kind: "deposit"; chainId: number; pool: Address }
  | { kind: "output"; spent: bigint; k: number; chainId?: number; pool?: Address };

/**
 * Makes note secrets. With none set (the default), every secret is drawn at
 * random, as before. A wallet-notes source (walletNoteSource) derives them from
 * the wallet instead, so the wallet alone can find the notes again. `secret`
 * returns null to fall back to a random secret.
 */
export interface NoteSecretSource {
  secret(req: NoteSecretRequest): Promise<bigint | null>;
}

let secretSource: NoteSecretSource | null = null;

/** Set (or with null, clear) where new note secrets come from in this process. One source at a time. */
export function setNoteSecretSource(source: NoteSecretSource | null): void {
  secretSource = source;
}

/** The source set now, or null when secrets are drawn at random. */
export function noteSecretSource(): NoteSecretSource | null {
  return secretSource;
}

/**
 * A new note's secret: from the source when one is set and answers, else drawn
 * at random. A source that throws (say, a wallet that now signs to a different
 * key) stops the note being made.
 */
export async function noteSecretFor(req: NoteSecretRequest): Promise<bigint> {
  const made = secretSource ? await secretSource.secret(req) : null;
  if (made === null || made === undefined) return randomSecretField();
  if (typeof made !== "bigint" || made <= 0n || made >= FIELD_PRIME) {
    throw new Error("The note secret source gave a value outside the field.");
  }
  return made;
}

/**
 * A note for `amount` of `asset`. `secret` (a field element) is for a caller
 * that made one itself (noteSecretFor); left out, it is drawn at random.
 */
export async function makeBoundNotePoseidon(
  amount: bigint,
  asset: Address = NATIVE_ASSET,
  secret?: bigint
): Promise<BoundNote> {
  if (secret !== undefined && (secret <= 0n || secret >= FIELD_PRIME)) throw new Error("A note secret is a non-zero field element.");
  const secretField = secret ?? (await randomSecretField());
  const commitmentField = await noteCommitmentPoseidon(secretField, amount, asset);
  const nullifierField = await noteNullifierPoseidon(secretField, commitmentField);
  return {
    secret: fieldToHex(secretField),
    commitment: fieldToHex(commitmentField),
    nullifier: fieldToHex(nullifierField),
    secretField,
    commitmentField,
    nullifierField,
  };
}

export async function openNotePoseidon(
  secretHex: Hex,
  amount: bigint,
  asset: Address
): Promise<{ commitment: Hex; nullifier: Hex }> {
  const secret = hexToField(secretHex);
  const c = await noteCommitmentPoseidon(secret, amount, asset);
  const n = await noteNullifierPoseidon(secret, c);
  return { commitment: fieldToHex(c), nullifier: fieldToHex(n) };
}
