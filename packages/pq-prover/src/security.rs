//! Proven soundness from the parameters, term by term (DESIGN.md "Soundness"). Unique decoding
//! regime only: no list-decoding or proximity-gap conjecture is used anywhere.

use crate::circuit::Params;

/// One round-by-round error term: a name and its probability as a multiple of 1/|F|
/// (field terms) or as an absolute probability (query term).
pub struct Term {
    pub name: &'static str,
    pub bits: f64,
}

pub struct Report {
    pub rate: f64,
    pub delta: f64,
    pub unique_radius: f64,
    pub eps_query: f64,
    pub query_bits: f64,
    pub grind_bits: f64,
    pub field_terms: Vec<Term>,
    pub other_bits: f64,
    pub total_bits: f64,
}

/// log2 |F| for BN254 Fr (p ~ 2^253.59).
pub const LOG2_FIELD: f64 = 253.59;
/// Challenges are `uint256(h) mod p`: a value has at most ceil(2^256 / p) = 6 preimages out of
/// 2^256, so any one value has probability <= 6 / 2^256 < 1.14 / p. Field terms are scaled by 1.2.
pub const CHALLENGE_BIAS: f64 = 1.2;

pub fn report(p: &Params) -> Report {
    let n = p.n() as f64;
    let kk = p.kk() as f64;
    let dq = (p.lq() - 1) as f64; // Q has degree < 2k + t
    let rate = kk / n;
    let delta = (1.0 - dq / n) / 2.0;
    let unique_radius = (1.0 - rate) / 2.0;
    assert!(delta < unique_radius, "delta must sit inside the unique decoding radius");
    let eps_query = (1.0 + dq / n) / 2.0;
    let query_bits = -(p.t as f64) * eps_query.log2();
    let grind_bits = p.grind as f64;
    let (mu, nu, rows) = (p.mu as f64, p.nu as f64, p.rows() as f64);
    // numerators over |F| (each times CHALLENGE_BIAS)
    let raw: [(&'static str, f64); 9] = [
        ("tau: sum_x eq(tau, x) F(x) = 0 for unsatisfied F (Schwartz-Zippel, degree mu)", mu),
        ("rho1: masked outer claim", 1.0),
        ("outer sumcheck: mu rounds, degree 3", 3.0 * mu),
        ("gamma: batch va, vb, vc (degree 2)", 2.0),
        ("rho2: masked inner claim", 1.0),
        ("inner sumcheck: nu + 1 rounds, degree 2", 2.0 * (nu + 1.0)),
        ("lambda: batch vw, e1, e2 against Q[k-1] (incl. a committed M0[k-1] != 0)", 1.0),
        ("beta: correlated agreement, affine combination of m + 4 rows (BCIKS20 Thm 1.6, unique decoding, x rows)", rows * n),
        ("z: Q + z cp joins the two per-point checks (one bad z per point of L)", n),
    ];
    let field_terms: Vec<Term> = raw
        .iter()
        .map(|(name, num)| Term { name, bits: LOG2_FIELD - (num * CHALLENGE_BIAS).log2() })
        .collect();
    let other: f64 = raw.iter().map(|(_, num)| num * CHALLENGE_BIAS).sum::<f64>() / 2f64.powf(LOG2_FIELD);
    let other_bits = -other.log2();
    let q = 2f64.powf(-(query_bits + grind_bits));
    let total_bits = -(q + other).log2();
    Report { rate, delta, unique_radius, eps_query, query_bits, grind_bits, field_terms, other_bits, total_bits }
}
