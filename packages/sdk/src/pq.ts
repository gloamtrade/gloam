/**
 * Post-quantum vaults: the EVM vaults move off Groth16 on BN254 (Ethereum
 * Foundation, 6 Dec 2026: BN254 must be treated as insecure) to a hash-based
 * proof of the same circuits. The circuits, the note format, Poseidon over the
 * BN254 scalar field, the depth-20 tree and the public inputs (and their order)
 * stay exactly as they are; only the proof system changes, so a new vault has
 * the same ABI (shieldBound, transfer, unshield) as the old one.
 *
 * Each chain gets a NEW vault next to the old one. Notes in the old vault keep
 * proving with Groth16 (cash out, and the move across); notes in the new vault
 * prove with the hash-based prover. A vault's proof system is decided by its
 * address (proofSystemOf), never by a setting a page can flip.
 *
 * PQ_VAULTS is FILLED IN ON DEPLOY: each new vault, the block its deploy landed
 * in, and the move router next to it. Until a chain has a pool and a block,
 * nothing here offers a new vault there.
 *
 * A chain born post-quantum (PQ_ONLY_CHAIN_IDS: Arc) never had a Groth16 vault:
 * its one vault is the post-quantum vault, with no old vault and no move router,
 * so every vault there proves post-quantum, whatever a switch says.
 *
 * The prover is injected the same way as Groth16 (Prover): pqProver binds a
 * PqBackend (pqWasmBackend, the hash-based prover's wasm build, in the browser's
 * worker and in node) and the circuit's files to a Prover, and refuses a proof
 * whose public inputs are not the ones the witness says. stubPqBackend is for
 * tests and the recording demo only: no vault accepts its proofs.
 */
import { bytesToHex, encodeAbiParameters, hexToBytes, isAddress, keccak256, type Address, type Hex } from "viem";
import type { PoolCircuit } from "./constants.js";
import { ARC_MAINNET, ARC_MAINNET_CHAIN_ID } from "./arc.js";

/** How a vault's proofs are made: Groth16 on BN254 (the old vaults) or the hash-based post-quantum system (the new ones). */
export type ProofSystem = "groth16" | "pq";

/** The circuits the vaults check on chain; the same three on the new vaults. */
export type PqCircuit = PoolCircuit;

/** A row of PQ_VAULTS as written: empty (null) until that vault is deployed. */
export type PqVaultInput = { pool: string | null; deployBlock: number | bigint | null; router: string | null };

/** A chain's new vault, with its deploy block and the router that moves notes into it from the old vault. */
export type PqVault = { pool: Address; deployBlock: bigint; router: Address | null };

/**
 * Chains whose only Gloam vault is a post-quantum one (born post-quantum: no old
 * vault, no move router, nothing to move). Arc mainnet (5042) launches this way
 * (DEPLOY-ARC.md). On these chains a vault is never Groth16.
 */
export const PQ_ONLY_CHAIN_IDS: ReadonlySet<number> = new Set([ARC_MAINNET_CHAIN_ID]);

/** True on a chain whose only Gloam vault proves post-quantum (PQ_ONLY_CHAIN_IDS). */
export function isPqOnlyChain(chainId: number): boolean {
  return PQ_ONLY_CHAIN_IDS.has(chainId);
}

/**
 * The new (post-quantum) vault per chain id. Empty until each one is deployed
 * (contracts/script/DeployPQVault.s.sol, settings in contracts/deployments/pq-plan.json:
 * each deploy prints the vault, its first block and the move router).
 */
