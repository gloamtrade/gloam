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

The cost is size: about 150 KB per unshield or transfer proof and 8.4 to 8.5 million gas to
verify one, calldata included (measured, see "Gas"). WHIR stays the path to cut both later,
once a ZK-WHIR verifier for BN254 exists and is reviewed.

## Notation

`F` = BN254 scalar field, `p = 21888242871839275222246405745257275088548364400416034343698204186575808495617`,
`log2 p = 253.59`. Every field element on the wire is 32 bytes big-endian and must be `< p`
(non-canonical encodings are rejected). `H` = Keccak-256. Multilinear index order is
little-endian: index `i = sum_b bit_b(i) 2^b`, and `eq(r, i) = prod_b (bit_b(i) ? r_b : 1 - r_b)`.

## Circuit layout

From the Circom `.r1cs` (wire 0 is the constant 1, wires `1..=nPub` are the public inputs in
witness order, which is the snarkjs `publicSignals` order the vault uses today). The prover and
verifier work in "position space", which is the Circom R1CS with its rows and columns permuted
(nothing else changes; `scripts/check-circuits.sh` proves it, see "Pre-deploy check"):

- **W block** (committed, `N = 2^nu` positions): the private wires `1+nPub .. nWires-1` and seven
  ZK padding entries `x1, y1, z1, x2, y2, z2, s` (`x1, y1, x2, y2, s` uniform random,
  `z1 = x1 y1`, `z2 = x2 y2`), each at the position the column map in the blob gives it; zeros
  elsewhere.
- **Public block** (computed by the verifier): position `N` is the constant 1, `N + i` is public
  input `i`. `Z = (W block, public block)` has `2N` entries (`nu + 1` variables).
- **Rows**: the Circom constraints and two padding constraints `x1 * y1 = z1`, `x2 * y2 = z2`,
  each at the position the blob gives it, `2^mu` rows.
- **Templates.** Circom instantiates the same component many times (the 20 Merkle-level Poseidon
  hashers and the nullifier hash, the note-commitment hashes, the range checks). Their
  constraint blocks are identical up to which wires they touch. The layout places every
  instance of such a block in an aligned slot of `2^l` rows and `2^l` W positions (`l = 8`), at
  the same local offsets, so the verifier evaluates the block once and weights it by
  `sum over slots s of eq(rx_hi, s) eq(ry_hi, s)`. A few instances differ from the block by a
  handful of terms (a constant, a shifted wire); those differences, and everything not in a
  template, are "residual" rows listed explicitly. Grouping hints come from the Circom `.sym`
  file; they only choose the permutation, never the matrices.

| Circuit | Constraints + 2 | mu | Private wires + 7 | nu | m x k | t | n | grind | templates (rows x instances) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| shield | 392 | 9 | 396 | 9 | 4 x 128 | 86 | 8,192 | 20 | none |
| unshield | 5,493 | 13 | 5,516 | 13 | 32 x 256 | 85 | 16,384 | 20 | 238 x 21 |
| transfer | 6,272 | 13 | 6,296 | 13 | 32 x 256 | 85 | 16,384 | 20 | 256 x 3, 238 x 21, 128 x 3 |

`m x k` is the commitment matrix shape of the W block, `t` the number of column queries, `n`
the codeword length, `grind` the proof-of-work bits.

## Commitment (prover)

Rows are polynomials of degree `< K = k + t` in coefficient form. Coefficients `0..k-1` are
data, `k..K-1` a random tail.

- Rows `0..m-1`: W block row `i` = positions `i*k .. i*k+k-1`, random tail.
- Row `G` (index `m`): masks for the two sumchecks. Data `4i+d` is coefficient `d` of the
  outer mask `g1_i` (degree 3, `i < mu`); data `4mu + 3i + d` is coefficient `d` of the inner
  mask `g2_i` (degree 2, `i <= nu`). Every coefficient is uniform random, and so is the tail.
- Row `R` (`m+1`): all `K` coefficients uniform random (proximity mask).
- Rows `M0`, `M1` (`m+2`, `m+3`): all `K` coefficients uniform random, except coefficient `k-1`
  of `M0` is 0.

