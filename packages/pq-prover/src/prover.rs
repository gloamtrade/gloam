//! Prover. Follows DESIGN.md step by step; the verifier (verifier.rs) and the Solidity
//! verifier replay the same transcript.

use crate::circuit::{Circuit, Params};
use crate::field::{eq_table, horner, interp3, interp4, to_word, Word, F};
use crate::hash::{leaf_hash, MerkleTree, Transcript};
use crate::proof::ProofWriter;
use crate::Error;
use ark_ff::{Field, One, UniformRand, Zero};
use ark_poly::{EvaluationDomain, Radix2EvaluationDomain};
use rand_chacha::rand_core::{RngCore, SeedableRng};
use rand_chacha::ChaCha20Rng;

fn rand_vec(rng: &mut ChaCha20Rng, n: usize) -> Vec<F> {
    (0..n).map(|_| F::rand(rng)).collect()
}

/// Sum over the boolean hypercube of a sum-of-univariates mask, and its round polynomial.
struct Mask {
    /// coefficients per variable, `deg + 1` each
    coeffs: Vec<Vec<F>>,
}

impl Mask {
    fn eval_var(&self, i: usize, x: F) -> F {
        horner(&self.coeffs[i], x)
    }
    fn hypercube_sum(&self) -> F {
        let nv = self.coeffs.len();
        let half = F::from(2u64).pow([(nv - 1) as u64]);
        let mut s = F::zero();
        for i in 0..nv {
            s += self.eval_var(i, F::zero()) + self.eval_var(i, F::one());
        }
        s * half
    }
    /// sum over x' in {0,1}^(nv-i-1) of g(r_0..r_(i-1), X, x') at X = x
    fn round_eval(&self, i: usize, r: &[F], x: F) -> F {
        let nv = self.coeffs.len();
        let free = nv - i - 1;
        let prefix: F = (0..i).map(|l| self.eval_var(l, r[l])).sum();
        let mut out = F::from(2u64).pow([free as u64]) * (prefix + self.eval_var(i, x));
        if free >= 1 {
            let suffix: F = (i + 1..nv).map(|l| self.eval_var(l, F::zero()) + self.eval_var(l, F::one())).sum();
            out += F::from(2u64).pow([(free - 1) as u64]) * suffix;
        }
        out
    }
    fn eval(&self, r: &[F]) -> F {
        (0..self.coeffs.len()).map(|i| self.eval_var(i, r[i])).sum()
    }
}

fn fold(t: &mut Vec<F>, r: F) {
    let half = t.len() / 2;
    for j in 0..half {
        let a = t[2 * j];
        let b = t[2 * j + 1];
        t[j] = a + r * (b - a);
    }
    t.truncate(half);
}

