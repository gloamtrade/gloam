//! Circom .r1cs / .wtns parsing, the column layout, parameters and the circuit blob.

use crate::field::{eq_table, from_word, to_word, Word, F};
use crate::hash::keccak;
use crate::layout::{self, PUB};
use crate::Error;
use ark_ff::{One, PrimeField, Zero};
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CircuitKind {
    Shield,
    Transfer,
    Unshield,
}

/// `<circuit> 0x<keccak of artifacts/<circuit>.pqc>` per line.
pub const PINNED_DIGESTS: &str = include_str!("../artifacts/digests.txt");

impl CircuitKind {
    pub fn id(self) -> u8 {
        match self {
            CircuitKind::Shield => 1,
            CircuitKind::Transfer => 2,
            CircuitKind::Unshield => 3,
        }
    }
    pub fn from_id(id: u8) -> Option<Self> {
        match id {
            1 => Some(CircuitKind::Shield),
            2 => Some(CircuitKind::Transfer),
            3 => Some(CircuitKind::Unshield),
            _ => None,
        }
    }
    /// Keccak of the circuit blob the verifiers pin (artifacts/digests.txt, the same as each
    /// Solidity verifier's CIRCUIT_DIGEST; scripts/check-circuits.sh checks both).
    pub fn pinned_digest(self) -> Word {
        let line = PINNED_DIGESTS
            .lines()
            .find(|l| l.split_whitespace().next() == Some(self.name()))
            .expect("pinned digest");
        let h = line.split_whitespace().nth(1).expect("pinned digest").trim_start_matches("0x");
        let mut out = [0u8; 32];
        for i in 0..32 {
            out[i] = u8::from_str_radix(&h[2 * i..2 * i + 2], 16).expect("pinned digest hex");
        }
        out
    }
    pub fn name(self) -> &'static str {
        match self {
            CircuitKind::Shield => "shield",
            CircuitKind::Transfer => "transfer",
            CircuitKind::Unshield => "unshield",
        }
    }
    pub fn from_name(s: &str) -> Option<Self> {
        match s {
            "shield" => Some(CircuitKind::Shield),
            "transfer" => Some(CircuitKind::Transfer),
            "unshield" => Some(CircuitKind::Unshield),
            _ => None,
        }
    }
    /// Public inputs the vault passes today.
    pub fn num_public(self) -> usize {
        match self {
            CircuitKind::Shield => 3,
            CircuitKind::Transfer => 4,
            CircuitKind::Unshield => 5,
        }
    }
    pub fn params(self) -> Params {
        match self {
            CircuitKind::Shield => Params { mu: 9, nu: 9, log_m: 2, log_k: 7, t: 86, log_n: 13, grind: 20 },
            CircuitKind::Transfer | CircuitKind::Unshield => {
                Params { mu: 13, nu: 13, log_m: 5, log_k: 8, t: 85, log_n: 14, grind: 20 }
            }
        }
    }
}

/// Proof parameters for one circuit (see DESIGN.md).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Params {
    /// log2 of the number of constraint rows
    pub mu: usize,
    /// log2 of the W block size N
    pub nu: usize,
    pub log_m: usize,
    pub log_k: usize,
    /// column queries
    pub t: usize,
    /// log2 of the codeword length
    pub log_n: usize,
    /// proof-of-work bits
    pub grind: u32,
}

impl Params {
    pub fn n_w(&self) -> usize {
        1 << self.nu
    }
    pub fn m(&self) -> usize {
        1 << self.log_m
    }
    pub fn k(&self) -> usize {
        1 << self.log_k
    }
    /// row polynomial length k + t
    pub fn kk(&self) -> usize {
        self.k() + self.t
    }
    pub fn n(&self) -> usize {
        1 << self.log_n
    }
    /// committed rows: m witness rows + G, R, M0, M1
    pub fn rows(&self) -> usize {
        self.m() + 4
    }
    pub fn row_g(&self) -> usize {
        self.m()
    }
    pub fn row_r(&self) -> usize {
        self.m() + 1
    }
    pub fn row_m0(&self) -> usize {
        self.m() + 2
    }
    pub fn row_m1(&self) -> usize {
        self.m() + 3
    }
    /// Q length 2k + t
    pub fn lq(&self) -> usize {
        2 * self.k() + self.t
    }
    /// G row data used by the sumcheck masks: 4 mu + 3 (nu + 1)
    pub fn lg(&self) -> usize {
        4 * self.mu + 3 * (self.nu + 1)
    }
    pub fn check(&self) {
        assert_eq!(self.log_m + self.log_k, self.nu);
        assert!(self.lg() <= self.k());
        assert!(self.k() > self.t);
        assert!(self.kk() < self.n());
        assert!(self.lq() < self.n());
    }
}

/// One sparse term: column in the layout, value.
pub type Term = (u32, F);

