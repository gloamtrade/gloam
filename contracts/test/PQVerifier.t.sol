// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {DualProofVerifier} from "../src/verifiers/DualProofVerifier.sol";
import {PQVerifier} from "../src/verifiers/pq/PQVerifier.sol";
import {PQDataStore} from "../src/verifiers/pq/PQDataStore.sol";
import {PQShieldVerifier} from "../src/verifiers/pq/PQShieldVerifier.sol";
import {PQTransferVerifier} from "../src/verifiers/pq/PQTransferVerifier.sol";
import {PQUnshieldVerifier} from "../src/verifiers/pq/PQUnshieldVerifier.sol";

/**
 * @dev Real proofs from packages/pq-prover (`pq-cli fixtures`), on the real circuit blobs, with
 * the native prover's witnesses for the circuits at main. Every negative case must return false
 * (never revert); the second return word says which check rejected it.
 */
contract PQVerifierTest is Test {
    uint256 internal constant P = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001;
    uint256 internal constant CHUNK = 24544;

    PQDataStore internal store;

    function setUp() public {
        store = new PQDataStore();
    }

    // ---------- fixtures

    function _file(string memory name) internal view returns (bytes memory) {
        return vm.readFileBinary(string.concat("test/fixtures/pq/", name));
    }

    function _pubs(string memory c) internal view returns (uint256[] memory out) {
        bytes memory b = _file(string.concat(c, ".pub"));
        out = new uint256[](b.length / 32);
        for (uint256 i; i < out.length; ++i) {
            uint256 w;
            assembly {
                w := mload(add(add(b, 32), shl(5, i)))
            }
            out[i] = w;
        }
    }

    function _chunks(string memory c) internal returns (address[] memory chunks) {
        bytes memory blob = _file(string.concat(c, ".pqc"));
        uint256 n = (blob.length + CHUNK - 1) / CHUNK;
        chunks = new address[](n);
        for (uint256 i; i < n; ++i) {
            uint256 len = blob.length - i * CHUNK;
            if (len > CHUNK) len = CHUNK;
            bytes memory part = new bytes(len);
            for (uint256 j; j < len; ++j) {
                part[j] = blob[i * CHUNK + j];
            }
            chunks[i] = store.write(part);
        }
    }

    function _chunksMetered(string memory c) internal returns (address[] memory chunks, uint256 gas) {
        bytes memory blob = _file(string.concat(c, ".pqc"));
        uint256 n = (blob.length + CHUNK - 1) / CHUNK;
        chunks = new address[](n);
        for (uint256 i; i < n; ++i) {
            uint256 len = blob.length - i * CHUNK;
            if (len > CHUNK) len = CHUNK;
            bytes memory part = new bytes(len);
            for (uint256 j; j < len; ++j) {
                part[j] = blob[i * CHUNK + j];
            }
            chunks[i] = store.write(part);
            gas += vm.lastFrameGas().gasTotalUsed;
        }
    }

    function _deploy(string memory c) internal returns (IVerifier v) {
        address[] memory chunks = _chunks(c);
        bytes32 h = keccak256(bytes(c));
        if (h == keccak256("shield")) v = new PQShieldVerifier(chunks);
        else if (h == keccak256("transfer")) v = new PQTransferVerifier(chunks);
        else v = new PQUnshieldVerifier(chunks);
    }

    function _call(IVerifier v, bytes memory proof, uint256[] memory pubs)
        internal
        view
        returns (bool ok, uint256 code)
    {
        (bool success, bytes memory ret) = address(v).staticcall(abi.encodeCall(IVerifier.verify, (proof, pubs)));
        assertTrue(success, "verify reverted");
        assertGe(ret.length, 32);
        ok = abi.decode(ret, (bool));
        if (ret.length >= 64) {
            assembly {
                code := mload(add(ret, 64))
            }
        }
    }

    function _accepts(IVerifier v, bytes memory proof, uint256[] memory pubs) internal view {
        (bool ok, uint256 code) = _call(v, proof, pubs);
        assertTrue(ok, string.concat("rejected, code ", vm.toString(code)));
    }

    function _rejects(IVerifier v, bytes memory proof, uint256[] memory pubs) internal view returns (uint256 code) {
        bool ok;
        (ok, code) = _call(v, proof, pubs);
        assertFalse(ok, "accepted a bad proof");
    }

    // ---------- valid proofs

    function test_unshield_real_proofs_verify() public {
        IVerifier v = _deploy("unshield");
        uint256[] memory pubs = _pubs("unshield");
        _accepts(v, _file("unshield.proof"), pubs);
        _accepts(v, _file("unshield.proof2"), pubs);
    }

    function test_transfer_real_proofs_verify() public {
        IVerifier v = _deploy("transfer");
        uint256[] memory pubs = _pubs("transfer");
        _accepts(v, _file("transfer.proof"), pubs);
        _accepts(v, _file("transfer.proof2"), pubs);
    }

    function test_shield_real_proofs_verify() public {
        IVerifier v = _deploy("shield");
        uint256[] memory pubs = _pubs("shield");
        _accepts(v, _file("shield.proof"), pubs);
        _accepts(v, _file("shield.proof2"), pubs);
    }

    function test_two_proofs_of_one_statement_differ() public view {
        for (uint256 i; i < 3; ++i) {
            string memory c = i == 0 ? "shield" : i == 1 ? "transfer" : "unshield";
            assertTrue(keccak256(_file(string.concat(c, ".proof"))) != keccak256(_file(string.concat(c, ".proof2"))));
        }
    }

    function test_dual_verifier_routes_pq_proofs() public {
        IVerifier u = _deploy("unshield");
        IVerifier t = _deploy("transfer");
        DualProofVerifier dual = new DualProofVerifier(u, t);
        assertTrue(dual.verify(_file("unshield.proof"), _pubs("unshield")));
        assertTrue(dual.verify(_file("transfer.proof"), _pubs("transfer")));
        // a transfer proof padded to 5 inputs goes to the unshield verifier and fails
        uint256[] memory five = new uint256[](5);
        uint256[] memory tp = _pubs("transfer");
        for (uint256 i; i < 4; ++i) {
            five[i] = tp[i];
        }
        assertFalse(dual.verify(_file("transfer.proof"), five));
    }

    // ---------- negatives

    /// one flipped bit in every section of the proof: header, root, sumchecks, claims, cp, Q,
    /// nonce, salts, columns, siblings, plus pseudo-random positions
    function test_flipped_bytes_are_rejected_unshield_sections() public {
        _flipSweep("unshield", 13, 13, 256, 85, 36, true);
    }

    function test_flipped_bytes_are_rejected_unshield_random() public {
        _flipSweep("unshield", 13, 13, 256, 85, 36, false);
    }

    function test_flipped_bytes_are_rejected_transfer_sections() public {
        _flipSweep("transfer", 13, 13, 256, 85, 36, true);
    }

    function test_flipped_bytes_are_rejected_shield_sections() public {
        _flipSweep("shield", 9, 9, 128, 86, 8, true);
    }

    function test_flipped_bytes_are_rejected_shield_random() public {
        _flipSweep("shield", 9, 9, 128, 86, 8, false);
    }

    function _flipSweep(string memory c, uint256 mu, uint256 nu, uint256 k, uint256 t, uint256 rows, bool sections)
        internal
    {
        IVerifier v = _deploy(c);
        bytes memory proof = _file(string.concat(c, ".proof"));
        uint256[] memory pubs = _pubs(c);
        if (sections) {
            uint256[] memory words = _sectionWords(proof.length / 32, mu, nu, k, t, rows);
            for (uint256 i; i < words.length; ++i) {
                for (uint256 b; b < 32; b += 31) {
                    proof[words[i] * 32 + b] ^= 0x01;
                    _rejects(v, proof, pubs);
                    proof[words[i] * 32 + b] ^= 0x01;
                }
            }
        } else {
            // pseudo-random positions anywhere
            for (uint256 i; i < 48; ++i) {
                uint256 pos = uint256(keccak256(abi.encode(c, i))) % proof.length;
                proof[pos] ^= bytes1(uint8(1 << (i % 8)));
                _rejects(v, proof, pubs);
                proof[pos] ^= bytes1(uint8(1 << (i % 8)));
            }
        }
    }

    /// one word in every section: header, root, sumchecks, claims, cp, Q, nonce, salts, columns,
    /// siblings
    function _sectionWords(uint256 total, uint256 mu, uint256 nu, uint256 k, uint256 t, uint256 rows)
        internal
        pure
        returns (uint256[] memory w)
    {
        uint256 o = 4 * mu;
        uint256 inner = 3 * (nu + 1);
        uint256 cp0 = 10 + o + inner;
        uint256 fixedW = cp0 + (k + t) + (2 * k + t) + 1;
        w = new uint256[](24);
        w[0] = 0; // header
        w[1] = 1; // root
        w[2] = 2; // G1
        w[3] = 3; // first outer round
        w[4] = 2 + o; // last outer round, last coefficient
        w[5] = 3 + o; // va
        w[6] = 6 + o; // e1
        w[7] = 7 + o; // G2
        w[8] = 8 + o; // first inner round
        w[9] = 7 + o + inner; // last inner round
        w[10] = 8 + o + inner; // vw
        w[11] = 9 + o + inner; // e2
        w[12] = cp0; // cp[0]
        w[13] = cp0 + k + t - 1; // cp last
        w[14] = cp0 + k + t; // Q[0]
        w[15] = cp0 + k + t + k - 1; // Q[k-1]
        w[16] = fixedW - 2; // Q last
        w[17] = fixedW - 1; // nonce
        w[18] = fixedW; // first salt
        w[19] = fixedW + 1; // first column, row 0
        w[20] = fixedW + rows; // first column, last row
        w[21] = fixedW + (rows + 1) * 10 + 5; // a later column
        w[22] = total - 1; // last sibling
        w[23] = total - 40; // a sibling or late column
    }

    function test_wrong_public_inputs_are_rejected() public {
        for (uint256 ci; ci < 3; ++ci) {
            string memory c = ci == 0 ? "shield" : ci == 1 ? "transfer" : "unshield";
            IVerifier v = _deploy(c);
            bytes memory proof = _file(string.concat(c, ".proof"));
            uint256[] memory pubs = _pubs(c);
            for (uint256 i; i < pubs.length; ++i) {
                uint256 keep = pubs[i];
                pubs[i] = addmod(keep, 1, P);
                _rejects(v, proof, pubs);
                // non-canonical encoding of the same value
                if (keep < type(uint256).max - P) {
                    pubs[i] = keep + P;
                    assertEq(_rejects(v, proof, pubs), 6);
                }
                pubs[i] = keep;
            }
            // too few / too many inputs
            uint256[] memory shorter = new uint256[](pubs.length - 1);
            for (uint256 i; i < shorter.length; ++i) {
                shorter[i] = pubs[i];
            }
            assertEq(_rejects(v, proof, shorter), 5);
            uint256[] memory longer = new uint256[](pubs.length + 1);
            for (uint256 i; i < pubs.length; ++i) {
                longer[i] = pubs[i];
            }
            assertEq(_rejects(v, proof, longer), 5);
        }
    }

    /// The relayer (or a mempool watcher) cannot reuse an unshield proof to pay someone else.
    function test_unshield_replay_with_another_recipient_is_rejected() public {
        IVerifier v = _deploy("unshield");
        bytes memory proof = _file("unshield.proof");
        uint256[] memory pubs = _pubs("unshield");
        _accepts(v, proof, pubs);
        pubs[4] = uint256(uint160(address(0xBEEF)));
        _rejects(v, proof, pubs);
        // same recipient, different amount or asset
        pubs = _pubs("unshield");
        pubs[3] = pubs[3] + 1;
        _rejects(v, proof, pubs);
        pubs = _pubs("unshield");
        pubs[2] = pubs[2] ^ 1;
        _rejects(v, proof, pubs);
    }

    function test_proof_for_another_circuit_is_rejected() public {
        IVerifier u = _deploy("unshield");
        IVerifier t = _deploy("transfer");
        IVerifier s = _deploy("shield");
        // transfer proof to the unshield verifier with the transfer inputs plus one
        uint256[] memory tp = _pubs("transfer");
        uint256[] memory five = new uint256[](5);
        for (uint256 i; i < 4; ++i) {
            five[i] = tp[i];
        }
        assertEq(_rejects(u, _file("transfer.proof"), five), 4);
        // unshield proof to the transfer verifier with its first four inputs
        uint256[] memory up = _pubs("unshield");
        uint256[] memory four = new uint256[](4);
        for (uint256 i; i < 4; ++i) {
            four[i] = up[i];
        }
        assertEq(_rejects(t, _file("unshield.proof"), four), 4);
        // shield proof to the transfer verifier, and transfer proof to the shield verifier
        _rejects(t, _file("shield.proof"), tp);
        uint256[] memory sp = _pubs("shield");
        _rejects(s, _file("transfer.proof"), sp);
        // header patched to the other circuit id: the transcript is bound to the circuit digest
        bytes memory patched = _file("transfer.proof");
        patched[4] = bytes1(uint8(3));
        _rejects(u, patched, five);
    }

    function test_truncated_or_padded_proofs_are_rejected() public {
        IVerifier v = _deploy("unshield");
        bytes memory proof = _file("unshield.proof");
        uint256[] memory pubs = _pubs("unshield");
        // drop the last word, the last byte, everything after the fixed part, everything
        assertEq(_rejects(v, _slice(proof, proof.length - 32), pubs), 60);
        assertEq(_rejects(v, _slice(proof, proof.length - 1), pubs), 2);
        assertEq(_rejects(v, _slice(proof, 1043 * 32), pubs), 41);
        assertEq(_rejects(v, _slice(proof, 64), pubs), 3);
        assertEq(_rejects(v, "", pubs), 3);
        // one extra zero word, one extra byte
        assertEq(_rejects(v, bytes.concat(proof, bytes32(0)), pubs), 61);
        assertEq(_rejects(v, bytes.concat(proof, hex"00"), pubs), 2);
    }

    function test_non_canonical_field_elements_are_rejected() public {
        IVerifier v = _deploy("unshield");
        bytes memory proof = _file("unshield.proof");
        uint256[] memory pubs = _pubs("unshield");
        // G1, a round coefficient, va, cp[0], Q[0], a column value: w -> w + p
        uint256[6] memory at = [uint256(2), 3, 55, 104, 445, 1044];
        for (uint256 i; i < at.length; ++i) {
            bytes memory bad = bytes.concat(proof);
            uint256 w;
            uint256 off = at[i] * 32;
            assembly {
                w := mload(add(add(bad, 32), off))
            }
            if (w >= type(uint256).max - P) continue;
            w += P;
            assembly {
                mstore(add(add(bad, 32), off), w)
            }
            assertEq(_rejects(v, bad, pubs), 1);
        }
    }

    // ---------- deployment

    function test_wrong_blob_is_refused_at_deploy() public {
        address[] memory chunks = _chunks("unshield");
        // swap two chunks
        address[] memory swapped = new address[](chunks.length);
        for (uint256 i; i < chunks.length; ++i) {
            swapped[i] = chunks[i];
        }
        (swapped[1], swapped[2]) = (chunks[2], chunks[1]);
        vm.expectRevert(PQVerifier.DigestMismatch.selector);
        new PQUnshieldVerifier(swapped);
        // the transfer blob under the unshield verifier
        address[] memory tc = _chunks("transfer");
        vm.expectRevert();
        new PQUnshieldVerifier(tc);
        // one chunk missing
        address[] memory shortList = new address[](chunks.length - 1);
        for (uint256 i; i < shortList.length; ++i) {
            shortList[i] = chunks[i];
        }
        vm.expectRevert(PQVerifier.DigestMismatch.selector);
        new PQUnshieldVerifier(shortList);
    }

    /// unshield blob with one template coefficient changed: the first term of the first template
    /// row points at the next value in the value table (same change as the Rust test)
    function _changedTemplateBlob() internal view returns (bytes memory blob) {
        blob = _file("unshield.pqc");
        uint256 nv = _word(blob, 10);
        uint256 rowsAt = 32 * (17 + nv) + _u16Bytes(_word(blob, 11)) + _u16Bytes(2 * _word(blob, 12) + _word(blob, 13))
            + _u16Bytes(_word(blob, 8) - 1 - _word(blob, 7) + 7);
        assertEq(uint8(blob[rowsAt]), 0xff, "first row is a template row");
        uint256 at = rowsAt + 4;
        uint256 vf = (uint256(uint8(blob[at + 2])) << 8) | uint8(blob[at + 3]);
        uint256 lo = vf - (vf - (1 << _word(blob, 9)) - 1 - _word(blob, 11)) % nv;
        uint256 vf2 = lo + (vf - lo + 1) % nv;
        blob[at + 2] = bytes1(uint8(vf2 >> 8));
        blob[at + 3] = bytes1(uint8(vf2));
    }

    function _word(bytes memory b, uint256 i) internal pure returns (uint256 w) {
        assembly {
            w := mload(add(add(b, 32), shl(5, i)))
        }
    }

    function _u16Bytes(uint256 n) internal pure returns (uint256) {
        return (2 * n + 31) / 32 * 32;
    }

    function _store(bytes memory blob) internal returns (address[] memory chunks) {
        uint256 n = (blob.length + CHUNK - 1) / CHUNK;
        chunks = new address[](n);
        for (uint256 i; i < n; ++i) {
            uint256 len = blob.length - i * CHUNK;
            if (len > CHUNK) len = CHUNK;
            bytes memory part = new bytes(len);
            for (uint256 j; j < len; ++j) {
                part[j] = blob[i * CHUNK + j];
            }
            chunks[i] = store.write(part);
        }
    }

    function _unshieldParams() internal pure returns (PQVerifier.CircuitParams memory) {
        return PQVerifier.CircuitParams({
            id: 3,
            mu: 13,
            nu: 13,
            logM: 5,
            logK: 8,
            t: 85,
            logN: 14,
            grind: 20,
            nPub: 5,
            nWires: 5515,
            nValues: 1480,
            l: 8,
            nResCols: 584,
            nTemplates: 1,
            nSlots: 21,
            nResRows: 578,
            nTemplateRows: 238,
            r1csDigest: 0x8e76757afc4386ddc8a971820a3f4e529eda787fd26991ff1cd3bfe480c2e0ef
        });
    }

    function test_changed_template_coefficient_rejects_a_valid_proof() public {
        bytes memory bad = _changedTemplateBlob();
        address[] memory chunks = _store(bad);
        // the pinned verifier refuses the blob outright
        vm.expectRevert(PQVerifier.DigestMismatch.selector);
        new PQUnshieldVerifier(chunks);
        // a verifier pinned to the changed blob's own digest deploys, and rejects the valid proof
        PQVerifier.CircuitParams memory c = _unshieldParams();
        assertEq(c.r1csDigest, PQUnshieldVerifier(address(_deploy("unshield"))).R1CS_DIGEST());
        uint256 omega = 0x2d965651cdd9e4811f4e51b80ddca8a8b4a93ee17420aae6adaa01c2617c6e85;
        IVerifier v = new PQHarnessVerifier(c, keccak256(bad), omega, chunks);
        uint256[] memory pubs = _pubs("unshield");
        _rejects(v, _file("unshield.proof"), pubs);
        _rejects(v, _file("unshield.proof2"), pubs);
        // the same harness over the real blob accepts it (the harness itself is sound)
        IVerifier ok = new PQHarnessVerifier(c, keccak256(_file("unshield.pqc")), omega, _chunks("unshield"));
        _accepts(ok, _file("unshield.proof"), pubs);
    }

    function test_blob_must_name_the_pinned_r1cs() public {
        PQVerifier.CircuitParams memory c = _unshieldParams();
        c.r1csDigest = keccak256("another r1cs");
        address[] memory chunks = _chunks("unshield");
        bytes32 d = keccak256(_file("unshield.pqc"));
        vm.expectRevert(abi.encodeWithSelector(PQVerifier.ParamMismatch.selector, 16));
        new PQHarnessVerifier(c, d, 0x2d965651cdd9e4811f4e51b80ddca8a8b4a93ee17420aae6adaa01c2617c6e85, chunks);
    }

    function test_pinned_digests_and_index() public {
        PQUnshieldVerifier u = PQUnshieldVerifier(address(_deploy("unshield")));
        assertEq(u.circuitDigest(), keccak256(_file("unshield.pqc")));
        assertEq(u.circuitDigest(), u.CIRCUIT_DIGEST());
        assertEq(u.circuitIndex().code.length, 1 + 20 * ((_file("unshield.pqc").length + CHUNK - 1) / CHUNK));
        PQShieldVerifier s = PQShieldVerifier(address(_deploy("shield")));
        assertEq(s.circuitDigest(), keccak256(_file("shield.pqc")));
        PQTransferVerifier t = PQTransferVerifier(address(_deploy("transfer")));
        assertEq(t.circuitDigest(), keccak256(_file("transfer.pqc")));
    }

    // ---------- measurements (printed with -vv)

    function test_measure_gas() public {
        string[3] memory names = ["shield", "transfer", "unshield"];
        for (uint256 i; i < 3; ++i) {
            string memory c = names[i];
            bytes memory blob = _file(string.concat(c, ".pqc"));
            (address[] memory chunks, uint256 gData) = _chunksMetered(c);
            IVerifier v;
            if (i == 0) v = new PQShieldVerifier(chunks);
            else if (i == 1) v = new PQTransferVerifier(chunks);
            else v = new PQUnshieldVerifier(chunks);
            uint256 gVerifier = vm.lastFrameGas().gasTotalUsed;
            bytes memory proof = _file(string.concat(c, ".proof"));
            uint256[] memory pubs = _pubs(c);
            bytes memory data = abi.encodeCall(IVerifier.verify, (proof, pubs));
            bool ok = v.verify(proof, pubs);
            uint256 gExec = vm.lastFrameGas().gasTotalUsed;
            assertTrue(ok);
            uint256 cd = _calldataGas(data);
            console2.log(c);
            console2.log("  proof bytes          ", proof.length);
            console2.log("  verify execution gas ", gExec);
            console2.log("  calldata gas (16/4)  ", cd);
            console2.log("  tx total (21000+cd+exec)", 21000 + cd + gExec);
            console2.log("  blob bytes / chunks  ", blob.length, chunks.length);
            console2.log("  deploy gas: data chunks (sum of write calls, no calldata/base)", gData);
            console2.log("  deploy gas: verifier constructor (in-frame)", gVerifier);
            console2.log("  verifier runtime size", address(v).code.length);
        }
    }

    function _calldataGas(bytes memory data) internal pure returns (uint256 g) {
        for (uint256 i; i < data.length; ++i) {
            g += data[i] == 0 ? 4 : 16;
        }
    }

    function _slice(bytes memory b, uint256 len) internal pure returns (bytes memory out) {
        out = new bytes(len);
        for (uint256 i; i < len; ++i) {
            out[i] = b[i];
        }
    }
}

/// PQVerifier pinned to whatever blob digest and parameters the test passes
contract PQHarnessVerifier is PQVerifier {
    constructor(CircuitParams memory c, bytes32 digest, uint256 omega, address[] memory chunks)
        PQVerifier(c, digest, omega, chunks)
    {}
}
