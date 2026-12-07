//! Circom .r1cs / .wtns parsing, the column layout, parameters and the circuit blob.

use crate::field::{from_word, to_word, Word, F};
use crate::hash::keccak;
use crate::Error;
use ark_ff::{PrimeField, Zero};
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CircuitKind {
    Shield,
    Transfer,
    Unshield,
}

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
            CircuitKind::Shield => Params { mu: 9, nu: 9, log_m: 2, log_k: 7, t: 90, log_n: 13, grind: 16 },
            CircuitKind::Transfer | CircuitKind::Unshield => {
                Params { mu: 13, nu: 13, log_m: 5, log_k: 8, t: 89, log_n: 14, grind: 16 }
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
    /// rows: [A, B, C] term lists, Circom constraints then the two padding rows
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
    pub fn from_r1cs(kind: CircuitKind, r1cs: &[u8]) -> Result<Circuit, Error> {
        let f = parse_r1cs(r1cs)?;
        Circuit::from_parsed(kind, f)
    }

    pub fn from_parsed(kind: CircuitKind, f: R1csFile) -> Result<Circuit, Error> {
        let params = kind.params();
        params.check();
        let n_pub = f.n_pub_out + f.n_pub_in;
        if n_pub != kind.num_public() {
            return Err(Error::Format("public input count does not match the circuit"));
        }
        let n_priv = f.n_wires - 1 - n_pub;
        let nw = params.n_w();
        if n_priv + 7 > nw {
            return Err(Error::Format("witness does not fit the W block"));
        }
        if f.constraints.len() + 2 > (1 << params.mu) {
            return Err(Error::Format("too many constraints for mu"));
        }
        let col = |w: u32| -> u32 {
            let w = w as usize;
            if w <= n_pub {
                (nw + w) as u32
            } else {
                (w - 1 - n_pub) as u32
            }
        };
        let mut rows: Vec<[Vec<Term>; 3]> = Vec::with_capacity(f.constraints.len() + 2);
        for c in &f.constraints {
            let mut row: [Vec<Term>; 3] = Default::default();
            for k in 0..3 {
                for (w, v) in &c[k] {
                    if !v.is_zero() {
                        row[k].push((col(*w), *v));
                    }
                }
            }
            rows.push(row);
        }
        let one = F::from(1u64);
        for p in 0..2u32 {
            let base = n_priv as u32 + 3 * p;
            rows.push([vec![(base, one)], vec![(base + 1, one)], vec![(base + 2, one)]]);
        }
        // value table in order of first appearance
        let mut values: Vec<F> = Vec::new();
        let mut index: HashMap<Word, u16> = HashMap::new();
        for r in &rows {
            for lc in r {
                for (_, v) in lc {
                    let key = to_word(v);
                    if !index.contains_key(&key) {
                        if values.len() >= 0xffff {
                            return Err(Error::Format("too many distinct coefficients"));
                        }
                        index.insert(key, values.len() as u16);
                        values.push(*v);
                    }
                }
            }
        }
        let blob = build_blob(&params, n_pub, f.n_wires, &rows, &values, &index)?;
        let digest = keccak(&[&blob]);
        Ok(Circuit { kind, params, n_wires: f.n_wires, n_pub, n_priv, rows, values, blob, digest })
    }

    /// Load from a circuit blob (what `blob()` returns and the data contracts hold).
    pub fn from_blob(kind: CircuitKind, blob: &[u8]) -> Result<Circuit, Error> {
        let bad = Error::Format("bad circuit blob");
        let word = |i: usize| -> Result<Word, Error> {
            blob.get(32 * i..32 * i + 32).map(|s| s.try_into().unwrap()).ok_or(bad.clone())
        };
        let num = |i: usize| -> Result<usize, Error> {
            let w = word(i)?;
            if w[..24].iter().any(|b| *b != 0) {
                return Err(bad.clone());
            }
            Ok(u64::from_be_bytes(w[24..32].try_into().unwrap()) as usize)
        };
        let params = kind.params();
        let want = [params.mu, params.nu, params.m(), params.k(), params.t, params.n(), params.grind as usize];
        for (i, v) in want.iter().enumerate() {
            if num(i)? != *v {
                return Err(Error::Format("circuit blob parameters do not match the circuit"));
            }
        }
        let n_pub = num(7)?;
        let n_wires = num(8)?;
        let num_rows = num(9)?;
        let num_values = num(10)?;
        if n_pub != kind.num_public() || n_wires < 1 + n_pub {
            return Err(bad);
        }
        let n_priv = n_wires - 1 - n_pub;
        let span = n_priv + 7;
        let parsed = parse_blob(blob).ok_or(bad.clone())?;
        if parsed.num_rows != num_rows || parsed.values.len() != num_values {
            return Err(bad);
        }
        let values = parsed.values;
        let mut rows = Vec::with_capacity(num_rows);
        for r in &parsed.rows {
            let mut row: [Vec<Term>; 3] = Default::default();
            for m in 0..3 {
                for (c, vi) in &r[m] {
                    let c = *c as usize;
                    let col = if c < span {
                        c
                    } else if c <= span + n_pub {
                        params.n_w() + (c - span)
                    } else {
                        return Err(bad);
                    };
                    row[m].push((col as u32, *values.get(*vi as usize).ok_or(bad.clone())?));
                }
            }
            rows.push(row);
        }
        if n_priv + 7 > params.n_w() || num_rows > (1 << params.mu) {
            return Err(bad);
        }
        let digest = keccak(&[blob]);
        Ok(Circuit { kind, params, n_wires, n_pub, n_priv, rows, values, blob: blob.to_vec(), digest })
    }

    /// From either a Circom .r1cs or a circuit blob.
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

/// Header words: mu, nu, m, k, t, n, grind, nPub, nWires, numRows, numValues.
pub const BLOB_HEADER_WORDS: usize = 11;

/// Parameters, value table, then the rows as packed 32-bit items (see DESIGN.md).
fn build_blob(
    p: &Params,
    n_pub: usize,
    n_wires: usize,
    rows: &[[Vec<Term>; 3]],
    values: &[F],
    index: &HashMap<Word, u16>,
) -> Result<Vec<u8>, Error> {
    let mut out = Vec::new();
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
        rows.len(),
        values.len(),
    ];
    for h in header {
        out.extend_from_slice(&to_word(&F::from(h as u64)));
    }
    for v in values {
        out.extend_from_slice(&to_word(v));
    }
    let span = n_wires - 1 - n_pub + 7;
    // value field = index into the verifier's table [eqc (span + nPub + 1) | v | gamma v | gamma^2 v]
    let table_base = span + n_pub + 1;
    // a zero word after the three coefficient tables; padding terms point at it (column 0)
    let zero_slot = table_base + 3 * values.len();
    if zero_slot >= 0x10000 {
        return Err(Error::Format("value table too large"));
    }
    let compact = |c: u32| -> u32 {
        let c = c as usize;
        if c < p.n_w() {
            c as u32
        } else {
            (span + c - p.n_w()) as u32
        }
    };
    for r in rows {
        for lc in r {
            if lc.len() > 255 {
                return Err(Error::Format("row too long"));
            }
        }
        // header + terms, padded with zero terms to whole 16-byte blocks
        let len = (1 + r[0].len() + r[1].len() + r[2].len() + 3) / 4 * 4;
        // a row never crosses a data-contract chunk: pad to the next chunk boundary
        if (out.len() % CHUNK_BYTES) + 4 * len > CHUNK_BYTES {
            let pad = CHUNK_BYTES - out.len() % CHUNK_BYTES;
            out.extend(std::iter::repeat(0u8).take(pad));
        }
        out.extend_from_slice(&(0xff00_0000u32 | ((r[0].len() as u32) << 16) | ((r[1].len() as u32) << 8) | r[2].len() as u32).to_be_bytes());
        for (m, lc) in r.iter().enumerate() {
            for (c, v) in lc {
                let cc = compact(*c);
                if cc as usize > span + n_pub || cc >= 0x10000 {
                    return Err(Error::Format("column out of range"));
                }
                let vf = table_base + m * values.len() + index[&to_word(v)] as usize;
                if vf >= 0x10000 {
                    return Err(Error::Format("value table too large"));
                }
                out.extend_from_slice(&((cc << 16) | vf as u32).to_be_bytes());
            }
        }
        let used = 1 + r[0].len() + r[1].len() + r[2].len();
        for _ in used..len {
            out.extend_from_slice(&(zero_slot as u32).to_be_bytes());
        }
    }
    while out.len() % 32 != 0 {
        out.push(0);
    }
    Ok(out)
}

