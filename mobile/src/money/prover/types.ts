export type ProveFile = { url: string; sha256: string };

export type ProveRequest = { wasm: ProveFile; zkey: ProveFile; input: Record<string, string | string[]> };

export type Groth16Proof = { pi_a: string[]; pi_b: string[][]; pi_c: string[]; protocol: string; curve: string };

/** A proof, its public signals, and how long fetching the files and proving took. */
export type ProveOutput = { proof: Groth16Proof; publicSignals: string[]; loadMs: number; proveMs: number };