pub fn prove(c: &Circuit, witness: &[F], seed: [u8; 32]) -> Result<Vec<u8>, Error> {
    let p: Params = c.params;
    if witness.len() != c.n_wires {
        return Err(Error::Witness("witness length does not match the circuit"));
    }
    if witness[0] != F::one() {
        return Err(Error::Witness("witness[0] must be 1"));
    }
    let mut rng = ChaCha20Rng::from_seed(seed);
    let nw = p.n_w();
    let (m, k, kk, n, t) = (p.m(), p.k(), p.kk(), p.n(), p.t);
    let pubs = c.public_inputs(witness);

    // W block with the ZK padding entries
    let mut wblock = vec![F::zero(); nw];
    wblock[..c.n_priv].copy_from_slice(&witness[1 + c.n_pub..]);
    let pad = rand_vec(&mut rng, 5); // x1 y1 x2 y2 s
    let np = c.n_priv;
    wblock[np] = pad[0];
    wblock[np + 1] = pad[1];
    wblock[np + 2] = pad[0] * pad[1];
    wblock[np + 3] = pad[2];
    wblock[np + 4] = pad[3];
    wblock[np + 5] = pad[2] * pad[3];
    wblock[np + 6] = pad[4];
    let mut z = wblock.clone();
    z.resize(2 * nw, F::zero());
    z[nw] = F::one();
    for (i, x) in pubs.iter().enumerate() {
        z[nw + 1 + i] = *x;
    }

    // Az, Bz, Cz and the satisfiability check
    let nrows = 1usize << p.mu;
    let mut az = vec![F::zero(); nrows];
    let mut bz = vec![F::zero(); nrows];
    let mut cz = vec![F::zero(); nrows];
    for (i, row) in c.rows.iter().enumerate() {
        for (col, v) in &row[0] {
            az[i] += *v * z[*col as usize];
        }
        for (col, v) in &row[1] {
            bz[i] += *v * z[*col as usize];
        }
        for (col, v) in &row[2] {
            cz[i] += *v * z[*col as usize];
        }
        if az[i] * bz[i] != cz[i] {
            return Err(Error::Witness("witness does not satisfy the circuit"));
        }
    }

    // masks
    let g1 = Mask { coeffs: (0..p.mu).map(|_| rand_vec(&mut rng, 4)).collect() };
    let g2 = Mask { coeffs: (0..=p.nu).map(|_| rand_vec(&mut rng, 3)).collect() };

    // committed rows (coefficient form, length kk)
    let rows_n = p.rows();
    let mut polys: Vec<Vec<F>> = Vec::with_capacity(rows_n);
    for i in 0..m {
        let mut row = wblock[i * k..(i + 1) * k].to_vec();
        row.extend(rand_vec(&mut rng, t));
        polys.push(row);
    }
    let mut grow = rand_vec(&mut rng, kk);
    for i in 0..p.mu {
        for d in 0..4 {
            grow[4 * i + d] = g1.coeffs[i][d];
        }
    }
    for i in 0..=p.nu {
        for d in 0..3 {
            grow[4 * p.mu + 3 * i + d] = g2.coeffs[i][d];
        }
    }
    polys.push(grow);
    polys.push(rand_vec(&mut rng, kk)); // R
    let mut m0 = rand_vec(&mut rng, kk);
    m0[k - 1] = F::zero();
    polys.push(m0);
    polys.push(rand_vec(&mut rng, kk)); // M1

    // encode
    let domain = Radix2EvaluationDomain::<F>::new(n).ok_or(Error::Internal("domain"))?;
    let enc: Vec<Vec<F>> = polys
        .iter()
        .map(|row| {
            let mut c = row.clone();
            c.resize(n, F::zero());
            domain.fft(&c)
        })
        .collect();
    let mut salts: Vec<Word> = Vec::with_capacity(n);
    let mut leaves: Vec<Word> = Vec::with_capacity(n);
    let mut colbuf: Vec<Word> = vec![[0u8; 32]; rows_n];
    for j in 0..n {
        let mut s = [0u8; 32];
        rng.fill_bytes(&mut s);
        for i in 0..rows_n {
            colbuf[i] = to_word(&enc[i][j]);
        }
        leaves.push(leaf_hash(&s, &colbuf));
        salts.push(s);
    }
    let tree = MerkleTree::new(leaves);
    let root = tree.root();

    let mut w = ProofWriter::new(c.kind);
    w.word(root);
    let mut tr = Transcript::new(&c.digest, &pubs);
    tr.absorb_words(&[root]);

    // outer sumcheck
    let tau = tr.challenges(p.mu);
    let g1sum = g1.hypercube_sum();
    w.field(g1sum);
    tr.absorb(&[g1sum]);
    let rho1 = tr.challenge();
    let mut claim = rho1 * g1sum;
    let mut te = eq_table(&tau);
    let (mut ta, mut tb, mut tc) = (az, bz, cz);
    let mut rx = Vec::with_capacity(p.mu);
    for i in 0..p.mu {
        let half = te.len() / 2;
        let mut ys = [F::zero(); 4];
        for j in 0..half {
            let (e0, e1) = (te[2 * j], te[2 * j + 1]);
            let (a0, a1) = (ta[2 * j], ta[2 * j + 1]);
            let (b0, b1) = (tb[2 * j], tb[2 * j + 1]);
            let (c0, c1) = (tc[2 * j], tc[2 * j + 1]);
            let (de, da, db, dc) = (e1 - e0, a1 - a0, b1 - b0, c1 - c0);
            let (mut e, mut a, mut b, mut cc) = (e0, a0, b0, c0);
            for y in ys.iter_mut() {
                *y += e * (a * b - cc);
                e += de;
                a += da;
                b += db;
                cc += dc;
            }
        }
        for (x, y) in ys.iter_mut().enumerate() {
            *y += rho1 * g1.round_eval(i, &rx, F::from(x as u64));
        }
        if ys[0] + ys[1] != claim {
            return Err(Error::Internal("outer sumcheck inconsistent"));
        }
        let coeffs = interp4(ys);
        for cf in &coeffs {
            w.field(*cf);
        }
        tr.absorb(&coeffs);
        let r = tr.challenge();
        claim = horner(&coeffs, r);
        fold(&mut te, r);
        fold(&mut ta, r);
        fold(&mut tb, r);
        fold(&mut tc, r);
        rx.push(r);
    }
    let (va, vb, vc) = (ta[0], tb[0], tc[0]);
    let e1 = g1.eval(&rx);
    if claim != te[0] * (va * vb - vc) + rho1 * e1 {
        return Err(Error::Internal("outer final check"));
    }
    for x in [va, vb, vc, e1] {
        w.field(x);
    }
    tr.absorb(&[va, vb, vc, e1]);

    // inner sumcheck
    let gamma = tr.challenge();
    let gamma2 = gamma * gamma;
    let eqx = eq_table(&rx);
    let mut tm = vec![F::zero(); 2 * nw];
    for (i, row) in c.rows.iter().enumerate() {
        let ex = eqx[i];
        let (s1, s2, s3) = (ex, ex * gamma, ex * gamma2);
        for (col, v) in &row[0] {
            tm[*col as usize] += s1 * v;
        }
        for (col, v) in &row[1] {
            tm[*col as usize] += s2 * v;
        }
        for (col, v) in &row[2] {
            tm[*col as usize] += s3 * v;
        }
    }
    let g2sum = g2.hypercube_sum();
    w.field(g2sum);
    tr.absorb(&[g2sum]);
    let rho2 = tr.challenge();
    let mut claim = va + gamma * vb + gamma2 * vc + rho2 * g2sum;
    let mut tz = z.clone();
    let mut ry = Vec::with_capacity(p.nu + 1);
    for i in 0..=p.nu {
        let half = tm.len() / 2;
        let mut ys = [F::zero(); 3];
        for j in 0..half {
            let (m0, m1) = (tm[2 * j], tm[2 * j + 1]);
            let (z0, z1) = (tz[2 * j], tz[2 * j + 1]);
            let (dm, dz) = (m1 - m0, z1 - z0);
            ys[0] += m0 * z0;
            ys[1] += m1 * z1;
            ys[2] += (m1 + dm) * (z1 + dz);
        }
        for (x, y) in ys.iter_mut().enumerate() {
            *y += rho2 * g2.round_eval(i, &ry, F::from(x as u64));
        }
        if ys[0] + ys[1] != claim {
            return Err(Error::Internal("inner sumcheck inconsistent"));
        }
        let coeffs = interp3(ys);
        for cf in &coeffs {
            w.field(*cf);
        }
        tr.absorb(&coeffs);
        let r = tr.challenge();
        claim = horner(&coeffs, r);
        fold(&mut tm, r);
        fold(&mut tz, r);
        ry.push(r);
    }
    let eqw = eq_table(&ry[..p.nu]);
    let vw: F = wblock.iter().zip(&eqw).map(|(a, b)| *a * b).sum();
    let e2 = g2.eval(&ry);
    if claim != tm[0] * tz[0] + rho2 * e2 {
        return Err(Error::Internal("inner final check"));
    }
    w.field(vw);
    w.field(e2);
    tr.absorb(&[vw, e2]);

    // opening
    let lam = tr.challenges(3);
    let mut beta = vec![F::one(); rows_n];
    for (i, b) in beta.iter_mut().enumerate() {
        if i != p.row_r() {
            *b = tr.challenge();
        }
    }
    let eq_hi = eq_table(&ry[p.log_k..p.nu]);
    let eq_lo = eq_table(&ry[..p.log_k]);
    let mut cp = vec![F::zero(); kk];
    for (i, row) in polys.iter().enumerate() {
        for (a, b) in cp.iter_mut().zip(row) {
            *a += beta[i] * b;
        }
    }
    let mut cw = vec![F::zero(); kk];
    for i in 0..m {
        let a = lam[0] * eq_hi[i];
        for (x, y) in cw.iter_mut().zip(&polys[i]) {
            *x += a * y;
        }
    }
    let mut estar = vec![F::zero(); k];
    for j in 0..k {
        estar[k - 1 - j] = eq_lo[j];
    }
    let bg = bg_vector(&p, &rx, &ry, lam[1], lam[2]);
    let mut bgstar = vec![F::zero(); k];
    for j in 0..k {
        bgstar[k - 1 - j] = bg[j];
    }
    let mut q = vec![F::zero(); p.lq()];
    for (a, ea) in estar.iter().enumerate() {
        if ea.is_zero() {
            continue;
        }
        for (b, cb) in cw.iter().enumerate() {
            q[a + b] += *ea * cb;
        }
    }
    let gpoly = &polys[p.row_g()];
    for (a, ga) in bgstar.iter().enumerate() {
        if ga.is_zero() {
            continue;
        }
        for (b, cb) in gpoly.iter().enumerate() {
            q[a + b] += *ga * cb;
        }
    }
    for (j, x) in polys[p.row_m0()].iter().enumerate() {
        q[j] += x;
    }
    for (j, x) in polys[p.row_m1()].iter().enumerate() {
        q[k + j] += x;
    }
    let target = lam[0] * vw + lam[1] * e1 + lam[2] * e2;
    if q[k - 1] != target {
        return Err(Error::Internal("opening target"));
    }
    let mut cq = cp.clone();
    cq.extend_from_slice(&q);
    for x in &cq {
        w.field(*x);
    }
    tr.absorb(&cq);
    // z folds the two column checks into one polynomial H = Q + z cp
    let _z = tr.challenge();

    // grinding
    let mut nonce = [0u8; 32];
    let mut ctr: u64 = 0;
    let h_next = loop {
        nonce[24..32].copy_from_slice(&ctr.to_be_bytes());
        if let Some(h) = tr.pow_ok(&nonce, p.grind) {
            break h;
        }
        ctr += 1;
    };
    tr.h = h_next;
    w.word(nonce);

    // queries
    let mut idx: Vec<usize> = (0..t).map(|_| tr.query_index(n)).collect();
    idx.sort_unstable();
    idx.dedup();
    for &j in &idx {
        w.word(salts[j]);
        for row in &enc {
            w.field(row[j]);
        }
    }
    for s in tree.multiproof(&idx) {
        w.word(s);
    }
    Ok(w.finish())
}

/// Row-G weights: `lambda2 rx_i^d` at `4i+d`, `lambda3 ry_i^d` at `4mu+3i+d`, zero elsewhere.
pub fn bg_vector(p: &Params, rx: &[F], ry: &[F], l2: F, l3: F) -> Vec<F> {
    let mut bg = vec![F::zero(); p.k()];
    for i in 0..p.mu {
        let mut pw = l2;
        for d in 0..4 {
            bg[4 * i + d] = pw;
            pw *= rx[i];
        }
    }
    for i in 0..=p.nu {
        let mut pw = l3;
        for d in 0..3 {
            bg[4 * p.mu + 3 * i + d] = pw;
            pw *= ry[i];
        }
    }
    bg
}