#[derive(Clone)]
pub struct Circuit {
    pub kind: CircuitKind,
    pub params: Params,
    pub n_wires: usize,
    pub n_pub: usize,
    pub n_priv: usize,
    /// W position of each private wire (Circom order), then of the 7 ZK padding entries
    /// x1 y1 z1 x2 y2 z2 s
    pub colmap: Vec<u32>,
    /// rows by position: [A, B, C] term lists over position columns (W block < 2^nu, then the
    /// public block 2^nu + w, w = 0 the constant 1)
    pub rows: Vec<[Vec<Term>; 3]>,
    pub values: Vec<F>,
    pub blob: Vec<u8>,
    pub digest: Word,
}

pub struct R1csFile {
    pub n_wires: usize,
    pub n_pub_out: usize,
    pub n_pub_in: usize,
    pub constraints: Vec<[Vec<(u32, F)>; 3]>,
}

fn rd_u32(b: &[u8], o: usize) -> Result<u32, Error> {
    b.get(o..o + 4).map(|s| u32::from_le_bytes(s.try_into().unwrap())).ok_or(Error::Format("r1cs truncated"))
}
fn rd_u64(b: &[u8], o: usize) -> Result<u64, Error> {
    b.get(o..o + 8).map(|s| u64::from_le_bytes(s.try_into().unwrap())).ok_or(Error::Format("r1cs truncated"))
}
fn rd_field_le(b: &[u8], o: usize) -> Result<F, Error> {
    let s = b.get(o..o + 32).ok_or(Error::Format("truncated field element"))?;
    let mut w = [0u8; 32];
    for i in 0..32 {
        w[i] = s[31 - i];
    }
    from_word(&w).ok_or(Error::Format("non-canonical field element"))
}

fn check_prime(b: &[u8], o: usize) -> Result<(), Error> {
    let s = b.get(o..o + 32).ok_or(Error::Format("truncated prime"))?;
    let mut w = [0u8; 32];
    for i in 0..32 {
        w[i] = s[31 - i];
    }
    // p as a big-endian word
    let p = F::MODULUS;
    let mut pw = [0u8; 32];
    for (i, limb) in p.0.iter().enumerate() {
        pw[32 - 8 * (i + 1)..32 - 8 * i].copy_from_slice(&limb.to_be_bytes());
    }
    if w != pw {
        return Err(Error::Format("not the BN254 scalar field"));
    }
    Ok(())
}

fn sections(b: &[u8], magic: &[u8; 4]) -> Result<HashMap<u32, (usize, usize)>, Error> {
    if b.len() < 12 || &b[0..4] != magic {
        return Err(Error::Format("bad magic"));
    }
    let n = rd_u32(b, 8)? as usize;
    let mut off = 12;
    let mut out = HashMap::new();
    for _ in 0..n {
        let t = rd_u32(b, off)?;
        let sz = rd_u64(b, off + 4)? as usize;
        off += 12;
        if off + sz > b.len() {
            return Err(Error::Format("section out of range"));
        }
        out.insert(t, (off, sz));
        off += sz;
    }
    Ok(out)
}

pub fn parse_r1cs(b: &[u8]) -> Result<R1csFile, Error> {
    let secs = sections(b, b"r1cs")?;
    let (h, _) = *secs.get(&1).ok_or(Error::Format("r1cs header missing"))?;
    if rd_u32(b, h)? != 32 {
        return Err(Error::Format("field size must be 32"));
    }
    check_prime(b, h + 4)?;
    let mut o = h + 36;
    let n_wires = rd_u32(b, o)? as usize;
    let n_pub_out = rd_u32(b, o + 4)? as usize;
    let n_pub_in = rd_u32(b, o + 8)? as usize;
    o += 16;
    o += 8; // labels
    let m = rd_u32(b, o)? as usize;
    let (mut o, _) = *secs.get(&2).ok_or(Error::Format("r1cs constraints missing"))?;
    let mut constraints = Vec::with_capacity(m);
    for _ in 0..m {
        let mut row: [Vec<(u32, F)>; 3] = Default::default();
        for lc in row.iter_mut() {
            let nt = rd_u32(b, o)? as usize;
            o += 4;
            for _ in 0..nt {
                let w = rd_u32(b, o)?;
                let v = rd_field_le(b, o + 4)?;
                o += 36;
                if (w as usize) >= n_wires {
                    return Err(Error::Format("wire out of range"));
                }
                lc.push((w, v));
            }
        }
        constraints.push(row);
    }
    Ok(R1csFile { n_wires, n_pub_out, n_pub_in, constraints })
}

/// Circom .wtns: the full witness, wire 0 = 1.
pub fn parse_wtns(b: &[u8]) -> Result<Vec<F>, Error> {
    let secs = sections(b, b"wtns")?;
    let (h, _) = *secs.get(&1).ok_or(Error::Format("wtns header missing"))?;
    if rd_u32(b, h)? != 32 {
        return Err(Error::Format("field size must be 32"));
    }
    check_prime(b, h + 4)?;
    let n = rd_u32(b, h + 36)? as usize;
    let (o, sz) = *secs.get(&2).ok_or(Error::Format("wtns data missing"))?;
    if sz != 32 * n {
        return Err(Error::Format("wtns size mismatch"));
    }
    (0..n).map(|i| rd_field_le(b, o + 32 * i)).collect()
}