export const PQ_VAULTS: Record<number, PqVaultInput> = {
  // Robinhood Chain mainnet
  4663: { pool: "0xc62c2485f9cd4485f506be5f8a897645e7cf387e", deployBlock: 133321069, router: "0xd484ecdc10d972684cdace683f5312daebaa7b8d" },
  // Tempo mainnet
  4217: { pool: "0x9d32c9412d7766d303f33f8188b786d0ab2d1a09", deployBlock: 52937341, router: "0xf74f82aaabef64bef8b528eeaff32d88195c76a1" },
  // Base mainnet
  8453: { pool: "0xecba273cbece6b3b26d8f5c95c52a9685fab45c6", deployBlock: 67978015, router: "0x1600413156a35989233cdfd22a5cf31444f3ad46" },
  // Ethereum mainnet
  1: { pool: "0x0754b84232f18f6718cf4b7fc6463863a7dae51d", deployBlock: 26589843, router: "0xbb7ff785e5250b8df98d26ec6d6de687eb8bc2e3" },
  // Elysium mainnet
  99901: { pool: "0x10c4b04c78c9d4713877f36f0ded13ac61f487e1", deployBlock: 20559329, router: "0xf693e718f0a5608b435a1de9f9935b728cdf7611" },
  // BNB Chain mainnet
  56: { pool: "0x0fc0f7748907300c7f518ae6d5da4d501b5888a2", deployBlock: 138264905, router: "0xd1ac09f16c4a09c6048f4d9cee1322880a868507" },
  // Arc mainnet, born post-quantum: its one vault, from ARC_MAINNET (src/arc.ts, written by
  // contracts/arc-mainnet-after-deploy.sh), with no move router since there is no old vault.
  [ARC_MAINNET_CHAIN_ID]: { pool: ARC_MAINNET.pool, deployBlock: ARC_MAINNET.deployBlock, router: null },
  // Base Sepolia (testnet)
  84532: { pool: "0xe5449fdd96072c44fca678bcc5cc3733ba4a8e7c", deployBlock: 69176321, router: "0x0d717ffed340fec88c3db612c49c830ae9c974ab" },
  // Ethereum Sepolia (testnet)
  11155111: { pool: null, deployBlock: null, router: null },
  // Robinhood Chain testnet
  46630: { pool: null, deployBlock: null, router: null },
  // Tempo Moderato (testnet)
  42431: { pool: null, deployBlock: null, router: null },
};

function checkedVault(input: PqVaultInput | undefined, where: string): PqVault | null {
  if (!input || !input.pool || input.deployBlock === null || input.deployBlock === undefined) return null;
  if (!isAddress(input.pool, { strict: false })) throw new Error(`${where}: pool ${input.pool} is not an address.`);
  if (input.router && !isAddress(input.router, { strict: false })) throw new Error(`${where}: router ${input.router} is not an address.`);
  const deployBlock = BigInt(input.deployBlock);
  if (deployBlock <= 0n) throw new Error(`${where}: deploy block must be above 0.`);
  return { pool: input.pool as Address, deployBlock, router: (input.router as Address | null) ?? null };
}

/** The new vault on `chainId`, or null while it is not filled in. */
export function pqVaultFor(chainId: number, table: Record<number, PqVaultInput> = PQ_VAULTS): PqVault | null {
  return checkedVault(table[chainId], `PQ_VAULTS[${chainId}]`);
}

/**
 * The proof system of the vault at `pool` on `chainId`: "pq" for that chain's new
 * vault, and for any vault on a chain born post-quantum (isPqOnlyChain), which never had another.
 */
export function proofSystemOf(chainId: number, pool: string | null | undefined, table: Record<number, PqVaultInput> = PQ_VAULTS): ProofSystem {
  if (isPqOnlyChain(chainId) && pool) return "pq";
  const v = pqVaultFor(chainId, table);
  return v && pool && v.pool.toLowerCase() === pool.toLowerCase() ? "pq" : "groth16";
}

// ---------------------------------------------------------------- artifacts

/**
 * The hash-based prover's files, served next to the Groth16 ones
 * (GLOAM_ARTIFACTS_URL/pq/..., app/public/circuits/pq/), each pinned by SHA-256
 * and checked before it is used. The witness is made by the same circom .wasm
 * the Groth16 proofs use (CIRCUIT_SHA256.wasm). The pins are pq-core's
 * (packages/pq-prover/artifacts/SHA256SUMS); empty pins would mean the prover is
 * not in this version, and pqArtifactsReady() false.
 */
export const PQ_ARTIFACTS: {
  /** The prover's source revision the files were built from. */
  source: string | null;
  /** The prover and verifier, compiled to WebAssembly (packages/pq-prover/js/pq_prover.wasm, plain C ABI). */
  prover: { file: string; sha256: string };
  /**
   * Each circuit's blob (packages/pq-prover/artifacts/<circuit>.pqc): the circuit
   * in the layout the prover and the on-chain verifier read, never the raw .r1cs.
   * The module also checks its Keccak against the digest it was built with.
   */
  blob: Record<PqCircuit, { file: string; sha256: string }>;
} = {
  source: "pq/core 242c9133",
  prover: { file: "pq/pq_prover.wasm", sha256: "cb367438fb8c088440e6b19b9341edf16f36634bbb3de9b1168e9a46b5606ddb" },
  blob: {
    shield: { file: "pq/shield.pqc", sha256: "65f5a3c55fe865f412f05a0eddd418906b7b59c790dc913b6f3548d6b75a9518" },
    transfer: { file: "pq/transfer.pqc", sha256: "55d5dd5e22b1891351e53c79525e9c8e70420cdd2dc65eee4d65e6c07e36eca8" },
    unshield: { file: "pq/unshield.pqc", sha256: "995b295f4bbecd38732b2bf106cc09ee0764c0f111bbff2a8ec0900c70c4f1ba" },
  },
};

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** True once every hash-based prover file is pinned in this version. */
export function pqArtifactsReady(a: typeof PQ_ARTIFACTS = PQ_ARTIFACTS): boolean {
  return (
    SHA256_HEX.test(a.prover.sha256) &&
    (Object.keys(a.blob) as PqCircuit[]).every((c) => SHA256_HEX.test(a.blob[c].sha256))
  );
}

