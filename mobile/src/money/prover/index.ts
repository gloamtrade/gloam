import { CIRCUITS, type CircuitName } from './artifacts';
import { run } from './run';
import type { ProveOutput } from './types';

export type { CircuitName } from './artifacts';
export type { ProveOutput } from './types';

/**
 * Proves one Gloam circuit on this device. The circom input never leaves the
 * phone: only the public circuit files are fetched, and checked before use.
 */
export function prove(circuit: CircuitName, input: Record<string, string | string[]>): Promise<ProveOutput> {
  const c = CIRCUITS[circuit];
  return run({ wasm: c.wasm, zkey: c.zkey, input });
}
