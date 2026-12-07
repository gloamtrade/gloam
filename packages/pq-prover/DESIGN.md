# Gloam hash-based proofs (gloam-pq v1)

A transparent, hash-based, zero-knowledge proof for the existing Circom R1CS of
`shield` (390 constraints), `unshield` (5,491) and `transfer` (6,270). Same Poseidon over
the BN254 scalar field, same circuits, same public inputs in the same order. Only the proof
system changes: no pairings, no trusted setup, no elliptic curve anywhere.

One Rust implementation (`packages/pq-prover`) builds the native prover and verifier and the
wasm prover and verifier. `contracts/src/verifiers/pq/` holds the Solidity verifier. All three
read the same proof bytes.

## Why not ProveKit or the whir crate (decided 7 Dec 2026, 00:46 WAT)

| Need | ProveKit (worldfnd/provekit 893f6d58) | whir crate (WizardOfMenlo/whir 72fc4ab) |
| --- | --- | --- |
| Circom R1CS + witness in | Yes with glue (`prove_noir` takes `R1CS` + full witness) | n/a (PCS only) |
| Full zero knowledge | **No.** `common/src/whir_r1cs.rs` says a hiding commitment "is not full proof ZK: the alpha, public-input, and challenge evaluations are still sent in the clear" (`prover/src/whir_r1cs.rs` sends `<A^T eq, w>`, `<B^T eq, w>`, `<C^T eq, w>` as plain prover messages). The Spartan blinding polynomial `g` is committed with a standard (non-hiding) WHIR config. | ZK mode hides everything but the claimed values; the Spartan layer would still have to hide those |
| Keccak transcript + Merkle | Yes (`HashConfig::Keccak`) | Yes |
| 100+ bits proven | Yes (Johnson, 128 bits, 10 PoW bits) | Yes |
| wasm32 | Yes (nightly, build-std, wasm-bindgen, threads) | Yes |
| Solidity verifier | **None.** On-chain path is the Go recursive verifier into Groth16 on BN254, which is what we are leaving | **None for ZK mode on BN254.** ethereum/sol-whir-p3 is KoalaBear, non-ZK; privacy-ethereum/sol-whir targets a 2024 non-ZK protocol |

Porting ZK-WHIR (code switching, mask proximity, ~3k lines) to Solidity in one night is the
riskiest path, and a verifier bug is worse than BN254. This design uses components that are
small enough to implement three times (Rust, wasm, Solidity) and check line by line:

- **Spartan** (Setty 2019) for R1CS, with Libra-style masked sumchecks for zero knowledge.
- **A Ligero-style hiding commitment** to the witness: rows are Reed-Solomon codewords with
  random tails, columns are salted Keccak Merkle leaves, openings are one proximity row and
  one masked linear-check polynomial (Ames, Hazay, Ishai, Venkitasubramaniam 2017).
- **Unique-decoding regime only.** Soundness uses the correlated-agreement theorem for
  Reed-Solomon codes in the unique decoding radius (Ben-Sasson, Carmon, Ishai, Kopparty,
  Saraf 2020). No list-decoding or capacity conjecture anywhere.

The cost is size: about 160 KB per unshield or transfer proof and an estimated 8 to 9 million
gas (WHIR would be roughly half). WHIR stays the path to cut gas later, once a ZK-WHIR
verifier for BN254 exists and is reviewed.

## Notation

`F` = BN254 scalar field, `p = 21888242871839275222246405745257275088548364400416034343698204186575808495617`.
Every field element on the wire is 32 bytes big-endian and must be `< p` (non-canonical
encodings are rejected). `H` = Keccak-256. Multilinear index order is little-endian: index
`i = sum_b bit_b(i) 2^b`, and `eq(r, i) = prod_b (bit_b(i) ? r_b : 1 - r_b)`.

## Circuit layout

From the Circom `.r1cs` (wire 0 is the constant 1, wires `1..=nPub` are the public inputs in
witness order, which is the snarkjs `publicSignals` order the vault uses today):

- **W block** (committed, `N = 2^nu` entries): private wires `1+nPub .. nWires-1` at positions
  `0 .. nPriv-1`, then seven ZK padding entries `x1, y1, z1, x2, y2, z2, s` at
  `nPriv .. nPriv+6` with `x1, y1, x2, y2, s` uniform random and `z1 = x1*y1`, `z2 = x2*y2`,
  then zeros.
- **Public block** (computed by the verifier): column `N` is the constant 1, column `N + i` is
  public input `i`. `Z = (W block, public block)` has `2N` entries (`nu + 1` variables).
- **Rows**: the Circom constraints, then two padding constraints `x1 * y1 = z1`,
  `x2 * y2 = z2`. `2^mu` rows.

| Circuit | Constraints + 2 | mu | Private wires + 7 | nu | m x k | t | n | grind |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| shield | 392 | 9 | 396 | 9 | 4 x 128 | 90 | 8192 | 16 |
| unshield | 5,493 | 13 | 5,516 | 13 | 32 x 256 | 89 | 16384 | 16 |
| transfer | 6,272 | 13 | 6,296 | 13 | 32 x 256 | 89 | 16384 | 16 |

