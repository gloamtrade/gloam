//! pq-cli: build circuit blobs, prove, verify, benchmark, and export Solidity fixtures.
//!
//!   pq-cli blob <circuit> <in.r1cs> <out.pqc> [in.sym]
//!     the .sym groups repeated components into aligned template slots (much cheaper on-chain
//!     matrix evaluation); without it every row is listed explicitly
//!   pq-cli check <circuit> <circuit.pqc> <in.r1cs>
//!     exit 1 unless the blob encodes the .r1cs exactly (entry for entry, up to row order)
//!   pq-cli prove <circuit> <circuit.pqc|.r1cs> <in.wtns> <out.proof>
//!   pq-cli verify <circuit> <circuit.pqc|.r1cs> <proof> <pub0> <pub1> ...
//!   pq-cli bench <circuit> <circuit.pqc|.r1cs> <in.wtns> [runs]
//!   pq-cli public <circuit> <circuit.pqc|.r1cs> <in.wtns>
//!   pq-cli fixtures <circuit> <circuit.pqc|.r1cs> <in.wtns> <out dir>
//!     writes <circuit>.pqc, <circuit>.proof, <circuit>.proof2 (same statement, fresh
//!     randomness), <circuit>.pub (public inputs as 32-byte words) and prints the constants
//!     the Solidity verifier pins (digest, omega, omega^-1, chunk count).

use gloam_pq::field::{from_word, to_word};
use gloam_pq::{Circuit, CircuitKind, Fr};
use std::time::Instant;

fn kind(s: &str) -> CircuitKind {
    CircuitKind::from_name(s).unwrap_or_else(|| panic!("unknown circuit {s}"))
}

fn load(k: CircuitKind, path: &str) -> Circuit {
    let b = std::fs::read(path).expect("read circuit");
    Circuit::load(k, &b).expect("load circuit")
}

