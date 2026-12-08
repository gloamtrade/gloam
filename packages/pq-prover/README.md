# pq-prover

Hash-based, zero-knowledge proofs for Gloam's `shield`, `transfer` and `unshield` circuits.
Same Circom R1CS, same Poseidon, same public inputs in the same order as the Groth16 proofs
they replace. Design, security and the proof byte layout: [DESIGN.md](DESIGN.md).

## Shared interface (pq-vault and pq-app code against this)

### TypeScript (browser and Node, `js/index.mjs` + `js/index.d.ts`)

```ts
type PqCircuit = "shield" | "transfer" | "unshield";

// Witness from the circuit's Circom witness generator (the same .wasm the app ships today,
// app/public/circuits/<circuit>.wasm), then the proof from the Rust prover compiled to wasm.
// `blob` is artifacts/<circuit>.pqc.
prove(circuit: PqCircuit, blob: Uint8Array, witnessGenWasm: Uint8Array,
      input: Record<string, unknown>): Promise<{ proof: Uint8Array; publicInputs: bigint[] }>;

// Native-equivalent check in wasm. Needs the circuit loaded once (prove() loads it too).
loadCircuit(circuit: PqCircuit, blob: Uint8Array): Promise<void>;
verify(circuit: PqCircuit, proof: Uint8Array, publicInputs: bigint[]): Promise<boolean>;
```

`publicInputs` comes back in the vault's order: shield `[commitment, amount, asset]`,
transfer `[root, nullifier, newCommitment0, newCommitment1]`, unshield
`[root, nullifier, asset, amount, recipient]`. Every value is `< p`.

Artifacts: `artifacts/<circuit>.pqc`, the circuit blob (the R1CS of the circuit at main,
`circuits/<circuit>.r1cs`, compiled with Circom 2.1.9 and circomlib 2.0.5, whose witness `.wasm`
is byte-identical to `app/public/circuits/<circuit>.wasm`; format in DESIGN.md), and
`js/pq_prover.wasm` (the prover and verifier, no wasm-bindgen, no imports, plain C ABI).
`loadCircuit` refuses any blob whose Keccak is not the pinned digest (`artifacts/digests.txt`,
the same as each Solidity verifier's `CIRCUIT_DIGEST`). SHA-256 of every artifact:
`artifacts/SHA256SUMS`.

### Solidity

Unchanged interface: `IVerifier.verify(bytes proof, uint256[] publicInputs) returns (bool)`,
one contract per circuit under `contracts/src/verifiers/pq/`
(`PQShieldVerifier`, `PQTransferVerifier`, `PQUnshieldVerifier`), each reading its R1CS from
SSTORE2-style data contracts it pins by code hash. `DualProofVerifier` routes 5 inputs to
unshield and 4 to transfer exactly as today. A verifier returns `false` (never reverts) for a
wrong length, a non-canonical field element, a wrong circuit id, or a failed check.

### Rust (`gloam_pq`)

```rust
pub enum CircuitKind { Shield, Transfer, Unshield }
pub struct Circuit;                       // preprocessed R1CS + parameters
impl Circuit {
    pub fn from_blob(kind: CircuitKind, blob: &[u8]) -> Result<Circuit, Error>;   // artifacts/<circuit>.pqc
    pub fn from_r1cs_sym(kind: CircuitKind, r1cs: &[u8], sym: Option<&str>) -> Result<Circuit, Error>;
    pub digest: [u8; 32];                 // Keccak of the circuit blob
    pub blob: Vec<u8>;                    // what the data contracts hold
}
pub fn circuit::check_blob_against_r1cs(kind: CircuitKind, blob: &[u8], r1cs: &[u8]) -> Result<usize, String>;
pub fn parse_wtns(bytes: &[u8]) -> Result<Vec<Fr>, Error>;          // Circom .wtns
pub fn prove(c: &Circuit, witness: &[Fr], seed: [u8; 32]) -> Result<Vec<u8>, Error>;
pub fn public_inputs(c: &Circuit, witness: &[Fr]) -> Vec<Fr>;
pub fn verify(c: &Circuit, proof: &[u8], public_inputs: &[Fr]) -> bool;
```

`witness` is the full Circom witness (wire 0 = 1). `seed` must be 32 fresh random bytes per
proof (the JS wrapper takes them from `crypto.getRandomValues`); the zero knowledge rests on it.

## Build and check

```bash
cargo test --release                      # native prover + verifier on the real circuits
cargo run --release --bin pq-security     # proven security level, term by term
scripts/build-wasm.sh                     # js/pq_prover.wasm + artifacts/SHA256SUMS
node js/test.mjs                          # wasm == native bytes, cross-verification, timings
scripts/check-circuits.sh --recompile     # REQUIRED before any deploy (see DESIGN.md)
```

`pq-cli` (`cargo build --release --bin pq-cli`): `blob`, `check`, `prove`, `verify`, `bench`,
`fixtures`; usage in `src/bin/pq_cli.rs`.

## Measured (8 Dec 2026, Apple M5 Pro, median of 21)

| Circuit | Proof | Prove native | Prove wasm (Node 24) | Verify native / wasm | Verify tx gas (calldata incl.) |
| --- | --- | --- | --- | --- | --- |
| shield | ~60 KB | 91 ms | 162 ms | 0.9 / 2 ms | 4,661,048 |
| transfer | ~152 KB | 215 ms | 348 ms | 1.6 / 4 ms | 8,460,989 |
| unshield | ~151 KB | 264 ms | 437 ms | 1.6 / 4 ms | 8,433,434 |

Prove times include the 2^20-hash grinding, whose cost varies from proof to proof. Security:
100.62 bits (transfer, unshield) and 100.94 bits (shield), proven in the unique decoding
regime; derivation in DESIGN.md.