/// Bytes of blob per data contract (767 words; code = 0x00 STOP byte + chunk, 24,545 bytes).
pub const CHUNK_BYTES: usize = 24544;

pub struct ParsedBlob {
    pub num_rows: usize,
    pub values: Vec<F>,
    /// per row: [A, B, C] lists of (compact column, value index)
    pub rows: Vec<[Vec<(u32, u16)>; 3]>,
}

/// Strict parse of a circuit blob: canonical values, rows never crossing a chunk, zero padding
/// only at chunk ends and at the end. The Solidity verifier walks the same structure.
pub fn parse_blob(blob: &[u8]) -> Option<ParsedBlob> {
    let word = |i: usize| -> Option<Word> { blob.get(32 * i..32 * i + 32).map(|s| s.try_into().unwrap()) };
    let num = |i: usize| -> Option<usize> {
        let w = word(i)?;
        if w[..24].iter().any(|b| *b != 0) {
            return None;
        }
        Some(u64::from_be_bytes(w[24..32].try_into().unwrap()) as usize)
    };
    let n_pub = num(7)?;
    let n_wires = num(8)?;
    let num_rows = num(BLOB_HEADER_WORDS - 2)?;
    let num_values = num(BLOB_HEADER_WORDS - 1)?;
    if n_wires < 1 + n_pub {
        return None;
    }
    let table_base = n_wires - 1 - n_pub + 7 + n_pub + 1;
    let mut values = Vec::with_capacity(num_values);
    for i in 0..num_values {
        values.push(from_word(&word(BLOB_HEADER_WORDS + i)?)?);
    }
    let mut pos = 32 * (BLOB_HEADER_WORDS + num_values);
    let item = |o: usize| -> Option<u32> { blob.get(o..o + 4).map(|s| u32::from_be_bytes(s.try_into().unwrap())) };
    let mut rows = Vec::with_capacity(num_rows);
    while rows.len() < num_rows {
        let chunk_end = (pos / CHUNK_BYTES + 1) * CHUNK_BYTES;
        let h = if pos + 4 <= chunk_end { item(pos)? } else { 0 };
        if h == 0 {
            // padding to the chunk end
            if blob.get(pos..chunk_end.min(blob.len()))?.iter().any(|b| *b != 0) {
                return None;
            }
            pos = chunk_end;
            continue;
        }
        if h >> 24 != 0xff {
            return None;
        }
        let counts = [(h >> 16) & 0xff, (h >> 8) & 0xff, h & 0xff];
        let total: usize = counts.iter().map(|c| *c as usize).sum();
        let padded = (1 + total + 3) / 4 * 4;
        if pos + 4 * padded > chunk_end {
            return None;
        }
        let row_end = pos + 4 * padded;
        pos += 4;
        let mut row: [Vec<(u32, u16)>; 3] = Default::default();
        for (m, cnt) in counts.iter().enumerate() {
            for _ in 0..*cnt {
                let it = item(pos)?;
                pos += 4;
                let vf = (it & 0xffff) as usize;
                let lo = table_base + m * num_values;
                if vf < lo || vf >= lo + num_values || (it >> 16) as usize >= table_base {
                    return None;
                }
                row[m].push((it >> 16, (vf - lo) as u16));
            }
        }
        // padding: exactly the zero-slot term
        while pos < row_end {
            if item(pos)? as usize != table_base + 3 * num_values {
                return None;
            }
            pos += 4;
        }
        rows.push(row);
    }
    // only zeros up to the next 32-byte boundary, and nothing after
    let end = (pos + 31) / 32 * 32;
    if blob.len() != end || blob[pos..].iter().any(|b| *b != 0) {
        return None;
    }
    Some(ParsedBlob { num_rows, values, rows })
}

/// Evaluate `A~ + gamma B~ + gamma^2 C~` from a blob at `eqx` (rows) and `eqc` (compact
/// columns). Same loop as the Solidity verifier.
pub fn eval_blob(blob: &[u8], eqx: &[F], eqc: &[F], gamma: F) -> Option<F> {
    let parsed = parse_blob(blob)?;
    let mut total = F::zero();
    let gamma2 = gamma * gamma;
    for (r, row) in parsed.rows.iter().enumerate() {
        let mut acc = [F::zero(); 3];
        for m in 0..3 {
            for (c, vi) in &row[m] {
                acc[m] += parsed.values[*vi as usize] * eqc.get(*c as usize)?;
            }
        }
        total += *eqx.get(r)? * (acc[0] + gamma * acc[1] + gamma2 * acc[2]);
    }
    Some(total)
}