impl Circuit {
    /// From a Circom .r1cs; nothing is templated without the .sym grouping hints.
    pub fn from_r1cs(kind: CircuitKind, r1cs: &[u8]) -> Result<Circuit, Error> {
        Circuit::from_r1cs_sym(kind, r1cs, None)
    }

    /// From a Circom .r1cs and its .sym (grouping hints for the layout; see layout.rs).
    pub fn from_r1cs_sym(kind: CircuitKind, r1cs: &[u8], sym: Option<&str>) -> Result<Circuit, Error> {
        let f = parse_r1cs(r1cs)?;
        Circuit::from_parsed(kind, f, sym, keccak(&[r1cs]))
    }

    /// `r1cs_digest` = Keccak of the .r1cs file; the blob header carries it.
    pub fn from_parsed(kind: CircuitKind, f: R1csFile, sym: Option<&str>, r1cs_digest: Word) -> Result<Circuit, Error> {
        let params = kind.params();
        params.check();
        let n_pub = f.n_pub_out + f.n_pub_in;
        if n_pub != kind.num_public() {
            return Err(Error::Format("public input count does not match the circuit"));
        }
        let n_priv = f.n_wires - 1 - n_pub;
        let n_comp = n_priv + 7;
        let nw = params.n_w();
        if n_comp > nw {
            return Err(Error::Format("witness does not fit the W block"));
        }
        // compact columns: private wire w -> w - 1 - nPub, public w -> PUB | w
        let compact = |w: u32| -> u32 {
            if (w as usize) <= n_pub {
                PUB | w
            } else {
                w - 1 - n_pub as u32
            }
        };
        let mut crow: Vec<[Vec<(u32, F)>; 3]> = Vec::with_capacity(f.constraints.len() + 2);
        for c in &f.constraints {
            let mut row: [Vec<(u32, F)>; 3] = Default::default();
            for k in 0..3 {
                for (w, v) in &c[k] {
                    if !v.is_zero() {
                        row[k].push((compact(*w), *v));
                    }
                }
            }
            crow.push(row);
        }
        // ZK padding rows x1 y1 = z1, x2 y2 = z2 (s is free)
        let one = F::from(1u64);
        for p in 0..2u32 {
            let base = n_priv as u32 + 3 * p;
            crow.push([vec![(base, one)], vec![(base + 1, one)], vec![(base + 2, one)]]);
        }
        let groups = match sym {
            Some(s) => Some(layout::groups_from_sym(s, n_pub, n_comp)?),
            None => None,
        };
        let lay = layout::plan(&crow, f.constraints.len(), n_comp, groups.as_deref(), params.mu, params.nu)?;
        let pos_col = |c: u32| -> u32 {
            if c & PUB != 0 {
                nw as u32 + (c & !PUB)
            } else {
                lay.colmap[c as usize]
            }
        };
        // rows by position, and the residual: terms no template covers, plus the negated
        // template terms an instance lacks
        let mut rows: Vec<[Vec<Term>; 3]> = vec![Default::default(); 1 << params.mu];
        let mut res_map: HashMap<u32, [Vec<(u32, F)>; 3]> = HashMap::new();
        for (r, row) in crow.iter().enumerate() {
            let pos = lay.rowmap[r];
            for m in 0..3 {
                for (k, (c, v)) in row[m].iter().enumerate() {
                    rows[pos as usize][m].push((pos_col(*c), *v));
                    if !lay.covered[r][m][k] {
                        res_map.entry(pos).or_default()[m].push((pos_col(*c), *v));
                    }
                }
            }
        }
        for (pos, m, c, v) in &lay.cancel {
            let col = if *c == layout::CONST_COL { nw as u32 } else { *c as u32 };
            res_map.entry(*pos).or_default()[*m as usize].push((col, *v));
        }
        let mut residual: Vec<(u32, [Vec<(u32, F)>; 3])> = res_map.into_iter().collect();
        // deterministic term order (the cancellations come out of a hash map)
        for (_, r) in residual.iter_mut() {
            for lc in r.iter_mut() {
                lc.sort_by(|a, b| (a.0, to_word(&a.1)).cmp(&(b.0, to_word(&b.1))));
            }
        }
        residual.sort_by_key(|x| x.0);
        let blob = build_blob(&params, n_pub, f.n_wires, &lay, &residual, &r1cs_digest)?;
        let digest = keccak(&[&blob]);
        let pb = parse_blob(&blob).ok_or(Error::Internal("blob does not parse"))?;
        // the blob must describe exactly the permuted Circom matrices
        if !same_matrices(&pb.expand(), &rows) || pb.colmap != lay.colmap {
            return Err(Error::Internal("blob does not match the circuit"));
        }
        let values = pb.values;
        Ok(Circuit { kind, params, n_wires: f.n_wires, n_pub, n_priv, colmap: lay.colmap, rows, values, blob, digest })
    }