`g1(x) = sum_i g1_i(x_i)` and `g2(y) = sum_i g2_i(y_i)` (sums of univariates, as in Libra).
Each row is evaluated on `L = {w^0 .. w^(n-1)}`, `w` the standard 2-adic generator of order
`n`. Column `j` is `U_0[j] .. U_(m+3)[j]`. Leaf `j = H(salt_j || column_j)` with a fresh 32-byte
salt per leaf; nodes `H(left || right)`; root `root`.

## Transcript

A Keccak hash chain over 32-byte words. `absorb(x_1..x_r)`: `h = H(h || x_1 || .. || x_r)`.
`challenge()`: `h = H(h)`, return `uint256(h) mod p`.

`h0 = H("gloam-pq-v1" (zero padded to 32 bytes) || circuitDigest || publicInputs...)`, where
`circuitDigest` is the Keccak of the circuit blob. The blob holds every parameter, the full
matrices, and the Keccak of the Circom `.r1cs` they encode, so the first challenge already
depends on the public inputs, the exact R1CS, the layout and all parameters. The root is the
next thing absorbed, before any challenge is drawn.

## Protocol

1. `absorb(root)`.
2. Outer sumcheck, `mu` rounds. `tau_0..tau_(mu-1) = challenge()`. Prover absorbs `G1 = sum over
   {0,1}^mu of g1`, then `rho1 = challenge()`. Claim `c = rho1 G1`. Round `i`: prover sends the
   4 coefficients of `s_i(X) = sum_{x'} eq(tau,(r,X,x')) (Az Bz - Cz)(r,X,x') + rho1 g1(r,X,x')`;
   verifier checks `s_i(0) + s_i(1) = c`, absorbs, `r_i = challenge()`, `c = s_i(r_i)`.
   Then the prover absorbs `va, vb, vc, e1` (`Az~(rx)`, `Bz~(rx)`, `Cz~(rx)`, `g1(rx)`); the
   verifier checks `c = eq(tau, rx) (va vb - vc) + rho1 e1`.
3. Inner sumcheck, `nu + 1` rounds. `gamma = challenge()`; prover absorbs `G2`, `rho2 = challenge()`;
   `c = va + gamma vb + gamma^2 vc + rho2 G2`; degree-2 rounds over `M~(rx, y) Z~(y) + rho2 g2(y)`
   with `M = A + gamma B + gamma^2 C`. Then the prover absorbs `vw = W~(ry_0..ry_(nu-1))`, `e2 = g2(ry)`.
   The verifier computes `Z~(ry) = (1 - ry_nu) vw + ry_nu X~(ry_0..ry_(nu-1))` from the public
   inputs, `M~(rx, ry)` from the blob (templates once each, weighted by the slot sums, plus the
   residual rows; O(template terms + residual terms)), and checks `c = M~(rx, ry) Z~(ry) + rho2 e2`.
4. Opening. `lambda1, lambda2, lambda3 = challenge()`, then `beta_i = challenge()` for every row
   except `R`. Claims: `vw` (W rows, tensor weights `a_i = lambda1 eq(ry_hi, i)`,
   `b_j = eq(ry_lo, j)` with `ry_lo = ry_0..ry_(log k - 1)`, `ry_hi = ry_(log k)..ry_(nu-1)`),
   `e1` and `e2` (row `G`, weights `bG[4i+d] = lambda2 rx_i^d`, `bG[4mu+3i+d] = lambda3 ry_i^d`).
   Target `T = lambda1 vw + lambda2 e1 + lambda3 e2`.
   Prover sends `cp = P_R + sum beta_i P_i` (`K` coefficients) and
   `Q = E*(X) sum_i a_i P_i + BG*(X) P_G + M0 + X^k M1` (`2k + t` coefficients) where
   `E*(X) = sum_j b_j X^(k-1-j)` and `BG*(X) = sum_j bG_j X^(k-1-j)`. Coefficient `k-1` of
   `E*(X) P(X)` is `sum_j b_j P[j]`, so for an honest prover `Q[k-1] = T`. The verifier checks
   `Q[k-1] = T`, absorbs `cp || Q`, and draws `z = challenge()`.
