//! Proof byte layout (DESIGN.md "Proof bytes"): a sequence of 32-byte words.

use crate::circuit::{CircuitKind, Params};
use crate::field::{from_word, to_word, Word, F};

pub const VERSION: u8 = 1;

pub fn header(kind: CircuitKind) -> Word {
    let mut w = [0u8; 32];
    w[..4].copy_from_slice(b"GPQ1");
    w[4] = kind.id();
    w[5] = VERSION;
    w
}

pub struct ProofWriter {
    buf: Vec<u8>,
}

impl ProofWriter {
    pub fn new(kind: CircuitKind) -> Self {
        let mut buf = Vec::with_capacity(200_000);
        buf.extend_from_slice(&header(kind));
        ProofWriter { buf }
    }
    pub fn word(&mut self, w: Word) {
        self.buf.extend_from_slice(&w);
    }
    pub fn field(&mut self, x: F) {
        self.buf.extend_from_slice(&to_word(&x));
    }
    pub fn finish(self) -> Vec<u8> {
        self.buf
    }
}

pub struct ProofReader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> ProofReader<'a> {
    pub fn new(buf: &'a [u8]) -> Self {
        ProofReader { buf, pos: 0 }
    }
    pub fn word(&mut self) -> Option<Word> {
        let s = self.buf.get(self.pos..self.pos + 32)?;
        self.pos += 32;
        Some(s.try_into().unwrap())
    }
    /// Canonical field element or `None`.
    pub fn field(&mut self) -> Option<F> {
        from_word(&self.word()?)
    }
    pub fn fields(&mut self, n: usize) -> Option<Vec<F>> {
        (0..n).map(|_| self.field()).collect()
    }
    pub fn remaining_words(&self) -> usize {
        (self.buf.len() - self.pos) / 32
    }
    pub fn at_end(&self) -> bool {
        self.pos == self.buf.len()
    }
}

/// Words before the query section: header, root, G1, outer rounds, va vb vc e1, G2, inner
/// rounds, vw e2, cp, Q, nonce.
pub fn fixed_words(p: &Params) -> usize {
    1 + 1 + 1 + 4 * p.mu + 4 + 1 + 3 * (p.nu + 1) + 2 + p.kk() + p.lq() + 1
}
