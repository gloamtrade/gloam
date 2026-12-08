//! Verifier. Same checks, in the same order, as contracts/src/verifiers/pq/PQVerifier.sol.

use crate::circuit::{eval_matrix, Circuit};
use crate::field::{eq_eval, eq_table, horner, Word, F};
use crate::hash::{fold_multiproof, leaf_hash, multiproof_len, Transcript};
use crate::proof::{fixed_words, header, ProofReader};
use crate::prover::bg_vector;
use ark_ff::{Field, One, Zero};
use ark_poly::{EvaluationDomain, Radix2EvaluationDomain};

/// Generator of the order-`n` subgroup used for the codewords.
pub fn omega(n: usize) -> F {
    Radix2EvaluationDomain::<F>::new(n).unwrap().group_gen
}

/// `E*(eta) = eta^(k-1) prod_b ((1 - r_b) + r_b eta^(-2^b))`.
pub fn estar_at(eta: F, eta_inv: F, r_lo: &[F], k: usize) -> F {
    let mut acc = eta.pow([(k - 1) as u64]);
    let mut pw = eta_inv;
    for rb in r_lo {
        acc *= (F::one() - rb) + *rb * pw;
        pw = pw.square();
    }
    acc
}

pub fn verify(c: &Circuit, proof: &[u8], public_inputs: &[F]) -> bool {
    verify_inner(c, proof, public_inputs).is_some()
}

/// The column indices a valid proof opens (ascending, distinct), or None if it does not verify.
pub fn opened_indices(c: &Circuit, proof: &[u8], public_inputs: &[F]) -> Option<Vec<usize>> {
    verify_inner(c, proof, public_inputs)
}

fn ensure(b: bool) -> Option<()> {
    if b {
        Some(())
    } else {
        None
    }
}