5. Grinding: the prover finds a 32-byte `nonce` with `uint256(H(h || nonce)) < 2^(256-grind)`;
   `h = H(h || nonce)`.
6. Queries: `t` draws `idx = uint256(h = H(h)) mod n` (unbiased, `n` is a power of two). Unique
   indices, sorted ascending, are opened. For each, with `eta = w^idx`:
   - the salted leaf is in the Merkle multiproof for `root`;
   - `(Q + z cp)(eta) = E*(eta) sum_i a_i U_i + BG*(eta) U_G + U_M0 + eta^k U_M1 + z (U_R + sum beta_i U_i)`.

   This one equation is the proximity check `cp(eta) = U_R + sum beta_i U_i` and the linear
   check `Q(eta) = E*(eta) sum_i a_i U_i + ...` joined with the random `z` (one Horner
   evaluation instead of two).

## Soundness (proven, unique decoding)

The protocol is an interactive oracle proof made non-interactive with a Keccak Merkle commitment
and Fiat-Shamir (the BCS transformation [BCS16]). Its soundness in the random oracle model is
governed by round-by-round soundness: a prover making `q` oracle queries wins with probability at
most about `q * eps_rbr + q^2 / 2^256` [BCS16, CCH+19, CY24], where `eps_rbr` is the largest
chance that one round turns a doomed state into a passing one. Grinding makes each try at the
query round cost `2^grind` extra hashes, so that round counts `eps_query^t * 2^-grind` per hash.
"Bits" below means `-log2` of these per-round errors, the convention of ethSTARK and WHIR.

Fix a statement (public inputs) with no satisfying witness, and a committed matrix `U` (the
root binds it, up to Keccak collisions). Let `delta = (1 - (2k + t - 1)/n) / 2` and
`rho = K/n`; `delta < (1 - rho)/2`, inside the unique decoding radius of `RS[K]` on `L`.
If the `m + 4` rows of `U` are jointly `delta`-close to `RS[K]` (one set `S`, `|S| >= (1-delta) n`,
on which every row agrees with a codeword), call those codewords' polynomials `P^_i` (unique);
the W block, `g1` and `g2` the prover is held to are read off `P^_0..P^_(m-1)` and `P^_G`.
Round by round:

| Round | Bad event | Error |
| --- | --- | --- |
| `tau` | `sum_x eq(tau, x) F(x) = 0` although `F(x) = (Az Bz - Cz)(x) != 0` somewhere: a nonzero multilinear polynomial in `tau` of degree `mu` vanishes (Schwartz-Zippel) | `mu / p` |
| `rho1` | `G1` differs from `sum g1`, and `rho1` hits the one value that hides a nonzero `sum eq F` | `1 / p` |
| outer rounds | a false claim survives a degree-3 round [LFKN92] | `3 / p` each, `mu` rounds |
| `gamma` | a false `(va, vb, vc)` batches to a true `va + gamma vb + gamma^2 vc` (degree 2 in `gamma`) | `2 / p` |
| `rho2` | as `rho1` for `G2` | `1 / p` |
| inner rounds | a false claim survives a degree-2 round | `2 / p` each, `nu + 1` rounds |
| `lambda` | a false `(vw, e1, e2)`, or a committed `M0[k-1] != 0`, still gives `Q^[k-1] = T` (one linear equation in `lambda`) | `1 / p` |
| `beta` | the rows are not jointly `delta`-close, yet `U_R + sum beta_i U_i` is `delta`-close to `RS[K]`: correlated agreement for the affine space `U_R + span(U_i)` in the unique decoding regime [BCIKS20, Thm 1.6 with the unique-decoding bound of Thm 1.4]; counted as `(m + 4) n / p` to also cover the reduction to lines | `(m + 4) n / p` |
| `z` | some point `eta` of `L` fails one of the two joined checks but passes their `z`-combination: at most one bad `z` per point | `n / p` |
| queries (+ grind) | see below | `eps^t * 2^-grind` |