/** Said whenever a post-quantum proof is asked for before the prover is in. */
export const PQ_NOT_READY_MESSAGE = "Post-quantum proofs are not ready in this version yet.";

/**
 * Largest proof the app, SDK and relay pass on. Hash-based proofs of these
 * circuits are tens of KB; anything past this is refused before it is sent.
 */
export const PQ_PROOF_MAX_BYTES = 256 * 1024;

// ---------------------------------------------------------------- prover

/** What the hash-based prover is handed: the circuit, its .pqc blob, its witness generator, and the circom input. */
export type PqProveArgs = {
  circuit: PqCircuit;
  /** The circuit's .pqc blob (PQ_ARTIFACTS.blob), not its .r1cs. */
  blob: Uint8Array;
  /** The circom witness generator (the circuit's .wasm). */
  wasm: Uint8Array;
  input: Record<string, string | string[]>;
};

/**
 * The shared interface of the hash-based prover (native, wasm and the
 * Solidity verifier take the same proof bytes and public inputs).
 */
export interface PqBackend {
  /** "stub" proofs never verify on chain. */
  readonly kind: "pq" | "stub";
  /** Draws the proof's randomness itself (pqWasmBackend: crypto.getRandomValues); a caller never passes a seed. */
  prove(args: PqProveArgs): Promise<{ proof: Uint8Array | Hex; publicInputs: readonly (bigint | string)[] }>;
  verify(circuit: PqCircuit, proof: Uint8Array | Hex, publicInputs: readonly (bigint | string)[]): Promise<boolean>;
}

/** Each circuit's public inputs, in the order the vault passes them to its verifier. */
export const PQ_PUBLIC_INPUTS: Record<PqCircuit, readonly string[]> = {
  shield: ["commitment", "amount", "asset"],
  transfer: ["root", "nullifier", "newCommitment0", "newCommitment1"],
  unshield: ["root", "nullifier", "asset", "amount", "recipient"],
};

/** The public inputs a circom input commits to, as decimal strings, in the vault's order. */
export function expectedPublicSignals(circuit: PqCircuit, input: Record<string, string | string[]>): string[] {
  return PQ_PUBLIC_INPUTS[circuit].map((name) => {
    const v = input[name];
    if (typeof v !== "string" || !/^\d{1,78}$/.test(v)) throw new Error(`The ${circuit} input has no ${name}.`);
    return BigInt(v).toString();
  });
}

function proofHex(p: Uint8Array | Hex): Hex {
  if (typeof p === "string") {
    if (!/^0x([0-9a-fA-F]{2})+$/.test(p)) throw new Error("The prover returned a proof that is not bytes.");
    return p.toLowerCase() as Hex;
  }
  return bytesToHex(p);
}

/** A Prover whose public signals are always there. */
export type PqProve = (input: Record<string, string | string[]>) => Promise<{ proofBytes: Hex; publicSignals: string[] }>;

/**
 * A Prover (circom input -> proof bytes and public signals) on the hash-based
 * system for one circuit. `load` gives the circuit's .pqc blob and witness
 * generator (checked against their pins by the caller). The proof is refused when its
 * public inputs are not the witness's, or when it is larger than PQ_PROOF_MAX_BYTES.
 */
