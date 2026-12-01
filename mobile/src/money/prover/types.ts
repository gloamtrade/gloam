export type ProveFile = { url: string; sha256: string };

export type ProveRequest = { wasm: ProveFile; zkey: ProveFile; input: Record<string, string | string[]> };

export type Groth16Proof = { pi_a: string[]; pi_b: string[][]; pi_c: string[]; protocol: string; curve: string };

/** A proof, its public signals, and how long fetching the files and proving took. */
export type ProveOutput = { proof: Groth16Proof; publicSignals: string[]; loadMs: number; proveMs: number };

type Hex = `0x${string}`;

/**
 * What the money engine (scripts/engine/entry.mjs, in the same WebView) does.
 * High level only: the app asks for a note or a proof and gets back hex and
 * decimal strings. Secrets made here go back to the app over postMessage, in the
 * same process, and nowhere else.
 */
export type EngineRequest =
  | { op: 'ping' }
  | { op: 'makeNote'; amountWei: string; asset: string }
  | { op: 'openNote'; secret: string; amountWei: string; asset: string }
  | { op: 'proveShield'; secret: string; commitment: string; amountWei: string; asset: string; files: { wasm: ProveFile; zkey: ProveFile } };

export type EngineAnswer = {
  ping: { pong: true; sdk: string };
  makeNote: { secret: Hex; commitment: Hex; nullifier: Hex };
  openNote: { commitment: Hex; nullifier: Hex };
  proveShield: { proofBytes: Hex; publicSignals: string[]; loadMs: number; proveMs: number };
};

/** Anything the WebView page takes: a raw proof, or an engine request. */
export type PageRequest = ProveRequest | EngineRequest;
