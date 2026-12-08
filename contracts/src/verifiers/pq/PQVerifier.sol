// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IVerifier} from "../../interfaces/IVerifier.sol";

/**
 * @title PQVerifier
 * @notice Verifier for gloam-pq v1 proofs: hash-based and post-quantum. Spartan sumchecks over
 * the circuit's own R1CS, a hiding Reed-Solomon commitment opened at random columns, Keccak
 * Merkle trees and a Keccak Fiat-Shamir transcript. No pairings, no trusted setup.
 * Protocol, parameters, soundness and byte layouts: packages/pq-prover/DESIGN.md. The checks are
 * the same, in the same order, as packages/pq-prover/src/verifier.rs.
 * @dev The R1CS ("circuit blob") lives in SSTORE2-style data contracts (code = 0x00 || chunk,
 * 24,544-byte chunks). The constructor checks the Keccak of the whole blob against the pinned
 * digest and its header against the pinned parameters, so verify() trusts the blob layout.
 * verify() never reverts on a bad proof: it returns false, followed by a reason code word
 * (see `fail` codes below) that callers decoding a bool ignore.
 */
abstract contract PQVerifier is IVerifier {
    struct CircuitParams {
        uint256 id; // 1 shield, 2 transfer, 3 unshield
        uint256 mu; // log2 constraint rows
        uint256 nu; // log2 private block columns
        uint256 logM; // log2 committed rows of the witness
        uint256 logK; // log2 message length per row
        uint256 t; // column queries
        uint256 logN; // log2 codeword length
        uint256 grind; // proof-of-work bits
        uint256 nPub; // public inputs
        uint256 nWires; // circom wires (constant 1 included)
        uint256 nValues; // distinct matrix coefficients
        uint256 l; // template slot bits (lo/hi split of row and column indexes)
        uint256 nResCols; // columns the residual rows touch
        uint256 nTemplates; // repeated constraint blocks
        uint256 nSlots; // template instances, all templates
        uint256 nResRows; // rows listed explicitly
        uint256 nTemplateRows; // rows of all templates (each once)
    }

    uint256 internal constant FR = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001;
    uint256 internal constant CHUNK_BYTES = 24544;
    uint256 internal constant CHUNK_WORDS = 767;
    uint256 internal constant HEADER_WORDS = 16;
    uint256 internal constant MAX_CHUNKS = 32;

    /// packed CircuitParams + chunk count (see constructor)
    uint256 private immutable _packed;
    bytes32 private immutable _digest;
    uint256 private immutable _omega;
    /// data contract whose code is 0x00 || 20-byte chunk addresses
    address private immutable _index;

    error BadChunk(uint256 i);
    error DigestMismatch();
    error ParamMismatch(uint256 word);
    error BadParams();
    error BadOmega();

    constructor(CircuitParams memory c, bytes32 digest, uint256 omega, address[] memory chunks) {
        _checkParams(c, chunks.length);
        if (keccak256(_readBlob(chunks)) != digest) revert DigestMismatch();
        _checkHeader(c, chunks);
        _checkOmega(omega, c.logN);
        _packed = _pack(c, chunks.length);
        _digest = digest;
        _omega = omega;
        _index = _writeIndex(chunks);
    }

    function _checkParams(CircuitParams memory c, uint256 nChunks) private pure {
        // static bounds the verifier's memory layout relies on
        if (
            c.logM + c.logK != c.nu || c.mu > 14 || c.nu > 14 || c.mu < 2 || c.nu < 2 || c.logM < 1
                || (1 << c.logM) + 4 > 64 || c.t > 128 || c.t == 0 || c.logN > 14 || c.logN < 2 || c.grind > 64 || c.nPub == 0
                || c.nPub > 8 || c.nWires < c.nPub + 1 || c.nWires > 0xffff || c.nValues > 0xffff
                || 4 * c.mu + 3 * (c.nu + 1) > (1 << c.logK) || nChunks == 0 || nChunks > MAX_CHUNKS || c.id == 0
                || c.id > 255
        ) revert BadParams();
        // template slots: l <= 8, hi parts <= 6 bits, the public block fits one lo index
        if (
            c.l < 2 || c.l > 8 || c.l > c.mu || c.l > c.nu || c.mu - c.l > 6 || c.nu - c.l > 6
                || c.nPub + 1 > (1 << c.l) || c.nResCols > 0xffff || c.nTemplates > 8 || c.nSlots > 64
                || c.nSlots > (1 << ((c.mu < c.nu ? c.mu : c.nu) - c.l)) || (c.nTemplates == 0) != (c.nSlots == 0)
                || c.nResRows > (1 << c.mu) || c.nTemplateRows > c.nTemplates << c.l || c.nTemplateRows < c.nTemplates
                || c.nWires - 1 - c.nPub + 7 > (1 << c.nu)
        ) revert BadParams();
        // term fields are 16-bit table indexes: [template | residual columns | v | gamma v | gamma^2 v | 0]
        uint256 zs = (1 << c.l) + 1 + c.nResCols + 3 * c.nValues;
        if (zs >= 0x10000) revert BadParams();
        // query-phase scratch (H, leaves, one column) and the cp || Q absorb fit below R
        uint256 k = 1 << c.logK;
        uint256 lq = 2 * k + c.t;
        uint256 below = zs + 1 + CHUNK_WORDS + 1;
        if (lq + 2 * c.t + (1 << c.logM) + 5 > below || 1 + (k + c.t) + lq > below) revert BadParams();
    }

    /// blob = concatenation of the chunks' code without the leading STOP byte
    function _readBlob(address[] memory chunks) private view returns (bytes memory blob) {
        uint256 total;
        for (uint256 i; i < chunks.length; ++i) {
            address a = chunks[i];
            uint256 size = a.code.length;
            if (size < 2 || (i + 1 < chunks.length && size != CHUNK_BYTES + 1)) revert BadChunk(i);
            uint256 first;
            assembly ("memory-safe") {
                extcodecopy(a, 0, 0, 1)
                first := byte(0, mload(0))
            }
            if (first != 0) revert BadChunk(i);
            total += size - 1;
        }
        blob = new bytes(total);
        uint256 off;
        for (uint256 i; i < chunks.length; ++i) {
            address a = chunks[i];
            uint256 len = a.code.length - 1;
            assembly ("memory-safe") {
                extcodecopy(a, add(add(blob, 32), off), 1, len)
            }
            off += len;
        }
    }

    function _checkHeader(CircuitParams memory c, address[] memory chunks) private view {
        uint256[HEADER_WORDS] memory want = [
            c.mu,
            c.nu,
            uint256(1) << c.logM,
            uint256(1) << c.logK,
            c.t,
            uint256(1) << c.logN,
            c.grind,
            c.nPub,
            c.nWires,
            c.l,
            c.nValues,
            c.nResCols,
            c.nTemplates,
            c.nSlots,
            c.nResRows,
            c.nTemplateRows
        ];
        address a = chunks[0];
        for (uint256 i; i < HEADER_WORDS; ++i) {
            uint256 w;
            assembly ("memory-safe") {
                extcodecopy(a, 0, add(1, shl(5, i)), 32)
                w := mload(0)
            }
            if (w != want[i]) revert ParamMismatch(i);
        }
    }

    /// omega has order exactly n = 2^logN
    function _checkOmega(uint256 omega, uint256 logN) private pure {
        uint256 x = omega;
        for (uint256 i = 1; i < logN; ++i) {
            x = mulmod(x, x, FR);
        }
        if (x != FR - 1) revert BadOmega();
    }

    function _pack(CircuitParams memory c, uint256 nChunks) private pure returns (uint256) {
        uint256 a = c.id | (c.mu << 8) | (c.nu << 16) | (c.logM << 24) | (c.logK << 32) | (c.t << 40);
        a |= (c.logN << 48) | (c.grind << 56) | (c.nPub << 64) | (nChunks << 72) | (c.nWires << 80);
        a |= (c.nValues << 96) | (c.l << 112) | (c.nResCols << 120);
        return a | (c.nTemplates << 136) | (c.nSlots << 144) | (c.nResRows << 152);
    }

    /// index data contract: code = 0x00 || 20-byte chunk addresses
    function _writeIndex(address[] memory chunks) private returns (address index) {
        bytes memory runtime = abi.encodePacked(bytes1(0x00));
        for (uint256 i; i < chunks.length; ++i) {
            runtime = abi.encodePacked(runtime, chunks[i]);
        }
        bytes memory init = abi.encodePacked(hex"61", uint16(runtime.length), hex"80600c6000396000f3", runtime);
        assembly ("memory-safe") {
            index := create(0, add(init, 32), mload(init))
        }
        if (index == address(0)) revert BadChunk(type(uint256).max);
    }

    /// Keccak of the circuit blob this verifier checks proofs against.
    function circuitDigest() external view returns (bytes32) {
        return _digest;
    }

    /// Data contract listing the circuit blob's chunk addresses.
    function circuitIndex() external view returns (address) {
        return _index;
    }

    /*
     * Memory map of verify(). Byte addresses; 32-byte table words from 0, nv = nValues,
     * nr = nResCols, VB = 2^l + 1 + nr, ZS = VB + 3 nv.
     *   [0, 2^l]           template column weights (per template: S1 eq(ry_lo, c), then S2 for the
     *                      constant wire at 2^l; see templates())
     *   [2^l + 1, VB)      residual column weights eq(ry, c) for the blob's residual column list
     *   [VB, ZS)           coefficient table: v, gamma v, gamma^2 v
     *   ZS                 a zero word (padding terms point at it)
     *   [.., + 768 words)  chunk buffer (767 words) and a zero guard word
     *   R = 32 (ZS + 769)  registers and small tables (offsets below)
     * Term fields are indexes into this table. After the matrix phase the low region is reused:
     * H = Q + z cp at 0, then the opened leaves at 32 lq, then one column of scratch.
     *
     * Register offsets from R:
     *   0x000 transcript state h, 0x020 nonce scratch, 0x040/0x060 Merkle scratch
     *   0x080 nSlots 0x0a0 nResRows 0x0c0 l 0x0e0 nTemplates
     *   0x100 mu 0x120 nu 0x140 logM 0x160 logK 0x180 t 0x1a0 logN 0x1c0 grind 0x1e0 nPub
     *   0x200 nResCols 0x220 nValues 0x240 VB 0x280 m 0x2a0 k 0x2c0 n 0x2e0 rows
     *   0x300 kk 0x320 lq 0x340 lg 0x360 omega 0x380 chunk buffer 0x3a0 first row offset
     *   0x3c0 h (query tables) 0x3e0 id 0x6a0 chunk index
     *   0x400 va 0x420 vb 0x440 vc 0x460 e1 0x480 gamma 0x4a0 rho2 0x4c0 vw 0x4e0 e2
     *   0x500 lam0 0x520 lam1 0x540 lam2 0x560 z 0x580 claim 0x5a0 root 0x5c0 public inputs
     *   0x5e0 cursor 0x600 proof end 0x620 u 0x640 sibling ptr 0x660 sibling count 0x680 top
     *   0x6c0 siblings used 0x6e0 eta^-1
     *   0x700 chunk addresses (20 bytes each, <= 32)
     *   0xa00 tau  0xe00 rx  0x1200 ry  0x1600 beta  0x1e00 a  0x2600 bg  0x3600 lo / omega^i
     *   0x4600 hi / omega^(i 2^h)  0x5a00 query indices; end 0x7a00
     *   matrix phase only: 0x1600 eq(rx_lo) (2^l)  0x3600 eq(ry_lo) (2^l)  0x6a00 eq(rx_hi)
     *   0x7200 eq(ry_hi) (1 - top), then the public block's weight  0x7640 template descriptors
     *
     * Failure codes (second return word): 1 non-canonical field element, 2 proof length,
     * 3 proof too short, 4 header, 5 public input count, 6 public input >= p, 10 outer round,
     * 11 outer final, 12 inner round, 20 matrix check, 30 opening target, 40 grinding,
     * 41 columns run past the proof, 50 column check, 60 siblings run out, 61 siblings left
     * over or root mismatch.
     */
    function verify(bytes calldata proof, uint256[] calldata publicInputs) external view returns (bool) {
        uint256 packedParams = _packed;
        uint256 digestWord = uint256(_digest);
        uint256 omegaN = _omega;
        address indexAddr = _index;
        assembly {
            function fail(code) {
                mstore(0, 0)
                mstore(32, code)
                return(0, 64)
            }

            function fe(ptr) -> v {
                v := calldataload(ptr)
                if iszero(lt(v, 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001)) { fail(1) }
            }

            // h = H(h || nw calldata words at src); region [0, 32 (nw + 1)) is scratch
            function absorb(R, src, nw) {
                mstore(0, mload(R))
                calldatacopy(32, src, shl(5, nw))
                mstore(R, keccak256(0, shl(5, add(nw, 1))))
            }

            // h = H(h); challenge = h mod p
            function chal(R) -> c {
                let h := keccak256(R, 32)
                mstore(R, h)
                c := mod(h, 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001)
            }

            // R = 32 (ZS + 1 + 768), ZS = 2^l + 1 + nResCols + 3 nValues
            function regBase(pk) -> R {
                let zs := add(add(add(shl(and(shr(112, pk), 0xff), 1), 1), and(shr(120, pk), 0xffff)), mul(3, and(shr(96, pk), 0xffff)))
                R := shl(5, add(zs, 769))
            }

            // u16 list of n entries padded to whole words: bytes
            function u16Bytes(n) -> b {
                b := shl(5, shr(5, add(shl(1, n), 31)))
            }

            function derived(R, pk) {
                let nv := mload(add(R, 0x220))
                let l := mload(add(R, 0x0c0))
                let nr := mload(add(R, 0x200))
                let vb := add(add(shl(l, 1), 1), nr)
                mstore(add(R, 0x240), vb)
                mstore(add(R, 0x380), shl(5, add(add(vb, mul(3, nv)), 1)))
                // rows start after header, values, residual columns, template descriptors, column map
                let ncomp := add(sub(sub(and(shr(80, pk), 0xffff), 1), mload(add(R, 0x1e0))), 7)
                let off := add(shl(5, add(16, nv)), u16Bytes(nr))
                off := add(off, u16Bytes(add(shl(1, mload(add(R, 0x0e0))), mload(add(R, 0x080)))))
                mstore(add(R, 0x3a0), add(off, u16Bytes(ncomp)))
                let m := shl(mload(add(R, 0x140)), 1)
                let k := shl(mload(add(R, 0x160)), 1)
                let t := mload(add(R, 0x180))
                mstore(add(R, 0x280), m)
                mstore(add(R, 0x2a0), k)
                mstore(add(R, 0x2c0), shl(mload(add(R, 0x1a0)), 1))
                mstore(add(R, 0x2e0), add(m, 4))
                mstore(add(R, 0x300), add(k, t))
                mstore(add(R, 0x320), add(shl(1, k), t))
                let mu := mload(add(R, 0x100))
                mstore(add(R, 0x340), add(shl(2, mu), mul(3, add(mload(add(R, 0x120)), 1))))
                mstore(add(R, 0x3e0), and(pk, 0xff))
            }

            function setup(pk, dg, ix, om) -> R {
                R := regBase(pk)
                // mu nu logM logK t logN grind nPub: one byte each from bit 8
                for { let i := 0 } lt(i, 8) { i := add(i, 1) } {
                    mstore(add(R, add(0x100, shl(5, i))), and(shr(add(8, shl(3, i)), pk), 0xff))
                }
                mstore(add(R, 0x220), and(shr(96, pk), 0xffff))
                mstore(add(R, 0x0c0), and(shr(112, pk), 0xff))
                mstore(add(R, 0x200), and(shr(120, pk), 0xffff))
                mstore(add(R, 0x0e0), and(shr(136, pk), 0xff))
                mstore(add(R, 0x080), and(shr(144, pk), 0xff))
                mstore(add(R, 0x0a0), and(shr(152, pk), 0xffff))
                derived(R, pk)
                mstore(add(R, 0x360), om)
                // chunk addresses
                extcodecopy(ix, add(R, 0x700), 1, mul(20, and(shr(72, pk), 0xff)))
                // start() turns this into h0 = H("gloam-pq-v1" || digest || public inputs)
                mstore(add(R, 0x5a0), dg)
            }

            function start(R, po, pl, qo, ql) {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let nPub := mload(add(R, 0x1e0))
                if iszero(eq(ql, nPub)) { fail(5) }
                for { let i := 0 } lt(i, nPub) { i := add(i, 1) } {
                    if iszero(lt(calldataload(add(qo, shl(5, i))), P)) { fail(6) }
                }
                if and(pl, 31) { fail(2) }
                let mu := mload(add(R, 0x100))
                let nu := mload(add(R, 0x120))
                // header, root, G1, 4 mu, va vb vc e1, G2, 3 (nu + 1), vw e2, cp, Q, nonce
                let fixed :=
                    add(add(add(11, shl(2, mu)), mul(3, add(nu, 1))), add(mload(add(R, 0x300)), mload(add(R, 0x320))))
                if lt(shr(5, pl), fixed) { fail(3) }
                // "GPQ1" | circuit id | version 1
                let want := or(or(shl(224, 0x47505131), shl(216, mload(add(R, 0x3e0)))), shl(208, 1))
                if iszero(eq(calldataload(po), want)) { fail(4) }
                mstore(add(R, 0x5c0), qo)
                mstore(add(R, 0x5e0), add(po, 32))
                mstore(add(R, 0x600), add(po, pl))
                // h0
                mstore(0, 0x676c6f616d2d70712d7631000000000000000000000000000000000000000000)
                mstore(32, mload(add(R, 0x5a0)))
                calldatacopy(64, qo, shl(5, nPub))
                mstore(R, keccak256(0, add(64, shl(5, nPub))))
            }

            // eq(a, b) over len variables, a and b in memory
            function eqEval(a, b, len) -> e {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                e := 1
                for { let i := 0 } lt(i, len) { i := add(i, 1) } {
                    let x := mload(add(a, shl(5, i)))
                    let y := mload(add(b, shl(5, i)))
                    let xy := mulmod(x, y, P)
                    // (1 - x)(1 - y) + x y = 1 - x - y + 2 x y
                    let f := addmod(addmod(1, add(xy, xy), P), sub(shl(1, P), add(x, y)), P)
                    e := mulmod(e, f, P)
                }
            }

            // eq table over len variables (little-endian index), first entry init, into dst
            function eqBuild(dst, r, len, init) {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                mstore(dst, init)
                let size := 1
                for { let b := 0 } lt(b, len) { b := add(b, 1) } {
                    let rb := mload(add(r, shl(5, b)))
                    for { let j := size } j { } {
                        j := sub(j, 1)
                        let v := mload(add(dst, shl(5, j)))
                        let hv := mulmod(v, rb, P)
                        mstore(add(dst, shl(5, add(j, size))), hv)
                        mstore(add(dst, shl(5, j)), addmod(v, sub(P, hv), P))
                    }
                    size := shl(1, size)
                }
            }

            function round4(R, ptr, claim, i) -> nc {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let c0 := fe(ptr)
                let c1 := fe(add(ptr, 32))
                let c2 := fe(add(ptr, 64))
                let c3 := fe(add(ptr, 96))
                if iszero(eq(addmod(add(c0, c0), add(add(c1, c2), c3), P), claim)) { fail(10) }
                absorb(R, ptr, 4)
                let r := chal(R)
                mstore(add(add(R, 0xe00), shl(5, i)), r)
                nc := addmod(mulmod(addmod(mulmod(addmod(mulmod(c3, r, P), c2, P), r, P), c1, P), r, P), c0, P)
            }

            function round3(R, ptr, claim, i) -> nc {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let c0 := fe(ptr)
                let c1 := fe(add(ptr, 32))
                let c2 := fe(add(ptr, 64))
                if iszero(eq(addmod(add(c0, c0), add(c1, c2), P), claim)) { fail(12) }
                absorb(R, ptr, 3)
                let r := chal(R)
                mstore(add(add(R, 0x1200), shl(5, i)), r)
                nc := addmod(mulmod(addmod(mulmod(c2, r, P), c1, P), r, P), c0, P)
            }

            function outer(R) {
                let ptr := mload(add(R, 0x5e0))
                mstore(add(R, 0x5a0), calldataload(ptr))
                absorb(R, ptr, 1)
                ptr := add(ptr, 32)
                let mu := mload(add(R, 0x100))
                for { let i := 0 } lt(i, mu) { i := add(i, 1) } { mstore(add(add(R, 0xa00), shl(5, i)), chal(R)) }
                let g1 := fe(ptr)
                absorb(R, ptr, 1)
                ptr := add(ptr, 32)
                let rho1 := chal(R)
                let claim := mulmod(rho1, g1, 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001)
                for { let i := 0 } lt(i, mu) { i := add(i, 1) } {
                    claim := round4(R, ptr, claim, i)
                    ptr := add(ptr, 128)
                }
                outerFinal(R, ptr, claim, rho1)
                absorb(R, ptr, 4)
                mstore(add(R, 0x5e0), add(ptr, 128))
            }

            // claim = eq(tau, rx) (va vb - vc) + rho1 e1
            function outerFinal(R, ptr, claim, rho1) {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let va := fe(ptr)
                let vb := fe(add(ptr, 32))
                let vc := fe(add(ptr, 64))
                let e1 := fe(add(ptr, 96))
                let et := eqEval(add(R, 0xa00), add(R, 0xe00), mload(add(R, 0x100)))
                let rhs := addmod(mulmod(et, addmod(mulmod(va, vb, P), sub(P, vc), P), P), mulmod(rho1, e1, P), P)
                if iszero(eq(claim, rhs)) { fail(11) }
                mstore(add(R, 0x400), va)
                mstore(add(R, 0x420), vb)
                mstore(add(R, 0x440), vc)
                mstore(add(R, 0x460), e1)
            }

            function inner(R) {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let ptr := mload(add(R, 0x5e0))
                let gamma := chal(R)
                mstore(add(R, 0x480), gamma)
                let g2 := fe(ptr)
                absorb(R, ptr, 1)
                ptr := add(ptr, 32)
                let rho2 := chal(R)
                mstore(add(R, 0x4a0), rho2)
                let claim :=
                    addmod(
                        addmod(mload(add(R, 0x400)), mulmod(gamma, mload(add(R, 0x420)), P), P),
                        addmod(mulmod(mulmod(gamma, gamma, P), mload(add(R, 0x440)), P), mulmod(rho2, g2, P), P),
                        P
                    )
                let nu1 := add(mload(add(R, 0x120)), 1)
                for { let i := 0 } lt(i, nu1) { i := add(i, 1) } {
                    claim := round3(R, ptr, claim, i)
                    ptr := add(ptr, 96)
                }
                mstore(add(R, 0x4c0), fe(ptr))
                mstore(add(R, 0x4e0), fe(add(ptr, 32)))
                mstore(add(R, 0x580), claim)
                mstore(add(R, 0x5e0), ptr)
            }

            // Z~(ry) = (1 - top) vw + top (eq(ry_lo, 0) + sum_i eq(ry_lo, i) x_i)
            // eq(ry_lo, i) for a small index i
            function eqPrefix(R, i) -> e {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let nu := mload(add(R, 0x120))
                let ry := add(R, 0x1200)
                e := 1
                for { let b := 0 } lt(b, nu) { b := add(b, 1) } {
                    let rb := mload(add(ry, shl(5, b)))
                    switch and(shr(b, i), 1)
                    case 1 { e := mulmod(e, rb, P) }
                    default { e := mulmod(e, addmod(1, sub(P, rb), P), P) }
                }
            }

            // Z~(ry) = (1 - top) vw + top (eq(ry_lo, 0) + sum_i eq(ry_lo, i) x_i)
            function zOfRy(R) -> zry {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let nPub := mload(add(R, 0x1e0))
                let qo := mload(add(R, 0x5c0))
                let xpub := eqPrefix(R, 0)
                for { let i := 1 } iszero(gt(i, nPub)) { i := add(i, 1) } {
                    xpub := addmod(xpub, mulmod(eqPrefix(R, i), calldataload(add(qo, shl(5, sub(i, 1)))), P), P)
                }
                let top := mload(add(add(R, 0x1200), shl(5, mload(add(R, 0x120)))))
                mstore(add(R, 0x680), top)
                zry := addmod(mulmod(addmod(1, sub(P, top), P), mload(add(R, 0x4c0)), P), mulmod(top, xpub, P), P)
            }

            function blobCopy(R, dst, off, len) {
                for {} len {} {
                    let ci := div(off, 24544)
                    let o := mod(off, 24544)
                    let take := sub(24544, o)
                    if gt(take, len) { take := len }
                    let a := shr(96, mload(add(add(R, 0x700), mul(20, ci))))
                    extcodecopy(a, dst, add(o, 1), take)
                    dst := add(dst, take)
                    off := add(off, take)
                    len := sub(len, take)
                }
            }

            function loadChunk(R, ci, dst) -> clen {
                let a := shr(96, mload(add(add(R, 0x700), mul(20, ci))))
                clen := sub(extcodesize(a), 1)
                extcodecopy(a, dst, 1, clen)
            }

            // Matrix phase eq tables (the beta, a, bg, lo, hi and query regions are free here):
            //   R+0x1600 eq(rx[0..l), j)   R+0x3600 eq(ry[0..l), j)   R+0x6a00 eq(rx[l..mu), s)
            //   R+0x7200 eq(ry[l..nu), s) (1 - top) for W columns, then at index 2^(nu-l) the
            //   public block's eq(ry[l..nu), 0) top. A column c weighs lo[c mod 2^l] hi[c >> l]
            //   (public column w is 2^nu + w), a row r weighs eq(rx_lo)[r mod 2^l] eq(rx_hi)[r >> l].
            function matrixTables(R) {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let l := mload(add(R, 0x0c0))
                let nu := mload(add(R, 0x120))
                let top := mload(add(add(R, 0x1200), shl(5, nu)))
                eqBuild(add(R, 0x1600), add(R, 0xe00), l, 1)
                eqBuild(add(R, 0x6a00), add(add(R, 0xe00), shl(5, l)), sub(mload(add(R, 0x100)), l), 1)
                eqBuild(add(R, 0x3600), add(R, 0x1200), l, 1)
                let hp := add(R, 0x7200)
                eqBuild(hp, add(add(R, 0x1200), shl(5, l)), sub(nu, l), 1)
                let nh := shl(sub(nu, l), 1)
                mstore(add(hp, shl(5, nh)), mulmod(mload(hp), top, P))
                let ntop := addmod(1, sub(P, top), P)
                for { let i := 0 } lt(i, nh) { i := add(i, 1) } {
                    let x := add(hp, shl(5, i))
                    mstore(x, mulmod(mload(x), ntop, P))
                }
            }

            // residual column weights at table index 2^l + 1 + j for the blob's u16 column list
            // (read through the chunk buffer, before the row stream uses it)
            function resTable(R) {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let nr := mload(add(R, 0x200))
                let l := mload(add(R, 0x0c0))
                let src := mload(add(R, 0x380))
                blobCopy(R, src, shl(5, add(16, mload(add(R, 0x220)))), shl(1, nr))
                let mask := sub(shl(l, 1), 1)
                let lo := add(R, 0x3600)
                let hp := add(R, 0x7200)
                let dst := shl(5, add(shl(l, 1), 1))
                for { let j := 0 } lt(j, nr) { j := add(j, 1) } {
                    let c := shr(240, mload(add(src, shl(1, j))))
                    mstore(
                        add(dst, shl(5, j)),
                        mulmod(mload(add(lo, shl(5, and(c, mask)))), mload(add(hp, shl(5, shr(l, c)))), P)
                    )
                }
            }

            // v, gamma v, gamma^2 v from table index VB, then the zero slot
            function valsTable(R) {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let nv := mload(add(R, 0x220))
                let v0 := shl(5, mload(add(R, 0x240)))
                blobCopy(R, v0, 512, shl(5, nv))
                let g := mload(add(R, 0x480))
                let g2 := mulmod(g, g, P)
                let v1 := add(v0, shl(5, nv))
                let v2 := add(v1, shl(5, nv))
                for { let i := 0 } lt(i, nv) { i := add(i, 1) } {
                    let v := mload(add(v0, shl(5, i)))
                    mstore(add(v1, shl(5, i)), mulmod(v, g, P))
                    mstore(add(v2, shl(5, i)), mulmod(v, g2, P))
                }
                mstore(add(v2, shl(5, nv)), 0)
            }

            // template descriptors (u16: rows, instances, slots...) to R+0x7640
            function descTable(R) {
                let off := add(shl(5, add(16, mload(add(R, 0x220)))), u16Bytes(mload(add(R, 0x200))))
                blobCopy(R, add(R, 0x7640), off, shl(1, add(shl(1, mload(add(R, 0x0e0))), mload(add(R, 0x080)))))
            }

            // For one template with instances in slots s: every instance term sits at row
            // s 2^l + j and column s 2^l + c (or the constant wire), so the instances together weigh
            //   eq(rx_lo, j) (S1 eq(ry_lo, c))  with S1 = sum_s eq(rx_hi, s) eq(ry_hi, s) (1 - top)
            //   eq(rx_lo, j) S2 (constant)      with S2 = eq(ry, 2^nu) sum_s eq(rx_hi, s)
            // The column table at 0 gets S1 eq(ry_lo, c) and S2 at 2^l. Returns the next u16 cursor.
            function templateTable(R, tp, cnt) -> tp2 {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let l := mload(add(R, 0x0c0))
                let hp := add(R, 0x7200)
                let s1 := 0
                let s2 := 0
                for { tp2 := add(tp, shl(1, cnt)) } lt(tp, tp2) { tp := add(tp, 2) } {
                    let s := shl(5, shr(240, mload(tp)))
                    let rh := mload(add(add(R, 0x6a00), s))
                    s1 := addmod(s1, mulmod(rh, mload(add(hp, s)), P), P)
                    s2 := addmod(s2, rh, P)
                }
                let n := shl(l, 1)
                let lo := add(R, 0x3600)
                for { let c := 0 } lt(c, shl(5, n)) { c := add(c, 128) } {
                    let q := add(lo, c)
                    mstore(c, mulmod(mload(q), s1, P))
                    mstore(add(c, 32), mulmod(mload(add(q, 32)), s1, P))
                    mstore(add(c, 64), mulmod(mload(add(q, 64)), s1, P))
                    mstore(add(c, 96), mulmod(mload(add(q, 96)), s1, P))
                }
                let k := mulmod(mload(lo), mload(add(hp, shl(5, shl(sub(mload(add(R, 0x120)), l), 1)))), P)
                mstore(shl(5, n), mulmod(s2, k, P))
            }

            // all templates: local rows j weigh eq(rx_lo, j)
            function templates(R, o) -> total, o2 {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let tp := add(R, 0x7640)
                for { let ti := mload(add(R, 0x0e0)) } ti { ti := sub(ti, 1) } {
                    let nrows := shr(240, mload(tp))
                    tp := templateTable(R, add(tp, 4), shr(240, mload(add(tp, 2))))
                    let gsum := 0
                    let lp := add(R, 0x1600)
                    for { let e := add(lp, shl(5, nrows)) } lt(lp, e) { lp := add(lp, 32) } {
                        let acc := 0
                        acc, o := rowSum(R, o)
                        gsum := addmod(gsum, mulmod(acc, mload(lp), P), P)
                    }
                    total := addmod(total, gsum, P)
                }
                o2 := o
            }

            // residual rows: explicit row position, columns through the residual table
            function residual(R, o) -> total {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let l := mload(add(R, 0x0c0))
                let mask := sub(shl(l, 1), 1)
                let lo := add(R, 0x1600)
                let hi := add(R, 0x6a00)
                for { let i := mload(add(R, 0x0a0)) } i { i := sub(i, 1) } {
                    let acc := 0
                    let rp := 0
                    acc, o, rp := rowSumR(R, o)
                    let w := mulmod(mload(add(lo, shl(5, and(rp, mask)))), mload(add(hi, shl(5, shr(l, rp)))), P)
                    total := addmod(total, mulmod(acc, w, P), P)
                }
            }

            // sum_r eq(rx, r) (A_r + gamma B_r + gamma^2 C_r) . eq(ry, .) over the row stream
            function rowsEval(R) -> total {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                mstore(add(R, 0x6a0), div(mload(add(R, 0x3a0)), 24544))
                let o := mload(add(R, 0x380))
                pop(loadChunk(R, mload(add(R, 0x6a0)), o))
                o := add(o, mod(mload(add(R, 0x3a0)), 24544))
                let t1 := 0
                t1, o := templates(R, o)
                total := addmod(t1, residual(R, o), P)
            }

            // a zero header means the rest of the chunk is padding: load the next chunk
            function nextChunk(R) -> o, w {
                let ci := add(mload(add(R, 0x6a0)), 1)
                mstore(add(R, 0x6a0), ci)
                o := mload(add(R, 0x380))
                pop(loadChunk(R, ci, o))
                w := mload(o)
            }

            // One template row: header term (0xff | nA | nB | nC) and terms, padded with zero terms
            // to whole 16-byte blocks. A term is column (16 bits) | value (16 bits); for term i of
            // the word w, and(shr(235 - 32 i, w), 0x1fffe0) is 32 * column and
            // and(shr(219 - 32 i, w), 0x1fffe0) is 32 * value, both addresses in the table at 0.
            // Products are < p, so four of them are summed with plain add (4 p < 2^256) before
            // one addmod.
            function rowSum(R, o) -> acc, next {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let w := mload(o)
                if iszero(shr(224, w)) { o, w := nextChunk(R) }
                {
                    let h := shr(224, w)
                    next := add(o, shl(4, shr(2, add(add(add(and(shr(16, h), 0xff), and(shr(8, h), 0xff)), and(h, 0xff)), 4))))
                }
                acc :=
                    add(
                        add(
                            mulmod(mload(and(shr(203, w), 0x1fffe0)), mload(and(shr(187, w), 0x1fffe0)), P),
                            mulmod(mload(and(shr(171, w), 0x1fffe0)), mload(and(shr(155, w), 0x1fffe0)), P)
                        ),
                        mulmod(mload(and(shr(139, w), 0x1fffe0)), mload(and(shr(123, w), 0x1fffe0)), P)
                    )
                acc := sumBlocks(add(o, 16), next, acc)
            }

            // One residual row: header, the row position, then terms as in rowSum
            function rowSumR(R, o) -> acc, next, rp {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let w := mload(o)
                if iszero(shr(224, w)) { o, w := nextChunk(R) }
                {
                    let h := shr(224, w)
                    next := add(o, shl(4, shr(2, add(add(add(and(shr(16, h), 0xff), and(shr(8, h), 0xff)), and(h, 0xff)), 5))))
                }
                rp := and(shr(192, w), 0xffffffff)
                acc :=
                    add(
                        mulmod(mload(and(shr(171, w), 0x1fffe0)), mload(and(shr(155, w), 0x1fffe0)), P),
                        mulmod(mload(and(shr(139, w), 0x1fffe0)), mload(and(shr(123, w), 0x1fffe0)), P)
                    )
                acc := sumBlocks(add(o, 16), next, acc)
            }

            // whole 16-byte blocks of four terms from o up to next, added to acc (mod p)
            function sumBlocks(o, next, acc) -> s {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                s := acc
                for {} lt(o, next) { o := add(o, 16) } {
                    let w := mload(o)
                    s :=
                        addmod(
                            s,
                            add(
                                add(
                                    mulmod(mload(and(shr(235, w), 0x1fffe0)), mload(and(shr(219, w), 0x1fffe0)), P),
                                    mulmod(mload(and(shr(203, w), 0x1fffe0)), mload(and(shr(187, w), 0x1fffe0)), P)
                                ),
                                add(
                                    mulmod(mload(and(shr(171, w), 0x1fffe0)), mload(and(shr(155, w), 0x1fffe0)), P),
                                    mulmod(mload(and(shr(139, w), 0x1fffe0)), mload(and(shr(123, w), 0x1fffe0)), P)
                                )
                            ),
                            P
                        )
                }
            }

            function matrixCheck(R) {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                matrixTables(R)
                resTable(R)
                valsTable(R)
                descTable(R)
                let mx := rowsEval(R)
                let zry := zOfRy(R)
                let rhs := addmod(mulmod(mx, zry, P), mulmod(mload(add(R, 0x4a0)), mload(add(R, 0x4e0)), P), P)
                if iszero(eq(mload(add(R, 0x580)), rhs)) { fail(20) }
                let ptr := mload(add(R, 0x5e0))
                absorb(R, ptr, 2)
                mstore(add(R, 0x5e0), add(ptr, 64))
            }

            function opening(R) {
                mstore(add(R, 0x500), chal(R))
                mstore(add(R, 0x520), chal(R))
                mstore(add(R, 0x540), chal(R))
                drawBeta(R)
                let ptr := mload(add(R, 0x5e0))
                let kk := mload(add(R, 0x300))
                let nw := add(kk, mload(add(R, 0x320)))
                for { let i := 0 } lt(i, nw) { i := add(i, 1) } { pop(fe(add(ptr, shl(5, i)))) }
                if iszero(eq(calldataload(add(ptr, shl(5, add(kk, sub(mload(add(R, 0x2a0)), 1))))), openTarget(R))) {
                    fail(30)
                }
                absorb(R, ptr, nw)
                mstore(add(R, 0x560), chal(R))
                buildH(R, ptr)
                mstore(add(R, 0x5e0), add(ptr, shl(5, nw)))
            }

            // beta_i for every committed row; the proximity mask row R gets 1
            function drawBeta(R) {
                let rows := mload(add(R, 0x2e0))
                let rowR := add(mload(add(R, 0x280)), 1)
                for { let i := 0 } lt(i, rows) { i := add(i, 1) } {
                    let b := 1
                    if iszero(eq(i, rowR)) { b := chal(R) }
                    mstore(add(add(R, 0x1600), shl(5, i)), b)
                }
            }

            // lam0 vw + lam1 e1 + lam2 e2
            function openTarget(R) -> target {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                target := addmod(
                    addmod(
                        mulmod(mload(add(R, 0x500)), mload(add(R, 0x4c0)), P),
                        mulmod(mload(add(R, 0x520)), mload(add(R, 0x460)), P),
                        P
                    ),
                    mulmod(mload(add(R, 0x540)), mload(add(R, 0x4e0)), P),
                    P
                )
            }

            // H = Q + z cp at address 0
            function buildH(R, ptr) {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let z := mload(add(R, 0x560))
                let kk := mload(add(R, 0x300))
                let lq := mload(add(R, 0x320))
                let qo := add(ptr, shl(5, kk))
                for { let i := 0 } lt(i, lq) { i := add(i, 1) } {
                    let v := calldataload(add(qo, shl(5, i)))
                    if lt(i, kk) { v := addmod(v, mulmod(z, calldataload(add(ptr, shl(5, i))), P), P) }
                    mstore(shl(5, i), v)
                }
            }

            function grind(R) {
                let ptr := mload(add(R, 0x5e0))
                mstore(add(R, 32), calldataload(ptr))
                let hh := keccak256(R, 64)
                if shr(sub(256, mload(add(R, 0x1c0))), hh) { fail(40) }
                mstore(R, hh)
                mstore(add(R, 0x5e0), add(ptr, 32))
            }

            // t indices h mod n, sorted ascending, duplicates removed
            // t indices h mod n, sorted ascending, duplicates removed
            function drawQueries(R) {
                let t := mload(add(R, 0x180))
                let mask := sub(mload(add(R, 0x2c0)), 1)
                let idx := add(R, 0x5a00)
                for { let i := 0 } lt(i, t) { i := add(i, 1) } {
                    let h := keccak256(R, 32)
                    mstore(R, h)
                    let j := and(h, mask)
                    let pos := i
                    for {} pos {} {
                        let prev := mload(add(idx, shl(5, sub(pos, 1))))
                        if iszero(gt(prev, j)) { break }
                        mstore(add(idx, shl(5, pos)), prev)
                        pos := sub(pos, 1)
                    }
                    mstore(add(idx, shl(5, pos)), j)
                }
                let u := 1
                for { let i := 1 } lt(i, t) { i := add(i, 1) } {
                    let v := mload(add(idx, shl(5, i)))
                    if iszero(eq(v, mload(add(idx, shl(5, sub(u, 1)))))) {
                        mstore(add(idx, shl(5, u)), v)
                        u := add(u, 1)
                    }
                }
                mstore(add(R, 0x620), u)
            }

            // u columns of (salt, rows values), then the multiproof siblings to the end
            function columnsLayout(R) {
                let ptr := mload(add(R, 0x5e0))
                let end := mload(add(R, 0x600))
                let cols := mul(mload(add(R, 0x620)), add(mload(add(R, 0x2e0)), 1))
                if lt(shr(5, sub(end, ptr)), cols) { fail(41) }
                let sp := add(ptr, shl(5, cols))
                mstore(add(R, 0x640), sp)
                mstore(add(R, 0x660), shr(5, sub(end, sp)))
                mstore(add(R, 0x6c0), 0)
            }

            // a = lam0 eq(ry_hi, .), bg, and omega^i (i < 2^h), omega^(i 2^h) (i < 2^(logN - h)),
            // h = ceil(logN / 2), so any omega^e is one product (lo/hi tables are free by now)
            function queryTables(R) {
                let nu := mload(add(R, 0x120))
                let logK := mload(add(R, 0x160))
                eqBuild(add(R, 0x1e00), add(add(R, 0x1200), shl(5, logK)), sub(nu, logK), mload(add(R, 0x500)))
                bgTable(R)
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let logN := mload(add(R, 0x1a0))
                let h := shr(1, add(logN, 1))
                let w := mload(add(R, 0x360))
                let x := 1
                let t1 := add(R, 0x3600)
                for { let i := 0 } lt(i, shl(h, 1)) { i := add(i, 1) } {
                    mstore(add(t1, shl(5, i)), x)
                    x := mulmod(x, w, P)
                }
                // x = omega^(2^h)
                w := x
                x := 1
                let t2 := add(R, 0x4600)
                for { let i := 0 } lt(i, shl(sub(logN, h), 1)) { i := add(i, 1) } {
                    mstore(add(t2, shl(5, i)), x)
                    x := mulmod(x, w, P)
                }
                mstore(add(R, 0x3c0), h)
            }


            // bg[4i + d] = lam1 rx_i^d (d < 4), bg[4 mu + 3i + d] = lam2 ry_i^d (d < 3)
            function bgTable(R) {
                let mu := mload(add(R, 0x100))
                let bg := add(R, 0x2600)
                powRun(bg, add(R, 0xe00), mu, 4, mload(add(R, 0x520)))
                powRun(add(bg, shl(7, mu)), add(R, 0x1200), add(mload(add(R, 0x120)), 1), 3, mload(add(R, 0x540)))
            }

            function powRun(dst, xs, cnt, deg, lam) {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                for { let i := 0 } lt(i, cnt) { i := add(i, 1) } {
                    let x := mload(add(xs, shl(5, i)))
                    let pw := lam
                    for { let d := 0 } lt(d, deg) { d := add(d, 1) } {
                        mstore(dst, pw)
                        dst := add(dst, 32)
                        pw := mulmod(pw, x, P)
                    }
                }
            }

            // omega^e for 0 <= e < n
            function wpow(R, e) -> x {
                let h := mload(add(R, 0x3c0))
                x := mulmod(
                    mload(add(add(R, 0x3600), shl(5, and(e, sub(shl(h, 1), 1))))),
                    mload(add(add(R, 0x4600), shl(5, shr(h, e)))),
                    0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                )
            }

            // sum_{i < len} c_i x^i, c_i at base + 32 i (lazy reduction: values stay < 2p)
            function hornerMem(base, len, x) -> acc {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let p := add(base, shl(5, len))
                let lim := add(base, shl(5, and(len, 7)))
                for {} gt(p, lim) {} {
                    p := sub(p, 256)
                    acc := add(mulmod(acc, x, P), mload(add(p, 224)))
                    acc := add(mulmod(acc, x, P), mload(add(p, 192)))
                    acc := add(mulmod(acc, x, P), mload(add(p, 160)))
                    acc := add(mulmod(acc, x, P), mload(add(p, 128)))
                    acc := add(mulmod(acc, x, P), mload(add(p, 96)))
                    acc := add(mulmod(acc, x, P), mload(add(p, 64)))
                    acc := add(mulmod(acc, x, P), mload(add(p, 32)))
                    acc := add(mulmod(acc, x, P), mload(p))
                }
                for {} gt(p, base) {} {
                    p := sub(p, 32)
                    acc := add(mulmod(acc, x, P), mload(p))
                }
                acc := mod(acc, P)
            }


            // comb = sum_i beta_i col_i, wsum = sum_{i < m} a_i col_i; every value must be < p
            function colSums(R, colp) -> comb, wsum {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let mEnd := add(colp, shl(5, mload(add(R, 0x280))))
                let end := add(colp, shl(5, mload(add(R, 0x2e0))))
                let boff := sub(add(R, 0x1600), colp)
                let aoff := sub(add(R, 0x1e00), colp)
                for { let c := colp } lt(c, mEnd) { c := add(c, 32) } {
                    let v := calldataload(c)
                    if iszero(lt(v, P)) { fail(1) }
                    comb := addmod(comb, mulmod(mload(add(c, boff)), v, P), P)
                    wsum := addmod(wsum, mulmod(mload(add(c, aoff)), v, P), P)
                }
                for { let c := mEnd } lt(c, end) { c := add(c, 32) } {
                    let v := calldataload(c)
                    if iszero(lt(v, P)) { fail(1) }
                    comb := addmod(comb, mulmod(mload(add(c, boff)), v, P), P)
                }
            }


            // E*(eta) = eta^(k-1) prod_b ((1 - r_b) + r_b eta^(-2^b)); also returns eta^k
            function estar(R, j, etaInv) -> es, etak {
                let n := mload(add(R, 0x2c0))
                etak := wpow(R, and(shl(mload(add(R, 0x160)), j), sub(n, 1)))
                es := mulmod(etak, etaInv, 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001)
                let pw := etaInv
                for { let b := 0 } lt(b, mload(add(R, 0x160))) { b := add(b, 1) } {
                    let rb := mload(add(add(R, 0x1200), shl(5, b)))
                    es := mulmod(es, addmod(addmod(1, sub(0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001, rb), 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001), mulmod(rb, pw, 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001), 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001), 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001)
                    pw := mulmod(pw, pw, 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001)
                }
            }


            // BG*(eta) = eta^(k - lg) sum_j bg_j eta^(lg - 1 - j), eta = omega^j
            function bgstar(R, eta, j) -> v {
                let P := 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001
                let bg := add(R, 0x2600)
                let end := add(bg, shl(5, mload(add(R, 0x340))))
                for {} lt(bg, end) { bg := add(bg, 32) } { v := add(mulmod(v, eta, P), mload(bg)) }
                let n := mload(add(R, 0x2c0))
                v := mulmod(v, wpow(R, and(mul(j, sub(mload(add(R, 0x2a0)), mload(add(R, 0x340)))), sub(n, 1))), P)
            }

            function oneQuery(R, q, ptr) {
                let j := mload(add(add(R, 0x5a00), shl(5, q)))
                storeLeaf(R, q, ptr, j)
                let eta := wpow(R, j)
                let rhs := queryRhs(R, add(ptr, 32), eta, j)
                if iszero(eq(hornerMem(0, mload(add(R, 0x320)), eta), rhs)) { fail(50) }
            }

            // leaf = H(salt || column) next to its index, after H in low memory
            function storeLeaf(R, q, ptr, j) {
                let rows1 := add(mload(add(R, 0x2e0)), 1)
                let lq := mload(add(R, 0x320))
                let cs := shl(5, add(lq, shl(1, mload(add(R, 0x180)))))
                calldatacopy(cs, ptr, shl(5, rows1))
                let leaves := add(shl(5, lq), shl(6, q))
                mstore(leaves, j)
                mstore(add(leaves, 32), keccak256(cs, shl(5, rows1)))
            }

            // E*(eta) wsum + BG*(eta) col_G + col_M0 + eta^k col_M1 + z comb
            function queryRhs(R, colp, eta, j) -> rhs {
                let comb, wsum := colSums(R, colp)
                rhs := mulmod(mload(add(R, 0x560)), comb, 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001)
                let n := mload(add(R, 0x2c0))
                mstore(add(R, 0x6e0), wpow(R, and(sub(n, j), sub(n, 1))))
                rhs := addmod(rhs, linPart(R, colp, eta, j, wsum), 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001)
            }

            function colAt(R, colp, off) -> v {
                v := calldataload(add(colp, shl(5, add(mload(add(R, 0x280)), off))))
            }

            function linPart(R, colp, eta, j, wsum) -> v {
                let etaInv := mload(add(R, 0x6e0))
                let etak := 0
                {
                    let es := 0
                    es, etak := estar(R, j, etaInv)
                    v := mulmod(es, wsum, 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001)
                }
                v := addmod(v, mulmod(etak, colAt(R, colp, 3), 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001), 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001)
                v := addmod(v, colAt(R, colp, 2), 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001)
                v := addmod(v, mulmod(bgstar(R, eta, j), colAt(R, colp, 0), 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001), 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001)
            }

            function queries(R) {
                drawQueries(R)
                columnsLayout(R)
                queryTables(R)
                let u := mload(add(R, 0x620))
                let ptr := mload(add(R, 0x5e0))
                let step := shl(5, add(mload(add(R, 0x2e0)), 1))
                for { let q := 0 } lt(q, u) { q := add(q, 1) } {
                    oneQuery(R, q, ptr)
                    ptr := add(ptr, step)
                }
            }

            // fold the opened leaves (index, hash) to the root with the multiproof siblings
            function merkle(R) {
                let cnt := mload(add(R, 0x620))
                let depth := mload(add(R, 0x1a0))
                for { let level := 0 } lt(level, depth) { level := add(level, 1) } { cnt := mlevel(R, cnt) }
                let base := shl(5, mload(add(R, 0x320)))
                if iszero(and(eq(mload(add(R, 0x6c0)), mload(add(R, 0x660))), eq(mload(add(base, 32)), mload(add(R, 0x5a0))))) {
                    fail(61)
                }
            }

            function mlevel(R, cnt) -> o {
                let base := shl(5, mload(add(R, 0x320)))
                let i := 0
                for {} lt(i, cnt) {} {
                    let e := add(base, shl(6, i))
                    let idx := mload(e)
                    let paired := 0
                    if iszero(and(idx, 1)) {
                        if lt(add(i, 1), cnt) { if eq(mload(add(e, 64)), add(idx, 1)) { paired := 1 } }
                    }
                    switch paired
                    case 1 {
                        mstore(add(R, 0x40), mload(add(e, 32)))
                        mstore(add(R, 0x60), mload(add(e, 96)))
                        i := add(i, 2)
                    }
                    default {
                        let sib := nextSibling(R)
                        switch and(idx, 1)
                        case 0 {
                            mstore(add(R, 0x40), mload(add(e, 32)))
                            mstore(add(R, 0x60), sib)
                        }
                        default {
                            mstore(add(R, 0x40), sib)
                            mstore(add(R, 0x60), mload(add(e, 32)))
                        }
                        i := add(i, 1)
                    }
                    let d := add(base, shl(6, o))
                    mstore(d, shr(1, idx))
                    mstore(add(d, 32), keccak256(add(R, 0x40), 64))
                    o := add(o, 1)
                }
            }

            function nextSibling(R) -> sib {
                let used := mload(add(R, 0x6c0))
                if iszero(lt(used, mload(add(R, 0x660)))) { fail(60) }
                sib := calldataload(add(mload(add(R, 0x640)), shl(5, used)))
                mstore(add(R, 0x6c0), add(used, 1))
            }

            let R := setup(packedParams, digestWord, indexAddr, omegaN)
            start(R, proof.offset, proof.length, publicInputs.offset, publicInputs.length)
            outer(R)
            inner(R)
            matrixCheck(R)
            opening(R)
            grind(R)
            queries(R)
            merkle(R)
            mstore(0, 1)
            return(0, 32)
        }
    }
}
