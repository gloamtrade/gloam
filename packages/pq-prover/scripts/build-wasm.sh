#!/usr/bin/env bash
# Build js/pq_prover.wasm (prover + verifier, plain C ABI, no imports) and refresh
# artifacts/SHA256SUMS. Local paths are remapped so the build does not depend on where it runs.
set -euo pipefail
PKG="$(cd "$(dirname "$0")/.." && pwd)"
cd "$PKG"
REG="${CARGO_HOME:-$HOME/.cargo}/registry/src"
export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="--remap-path-prefix=$REG=/cargo --remap-path-prefix=$PKG=/pq-prover --remap-path-prefix=$HOME=/home"
cargo build --release --target wasm32-unknown-unknown --lib
cp target/wasm32-unknown-unknown/release/gloam_pq.wasm js/pq_prover.wasm
shasum -a 256 artifacts/*.pqc circuits/*.r1cs js/pq_prover.wasm > artifacts/SHA256SUMS
cat artifacts/SHA256SUMS
