/** Gloam hash-based proofs (gloam-pq v1). See ../DESIGN.md. */
export type PqCircuit = "shield" | "transfer" | "unshield";

/** BN254 scalar field modulus. Every public input and field element in a proof is below it. */
export declare const FIELD_MODULUS: bigint;

/** Circuit ids written in proof byte 4. */
export declare const CIRCUIT_IDS: Readonly<Record<PqCircuit, number>>;

/**
 * Load the prover/verifier wasm. In the browser pass the bytes (or a URL fetch result);
 * in Node the default reads js/pq_prover.wasm next to this file.
 */
export declare function init(wasmBytes?: Uint8Array | ArrayBuffer): Promise<void>;

/** Parse and pin a circuit's R1CS. Throws if its digest is not the pinned one. */
export declare function loadCircuit(circuit: PqCircuit, r1csBytes: Uint8Array): Promise<void>;

/**
 * Prove. Runs the Circom witness generator on `input`, then the hash-based prover.
 * publicInputs are in the vault's order (same as snarkjs publicSignals today).
 */
export declare function prove(
  circuit: PqCircuit,
  r1csBytes: Uint8Array,
  witnessGenWasm: Uint8Array,
  input: Record<string, unknown>,
): Promise<{ proof: Uint8Array; publicInputs: bigint[] }>;

/** Same checks as the Solidity verifier, on the same bytes. Needs loadCircuit (or prove) first. */
export declare function verify(circuit: PqCircuit, proof: Uint8Array, publicInputs: bigint[]): Promise<boolean>;

/** Circom witness (wire 0 = 1) for `input`, from the circuit's witness generator wasm. */
export declare function calculateWitness(witnessGenWasm: Uint8Array, input: Record<string, unknown>): Promise<bigint[]>;

/** Prove from a ready witness (wire 0 = 1). */
export declare function proveWitness(
  circuit: PqCircuit,
  r1csBytes: Uint8Array,
  witness: bigint[],
): Promise<{ proof: Uint8Array; publicInputs: bigint[] }>;

/** Proof as 0x hex, for contract calls. */
export declare function toHex(proof: Uint8Array): `0x${string}`;
