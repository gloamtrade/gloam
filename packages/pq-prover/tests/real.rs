//! Real proofs for the real circuits, plus the negative cases.

use gloam_pq::field::to_word;
use gloam_pq::{Circuit, CircuitKind, Fr};

fn load(kind: CircuitKind) -> (Circuit, Vec<Fr>) {
    let dir = env!("CARGO_MANIFEST_DIR");
    let blob = std::fs::read(format!("{dir}/artifacts/{}.pqc", kind.name())).unwrap();
    let c = Circuit::from_blob(kind, &blob).unwrap();
    let w = gloam_pq::parse_wtns(&std::fs::read(format!("{dir}/fixtures/{}.wtns", kind.name())).unwrap()).unwrap();
    (c, w)
}

fn seed(i: u8) -> [u8; 32] {
    [i; 32]
}

const ALL: [CircuitKind; 3] = [CircuitKind::Unshield, CircuitKind::Transfer, CircuitKind::Shield];

#[test]
fn proves_and_verifies_all_circuits() {
    for kind in ALL {
        let (c, w) = load(kind);
        let pubs = gloam_pq::public_inputs(&c, &w);
        assert_eq!(pubs.len(), kind.num_public());
        let proof = gloam_pq::prove(&c, &w, seed(1)).unwrap();
        assert!(gloam_pq::verify(&c, &proof, &pubs), "{} proof rejected", kind.name());
    }
}

#[test]
fn blob_is_rebuilt_from_the_r1cs_and_sym() {
    let dir = env!("CARGO_MANIFEST_DIR");
    for kind in ALL {
        let r1cs = std::fs::read(format!("{dir}/circuits/{}.r1cs", kind.name())).unwrap();
        let sym = std::fs::read_to_string(format!("{dir}/circuits/{}.sym", kind.name())).unwrap();
        let from_r1cs = Circuit::from_r1cs_sym(kind, &r1cs, Some(&sym)).unwrap();
        let (c, _) = load(kind);
        assert_eq!(from_r1cs.blob, c.blob, "{}", kind.name());
    }
}

#[test]
fn blob_encodes_the_r1cs_entry_for_entry() {
    let dir = env!("CARGO_MANIFEST_DIR");
    for kind in ALL {
        let r1cs = std::fs::read(format!("{dir}/circuits/{}.r1cs", kind.name())).unwrap();
        let (c, _) = load(kind);
        let n = gloam_pq::circuit::check_blob_against_r1cs(kind, &c.blob, &r1cs).unwrap();
        assert_eq!(n, gloam_pq::parse_r1cs(&r1cs).unwrap().constraints.len());
        // another circuit's .r1cs does not match
        let other = if kind == CircuitKind::Shield { "unshield" } else { "shield" };
        let r2 = std::fs::read(format!("{dir}/circuits/{other}.r1cs")).unwrap();
        assert!(gloam_pq::circuit::check_blob_against_r1cs(kind, &c.blob, &r2).is_err());
    }
}

/// Re-encode the unshield blob with one template coefficient changed.
fn blob_with_changed_template_term() -> Vec<u8> {
    let (c, _) = load(CircuitKind::Unshield);
    let pb = gloam_pq::circuit::parse_blob(&c.blob).unwrap();
    let mut blob = c.blob.clone();
    // first term of the first template row: point its value field at the next value
    let at = pb.rows_at + 4;
    let it = u32::from_be_bytes(blob[at..at + 4].try_into().unwrap());
    let nv = pb.values.len() as u32;
    let (col, vf) = (it >> 16, it & 0xffff);
    let lo = vf - (vf - (1 << pb.head[9]) - 1 - pb.res_cols.len() as u32) % nv;
    let vf2 = lo + (vf - lo + 1) % nv;
    blob[at..at + 4].copy_from_slice(&((col << 16) | vf2).to_be_bytes());
    assert!(gloam_pq::circuit::parse_blob(&blob).is_some());
    blob
}

