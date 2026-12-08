#!/usr/bin/env bash
# Pre-deploy gate for the hash-based verifiers. Run it before writing any circuit data contract
# or deploying PQShieldVerifier / PQTransferVerifier / PQUnshieldVerifier. It exits non-zero
# unless, for shield, transfer and unshield:
#
#   1. (with --recompile) circom 2.1.9 with circomlib 2.0.5 rebuilds contracts/circuits/<c>/<c>.circom
#      to the same .r1cs bytes as packages/pq-prover/circuits/<c>.r1cs
#   2. `pq-cli check` rebuilds the full A, B, C matrices from each circuit data blob
#      (packages/pq-prover/artifacts/<c>.pqc and contracts/test/fixtures/pq/<c>.pqc: templates x
#      instances + residual rows, undoing the row and column permutation) and finds them equal to
#      circom's .r1cs entry for entry, with the .r1cs Keccak in the blob header
#   3. both blobs are the same bytes, and the Solidity verifier pins them:
#      CIRCUIT_DIGEST = Keccak(blob) and R1CS_DIGEST = Keccak(.r1cs)
#
# usage: packages/pq-prover/scripts/check-circuits.sh [--recompile]
#   --recompile needs circom 2.1.9 on PATH and circomlib 2.0.5 in contracts/circuits/node_modules
#   (or CIRCOMLIB_DIR=<dir that holds circomlib>).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PKG="$(cd "$HERE/.." && pwd)"
ROOT="$(cd "$PKG/../.." && pwd)"
SOL="$ROOT/contracts/src/verifiers/pq"
FIX="$ROOT/contracts/test/fixtures/pq"
RECOMPILE=0
[ "${1:-}" = "--recompile" ] && RECOMPILE=1

(cd "$PKG" && cargo build --release --bin pq-cli >/dev/null 2>&1) || { echo "pq-cli build failed"; exit 1; }
CLI="$PKG/target/release/pq-cli"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [ "$RECOMPILE" = 1 ]; then
  command -v circom >/dev/null || { echo "circom not on PATH"; exit 1; }
  circom --version | grep -q "2.1.9" || { echo "need circom 2.1.9, have: $(circom --version)"; exit 1; }
  LIB="${CIRCOMLIB_DIR:-$ROOT/contracts/circuits/node_modules}"
  grep -q '"version": "2.0.5"' "$LIB/circomlib/package.json" 2>/dev/null || { echo "need circomlib 2.0.5 in $LIB"; exit 1; }
fi

fail=0
for c in shield transfer unshield; do
  r1cs="$PKG/circuits/$c.r1cs"
  case $c in
    shield) sol="$SOL/PQShieldVerifier.sol" ;;
    transfer) sol="$SOL/PQTransferVerifier.sol" ;;
    unshield) sol="$SOL/PQUnshieldVerifier.sol" ;;
  esac
  if [ "$RECOMPILE" = 1 ]; then
    (cd "$ROOT/contracts/circuits" && circom "$c/$c.circom" --r1cs -o "$TMP" -l "$LIB" >/dev/null)
    if cmp -s "$TMP/$c.r1cs" "$r1cs"; then
      echo "$c: circom rebuild matches circuits/$c.r1cs"
    else
      echo "$c: MISMATCH, circom rebuild differs from circuits/$c.r1cs"; fail=1
    fi
  fi
  cmp -s "$PKG/artifacts/$c.pqc" "$FIX/$c.pqc" || { echo "$c: MISMATCH, artifacts and contract fixtures blobs differ"; fail=1; }
  out="$("$CLI" check "$c" "$FIX/$c.pqc" "$r1cs")" || { echo "$out"; fail=1; continue; }
  echo "$out"
  blob_hash="$(echo "$out" | sed -n 's/.*blob \(0x[0-9a-f]*\) encodes.*/\1/p')"
  r1cs_hash="$(echo "$out" | sed -n 's/.*the \.r1cs \(0x[0-9a-f]*\) exactly.*/\1/p')"
  grep -q "CIRCUIT_DIGEST = $blob_hash;" "$sol" || { echo "$c: MISMATCH, $(basename "$sol") CIRCUIT_DIGEST is not $blob_hash"; fail=1; }
  grep -q "R1CS_DIGEST = $r1cs_hash;" "$sol" || { echo "$c: MISMATCH, $(basename "$sol") R1CS_DIGEST is not $r1cs_hash"; fail=1; }
done

if [ "$fail" = 0 ]; then echo "ALL OK: circuit data equals circom's R1CS and the verifiers pin it"; fi
exit $fail
