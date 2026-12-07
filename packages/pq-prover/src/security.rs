//! Proven soundness from the parameters (DESIGN.md "Soundness"). Unique decoding regime only.

use crate::circuit::Params;

pub struct Report {
    pub rate: f64,
    pub delta: f64,
    pub unique_radius: f64,
    pub eps_query: f64,
    pub query_bits: f64,
    pub grind_bits: f64,
    pub other_bits: f64,
    pub total_bits: f64,
}

/// log2 |F| for BN254 Fr.
pub const LOG2_FIELD: f64 = 253.59;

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
    // sumcheck rounds (3/|F| outer, 2/|F| inner), batching, lambda, correlated agreement
    // (rows * n / |F|), challenge bias (x 6/5): all far below the query term
    let other = (3.0 * p.mu as f64 + 2.0 * (p.nu as f64 + 1.0) + 8.0 + (p.rows() as f64) * n) * 1.2
        / 2f64.powf(LOG2_FIELD);
    let other_bits = -other.log2();
    let q = 2f64.powf(-(query_bits + grind_bits));
    let total_bits = -(q + other).log2();
    Report { rate, delta, unique_radius, eps_query, query_bits, grind_bits, other_bits, total_bits }
}