`m x k` is the commitment matrix shape of the W block, `t` the number of column queries, `n`
the codeword length, `grind` the proof-of-work bits.

## Commitment (prover)

Rows are polynomials of degree `< K = k + t` in coefficient form. Coefficients `0..k-1` are
data, `k..K-1` a random tail.

- Rows `0..m-1`: W block row `i` = entries `i*k .. i*k+k-1`, random tail.
- Row `G` (index `m`): masks for the two sumchecks. Data `4i+d` is coefficient `d` of the
  outer mask `g1_i` (degree 3, `i < mu`); data `4mu + 3i + d` is coefficient `d` of the inner
  mask `g2_i` (degree 2, `i <= nu`). Other data positions and the tail are random.
- Row `R` (`m+1`): fully random (proximity mask).
- Rows `M0`, `M1` (`m+2`, `m+3`): random, except coefficient `k-1` of `M0` is 0.

Each row is evaluated on `L = {w^0 .. w^(n-1)}`, `w` the standard 2-adic generator of order `n`.
Column `j` is `U_0[j] .. U_(m+3)[j]`. Leaf `j = H(salt_j || column_j)` with a fresh 32-byte
salt per leaf. Nodes `H(left || right)`. Root `root`.

## Transcript

A Keccak hash chain over 32-byte words. `absorb(x)`: `h = H(h || x)`.
`challenge()`: `h = H(h)`, return `uint256(h) mod p`.

`h0 = H("gloam-pq-v1" || circuitDigest || publicInputs...)` where `circuitDigest` is the Keccak
hash of the circuit blob below (pins the R1CS and every parameter).

## Protocol

1. `absorb(root)`.
2. Outer sumcheck, `mu` rounds. `tau_0..tau_(mu-1) = challenge()`. Prover absorbs `G1 = sum over
   {0,1}^mu of g1`, then `rho1 = challenge()`. Claim `c = rho1 * G1`. Round `i`: prover sends the
   4 coefficients of `s_i(X) = sum_{x'} eq(tau,(r,X,x')) (Az*Bz - Cz)(r,X,x') + rho1 g1(r,X,x')`;
   verifier checks `s_i(0) + s_i(1) = c`, absorbs, `r_i = challenge()`, `c = s_i(r_i)`.
   Then the prover absorbs `va, vb, vc, e1` (`Az~(rx)`, `Bz~(rx)`, `Cz~(rx)`, `g1(rx)`); the
   verifier checks `c = eq(tau, rx) (va vb - vc) + rho1 e1`.
3. Inner sumcheck, `nu + 1` rounds. `gamma = challenge()`; prover absorbs `G2`, `rho2 = challenge()`;
   `c = va + gamma vb + gamma^2 vc + rho2 G2`; degree-2 rounds over `M~(rx, y) Z~(y) + rho2 g2(y)`
   with `M = A + gamma B + gamma^2 C`. Then the prover absorbs `vw = W~(ry_0..ry_(nu-1))`, `e2 = g2(ry)`.
   The verifier computes `Z~(ry) = (1 - ry_nu) vw + ry_nu X~(ry_0..ry_(nu-1))` from the public
   inputs, `M~(rx, ry)` directly from the sparse matrices (O(nnz)), and checks
   `c = M~(rx, ry) Z~(ry) + rho2 e2`.
4. Opening. `lambda1, lambda2, lambda3 = challenge()`, then `beta_i = challenge()` for every row
   except `R`. Claims: `vw` (W rows, tensor weights `a_i = lambda1 eq(ry_hi, i)`,
   `b_j = eq(ry_lo, j)` with `ry_lo = ry_0..ry_(log k - 1)`), `e1` and `e2` (row `G`, weights
   `bG[4i+d] = lambda2 rx_i^d`, `bG[4mu+3i+d] = lambda3 ry_i^d`). Target
   `T = lambda1 vw + lambda2 e1 + lambda3 e2`.
   Prover sends `cp = P_R + sum beta_i P_i` (`K` coefficients) and
   `Q = E*(X) sum_i a_i P_i + BG*(X) P_G + M0 + X^k M1` (`2k + t` coefficients) where
   `E*(X) = sum_j b_j X^(k-1-j)` and `BG*(X) = sum_j bG_j X^(k-1-j)`. Both absorbed.
   Verifier checks `Q[k-1] = T`.
5. Grinding: the prover finds a 32-byte `nonce` (any word; the reference prover counts in the
   last 8 bytes) with `uint256(H(h || nonce)) < 2^(256-grind)`; `h = H(h || nonce)`.
6. Queries: `t` draws `idx = uint256(h = H(h)) mod n`. Unique indices, sorted ascending, are
   opened. For each, with `eta = w^idx`:
   - the salted leaf is in the Merkle multiproof for `root`;
   - `cp(eta) = U_R + sum beta_i U_i`;
   - `Q(eta) = E*(eta) sum_i a_i U_i + BG*(eta) U_G + U_M0 + eta^k U_M1`.