    /// Load from a circuit blob (what the data contracts hold).
    pub fn from_blob(kind: CircuitKind, blob: &[u8]) -> Result<Circuit, Error> {
        let bad = Error::Format("bad circuit blob");
        let pb = parse_blob(blob).ok_or(bad.clone())?;
        let params = kind.params();
        let want = [params.mu, params.nu, params.m(), params.k(), params.t, params.n(), params.grind as usize];
        if pb.head[..7] != want {
            return Err(Error::Format("circuit blob parameters do not match the circuit"));
        }
        let (n_pub, n_wires) = (pb.head[7], pb.head[8]);
        if n_pub != kind.num_public() {
            return Err(bad);
        }
        let n_priv = n_wires - 1 - n_pub;
        let rows = pb.expand();
        let digest = keccak(&[blob]);
        Ok(Circuit {
            kind,
            params,
            n_wires,
            n_pub,
            n_priv,
            colmap: pb.colmap.clone(),
            rows,
            values: pb.values,
            blob: blob.to_vec(),
            digest,
        })
    }

    /// From a Circom .r1cs or a circuit blob.
    pub fn load(kind: CircuitKind, bytes: &[u8]) -> Result<Circuit, Error> {
        if bytes.starts_with(b"r1cs") {
            Circuit::from_r1cs(kind, bytes)
        } else {
            Circuit::from_blob(kind, bytes)
        }
    }

    /// Public inputs (vault order) from a full witness.
    pub fn public_inputs(&self, witness: &[F]) -> Vec<F> {
        witness[1..=self.n_pub].to_vec()
    }

    /// Number of nonzero terms (A + B + C).
    pub fn nnz(&self) -> usize {
        self.rows.iter().map(|r| r[0].len() + r[1].len() + r[2].len()).sum()
    }
}

/// Do two row lists describe the same matrices (sums per row, matrix and column)?
fn same_matrices(a: &[[Vec<Term>; 3]], b: &[[Vec<Term>; 3]]) -> bool {
    let sum = |rows: &[[Vec<Term>; 3]]| -> HashMap<(usize, usize, u32), F> {
        let mut out: HashMap<(usize, usize, u32), F> = HashMap::new();
        for (r, row) in rows.iter().enumerate() {
            for m in 0..3 {
                for (c, v) in &row[m] {
                    *out.entry((r, m, *c)).or_insert(F::zero()) += v;
                }
            }
        }
        out.retain(|_, v| !v.is_zero());
        out
    };
    sum(a) == sum(b)
}

/// Header words: mu, nu, m, k, t, n, grind, nPub, nWires, l, nValues, nResCols, nTemplates,
/// nSlots, nResRows, nTemplateRows (BLOB_NUM_WORDS numbers), then Keccak of the Circom .r1cs.
pub const BLOB_NUM_WORDS: usize = 16;
pub const BLOB_HEADER_WORDS: usize = 17;

/// Bytes of blob per data contract (767 words; code = 0x00 STOP byte + chunk, 24,545 bytes).
pub const CHUNK_BYTES: usize = 24544;

fn put_u16s(out: &mut Vec<u8>, xs: &[u32]) -> Result<(), Error> {
    for x in xs {
        if *x >= 0x10000 {
            return Err(Error::Format("index does not fit 16 bits"));
        }
        out.extend_from_slice(&(*x as u16).to_be_bytes());
    }
    while out.len() % 32 != 0 {
        out.push(0);
    }
    Ok(())
}

/// One row of the stream: header 0xff | nA | nB | nC, the residual row position when given,
/// then the terms (column field << 16 | value field), padded with zero-slot terms to whole
/// 16-byte blocks; a row never crosses a chunk (the rest of the chunk is zeros).
fn put_row(out: &mut Vec<u8>, pos: Option<u32>, terms: &[Vec<(u32, u32)>; 3], zero_slot: u32) -> Result<(), Error> {
    if terms.iter().any(|t| t.len() > 255) {
        return Err(Error::Format("row too long"));
    }
    let used = 1 + pos.is_some() as usize + terms.iter().map(|t| t.len()).sum::<usize>();
    let len = (used + 3) / 4 * 4;
    if 4 * len > CHUNK_BYTES {
        return Err(Error::Format("row too long"));
    }
    if (out.len() % CHUNK_BYTES) + 4 * len > CHUNK_BYTES {
        let pad = CHUNK_BYTES - out.len() % CHUNK_BYTES;
        out.extend(std::iter::repeat(0u8).take(pad));
    }
    let h = 0xff00_0000u32 | ((terms[0].len() as u32) << 16) | ((terms[1].len() as u32) << 8) | terms[2].len() as u32;
    out.extend_from_slice(&h.to_be_bytes());
    if let Some(p) = pos {
        out.extend_from_slice(&p.to_be_bytes());
    }
    for lc in terms {
        for (c, vf) in lc {
            if *c >= 0x10000 || *vf >= 0x10000 {
                return Err(Error::Format("term field does not fit 16 bits"));
            }
            out.extend_from_slice(&((c << 16) | vf).to_be_bytes());
        }
    }
    for _ in used..len {
        out.extend_from_slice(&zero_slot.to_be_bytes());
    }
    Ok(())
}