Every field term is multiplied by 1.2 for challenge bias (`uint256(h) mod p`: each value has at
most 6 of the `2^256` preimages, `6 / 2^256 < 1.14 / p`).

The query round. After `z` avoids its bad values, a query at `eta` passes only if both
per-point checks pass there. Two cases:

- The rows are not jointly `delta`-close. After `beta` avoids its bad event, the word
  `c* = U_R + sum beta_i U_i` is `delta`-far from `RS[K]`, and `cp` (degree `< K`) disagrees
  with `c*` on more than `delta n` points of `L`. A query passes with probability `<= 1 - delta`.
- The rows are jointly `delta`-close. The statement is false, so a claim the protocol reduced
  it to is false: some round above failed to catch it, or (after `lambda`) the true
  `Q^ = E* sum a_i P^_i + BG* P^_G + P^_M0 + X^k P^_M1` has `Q^[k-1] != T = Q[k-1]`, so `Q != Q^`.
  Both have degree `< 2k + t` and agree on at most `2k + t - 1` points. On `S` the column values
  are the `P^_i` values, so a query passes only off `S` or where `Q = Q^`: probability
  `<= delta + (2k + t - 1)/n`.

With the `delta` above both cases give `eps = (1 + (2k + t - 1)/n) / 2` per query, and `t`
independent uniform draws (duplicates only repeat a point) all pass with probability
`<= eps^t`. The grinding nonce is found only after `z`, so each new query set costs `2^grind`
hashes.

`cargo run --release --bin pq-security` prints every term (exact output):

```
gloam-pq v1, unique-decoding regime (BCIKS20 correlated agreement), Keccak-256 random oracle
round-by-round soundness; bits = -log2(error); the query round also costs 2^grind hashes per try
shield    mu=9 nu=9 m=4 k=128 t=86 n=8192 grind=20
  rate (k+t)/n=0.0261  delta=0.4792 < unique radius 0.4869  per-query error (1 + (2k+t-1)/n)/2 = 0.5208
  queries: t * -log2(eps) = 80.94 bits, grinding 20 bits
   250.2 bits  tau: sum_x eq(tau, x) F(x) = 0 for unsatisfied F (Schwartz-Zippel, degree mu)
   253.3 bits  rho1: masked outer claim
   248.6 bits  outer sumcheck: mu rounds, degree 3
   252.3 bits  gamma: batch va, vb, vc (degree 2)
   253.3 bits  rho2: masked inner claim
   249.0 bits  inner sumcheck: nu + 1 rounds, degree 2
   253.3 bits  lambda: batch vw, e1, e2 against Q[k-1] (incl. a committed M0[k-1] != 0)
   237.3 bits  beta: correlated agreement, affine combination of m + 4 rows (BCIKS20 Thm 1.6, unique decoding, x rows)
   240.3 bits  z: Q + z cp joins the two per-point checks (one bad z per point of L)
  all field terms together: 237.2 bits
  => 100.94 bits
transfer  mu=13 nu=13 m=32 k=256 t=85 n=16384 grind=20
  rate (k+t)/n=0.0208  delta=0.4818 < unique radius 0.4896  per-query error (1 + (2k+t-1)/n)/2 = 0.5182
  queries: t * -log2(eps) = 80.62 bits, grinding 20 bits
   249.6 bits  tau: sum_x eq(tau, x) F(x) = 0 for unsatisfied F (Schwartz-Zippel, degree mu)
   253.3 bits  rho1: masked outer claim
   248.0 bits  outer sumcheck: mu rounds, degree 3
   252.3 bits  gamma: batch va, vb, vc (degree 2)
   253.3 bits  rho2: masked inner claim
   248.5 bits  inner sumcheck: nu + 1 rounds, degree 2
   253.3 bits  lambda: batch vw, e1, e2 against Q[k-1] (incl. a committed M0[k-1] != 0)
   234.2 bits  beta: correlated agreement, affine combination of m + 4 rows (BCIKS20 Thm 1.6, unique decoding, x rows)
   239.3 bits  z: Q + z cp joins the two per-point checks (one bad z per point of L)
  all field terms together: 234.1 bits
  => 100.62 bits
unshield  mu=13 nu=13 m=32 k=256 t=85 n=16384 grind=20
  rate (k+t)/n=0.0208  delta=0.4818 < unique radius 0.4896  per-query error (1 + (2k+t-1)/n)/2 = 0.5182
  queries: t * -log2(eps) = 80.62 bits, grinding 20 bits
   249.6 bits  tau: sum_x eq(tau, x) F(x) = 0 for unsatisfied F (Schwartz-Zippel, degree mu)
   253.3 bits  rho1: masked outer claim
   248.0 bits  outer sumcheck: mu rounds, degree 3
   252.3 bits  gamma: batch va, vb, vc (degree 2)
   253.3 bits  rho2: masked inner claim
   248.5 bits  inner sumcheck: nu + 1 rounds, degree 2
   253.3 bits  lambda: batch vw, e1, e2 against Q[k-1] (incl. a committed M0[k-1] != 0)
   234.2 bits  beta: correlated agreement, affine combination of m + 4 rows (BCIKS20 Thm 1.6, unique decoding, x rows)
   239.3 bits  z: Q + z cp joins the two per-point checks (one bad z per point of L)
  all field terms together: 234.1 bits
  => 100.62 bits
```