fn os_seed() -> [u8; 32] {
    use std::io::Read;
    let mut s = [0u8; 32];
    std::fs::File::open("/dev/urandom").expect("urandom").read_exact(&mut s).expect("urandom");
    s
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn parse_dec(s: &str) -> Fr {
    let s = s.trim();
    let v = if let Some(h) = s.strip_prefix("0x") {
        let mut w = [0u8; 32];
        let bytes: Vec<u8> = (0..h.len()).step_by(2).map(|i| u8::from_str_radix(&h[i..i + 2], 16).unwrap()).collect();
        w[32 - bytes.len()..].copy_from_slice(&bytes);
        w
    } else {
        // decimal to big-endian
        let mut w = [0u8; 32];
        for ch in s.bytes() {
            let mut carry = (ch - b'0') as u32;
            for byte in w.iter_mut().rev() {
                let v = (*byte as u32) * 10 + carry;
                *byte = (v & 0xff) as u8;
                carry = v >> 8;
            }
        }
        w
    };
    from_word(&v).expect("public input >= p")
}

fn main() {
    let a: Vec<String> = std::env::args().collect();
    match a.get(1).map(|s| s.as_str()) {
        Some("blob") => {
            let sym = a.get(5).map(|p| std::fs::read_to_string(p).expect("read sym"));
            let c = Circuit::from_r1cs_sym(kind(&a[2]), &std::fs::read(&a[3]).unwrap(), sym.as_deref()).unwrap();
            let pb = gloam_pq::circuit::parse_blob(&c.blob).unwrap();
            let tterms: usize = pb.templates.iter().map(|(r, _)| r.iter().map(|x| x[0].len() + x[1].len() + x[2].len()).sum::<usize>()).sum();
            let rterms: usize = pb.residual.iter().map(|(_, x)| x[0].len() + x[1].len() + x[2].len()).sum();
            println!(
                "{} templates {:?} template terms {} residual rows {} residual terms {} residual columns {}",
                a[2],
                pb.templates.iter().map(|(r, s)| (r.len(), s.len())).collect::<Vec<_>>(),
                tterms,
                pb.residual.len(),
                rterms,
                pb.res_cols.len()
            );
            std::fs::write(&a[4], &c.blob).unwrap();
            println!(
                "{} blob {} bytes digest 0x{} rows {} nnz {} values {} nWires {}",
                a[2],
                c.blob.len(),
                hex(&c.digest),
                c.rows.len(),
                c.nnz(),
                c.values.len(),
                c.n_wires
            );
        }
        Some("check") => {
            // pq-cli check <circuit> <circuit.pqc> <in.r1cs>: exit 1 unless the blob encodes the
            // .r1cs exactly (run before deploying the data contracts)
            let blob = std::fs::read(&a[3]).unwrap();
            let r1cs = std::fs::read(&a[4]).unwrap();
            match gloam_pq::circuit::check_blob_against_r1cs(kind(&a[2]), &blob, &r1cs) {
                Ok(n) => println!(
                    "{} OK: blob 0x{} encodes the .r1cs 0x{} exactly ({} constraints + 2 padding rows)",
                    a[2],
                    hex(&gloam_pq::hash::keccak(&[&blob])),
                    hex(&gloam_pq::hash::keccak(&[&r1cs])),
                    n
                ),
                Err(e) => {
                    eprintln!("{} MISMATCH: {e}", a[2]);
                    std::process::exit(1);
                }
            }
        }
        Some("prove") => {
            let c = load(kind(&a[2]), &a[3]);
            let w = gloam_pq::parse_wtns(&std::fs::read(&a[4]).unwrap()).unwrap();
            // optional 6th argument: a 32-byte seed in hex (tests: native and wasm give the same
            // bytes for the same seed; never reuse a seed for real proofs)
            let seed = match a.get(6) {
                Some(h) => {
                    let h = h.trim_start_matches("0x");
                    assert_eq!(h.len(), 64, "seed is 32 bytes of hex");
                    let mut s = [0u8; 32];
                    for i in 0..32 {
                        s[i] = u8::from_str_radix(&h[2 * i..2 * i + 2], 16).expect("hex seed");
                    }
                    s
                }
                None => os_seed(),
            };
            let t0 = Instant::now();
            let proof = gloam_pq::prove(&c, &w, seed).unwrap();
            let dt = t0.elapsed();
            std::fs::write(&a[5], &proof).unwrap();
            let pubs = gloam_pq::public_inputs(&c, &w);
            println!("proof {} bytes in {:.1} ms", proof.len(), dt.as_secs_f64() * 1e3);
            for p in pubs {
                println!("0x{}", hex(&to_word(&p)));
            }
        }
        Some("public") => {
            let c = load(kind(&a[2]), &a[3]);
            let w = gloam_pq::parse_wtns(&std::fs::read(&a[4]).unwrap()).unwrap();
            for p in gloam_pq::public_inputs(&c, &w) {
                println!("0x{}", hex(&to_word(&p)));
            }
        }
        Some("fixtures") => {
            let k = kind(&a[2]);
            let c = load(k, &a[3]);
            let w = gloam_pq::parse_wtns(&std::fs::read(&a[4]).unwrap()).unwrap();
            let dir = std::path::Path::new(&a[5]);
            std::fs::create_dir_all(dir).unwrap();
            let name = &a[2];
            let p1 = gloam_pq::prove(&c, &w, os_seed()).unwrap();
            let p2 = gloam_pq::prove(&c, &w, os_seed()).unwrap();
            let pubs = gloam_pq::public_inputs(&c, &w);
            assert!(gloam_pq::verify(&c, &p1, &pubs) && gloam_pq::verify(&c, &p2, &pubs) && p1 != p2);
            let mut pub_bytes = Vec::new();
            for x in &pubs {
                pub_bytes.extend_from_slice(&to_word(x));
            }
            std::fs::write(dir.join(format!("{name}.pqc")), &c.blob).unwrap();
            std::fs::write(dir.join(format!("{name}.proof")), &p1).unwrap();
            std::fs::write(dir.join(format!("{name}.proof2")), &p2).unwrap();
            std::fs::write(dir.join(format!("{name}.pub")), &pub_bytes).unwrap();
            let n = c.params.n();
            let om = gloam_pq::verifier::omega(n);
            let omi = ark_ff::Field::inverse(&om).unwrap();
            let chunks = (c.blob.len() + gloam_pq::circuit::CHUNK_BYTES - 1) / gloam_pq::circuit::CHUNK_BYTES;
            println!("{name}: proof {} bytes, blob {} bytes in {} chunks", p1.len(), c.blob.len(), chunks);
            println!("  digest   0x{}", hex(&c.digest));
            println!("  omega    0x{}", hex(&to_word(&om)));
            println!("  omegaInv 0x{}", hex(&to_word(&omi)));
            let pb = gloam_pq::circuit::parse_blob(&c.blob).unwrap();
            let h = pb.head;
            println!("  r1cs     0x{}", hex(&pb.r1cs_digest));
            println!(
                "  nWires {} l {} nValues {} nResCols {} nTemplates {} nSlots {} nResRows {} nTemplateRows {}",
                h[8], h[9], h[10], h[11], h[12], h[13], h[14], h[15]
            );
        }
        Some("verify") => {
            let c = load(kind(&a[2]), &a[3]);
            let proof = std::fs::read(&a[4]).unwrap();
            let pubs: Vec<Fr> = a[5..].iter().map(|s| parse_dec(s)).collect();
            let ok = gloam_pq::verify(&c, &proof, &pubs);
            println!("{}", if ok { "valid" } else { "INVALID" });
            std::process::exit(if ok { 0 } else { 1 });
        }
        Some("bench") => {
            let c = load(kind(&a[2]), &a[3]);
            let w = gloam_pq::parse_wtns(&std::fs::read(&a[4]).unwrap()).unwrap();
            let runs: usize = a.get(5).map(|s| s.parse().unwrap()).unwrap_or(5);
            let pubs = gloam_pq::public_inputs(&c, &w);
            let mut pt = Vec::new();
            let mut vt = Vec::new();
            let mut size = 0;
            for _ in 0..runs {
                let t0 = Instant::now();
                let proof = gloam_pq::prove(&c, &w, os_seed()).unwrap();
                pt.push(t0.elapsed().as_secs_f64() * 1e3);
                size = proof.len();
                let t1 = Instant::now();
                assert!(gloam_pq::verify(&c, &proof, &pubs));
                vt.push(t1.elapsed().as_secs_f64() * 1e3);
            }
            pt.sort_by(|a, b| a.partial_cmp(b).unwrap());
            vt.sort_by(|a, b| a.partial_cmp(b).unwrap());
            println!(
                "{} proof {} bytes, prove median {:.1} ms (min {:.1}), verify median {:.1} ms, nnz {}, runs {}",
                a[2],
                size,
                pt[runs / 2],
                pt[0],
                vt[runs / 2],
                c.nnz(),
                runs
            );
        }
        _ => {
            eprintln!("usage: see src/bin/pq_cli.rs");
            std::process::exit(2);
        }
    }
}