/// The circuit blob (see DESIGN.md): header, value table, residual columns, template
/// descriptors, the column map (prover data), then the row stream: template rows, residual rows.
fn build_blob(
    p: &Params,
    n_pub: usize,
    n_wires: usize,
    lay: &layout::Layout,
    residual: &[(u32, [Vec<(u32, F)>; 3])],
    r1cs_digest: &Word,
) -> Result<Vec<u8>, Error> {
    let slot = 1u32 << lay.l;
    // value table in order of first appearance: template rows, then residual rows
    let mut values: Vec<F> = Vec::new();
    let mut index: HashMap<Word, u32> = HashMap::new();
    let mut add = |v: &F| {
        let key = to_word(v);
        if !index.contains_key(&key) {
            index.insert(key, values.len() as u32);
            values.push(*v);
        }
    };
    for t in &lay.templates {
        for r in &t.rows {
            r.iter().flatten().for_each(|(_, v)| add(v));
        }
    }
    for (_, r) in residual {
        r.iter().flatten().for_each(|(_, v)| add(v));
    }
    let mut res_cols: Vec<u32> = residual.iter().flat_map(|(_, r)| r.iter().flatten().map(|(c, _)| *c)).collect();
    res_cols.sort();
    res_cols.dedup();
    let col_index: HashMap<u32, u32> = res_cols.iter().enumerate().map(|(i, c)| (*c, i as u32)).collect();
    let nv = values.len() as u32;
    let nr = res_cols.len() as u32;
    let vb = slot + 1 + nr;
    let zero_slot = vb + 3 * nv;
    if zero_slot >= 0x10000 {
        return Err(Error::Format("tables do not fit 16-bit indexes"));
    }
    let n_slots: usize = lay.templates.iter().map(|t| t.slots.len()).sum();
    let n_trows: usize = lay.templates.iter().map(|t| t.rows.len()).sum();
    let header = [
        p.mu,
        p.nu,
        p.m(),
        p.k(),
        p.t,
        p.n(),
        p.grind as usize,
        n_pub,
        n_wires,
        lay.l,
        values.len(),
        res_cols.len(),
        lay.templates.len(),
        n_slots,
        residual.len(),
        n_trows,
    ];
    let mut out = Vec::new();
    for h in header {
        out.extend_from_slice(&to_word(&F::from(h as u64)));
    }
    out.extend_from_slice(r1cs_digest);
    for v in &values {
        out.extend_from_slice(&to_word(v));
    }
    put_u16s(&mut out, &res_cols)?;
    let mut td = Vec::new();
    for t in &lay.templates {
        td.push(t.rows.len() as u32);
        td.push(t.slots.len() as u32);
        td.extend_from_slice(&t.slots);
    }
    put_u16s(&mut out, &td)?;
    put_u16s(&mut out, &lay.colmap)?;
    let vfield = |m: usize, v: &F| vb + m as u32 * nv + index[&to_word(v)];
    for t in &lay.templates {
        for r in &t.rows {
            let mut terms: [Vec<(u32, u32)>; 3] = Default::default();
            for m in 0..3 {
                terms[m] = r[m].iter().map(|(c, v)| (*c, vfield(m, v))).collect();
            }
            put_row(&mut out, None, &terms, zero_slot)?;
        }
    }
    for (pos, r) in residual {
        let mut terms: [Vec<(u32, u32)>; 3] = Default::default();
        for m in 0..3 {
            terms[m] = r[m].iter().map(|(c, v)| (slot + 1 + col_index[c], vfield(m, v))).collect();
        }
        put_row(&mut out, Some(*pos), &terms, zero_slot)?;
    }
    while out.len() % 32 != 0 {
        out.push(0);
    }
    Ok(out)
}

pub struct ParsedBlob {
    pub head: [usize; BLOB_NUM_WORDS],
    /// Keccak of the Circom .r1cs the blob was built from
    pub r1cs_digest: Word,
    pub values: Vec<F>,
    /// residual columns (position space: W block < 2^nu, public 2^nu + w)
    pub res_cols: Vec<u32>,
    /// templates: local rows [A, B, C] of (local column or 2^l for the constant, value index), slots
    pub templates: Vec<(Vec<[Vec<(u32, u32)>; 3]>, Vec<u32>)>,
    /// residual rows: position, [A, B, C] of (residual column index, value index)
    pub residual: Vec<(u32, [Vec<(u32, u32)>; 3])>,
    pub colmap: Vec<u32>,
    /// byte offset of the row stream
    pub rows_at: usize,
}