So the proven level is 100.62 bits for transfer and unshield and 100.94 bits for shield, with
the query term dominant and every field term above 234 bits. Keccak-256 adds the `q^2 / 2^256`
term (128-bit classical collision resistance for the Merkle commitment and the transcript).

What the number does not cover: the bound is classical (random oracle model). Against a
quantum adversary the BCS transformation is also sound in the quantum random oracle model
[CMS19], with a weaker concrete bound that has not been worked out for these parameters, and
Keccak-256 collisions cost about `2^85` quantum queries by the generic BHT algorithm (more in
practice). No step uses a pairing, a discrete logarithm, or factoring, which is what Shor's
algorithm breaks.

## Zero knowledge

The verifier (and anyone reading the chain) sees: `root`; `G1`, the outer round polynomials,
`va, vb, vc, e1`; `G2`, the inner round polynomials, `vw, e2`; `cp`; `Q`; the nonce; for each
opened index its salt and column; the Merkle siblings. A simulator that knows only the public
inputs, and programs the random oracle as usual for Fiat-Shamir, produces the same
distribution up to statistical distance `O((mu + nu) / p) + q n / 2^256` (`q` = the
distinguisher's oracle queries):

1. Draw every challenge (including the query indices) uniformly, as the real verifier would.
2. `G1` uniform. In round `i` of the outer sumcheck, the coefficients of `X, X^2, X^3` in `s_i`
   are the real summand's plus `rho1 2^(mu-1-i)` times those of `g1_i`, which are uniform and
   used nowhere else, so they are uniform: draw them. The constant coefficient follows from
   `s_i(0) + s_i(1) = c`.
3. `(va, vb, vc)` uniform on `F^3`. Real distribution: the padding rows add
   `(e x1 + e' x2, e y1 + e' y2, e x1 y1 + e' x2 y2)` with `e = eq(rx, row of x1*y1=z1)`,
   `e' = eq(rx, row of x2*y2=z2)` to the real values. For any target `(a, b)` of the first two,
   the third is a nondegenerate quadratic form in the two remaining free entries
   (coefficient `e (e + e') / e'`), which takes every value of `F` with probability within
   `1/p` of `1/p`. So the triple is within `O(1/p)` of uniform, unless `e e' (e + e') = 0`
   (probability `O(mu / p)` over `rx`). `e1` then follows from the final outer check.
4. Inner sumcheck: as 2, with `G2` and the top two coefficients of each round from `g2`.
   `vw` uniform: `W~(ry)` contains `eq(ry_lo, position of s) s` and `s` is used nowhere else
   (no constraint touches it), so `vw` is uniform unless that `eq` is 0 (`O(nu / p)`). `e2`
   follows from the final inner check.
5. Columns. For the W rows and row `G`: each opened value is `D(eta) + eta^k r(eta)` with `r` the
   row's `t` uniform tail coefficients. The `u <= t` opened points are distinct and
   `eta^k != 0`, so `r -> (eta_l^k r(eta_l))_l` is onto `F^u` (a Vandermonde system): the
   opened values are uniform and independent of the row data `D`. Draw them uniformly.
   `tests/real.rs: opened_columns_are_explained_by_any_row_data` checks this on real proofs: for
   the actual opened points, every row's opened values are reproduced by arbitrary other data
   with a solved tail of at most `t` coefficients.
6. `cp`: `P_R` has `K` uniform coefficients and appears only in `cp` and its own openings, so
   `cp` is a uniform polynomial of degree `< K`. Draw it; set row `R`'s opened values to
   `cp(eta) - sum beta_i U_i(eta)`.
7. `Q` and rows `M0`, `M1`: the map `(M0, M1) -> (M0 + X^k M1, M1(eta_1..eta_u))` from the
   `2K - 1` free coefficients has kernel `{M1 of degree < t vanishing at the u points,
   M0 = -X^k M1}` of dimension `t - u`, so it is onto the `(2k + t - 1) + u` dimensional target.
   Hence `Q` is uniform among polynomials of degree `< 2k + t` with `Q[k-1] = T`, and `M1`'s
   opened values are uniform and independent of it. Draw both; set `M0`'s opened values from
   the query equation.
8. Salts uniform; Merkle siblings uniform. In the real proof every unopened leaf is
   `H(salt || column)` with a fresh 256-bit salt, which a distinguisher can only test by
   guessing the salt (`q n / 2^256`). The nonce is found by the simulator like the prover.

Every value the verifier checks is consistent by construction, and each step matches the real
distribution given the previous ones, so the proof reveals nothing about the witness beyond the
statement (statistical honest-verifier zero knowledge of the IOP, which the salted Merkle
commitment and Fiat-Shamir carry to the non-interactive proof [BCS16]). The `seed` passed to the
prover is the only source of this randomness: it must be 32 fresh random bytes per proof (the JS
wrapper takes them from `crypto.getRandomValues`). Two proofs of one statement differ
(`two_proofs_of_one_statement_differ` in cargo, forge and the Node test).

## Circuit blob and on-chain data

All numbers are 32-byte big-endian words unless noted. `u16` lists are packed big-endian and
padded with zeros to a whole word.

```
word 0..15     mu, nu, m, k, t, n, grind, nPub, nWires, l, nValues, nResCols, nTemplates,
               nSlots, nResRows, nTemplateRows
word 16        Keccak of the Circom .r1cs the blob encodes
nValues words  value table (distinct matrix coefficients, each < p)
u16 list       residual columns: the positions residual rows touch (W position < 2^nu, public
               block 2^nu + i)
u16 list       template descriptors: per template, its row count, its instance count, its slots
u16 list       column map: W position of each private wire, then of the 7 padding entries
row stream     template rows (each template once), then residual rows
```

A row is a 32-bit header `0xFF | nA | nB | nC`, for a residual row a 32-bit row position, then
`nA + nB + nC` terms `column (16 bits) | value (16 bits)`, padded with "zero" terms to a whole
16 bytes. In a template row the column is the local column (`< 2^l`, or `2^l` for the constant
wire). In a residual row it is `2^l + 1 + j` for residual column `j`. The value field indexes
`v`, `gamma v` or `gamma^2 v` (A, B or C) in the verifier's table. A row never crosses a 24,544
byte chunk (the rest of the chunk is zero; a zero header means "next chunk").

Each chunk is the code of one SSTORE2-style data contract (`0x00 || chunk`), written through
`PQDataStore`. A verifier's constructor reads the chunks, checks the Keccak of the whole blob
against its pinned `CIRCUIT_DIGEST`, checks the header words against its pinned parameters and
`R1CS_DIGEST`, and stores a small index contract with the chunk addresses. `verify()` reads the
blob with one `EXTCODECOPY` per chunk.

## Pre-deploy check

`scripts/check-circuits.sh --recompile` must exit 0 before any data contract or verifier is
deployed. It (1) rebuilds each `.r1cs` from `contracts/circuits` with Circom 2.1.9 and circomlib
2.0.5 and byte-compares it with `circuits/<circuit>.r1cs`; (2) runs `pq-cli check`, which
expands the blob back to full A, B, C matrices (every template row at every slot, the
residual rows, the column and row permutation undone through the column map) and requires them
to equal the `.r1cs` constraints entry for entry, as multisets of rows over Circom wire numbers,
plus the two padding rows; (3) requires the blob's and the `.r1cs`'s Keccak to equal the
Solidity verifier's `CIRCUIT_DIGEST` and `R1CS_DIGEST`. `cargo test` runs (2) as
`blob_encodes_the_r1cs_entry_for_entry`, and a blob with one template coefficient changed is
refused by the check and rejects a valid proof (`changed_template_coefficient_is_rejected`,
and `test_changed_template_coefficient_rejects_a_valid_proof` in forge, through a verifier
pinned to the changed blob).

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
imply is rejected. The fixed part is 1,043 words for transfer and unshield (cp at word 104, Q at
445, nonce at 1,042) and 633 words for shield. Proofs are about 59 to 61 KB (shield) and 150 to
153 KB (transfer, unshield); the exact size depends on `u` and `s`.

## Gas

Measured with forge (`test/PQVerifier.t.sol: test_measure_gas`, `-vv`) at this commit; calldata at
16 gas per nonzero byte and 4 per zero byte, plus 21,000:

| Circuit | Proof bytes | verify execution | calldata | tx total |
| --- | --- | --- | --- | --- |
| shield | 59,488 | 3,690,136 | 949,912 | 4,661,048 |
| transfer | 152,192 | 6,010,321 | 2,429,668 | 8,460,989 |
| unshield | 150,144 | 6,015,814 | 2,396,620 | 8,433,434 |

Where the unshield execution goes (`test/PQGasProfile.t.sol`, cumulative): outer sumcheck 0.12M;
inner sumcheck and `M~(rx, ry)` 1.48M (eq tables, value table, 238 template rows once, 578
residual rows); opening checks 0.15M; grinding 0.09M; query setup 0.31M; 85 queries 3.87M
(Horner of the 597-coefficient `Q + z cp` about 2.2M, the right side about 1.4M, leaves and
Merkle 0.4M).

Deploy (execution gas, from the same test): data contracts 11.9M (shield, 3 chunks), 22.0M
(transfer, 5), 22.6M (unshield, 5); each verifier constructor about 1.9M; runtime 7,675 bytes.
pq-vault's fork tests measure the full vault calls.

## References

- [BCIKS20] Ben-Sasson, Carmon, Ishai, Kopparty, Saraf. Proximity Gaps for Reed-Solomon Codes.
  FOCS 2020 (J. ACM 2023). Theorem 1.4 (unique decoding, error `n/|F|`), Theorem 1.6
  (correlated agreement over affine spaces).
- [AHIV17] Ames, Hazay, Ishai, Venkitasubramaniam. Ligero. CCS 2017 (the interleaved-code
  commitment with proximity and linear tests).
- [Set20] Setty. Spartan. CRYPTO 2020.
- [XZZ+19] Xie, Zhang, Zhang, Papamanthou, Song. Libra. CRYPTO 2019 (masked sumcheck).
- [LFKN92] Lund, Fortnow, Karloff, Nisan. Algebraic methods for interactive proof systems.
- [BCS16] Ben-Sasson, Chiesa, Spooner. Interactive Oracle Proofs. TCC 2016.
- [CCH+19] Canetti, Chen, Holmgren, Lombardi, Rothblum, Rothblum, Wichs. Fiat-Shamir: from
  practice to theory. STOC 2019 (round-by-round soundness).
- [CY24] Chiesa, Yogev. Building Cryptographic Proofs from Hash Functions. 2024.
- [CMS19] Chiesa, Manohar, Spooner. Succinct Arguments in the Quantum Random Oracle Model.
  TCC 2019.
