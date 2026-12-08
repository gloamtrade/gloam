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
prove(circuit: PqCircuit, r1csBytes: Uint8Array, witnessGenWasm: Uint8Array,
      input: Record<string, unknown>): Promise<{ proof: Uint8Array; publicInputs: bigint[] }>;

// Native-equivalent check in wasm. Needs the circuit loaded once (prove() loads it too).
loadCircuit(circuit: PqCircuit, r1csBytes: Uint8Array): Promise<void>;
verify(circuit: PqCircuit, proof: Uint8Array, publicInputs: bigint[]): Promise<boolean>;
```

`publicInputs` comes back in the vault's order: shield `[commitment, amount, asset]`,
transfer `[root, nullifier, newCommitment0, newCommitment1]`, unshield
`[root, nullifier, asset, amount, recipient]`. Every value is `< p`.

Artifacts per circuit: `artifacts/<circuit>.pqc`, the preprocessed circuit blob (R1CS of the
circuit at main, compiled with Circom 2.1.9, whose witness `.wasm` is byte-identical to
`app/public/circuits/<circuit>.wasm`; format in DESIGN.md), and `pq_prover.wasm` (the prover and
verifier, no wasm-bindgen, plain C ABI). `loadCircuit` takes either the blob or the raw `.r1cs`
and refuses anything whose blob digest is not the pinned one. Hashes are in `artifacts/SHA256SUMS`.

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
    pub fn from_r1cs(kind: CircuitKind, r1cs: &[u8]) -> Result<Circuit, Error>;
    pub fn digest(&self) -> [u8; 32];     // Keccak of the circuit blob
    pub fn blob(&self) -> Vec<u8>;        // what the data contracts hold
}
pub fn parse_wtns(bytes: &[u8]) -> Result<Vec<Fr>, Error>;          // Circom .wtns
pub fn prove(c: &Circuit, witness: &[Fr], seed: [u8; 32]) -> Result<Vec<u8>, Error>;
pub fn public_inputs(c: &Circuit, witness: &[Fr]) -> Vec<Fr>;
pub fn verify(c: &Circuit, proof: &[u8], public_inputs: &[Fr]) -> bool;
```

`witness` is the full Circom witness (wire 0 = 1). `seed` must be 32 fresh random bytes per
proof (the JS wrapper takes them from `crypto.getRandomValues`); the zero knowledge rests on it.

## Build

```bash
cargo test --release                      # native prover + verifier on the real circuits
cargo run --release --bin pq-security     # proven security level per circuit
cargo build --release --target wasm32-unknown-unknown --lib   # js/pq_prover.wasm
```