/// Strict parse of a circuit blob: canonical values and indexes, rows never crossing a chunk,
/// zero padding only at chunk ends and at the end. The Solidity verifier walks the same layout.
pub fn parse_blob(blob: &[u8]) -> Option<ParsedBlob> {
    let word = |i: usize| -> Option<Word> { blob.get(32 * i..32 * i + 32).map(|s| s.try_into().unwrap()) };
    let mut head = [0usize; BLOB_NUM_WORDS];
    for (i, h) in head.iter_mut().enumerate() {
        let w = word(i)?;
        if w[..28].iter().any(|b| *b != 0) {
            return None;
        }
        *h = u32::from_be_bytes(w[28..32].try_into().unwrap()) as usize;
    }
    let [mu, nu, _, _, _, _, _, n_pub, n_wires, l, nv, nr, nt, ns, nres, ntr] = head;
    let r1cs_digest = word(BLOB_NUM_WORDS)?;
    if mu > 16 || nu > 16 || l > mu.min(nu) || l == 0 || n_wires < 1 + n_pub || n_pub + 1 > (1 << l) {
        return None;
    }
    let n_comp = n_wires - 1 - n_pub + 7;
    if n_comp > (1 << nu) {
        return None;
    }
    let slot = 1usize << l;
    let vb = slot + 1 + nr;
    let zero_slot = vb + 3 * nv;
    if zero_slot >= 0x10000 {
        return None;
    }
    let mut values = Vec::with_capacity(nv);
    for i in 0..nv {
        values.push(from_word(&word(BLOB_HEADER_WORDS + i)?)?);
    }
    let mut pos = 32 * (BLOB_HEADER_WORDS + nv);
    // u16 lists padded with zeros to a word boundary
    let mut u16s = |n: usize| -> Option<Vec<u32>> {
        let mut v = Vec::with_capacity(n);
        for i in 0..n {
            let s = blob.get(pos + 2 * i..pos + 2 * i + 2)?;
            v.push(u16::from_be_bytes([s[0], s[1]]) as u32);
        }
        let end = (pos + 2 * n + 31) / 32 * 32;
        if blob.get(pos + 2 * n..end)?.iter().any(|b| *b != 0) {
            return None;
        }
        pos = end;
        Some(v)
    };
    let res_cols = u16s(nr)?;
    for w in res_cols.windows(2) {
        if w[0] >= w[1] {
            return None;
        }
    }
    if let Some(c) = res_cols.last() {
        if *c as usize > (1 << nu) + n_pub {
            return None;
        }
    }
    let td = u16s(2 * nt + ns)?;
    let colmap = u16s(n_comp)?;
    let rows_at = pos;
    // template descriptors: rows, instance count, slots (strictly increasing across templates)
    let max_slot = 1usize << (mu.min(nu) - l);
    let mut descs = Vec::with_capacity(nt);
    let (mut i, mut last, mut nslots, mut ntrows) = (0usize, -1i64, 0usize, 0usize);
    for _ in 0..nt {
        let (rows, cnt) = (*td.get(i)? as usize, *td.get(i + 1)? as usize);
        if rows == 0 || rows > slot || cnt == 0 {
            return None;
        }
        let slots = td.get(i + 2..i + 2 + cnt)?.to_vec();
        for s in &slots {
            if (*s as i64) <= last || *s as usize >= max_slot {
                return None;
            }
            last = *s as i64;
        }
        i += 2 + cnt;
        nslots += cnt;
        ntrows += rows;
        descs.push((rows, slots));
    }
    if nslots != ns || ntrows != ntr {
        return None;
    }
    let mut seen = vec![false; 1 << nu];
    for c in &colmap {
        if *c as usize >= (1 << nu) || seen[*c as usize] {
            return None;
        }
        seen[*c as usize] = true;
    }
    // the row stream
    let item = |o: usize| -> Option<u32> { blob.get(o..o + 4).map(|s| u32::from_be_bytes(s.try_into().unwrap())) };
    let mut read_row = |with_pos: bool, col_lo: usize, col_hi: usize| -> Option<(u32, [Vec<(u32, u32)>; 3])> {
        loop {
            let chunk_end = (pos / CHUNK_BYTES + 1) * CHUNK_BYTES;
            let h = if pos + 4 <= chunk_end { item(pos)? } else { 0 };
            if h == 0 {
                if blob.get(pos..chunk_end.min(blob.len()))?.iter().any(|b| *b != 0) || chunk_end >= blob.len() {
                    return None;
                }
                pos = chunk_end;
                continue;
            }
            if h >> 24 != 0xff {
                return None;
            }
            let counts = [(h >> 16) & 0xff, (h >> 8) & 0xff, h & 0xff];
            let used = 1 + with_pos as usize + counts.iter().map(|c| *c as usize).sum::<usize>();
            let len = (used + 3) / 4 * 4;
            if pos + 4 * len > chunk_end {
                return None;
            }
            let row_end = pos + 4 * len;
            pos += 4;
            let mut rp = 0;
            if with_pos {
                rp = item(pos)?;
                pos += 4;
            }
            let mut row: [Vec<(u32, u32)>; 3] = Default::default();
            for (m, cnt) in counts.iter().enumerate() {
                for _ in 0..*cnt {
                    let it = item(pos)?;
                    pos += 4;
                    let (c, vf) = ((it >> 16) as usize, (it & 0xffff) as usize);
                    let lo = vb + m * nv;
                    if vf < lo || vf >= lo + nv || c < col_lo || c >= col_hi {
                        return None;
                    }
                    row[m].push(((c - col_lo) as u32, (vf - lo) as u32));
                }
            }
            while pos < row_end {
                if item(pos)? as usize != zero_slot {
                    return None;
                }
                pos += 4;
            }
            return Some((rp, row));
        }
    };
    let mut templates = Vec::with_capacity(nt);
    for (rows, slots) in descs {
        let mut tr = Vec::with_capacity(rows);
        for _ in 0..rows {
            tr.push(read_row(false, 0, slot + 1)?.1);
        }
        templates.push((tr, slots));
    }
    let mut residual = Vec::with_capacity(nres);
    let mut last = -1i64;
    for _ in 0..nres {
        let (rp, row) = read_row(true, slot + 1, slot + 1 + nr)?;
        if (rp as i64) <= last || rp as usize >= (1 << mu) {
            return None;
        }
        last = rp as i64;
        residual.push((rp, row));
    }
    let end = (pos + 31) / 32 * 32;
    if blob.len() != end || blob[pos..].iter().any(|b| *b != 0) {
        return None;
    }
    Some(ParsedBlob { head, r1cs_digest, values, res_cols, templates, residual, colmap, rows_at })
}