#[test]
fn changed_template_coefficient_is_rejected() {
    let (c, w) = load(CircuitKind::Unshield);
    let pubs = gloam_pq::public_inputs(&c, &w);
    let proof = gloam_pq::prove(&c, &w, seed(9)).unwrap();
    assert!(gloam_pq::verify(&c, &proof, &pubs));
    let blob = blob_with_changed_template_term();
    // the off-chain check refuses it
    let r1cs = std::fs::read(format!("{}/circuits/unshield.r1cs", env!("CARGO_MANIFEST_DIR"))).unwrap();
    assert!(gloam_pq::circuit::check_blob_against_r1cs(CircuitKind::Unshield, &blob, &r1cs).is_err());
    // as its own circuit (new digest): the valid proof is rejected
    let bad = Circuit::from_blob(CircuitKind::Unshield, &blob).unwrap();
    assert_ne!(bad.digest, c.digest);
    assert!(!gloam_pq::verify(&bad, &proof, &pubs));
    // even with the original digest in the transcript, the matrix check alone rejects it
    let mut same_digest = bad.clone();
    same_digest.digest = c.digest;
    assert!(!gloam_pq::verify(&same_digest, &proof, &pubs));
    // and the prover cannot prove the real witness against the changed matrices
    assert!(gloam_pq::prove(&bad, &w, seed(9)).is_err());
}

#[test]
fn proof_cannot_be_rebound_to_other_matrices_with_the_same_public_inputs() {
    // the transfer and unshield circuits share parameters; keep the unshield digest and
    // public inputs but swap in another circuit's matrices: rejected
    let (u, w) = load(CircuitKind::Unshield);
    let pubs = gloam_pq::public_inputs(&u, &w);
    let proof = gloam_pq::prove(&u, &w, seed(5)).unwrap();
    let (t, _) = load(CircuitKind::Transfer);
    let mut rebound = u.clone();
    rebound.blob = t.blob.clone();
    assert!(!gloam_pq::verify(&rebound, &proof, &pubs));
    // the blob with one changed coefficient, transcript digest unchanged: rejected
    let mut rebound2 = Circuit::from_blob(CircuitKind::Unshield, &blob_with_changed_template_term()).unwrap();
    rebound2.digest = u.digest;
    assert!(!gloam_pq::verify(&rebound2, &proof, &pubs));
}

#[test]
fn two_proofs_of_one_statement_differ() {
    let (c, w) = load(CircuitKind::Unshield);
    let p1 = gloam_pq::prove(&c, &w, seed(1)).unwrap();
    let p2 = gloam_pq::prove(&c, &w, seed(2)).unwrap();
    assert_ne!(p1, p2);
    // same seed, same bytes (the seed is the only randomness)
    assert_eq!(p1, gloam_pq::prove(&c, &w, seed(1)).unwrap());
    // the words that carry witness information all change
    let differing = p1.chunks(32).zip(p2.chunks(32)).filter(|(a, b)| a != b).count();
    assert!(differing > p1.len() / 32 * 9 / 10, "only {differing} words differ");
}

#[test]
fn flipped_byte_anywhere_is_rejected() {
    for kind in [CircuitKind::Shield, CircuitKind::Unshield] {
        let (c, w) = load(kind);
        let pubs = gloam_pq::public_inputs(&c, &w);
        let proof = gloam_pq::prove(&c, &w, seed(3)).unwrap();
        let words = proof.len() / 32;
        for i in 0..words {
            let mut bad = proof.clone();
            bad[32 * i + (i * 7) % 32] ^= 0x01;
            assert!(!gloam_pq::verify(&c, &bad, &pubs), "{}: flip in word {i} accepted", kind.name());
        }
        for b in 0..64 {
            let mut bad = proof.clone();
            bad[b] ^= 0x80;
            assert!(!gloam_pq::verify(&c, &bad, &pubs), "{}: flip in byte {b} accepted", kind.name());
        }
    }
}

#[test]
fn wrong_public_inputs_are_rejected() {
    for kind in ALL {
        let (c, w) = load(kind);
        let pubs = gloam_pq::public_inputs(&c, &w);
        let proof = gloam_pq::prove(&c, &w, seed(4)).unwrap();
        for i in 0..pubs.len() {
            let mut bad = pubs.clone();
            bad[i] += Fr::from(1u64);
            assert!(!gloam_pq::verify(&c, &proof, &bad), "{}: input {i} + 1 accepted", kind.name());
        }
        assert!(!gloam_pq::verify(&c, &proof, &pubs[..pubs.len() - 1]));
        let mut longer = pubs.clone();
        longer.push(Fr::from(0u64));
        assert!(!gloam_pq::verify(&c, &proof, &longer));
    }
}

