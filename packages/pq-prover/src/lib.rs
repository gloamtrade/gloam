//! Gloam hash-based proofs (gloam-pq v1): Spartan with masked sumchecks over a hiding
//! Reed-Solomon (Ligero-style) commitment, Keccak Merkle trees and a Keccak transcript,
//! over the BN254 scalar field. See DESIGN.md.

pub mod circuit;
pub mod field;
pub mod hash;
pub mod layout;
pub mod proof;
pub mod prover;
pub mod security;
pub mod verifier;
#[cfg(target_arch = "wasm32")]
pub mod wasm;

pub use circuit::{parse_r1cs, parse_wtns, Circuit, CircuitKind, Params};
pub use field::F as Fr;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    Format(&'static str),
    Witness(&'static str),
    Internal(&'static str),
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Error::Format(s) => write!(f, "format: {s}"),
            Error::Witness(s) => write!(f, "witness: {s}"),
            Error::Internal(s) => write!(f, "internal: {s}"),
        }
    }
}

impl std::error::Error for Error {}

/// Prove with a full Circom witness (wire 0 = 1). `seed` = 32 fresh random bytes.
pub fn prove(c: &Circuit, witness: &[Fr], seed: [u8; 32]) -> Result<Vec<u8>, Error> {
    prover::prove(c, witness, seed)
}

/// Public inputs in the vault's order.
pub fn public_inputs(c: &Circuit, witness: &[Fr]) -> Vec<Fr> {
    c.public_inputs(witness)
}

pub fn verify(c: &Circuit, proof: &[u8], public_inputs: &[Fr]) -> bool {
    verifier::verify(c, proof, public_inputs)
}
