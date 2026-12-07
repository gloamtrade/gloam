//! Prints the proven security level of each circuit's parameters.
use gloam_pq::{security, CircuitKind};

fn main() {
    println!("gloam-pq v1, unique-decoding regime (BCIKS20 correlated agreement), Keccak-256 ROM");
    for kind in [CircuitKind::Shield, CircuitKind::Transfer, CircuitKind::Unshield] {
        let p = kind.params();
        let r = security::report(&p);
        println!(
            "{:<9} m={} k={} t={} n={} grind={}  rate={:.4} delta={:.4} (unique radius {:.4})  \
             per-query error={:.4}  queries={:.1} bits + grind {:.0} bits  other terms {:.0} bits  => {:.1} bits",
            kind.name(), p.m(), p.k(), p.t, p.n(), p.grind,
            r.rate, r.delta, r.unique_radius, r.eps_query, r.query_bits, r.grind_bits, r.other_bits, r.total_bits
        );
        assert!(r.total_bits >= 100.0, "{} is below 100 bits", kind.name());
    }
}
