//! Plain C ABI for wasm32-unknown-unknown (no wasm-bindgen, no imports). js/index.mjs drives it:
//! copy bytes in with `pq_alloc`, call, read the result through `pq_out_ptr` / `pq_out_len`,
//! release with `pq_free`. Field elements cross the boundary as 32-byte big-endian words.
//!
//! Return codes: >= 0 success (a length or a bool), -1 unknown circuit id, -2 blob digest is not
//! the pinned one, -3 bad blob, -4 circuit not loaded, -5 bad witness bytes, -6 prover refused
//! the witness, -7 bad public input bytes.

use crate::circuit::{Circuit, CircuitKind};
use crate::field::{from_word, F};
use crate::hash::keccak;
use std::cell::RefCell;

thread_local! {
    static CIRCUITS: RefCell<[Option<Circuit>; 3]> = const { RefCell::new([None, None, None]) };
    static OUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn kind(id: u32) -> Option<CircuitKind> {
    CircuitKind::from_id(id as u8)
}

unsafe fn bytes<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 {
        &[]
    } else {
        std::slice::from_raw_parts(ptr, len)
    }
}

fn words(b: &[u8]) -> Option<Vec<F>> {
    if b.len() % 32 != 0 {
        return None;
    }
    b.chunks(32).map(|c| from_word(&c.try_into().unwrap())).collect()
}

#[no_mangle]
pub extern "C" fn pq_alloc(len: usize) -> *mut u8 {
    let mut v = Vec::<u8>::with_capacity(len.max(1));
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `ptr` and `len` must come from one `pq_alloc` call.
#[no_mangle]
pub unsafe extern "C" fn pq_free(ptr: *mut u8, len: usize) {
    drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
}

#[no_mangle]
pub extern "C" fn pq_out_ptr() -> *const u8 {
    OUT.with(|o| o.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn pq_out_len() -> usize {
    OUT.with(|o| o.borrow().len())
}

/// Load a circuit blob (artifacts/<circuit>.pqc). Refused unless its Keccak is the pinned digest.
///
/// # Safety
/// `ptr..ptr+len` must be readable.
#[no_mangle]
pub unsafe extern "C" fn pq_load_circuit(id: u32, ptr: *const u8, len: usize) -> i32 {
    let Some(k) = kind(id) else { return -1 };
    let blob = bytes(ptr, len);
    if keccak(&[blob]) != k.pinned_digest() {
        return -2;
    }
    match Circuit::from_blob(k, blob) {
        Ok(c) => {
            CIRCUITS.with(|cs| cs.borrow_mut()[id as usize - 1] = Some(c));
            0
        }
        Err(_) => -3,
    }
}

fn with_circuit<R>(id: u32, f: impl FnOnce(&Circuit) -> R) -> Result<R, i32> {
    kind(id).ok_or(-1)?;
    CIRCUITS.with(|cs| cs.borrow()[id as usize - 1].as_ref().map(f).ok_or(-4))
}

fn prove_with(id: u32, witness: Option<Vec<F>>, seed: [u8; 32]) -> i32 {
    let Some(w) = witness else { return -5 };
    match with_circuit(id, |c| crate::prove(c, &w, seed)) {
        Ok(Ok(proof)) => {
            let n = proof.len() as i32;
            OUT.with(|o| *o.borrow_mut() = proof);
            n
        }
        Ok(Err(_)) => -6,
        Err(e) => e,
    }
}

/// Prove from a full witness (wire 0 = 1) given as 32-byte words. The proof goes to the output
/// buffer; returns its length.
///
/// # Safety
/// The pointers must be readable for their lengths; `seed` for 32 bytes.
#[no_mangle]
pub unsafe extern "C" fn pq_prove(id: u32, wit_ptr: *const u8, wit_len: usize, seed: *const u8) -> i32 {
    let s: [u8; 32] = bytes(seed, 32).try_into().unwrap();
    prove_with(id, words(bytes(wit_ptr, wit_len)), s)
}

/// Prove from a Circom .wtns file.
///
/// # Safety
/// As `pq_prove`.
#[no_mangle]
pub unsafe extern "C" fn pq_prove_wtns(id: u32, wtns_ptr: *const u8, wtns_len: usize, seed: *const u8) -> i32 {
    let s: [u8; 32] = bytes(seed, 32).try_into().unwrap();
    prove_with(id, crate::parse_wtns(bytes(wtns_ptr, wtns_len)).ok(), s)
}

/// 1 valid, 0 invalid, negative on a usage error.
///
/// # Safety
/// The pointers must be readable for their lengths.
#[no_mangle]
pub unsafe extern "C" fn pq_verify(id: u32, proof_ptr: *const u8, proof_len: usize, pub_ptr: *const u8, pub_len: usize) -> i32 {
    let Some(pubs) = words(bytes(pub_ptr, pub_len)) else { return -7 };
    let proof = bytes(proof_ptr, proof_len);
    match with_circuit(id, |c| crate::verify(c, proof, &pubs)) {
        Ok(ok) => ok as i32,
        Err(e) => e,
    }
}
