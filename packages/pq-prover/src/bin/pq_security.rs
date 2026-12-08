//! Prints the proven security level of each circuit's parameters, term by term.
use gloam_pq::{security, CircuitKind};

fn main() {
    println!("gloam-pq v1, unique-decoding regime (BCIKS20 correlated agreement), Keccak-256 random oracle");
    println!("round-by-round soundness; bits = -log2(error); the query round also costs 2^grind hashes per try");
    for kind in [CircuitKind::Shield, CircuitKind::Transfer, CircuitKind::Unshield] {
        let p = kind.params();
        let r = security::report(&p);
        println!(
            "{:<9} mu={} nu={} m={} k={} t={} n={} grind={}",
            kind.name(), p.mu, p.nu, p.m(), p.k(), p.t, p.n(), p.grind
        );
        println!(
            "  rate (k+t)/n={:.4}  delta={:.4} < unique radius {:.4}  per-query error (1 + (2k+t-1)/n)/2 = {:.4}",
            r.rate, r.delta, r.unique_radius, r.eps_query
        );
        println!("  queries: t * -log2(eps) = {:.2} bits, grinding {:.0} bits", r.query_bits, r.grind_bits);
        for term in &r.field_terms {
            println!("  {:>6.1} bits  {}", term.bits, term.name);
        }
        println!("  all field terms together: {:.1} bits", r.other_bits);
        println!("  => {:.2} bits", r.total_bits);
        assert!(r.total_bits >= 100.0, "{} is below 100 bits", kind.name());
    }
}