impl ParsedBlob {
    /// Full rows by position (for the prover).
    pub fn expand(&self) -> Vec<[Vec<Term>; 3]> {
        let (mu, nu, l) = (self.head[0], self.head[1], self.head[9]);
        let slot = 1u32 << l;
        let mut rows: Vec<[Vec<Term>; 3]> = vec![Default::default(); 1 << mu];
        for (trows, slots) in &self.templates {
            for s in slots {
                let base = s * slot;
                for (j, r) in trows.iter().enumerate() {
                    for m in 0..3 {
                        for (c, vi) in &r[m] {
                            let col = if *c == slot { 1u32 << nu } else { base + c };
                            rows[(base as usize) + j][m].push((col, self.values[*vi as usize]));
                        }
                    }
                }
            }
        }
        for (rp, r) in &self.residual {
            for m in 0..3 {
                for (j, vi) in &r[m] {
                    rows[*rp as usize][m].push((self.res_cols[*j as usize], self.values[*vi as usize]));
                }
            }
        }
        rows
    }
}

/// Entry-for-entry check of a circuit blob against the Circom .r1cs it claims to encode: the
/// blob carries the .r1cs Keccak, and expanding its templates and residual rows and undoing the
/// column permutation gives exactly the Circom constraints (as a multiset of rows: R1CS rows
/// are unordered) plus the two ZK padding rows x1 y1 = z1, x2 y2 = z2, with every other row
/// and every unmapped W column empty. Returns the number of constraints matched.
pub fn check_blob_against_r1cs(kind: CircuitKind, blob: &[u8], r1cs: &[u8]) -> Result<usize, String> {
    let pb = parse_blob(blob).ok_or("blob does not parse")?;
    let p = kind.params();
    let want = [p.mu, p.nu, p.m(), p.k(), p.t, p.n(), p.grind as usize];
    if pb.head[..7] != want {
        return Err("blob parameters do not match the circuit".into());
    }
    if pb.r1cs_digest != keccak(&[r1cs]) {
        return Err("blob was built from a different .r1cs".into());
    }
    let f = parse_r1cs(r1cs).map_err(|e| e.to_string())?;
    let n_pub = f.n_pub_out + f.n_pub_in;
    if pb.head[7] != n_pub || pb.head[8] != f.n_wires || n_pub != kind.num_public() {
        return Err("wire or public input count differs".into());
    }
    let n_priv = f.n_wires - 1 - n_pub;
    if pb.colmap.len() != n_priv + 7 {
        return Err("column map length differs".into());
    }
    // key: Circom wire w (as w), or ZK padding entry i (as n_wires + i)
    let nw = 1u32 << p.nu;
    let mut inv: HashMap<u32, u32> = HashMap::new();
    for (i, pos) in pb.colmap.iter().enumerate() {
        let key = if i < n_priv { (i + 1 + n_pub) as u32 } else { (f.n_wires + i - n_priv) as u32 };
        if inv.insert(*pos, key).is_some() {
            return Err("column map is not injective".into());
        }
    }
    type Canon = Vec<(u8, u32, Word)>;
    let canon = |lcs: [Vec<(u32, F)>; 3]| -> Canon {
        let mut out = Vec::new();
        for (m, lc) in lcs.into_iter().enumerate() {
            let mut sum: HashMap<u32, F> = HashMap::new();
            for (k, v) in lc {
                *sum.entry(k).or_insert(F::zero()) += v;
            }
            for (k, v) in sum {
                if !v.is_zero() {
                    out.push((m as u8, k, to_word(&v)));
                }
            }
        }
        out.sort();
        out
    };
    let mut got: Vec<Canon> = Vec::new();
    for row in pb.expand() {
        let mut lcs: [Vec<(u32, F)>; 3] = Default::default();
        for m in 0..3 {
            for (c, v) in &row[m] {
                let key = if *c >= nw {
                    let w = c - nw;
                    if w as usize > n_pub {
                        return Err("public column out of range".into());
                    }
                    w
                } else {
                    match inv.get(c) {
                        Some(k) => *k,
                        None => {
                            if v.is_zero() {
                                continue;
                            }
                            // may still cancel within the row; checked after summing
                            u32::MAX - *c
                        }
                    }
                };
                lcs[m].push((key, *v));
            }
        }
        let cr = canon(lcs);
        if cr.iter().any(|(_, k, _)| *k > (f.n_wires + 7) as u32) {
            return Err("a term sits in an unmapped W column".into());
        }
        if !cr.is_empty() {
            got.push(cr);
        }
    }
    let mut expect: Vec<Canon> = Vec::new();
    for c in &f.constraints {
        let cr = canon(c.clone());
        if !cr.is_empty() {
            expect.push(cr);
        }
    }
    let one = F::from(1u64);
    for q in 0..2u32 {
        let b = f.n_wires as u32 + 3 * q;
        expect.push(canon([vec![(b, one)], vec![(b + 1, one)], vec![(b + 2, one)]]));
    }
    got.sort();
    expect.sort();
    if got != expect {
        return Err("matrices differ from the .r1cs".into());
    }
    Ok(f.constraints.len())
}