#[test]
fn unshield_replay_with_another_recipient_is_rejected() {
    let (c, w) = load(CircuitKind::Unshield);
    let pubs = gloam_pq::public_inputs(&c, &w);
    let proof = gloam_pq::prove(&c, &w, seed(5)).unwrap();
    let mut other = pubs.clone();
    other[4] = Fr::from(0xdead_beefu64); // recipient
    assert!(!gloam_pq::verify(&c, &proof, &other));
    let mut amount = pubs.clone();
    amount[3] = Fr::from(1u64); // amount
    assert!(!gloam_pq::verify(&c, &proof, &amount));
}

#[test]
fn proof_for_another_circuit_is_rejected() {
    let (cu, wu) = load(CircuitKind::Unshield);
    let (ct, wt) = load(CircuitKind::Transfer);
    let pu = gloam_pq::prove(&cu, &wu, seed(6)).unwrap();
    let pt = gloam_pq::prove(&ct, &wt, seed(6)).unwrap();
    let pubs_u = gloam_pq::public_inputs(&cu, &wu);
    let pubs_t = gloam_pq::public_inputs(&ct, &wt);
    assert!(!gloam_pq::verify(&ct, &pu, &pubs_u[..4]));
    assert!(!gloam_pq::verify(&cu, &pt, &[pubs_t.clone(), vec![Fr::from(0u64)]].concat()));
    // same shape, header patched to claim the other circuit
    let mut patched = pt.clone();
    patched[4] = CircuitKind::Unshield.id();
    assert!(!gloam_pq::verify(&cu, &patched, &[pubs_t, vec![Fr::from(0u64)]].concat()));
}

#[test]
fn truncated_or_padded_proofs_are_rejected() {
    let (c, w) = load(CircuitKind::Unshield);
    let pubs = gloam_pq::public_inputs(&c, &w);
    let proof = gloam_pq::prove(&c, &w, seed(7)).unwrap();
    for cut in [1usize, 31, 32, 64, 32 * 100] {
        assert!(!gloam_pq::verify(&c, &proof[..proof.len() - cut], &pubs));
    }
    let mut longer = proof.clone();
    longer.extend_from_slice(&[0u8; 32]);
    assert!(!gloam_pq::verify(&c, &longer, &pubs));
    assert!(!gloam_pq::verify(&c, &[], &pubs));
}

#[test]
fn non_canonical_field_elements_are_rejected() {
    let (c, w) = load(CircuitKind::Shield);
    let pubs = gloam_pq::public_inputs(&c, &w);
    let proof = gloam_pq::prove(&c, &w, seed(8)).unwrap();
    // word 2 is G1: add p to it (still < 2^256), the value mod p is unchanged
    let g1 = gloam_pq::field::from_word(proof[64..96].try_into().unwrap()).unwrap();
    let mut big = [0u8; 32];
    let p_word = {
        let minus_one = -Fr::from(1u64);
        let mut wd = to_word(&minus_one);
        wd[31] += 1;
        wd
    };
    let g = to_word(&g1);
    let mut carry = 0u16;
    for i in (0..32).rev() {
        let s = g[i] as u16 + p_word[i] as u16 + carry;
        big[i] = (s & 0xff) as u8;
        carry = s >> 8;
    }
    if carry == 0 {
        let mut bad = proof.clone();
        bad[64..96].copy_from_slice(&big);
        assert!(!gloam_pq::verify(&c, &bad, &pubs));
    }
}

#[test]
fn unsatisfying_witness_is_refused() {
    let (c, mut w) = load(CircuitKind::Unshield);
    w[10] += Fr::from(1u64);
    assert!(gloam_pq::prove(&c, &w, seed(9)).is_err());
}

#[test]
fn security_is_at_least_100_bits() {
    for kind in ALL {
        let r = gloam_pq::security::report(&kind.params());
        assert!(r.total_bits >= 100.0, "{}: {}", kind.name(), r.total_bits);
    }
}
