//! Keccak-256 transcript (hash chain over 32-byte words) and salted Merkle tree with a
//! level-by-level multiproof. Both mirror contracts/src/verifiers/pq/PQVerifierLib.sol.

use crate::field::{reduce_word, to_word, Word, F};
use sha3::{Digest, Keccak256};

pub fn keccak(parts: &[&[u8]]) -> Word {
    let mut h = Keccak256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

/// `bytes32("gloam-pq-v1")`, left aligned.
pub fn domain_tag() -> Word {
    let mut w = [0u8; 32];
    w[..11].copy_from_slice(b"gloam-pq-v1");
    w
}

#[derive(Clone)]
pub struct Transcript {
    pub h: Word,
}

impl Transcript {
    pub fn new(circuit_digest: &Word, public_inputs: &[F]) -> Self {
        let mut buf = Vec::with_capacity(64 + 32 * public_inputs.len());
        buf.extend_from_slice(&domain_tag());
        buf.extend_from_slice(circuit_digest);
        for x in public_inputs {
            buf.extend_from_slice(&to_word(x));
        }
        Transcript { h: keccak(&[&buf]) }
    }

    /// `h = H(h || w_1 || ... || w_n)`.
    pub fn absorb_words(&mut self, words: &[Word]) {
        let mut hasher = Keccak256::new();
        hasher.update(self.h);
        for w in words {
            hasher.update(w);
        }
        self.h = hasher.finalize().into();
    }

    pub fn absorb(&mut self, xs: &[F]) {
        let words: Vec<Word> = xs.iter().map(to_word).collect();
        self.absorb_words(&words);
    }

    /// `h = H(h)`; returns `uint256(h) mod p`.
    pub fn challenge(&mut self) -> F {
        self.h = keccak(&[&self.h]);
        reduce_word(&self.h)
    }

    pub fn challenges(&mut self, n: usize) -> Vec<F> {
        (0..n).map(|_| self.challenge()).collect()
    }

    /// Proof-of-work check: `H(h || nonce) < 2^(256 - bits)`. On success `h` becomes that hash.
    pub fn pow_ok(&self, nonce: &Word, bits: u32) -> Option<Word> {
        let next = keccak(&[&self.h, nonce]);
        if leading_zero_bits(&next) >= bits {
            Some(next)
        } else {
            None
        }
    }

    /// `h = H(h)`; returns `uint256(h) mod n` for a power of two `n`.
    pub fn query_index(&mut self, n: usize) -> usize {
        self.h = keccak(&[&self.h]);
        let low = u32::from_be_bytes(self.h[28..32].try_into().unwrap()) as usize;
        low & (n - 1)
    }
}

pub fn leading_zero_bits(w: &Word) -> u32 {
    let mut n = 0;
    for b in w {
        if *b == 0 {
            n += 8;
        } else {
            n += b.leading_zeros();
            break;
        }
    }
    n
}

/// Leaf `H(salt || column words)`.
pub fn leaf_hash(salt: &Word, column: &[Word]) -> Word {
    let mut h = Keccak256::new();
    h.update(salt);
    for w in column {
        h.update(w);
    }
    h.finalize().into()
}

pub fn node_hash(l: &Word, r: &Word) -> Word {
    keccak(&[l, r])
}

pub struct MerkleTree {
    /// levels[0] = leaves, last = [root]
    pub levels: Vec<Vec<Word>>,
}

impl MerkleTree {
    pub fn new(leaves: Vec<Word>) -> Self {
        assert!(leaves.len().is_power_of_two());
        let mut levels = vec![leaves];
        while levels.last().unwrap().len() > 1 {
            let prev = levels.last().unwrap();
            let next: Vec<Word> = prev.chunks(2).map(|c| node_hash(&c[0], &c[1])).collect();
            levels.push(next);
        }
        MerkleTree { levels }
    }

    pub fn root(&self) -> Word {
        self.levels.last().unwrap()[0]
    }

    /// Siblings for sorted unique `indices`, in the order `fold_multiproof` consumes them.
    pub fn multiproof(&self, indices: &[usize]) -> Vec<Word> {
        let mut out = Vec::new();
        let mut cur: Vec<usize> = indices.to_vec();
        for level in 0..self.levels.len() - 1 {
            let mut next = Vec::new();
            let mut i = 0;
            while i < cur.len() {
                let idx = cur[i];
                if idx % 2 == 0 && i + 1 < cur.len() && cur[i + 1] == idx + 1 {
                    i += 2;
                } else {
                    out.push(self.levels[level][idx ^ 1]);
                    i += 1;
                }
                next.push(idx / 2);
            }
            cur = next;
        }
        out
    }
}

/// Number of siblings a multiproof for sorted unique `indices` in a tree of `depth` levels needs.
pub fn multiproof_len(indices: &[usize], depth: usize) -> usize {
    let mut count = 0;
    let mut cur: Vec<usize> = indices.to_vec();
    for _ in 0..depth {
        let mut next = Vec::new();
        let mut i = 0;
        while i < cur.len() {
            let idx = cur[i];
            if idx % 2 == 0 && i + 1 < cur.len() && cur[i + 1] == idx + 1 {
                i += 2;
            } else {
                count += 1;
                i += 1;
            }
            next.push(idx / 2);
        }
        cur = next;
    }
    count
}

/// Recompute the root from sorted unique `(index, leaf)` pairs and `siblings`.
/// Returns `None` if the siblings run out or are left over.
pub fn fold_multiproof(leaves: &[(usize, Word)], siblings: &[Word], depth: usize) -> Option<Word> {
    let mut cur: Vec<(usize, Word)> = leaves.to_vec();
    let mut s = 0usize;
    for _ in 0..depth {
        let mut next = Vec::with_capacity(cur.len());
        let mut i = 0;
        while i < cur.len() {
            let (idx, h) = cur[i];
            let parent;
            if idx % 2 == 0 && i + 1 < cur.len() && cur[i + 1].0 == idx + 1 {
                parent = node_hash(&h, &cur[i + 1].1);
                i += 2;
            } else {
                let sib = siblings.get(s)?;
                s += 1;
                parent = if idx % 2 == 0 { node_hash(&h, sib) } else { node_hash(sib, &h) };
                i += 1;
            }
            next.push((idx / 2, parent));
        }
        cur = next;
    }
    if s != siblings.len() || cur.len() != 1 || cur[0].0 != 0 {
        return None;
    }
    Some(cur[0].1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multiproof_roundtrip() {
        let leaves: Vec<Word> = (0..64u8).map(|i| keccak(&[&[i]])).collect();
        let tree = MerkleTree::new(leaves.clone());
        for set in [vec![0usize], vec![1, 2, 3], vec![0, 1, 62, 63], vec![5, 17, 18, 40, 41, 42]] {
            let sib = tree.multiproof(&set);
            assert_eq!(sib.len(), multiproof_len(&set, 6));
            let pairs: Vec<(usize, Word)> = set.iter().map(|&i| (i, leaves[i])).collect();
            assert_eq!(fold_multiproof(&pairs, &sib, 6), Some(tree.root()));
            let mut bad = pairs.clone();
            bad[0].1[0] ^= 1;
            assert_ne!(fold_multiproof(&bad, &sib, 6), Some(tree.root()));
        }
    }
}
