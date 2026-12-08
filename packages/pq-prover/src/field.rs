//! BN254 scalar field helpers: 32-byte big-endian words, canonical decoding, small utilities.

use ark_ff::{AdditiveGroup, BigInteger, Field, One, PrimeField, Zero};

pub type F = ark_bn254::Fr;
pub type Word = [u8; 32];

/// Field element as a 32-byte big-endian word.
pub fn to_word(x: &F) -> Word {
    let bytes = x.into_bigint().to_bytes_be();
    let mut w = [0u8; 32];
    w[32 - bytes.len()..].copy_from_slice(&bytes);
    w
}

/// Canonical decode: `None` unless the word is `< p`.
pub fn from_word(w: &Word) -> Option<F> {
    let mut limbs = [0u64; 4];
    for (i, limb) in limbs.iter_mut().enumerate() {
        let off = 32 - 8 * (i + 1);
        *limb = u64::from_be_bytes(w[off..off + 8].try_into().unwrap());
    }
    F::from_bigint(ark_ff::BigInt::new(limbs))
}

/// `uint256(w) mod p` (used for challenges).
pub fn reduce_word(w: &Word) -> F {
    F::from_be_bytes_mod_order(w)
}

pub fn from_u64(x: u64) -> F {
    F::from(x)
}

/// `eq(r, i)` for all `i < 2^r.len()`, little-endian index order.
pub fn eq_table(r: &[F]) -> Vec<F> {
    let mut t = vec![F::one()];
    for ri in r {
        let mut next = vec![F::zero(); t.len() * 2];
        let one_minus = F::one() - ri;
        for (j, v) in t.iter().enumerate() {
            next[j] = *v * one_minus;
            next[j + t.len()] = *v * ri;
        }
        t = next;
    }
    t
}

/// `eq(a, b) = prod (a_i b_i + (1 - a_i)(1 - b_i))`.
pub fn eq_eval(a: &[F], b: &[F]) -> F {
    assert_eq!(a.len(), b.len());
    a.iter().zip(b).fold(F::one(), |acc, (x, y)| {
        acc * (*x * y + (F::one() - x) * (F::one() - y))
    })
}

/// Horner evaluation of a coefficient vector (index 0 = constant term).
pub fn horner(coeffs: &[F], x: F) -> F {
    coeffs.iter().rev().fold(F::zero(), |acc, c| acc * x + c)
}

pub fn pow_u64(x: F, e: u64) -> F {
    x.pow([e])
}

/// Monomial coefficients of the cubic through (0,y0),(1,y1),(2,y2),(3,y3).
pub fn interp4(y: [F; 4]) -> [F; 4] {
    let d1 = y[1] - y[0];
    let d2 = y[2] - y[1].double() + y[0];
    let d3 = y[3] - y[2] * F::from(3u64) + y[1] * F::from(3u64) - y[0];
    let inv2 = F::from(2u64).inverse().unwrap();
    let inv3 = F::from(3u64).inverse().unwrap();
    let inv6 = F::from(6u64).inverse().unwrap();
    [y[0], d1 - d2 * inv2 + d3 * inv3, d2 * inv2 - d3 * inv2, d3 * inv6]
}

/// Monomial coefficients of the quadratic through (0,y0),(1,y1),(2,y2).
pub fn interp3(y: [F; 3]) -> [F; 3] {
    let d1 = y[1] - y[0];
    let d2 = y[2] - y[1].double() + y[0];
    let inv2 = F::from(2u64).inverse().unwrap();
    [y[0], d1 - d2 * inv2, d2 * inv2]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn word_roundtrip_and_canonical() {
        let x = F::from(123456789u64);
        assert_eq!(from_word(&to_word(&x)), Some(x));
        let minus_one = -F::one();
        assert_eq!(from_word(&to_word(&minus_one)), Some(minus_one));
        // p itself is not canonical
        let mut p = to_word(&minus_one);
        p[31] += 1;
        assert_eq!(from_word(&p), None);
        assert_eq!(from_word(&[0xffu8; 32]), None);
    }

    #[test]
    fn interpolation() {
        let c = [F::from(5u64), F::from(7u64), -F::from(3u64), F::from(11u64)];
        let ys = [0u64, 1, 2, 3].map(|x| horner(&c, F::from(x)));
        assert_eq!(interp4(ys), c);
        let c3 = [F::from(9u64), -F::from(4u64), F::from(2u64)];
        let ys3 = [0u64, 1, 2].map(|x| horner(&c3, F::from(x)));
        assert_eq!(interp3(ys3), c3);
    }
}
