/**
 * The money engine, as the app calls it: notes and deposit proofs made inside
 * the hidden WebView (src/money/prover), where @gloamtrade/sdk's Poseidon and
 * snarkjs run. Secrets are drawn there, handed back over postMessage in the same
 * process, and never sent to any server. Only the public circuit files are
 * fetched, checked against their fingerprints (prover/artifacts.ts).
 */
import { CIRCUITS } from './prover/artifacts';
import { ask } from './prover/run';
import type { EngineAnswer } from './prover/types';

type Hex = `0x${string}`;

export type MadeNote = EngineAnswer['makeNote'];

export const engine = {
  /** The engine is up, and which SDK it carries. */
  ping: () => ask({ op: 'ping' }),
  /** A fresh note for a deposit of `amountWei` of `asset`: secret, commitment, nullifier. */
  makeNote: (amountWei: bigint, asset: string) => ask({ op: 'makeNote', amountWei: amountWei.toString(), asset }),
  /** The commitment and nullifier a secret opens for this amount and asset. */
  openNote: (secret: string, amountWei: bigint, asset: string) => ask({ op: 'openNote', secret, amountWei: amountWei.toString(), asset }),
  /** The shieldBound proof that this note's commitment binds its amount and asset. */
  proveShield: (note: { secret: Hex; commitment: Hex }, amountWei: bigint, asset: string) =>
    ask({ op: 'proveShield', secret: note.secret, commitment: note.commitment, amountWei: amountWei.toString(), asset, files: CIRCUITS.shield }),
};