/// `A~ + gamma B~ + gamma^2 C~` at (rx, ry) from a blob, the way the Solidity verifier computes
/// it. `ry` has nu + 1 entries: the W/public split is the last one.
pub fn eval_matrix(blob: &[u8], rx: &[F], ry: &[F], gamma: F) -> Option<F> {
    let pb = parse_blob(blob)?;
    let (mu, nu, l) = (pb.head[0], pb.head[1], pb.head[9]);
    if rx.len() != mu || ry.len() != nu + 1 {
        return None;
    }
    let slot = 1usize << l;
    let r_lo = eq_table(&rx[..l]);
    let r_hi = eq_table(&rx[l..]);
    let c_lo = eq_table(&ry[..l]);
    let top = ry[nu];
    let raw_hi = eq_table(&ry[l..nu]);
    // hi[j] for W columns carries (1 - top); hi[2^(nu-l)] is the public block's
    let mut hi: Vec<F> = raw_hi.iter().map(|h| (F::one() - top) * h).collect();
    hi.push(raw_hi[0] * top);
    let colw = |c: u32| c_lo[c as usize & (slot - 1)] * hi[c as usize >> l];
    let gamma2 = gamma * gamma;
    let vals: Vec<[F; 3]> = pb.values.iter().map(|v| [*v, gamma * v, gamma2 * v]).collect();
    let mut total = F::zero();
    for (trows, slots) in &pb.templates {
        let s1: F = slots.iter().map(|s| r_hi[*s as usize] * hi[*s as usize]).sum();
        let s2: F = colw(1 << nu) * slots.iter().map(|s| r_hi[*s as usize]).sum::<F>();
        let mut tbl: Vec<F> = c_lo.iter().map(|c| s1 * c).collect();
        tbl.push(s2);
        for (j, r) in trows.iter().enumerate() {
            let mut acc = F::zero();
            for m in 0..3 {
                for (c, vi) in &r[m] {
                    acc += tbl[*c as usize] * vals[*vi as usize][m];
                }
            }
            total += r_lo[j] * acc;
        }
    }
    let rtbl: Vec<F> = pb.res_cols.iter().map(|c| colw(*c)).collect();
    for (rp, r) in &pb.residual {
        let mut acc = F::zero();
        for m in 0..3 {
            for (j, vi) in &r[m] {
                acc += rtbl[*j as usize] * vals[*vi as usize][m];
            }
        }
        total += r_lo[*rp as usize & (slot - 1)] * r_hi[*rp as usize >> l] * acc;
    }
    Some(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::field::eq_table;
    use ark_ff::UniformRand;
    use rand_chacha::rand_core::SeedableRng;

    fn naive(c: &Circuit, rx: &[F], ry: &[F], gamma: F) -> F {
        let nu = c.params.nu;
        let ex = eq_table(rx);
        let ey = eq_table(&ry[..nu]);
        let top = ry[nu];
        let colw = |col: u32| {
            let col = col as usize;
            if col < (1 << nu) {
                (F::one() - top) * ey[col]
            } else {
                top * ey[col - (1 << nu)]
            }
        };
        let g = [F::one(), gamma, gamma * gamma];
        let mut total = F::zero();
        for (r, row) in c.rows.iter().enumerate() {
            for m in 0..3 {
                for (col, v) in &row[m] {
                    total += ex[r] * colw(*col) * v * g[m];
                }
            }
        }
        total
    }

    #[test]
    fn blob_evaluation_matches_the_rows() {
        let dir = env!("CARGO_MANIFEST_DIR");
        let mut rng = rand_chacha::ChaCha20Rng::from_seed([7; 32]);
        for kind in [CircuitKind::Shield, CircuitKind::Transfer, CircuitKind::Unshield] {
            let blob = std::fs::read(format!("{dir}/artifacts/{}.pqc", kind.name())).unwrap();
            let c = Circuit::from_blob(kind, &blob).unwrap();
            let p = c.params;
            let rx: Vec<F> = (0..p.mu).map(|_| F::rand(&mut rng)).collect();
            let ry: Vec<F> = (0..=p.nu).map(|_| F::rand(&mut rng)).collect();
            let gamma = F::rand(&mut rng);
            assert_eq!(eval_matrix(&c.blob, &rx, &ry, gamma).unwrap(), naive(&c, &rx, &ry, gamma), "{}", kind.name());
        }
    }
}