export function pqProver(opts: {
  backend: PqBackend;
  circuit: PqCircuit;
  load: () => Promise<{ blob: Uint8Array; wasm: Uint8Array }>;
}): PqProve {
  return async (input: Record<string, string | string[]>) => {
    const expected = expectedPublicSignals(opts.circuit, input);
    const files = await opts.load();
    const out = await opts.backend.prove({ circuit: opts.circuit, blob: files.blob, wasm: files.wasm, input });
    const got = out.publicInputs.map((x) => BigInt(x).toString());
    if (got.length !== expected.length || got.some((s, i) => s !== expected[i])) {
      throw new Error("The proof did not come out as expected. Refresh and try again.");
    }
    const proofBytes = proofHex(out.proof);
    if ((proofBytes.length - 2) / 2 > PQ_PROOF_MAX_BYTES) throw new Error("The proof came out too large to send.");
    return { proofBytes, publicSignals: got };
  };
}

// ---------------------------------------------------------------- stub

const STUB_TAG = "0x5354554250510001"; // "STUBPQ" + version: never a real proof

/**
 * A stand-in for the hash-based prover, for tests and the recording demo. It
 * makes no proof: its bytes are a tag and a hash of the public inputs, padded
 * to `size` bytes (default 24 KB, the size class of the real proofs), and its
 * verify checks only that. No vault verifier accepts them.
 */
export function stubPqBackend(opts: { size?: number } = {}): PqBackend {
  const size = Math.max(64, opts.size ?? 24 * 1024);
  const body = (circuit: PqCircuit, publicInputs: readonly (bigint | string)[]): Hex => {
    const digest = keccak256(
      encodeAbiParameters([{ type: "string" }, { type: "uint256[]" }], [circuit, publicInputs.map((x) => BigInt(x))])
    );
    const tag = hexToBytes(STUB_TAG);
    const d = hexToBytes(digest);
    const out = new Uint8Array(size);
    out.set(tag, 0);
    for (let i = tag.length; i < size; i++) out[i] = d[(i - tag.length) % d.length]!;
    return bytesToHex(out);
  };
  return {
    kind: "stub",
    async prove({ circuit, input }) {
      const publicInputs = expectedPublicSignals(circuit, input).map((s) => BigInt(s));
      return { proof: body(circuit, publicInputs), publicInputs };
    },
    async verify(circuit, proof, publicInputs) {
      try {
        return proofHex(proof) === body(circuit, publicInputs);
      } catch {
        return false;
      }
    },
  };
}

/** True for bytes the stub made (so a caller can refuse to send them anywhere real). */
export function isStubPqProof(proof: Hex): boolean {
  return proof.toLowerCase().startsWith(STUB_TAG);
}

// ---------------------------------------------------------------- networks

/** A vault and how its proofs are made. */
export type VaultView = { pool: Address; deployBlock: bigint; proofSystem: ProofSystem };

/**
 * A network's vaults: `current` is where deposits and new notes go (the new
 * vault once it is filled in, else the old one), `legacy` the old vault while
 * notes may still sit there (null before the new vault exists), and the router
 * that moves notes across.
 */
export function networkVaults(
  net: { chainId: number; pool: Address; deployBlock: bigint },
  table: Record<number, PqVaultInput> = PQ_VAULTS
): { current: VaultView; legacy: VaultView | null; router: Address | null } {
  // Born post-quantum (Arc): the network's own vault is the post-quantum one, with nothing older.
  if (isPqOnlyChain(net.chainId)) {
    return { current: { pool: net.pool, deployBlock: net.deployBlock, proofSystem: "pq" }, legacy: null, router: null };
  }
  const old: VaultView = { pool: net.pool, deployBlock: net.deployBlock, proofSystem: "groth16" };
  const pq = pqVaultFor(net.chainId, table);
  if (!pq || pq.pool.toLowerCase() === net.pool.toLowerCase()) return { current: old, legacy: null, router: null };
  return { current: { pool: pq.pool, deployBlock: pq.deployBlock, proofSystem: "pq" }, legacy: old, router: pq.router };
}

/**
 * The same network pointed at its new vault: `pool` and `deployBlock` are the
 * new vault's, with `proofSystem`, the old vault (`legacyPool`) and the move
 * router alongside. A network with no new vault comes back as it is, on Groth16.
 */
export function pqNetwork<N extends { chainId: number; pool: Address; deployBlock: bigint }>(
  net: N,
  table: Record<number, PqVaultInput> = PQ_VAULTS
): N & { proofSystem: ProofSystem; legacyPool: VaultView | null; moveRouter: Address | null } {
  const v = networkVaults(net, table);
  return { ...net, pool: v.current.pool, deployBlock: v.current.deployBlock, proofSystem: v.current.proofSystem, legacyPool: v.legacy, moveRouter: v.router };
}