## Soundness (proven, unique decoding)

Per-round errors (round-by-round, the quantity Fiat-Shamir in the random oracle model needs):

- Sumchecks: `3/|F|` and `2/|F|` per round; masking, batching and the `lambda` combination add
  `O(1/|F|)`. All below `2^-240`.
- Correlated agreement (BCIKS20, unique decoding, `delta < (1 - rho)/2`, `rho = K/n`): a random
  combination of `m + 4` rows is `delta`-close to `RS[K]` while some row is `delta`-far with
  probability at most `(m+4) n / |F| < 2^-230`.
- Queries: if the rows are `delta`-far, each query passes with probability `<= 1 - delta`.
  If they are `delta`-close, the decoded rows are unique; a wrong `Q` (degree `< 2k + t`)
  agrees with the right one on fewer than `2k + t` points, so each query passes with
  probability `<= delta + (2k + t - 1)/n`. Setting
  `delta = (1 - (2k + t - 1)/n) / 2` (inside the unique decoding radius) gives a per-query
  error `eps = (1 + (2k + t - 1)/n) / 2`, and the query round errs with probability
  `eps^t * 2^-grind`.
- A wrong `M0[k-1]` (the only unconstrained mask coefficient) cannot help: it is fixed before
  `lambda` is drawn and `lambda` weights every claim, so it matches with probability `1/|F|`.

`cargo run --bin pq-security` prints these numbers for the parameters above:
unshield and transfer `eps = 0.5183`, `89 * 0.948 + 16 = 100.4` bits; shield
`eps = 0.5211`, `90 * 0.940 + 16 = 100.6` bits. Keccak-256 Merkle and transcript give 128-bit
classical collision resistance.

## Zero knowledge

What the verifier sees, and what hides it:

- Sumcheck round polynomials: masked by `g1`, `g2` (sum of univariates with the summand's
  degree per variable, as in Libra, Xie et al. 2019); they reveal only the summand at the final
  point.
- `va, vb, vc`: the two padding constraints put `(e1 x1 + e2 x2, e1 y1 + e2 y2,
  e1 x1 y1 + e2 x2 y2)` with `e = eq(rx, padding row)` on top of the real values, which is
  uniform on `F^3` up to `O(1/|F|)`. `vw`: masked by the free entry `s`.
- Column openings: each row has `t` random tail coefficients, so its values at `<= t` points are
  uniform (`eta^k` times a Vandermonde system). `cp` is masked by the random row `R`. `Q` is
  uniform subject to `Q[k-1] = T` because `M0 + X^k M1` is uniform on that subspace, and the
  `t`-dimensional overlap of `M0` and `M1` keeps the split of their openings hidden.
- Merkle leaves are salted, so unopened columns cannot be tested against a guessed witness.

Two proofs of the same statement differ (fresh randomness every time).

## Circuit blob and on-chain data

`circuitBlob` = 11 parameter words (one 32-byte word each: `mu, nu, m, k, t, n, grind, nPub,
nWires, numRows, numValues`), then the value table (`numValues` words, each `< p`), then the rows
as 32-bit items, 8 per word, big-endian. A row is a header `0xFF | nA | nB | nC` (one byte each)
followed by `nA + nB + nC` terms `col (16 bits) | valueIndex (16 bits)`. Columns are compact:
`col < span` (with `span = nWires - 1 - nPub + 7`) is private block column `col` (the circom
private wires, then the 7 ZK padding entries); `col = span + i` is public block column `N + i`
(`i = 0` the constant 1, `i >= 1` public input `i`). The two padding rows are included.

The blob is cut into 24,544-byte chunks (767 words, one data contract each). A row never crosses
a chunk boundary: when the next row does not fit, the rest of the chunk is zero and a zero row
header (or fewer than 4 bytes left) means "continue at the next chunk". The blob ends with zero
bytes up to a 32-byte boundary and nothing else. The verifier reads each chunk with one
`EXTCODECOPY` from SSTORE2-style data contracts (code `0x00 || chunk`) and checks the Keccak of
the whole blob against the pinned `circuitDigest = H(circuitBlob)` once, at deploy time.

## Proof bytes

All 32-byte words:

```
word 0         header: "GPQ1" | circuitId (1 shield, 2 transfer, 3 unshield) | version 1 | 0...
word 1         root
word 2         G1
4*mu words     outer round polynomials, coefficients c0..c3 per round
4 words        va, vb, vc, e1
1 word         G2
3*(nu+1) words inner round polynomials, c0..c2 per round
2 words        vw, e2
K words        cp
2k + t words   Q
1 word         nonce
u * (m + 5)    for each unique query index, ascending: salt, then the column (m + 4 values)
s words        Merkle multiproof siblings, in the order the level-by-level fold consumes them
```

`u` (unique queries) and `s` follow from the transcript; any length other than the one they
imply is rejected.