fn verify_inner(c: &Circuit, proof: &[u8], pubs: &[F]) -> Option<Vec<usize>> {
    let p = c.params;
    let (m, k, kk, n, t) = (p.m(), p.k(), p.kk(), p.n(), p.t);
    let rows_n = p.rows();
    ensure(pubs.len() == c.n_pub)?;
    ensure(proof.len() % 32 == 0)?;
    ensure(proof.len() / 32 >= fixed_words(&p))?;
    let mut rd = ProofReader::new(proof);
    ensure(rd.word()? == header(c.kind))?;
    let root: Word = rd.word()?;
    let mut tr = Transcript::new(&c.digest, pubs);
    tr.absorb_words(&[root]);

    // outer sumcheck
    let tau = tr.challenges(p.mu);
    let g1sum = rd.field()?;
    tr.absorb(&[g1sum]);
    let rho1 = tr.challenge();
    let mut claim = rho1 * g1sum;
    let mut rx = Vec::with_capacity(p.mu);
    for _ in 0..p.mu {
        let cf = rd.fields(4)?;
        ensure(cf[0] + (cf[0] + cf[1] + cf[2] + cf[3]) == claim)?;
        tr.absorb(&cf);
        let r = tr.challenge();
        claim = horner(&cf, r);
        rx.push(r);
    }
    let fin = rd.fields(4)?;
    let (va, vb, vc, e1) = (fin[0], fin[1], fin[2], fin[3]);
    ensure(claim == eq_eval(&tau, &rx) * (va * vb - vc) + rho1 * e1)?;
    tr.absorb(&fin);

    // inner sumcheck
    let gamma = tr.challenge();
    let g2sum = rd.field()?;
    tr.absorb(&[g2sum]);
    let rho2 = tr.challenge();
    let mut claim = va + gamma * vb + gamma * gamma * vc + rho2 * g2sum;
    let mut ry = Vec::with_capacity(p.nu + 1);
    for _ in 0..=p.nu {
        let cf = rd.fields(3)?;
        ensure(cf[0] + (cf[0] + cf[1] + cf[2]) == claim)?;
        tr.absorb(&cf);
        let r = tr.challenge();
        claim = horner(&cf, r);
        ry.push(r);
    }
    let fin2 = rd.fields(2)?;
    let (vw, e2) = (fin2[0], fin2[1]);
    // Z~(ry) from vw and the public block
    let ry_lo = &ry[..p.nu];
    let eqp = eq_table_prefix(ry_lo, c.n_pub + 1);
    let xpub = eqp[0] + (1..=c.n_pub).map(|i| eqp[i] * pubs[i - 1]).sum::<F>();
    let top = ry[p.nu];
    let zry = (F::one() - top) * vw + top * xpub;
    let mx = eval_matrix(&c.blob, &rx, &ry, gamma)?;
    ensure(claim == mx * zry + rho2 * e2)?;
    tr.absorb(&fin2);

    // opening
    let lam = tr.challenges(3);
    let mut beta = vec![F::one(); rows_n];
    for (i, b) in beta.iter_mut().enumerate() {
        if i != p.row_r() {
            *b = tr.challenge();
        }
    }
    let cp = rd.fields(kk)?;
    let q = rd.fields(p.lq())?;
    ensure(q[k - 1] == lam[0] * vw + lam[1] * e1 + lam[2] * e2)?;
    let mut cq = cp.clone();
    cq.extend_from_slice(&q);
    tr.absorb(&cq);
    let z = tr.challenge();
    // H = Q + z cp: one Horner per query instead of two
    let mut hpoly = q.clone();
    for (i, c) in cp.iter().enumerate() {
        hpoly[i] += z * c;
    }

    // grinding
    let nonce = rd.word()?;
    tr.h = tr.pow_ok(&nonce, p.grind)?;

    // queries
    let mut idx: Vec<usize> = (0..t).map(|_| tr.query_index(n)).collect();
    idx.sort_unstable();
    idx.dedup();
    let sib_len = multiproof_len(&idx, p.log_n);
    ensure(rd.remaining_words() == idx.len() * (rows_n + 1) + sib_len)?;
    let eq_hi = eq_table(&ry[p.log_k..p.nu]);
    let a: Vec<F> = eq_hi.iter().map(|e| lam[0] * e).collect();
    let bg = bg_vector(&p, &rx, &ry, lam[1], lam[2]);
    let lg = p.lg();
    let w_n = omega(n);
    let w_inv = w_n.inverse().unwrap();
    let mut leaves = Vec::with_capacity(idx.len());
    for &j in &idx {
        let salt = rd.word()?;
        let mut col_words = Vec::with_capacity(rows_n);
        let mut col = Vec::with_capacity(rows_n);
        for _ in 0..rows_n {
            let wd = rd.word()?;
            col.push(crate::field::from_word(&wd)?);
            col_words.push(wd);
        }
        leaves.push((j, leaf_hash(&salt, &col_words)));
        let eta = w_n.pow([j as u64]);
        let eta_inv = w_inv.pow([j as u64]);
        // proximity row
        let mut comb = F::zero();
        for i in 0..rows_n {
            comb += beta[i] * col[i];
        }
        // linear check
        let mut wsum = F::zero();
        for i in 0..m {
            wsum += a[i] * col[i];
        }
        let es = estar_at(eta, eta_inv, &ry[..p.log_k], k);
        let bgs = eta.pow([(k - lg) as u64]) * horner_rev(&bg[..lg], eta);
        let rhs = es * wsum + bgs * col[p.row_g()] + col[p.row_m0()] + eta.pow([k as u64]) * col[p.row_m1()];
        ensure(horner(&hpoly, eta) == rhs + z * comb)?;
    }
    let mut sib = Vec::with_capacity(sib_len);
    for _ in 0..sib_len {
        sib.push(rd.word()?);
    }
    ensure(rd.at_end())?;
    ensure(fold_multiproof(&leaves, &sib, p.log_n)? == root)?;
    Some(idx)
}

/// `sum_j c_j x^(len-1-j)` (highest power first).
fn horner_rev(c: &[F], x: F) -> F {
    c.iter().fold(F::zero(), |acc, v| acc * x + v)
}

/// First `len` entries of `eq_table(r)` (cheap for small `len`).
fn eq_table_prefix(r: &[F], len: usize) -> Vec<F> {
    (0..len)
        .map(|i| {
            r.iter().enumerate().fold(F::one(), |acc, (b, rb)| {
                if (i >> b) & 1 == 1 {
                    acc * rb
                } else {
                    acc * (F::one() - rb)
                }
            })
        })
        .collect()
}
