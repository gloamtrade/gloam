// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IVerifier} from "../../src/interfaces/IVerifier.sol";

/**
 * TEST ONLY: a strict stand-in for one circuit's hash-based verifier, used until
 * the real ones from pq/core land. Never deployed by any script: the PQ deploy's
 * gate refuses a verifier that accepts a stand-in proof.
 *
 * A proof is `proofBytes` long: a 32-byte head, keccak256 of a domain tag, this
 * circuit and the public inputs, then filler that is a keccak stream of the
 * head. It accepts that exact byte string only, so it rejects any change to an
 * input, a byte of the proof or its length, as a real verifier must. It is not
 * sound (anyone can compute a proof), so tests that need soundness use real
 * Groth16 proofs on the old vault and treat a stand-in proof as the note owner's.
 *
 * `burnGas` makes each check spend about that much extra gas, to rehearse a
 * verifier's cost against per-transaction caps; the number is an input, not a
 * measurement. `lax` reduces inputs mod r before hashing, like a backend that
 * does not range-check: PQInputCheck must stop what that would let through.
 */
contract StandInPQVerifier is IVerifier {
    bytes32 public constant TAG = keccak256("gloam.pq.standin.v1");
    uint256 internal constant R = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    bytes32 public immutable circuit;
    uint256 public immutable proofBytes;
    uint256 public immutable burnGas;
    bool public immutable lax;

    constructor(bytes32 circuit_, uint256 proofBytes_, uint256 burnGas_, bool lax_) {
        require(proofBytes_ >= 32, "proof too short");
        circuit = circuit_;
        proofBytes = proofBytes_;
        burnGas = burnGas_;
        lax = lax_;
    }

    /// @notice The one proof this stand-in accepts for `inputs`.
    function proofFor(uint256[] memory inputs) public view returns (bytes memory p) {
        uint256[] memory xs = new uint256[](inputs.length);
        for (uint256 i = 0; i < inputs.length; i++) {
            xs[i] = lax ? inputs[i] % R : inputs[i];
        }
        bytes32 head = keccak256(abi.encode(TAG, circuit, xs));
        uint256 words = (proofBytes + 31) / 32;
        p = new bytes(words * 32);
        bytes32 h = head;
        for (uint256 w = 0; w < words; w++) {
            assembly {
                mstore(add(add(p, 32), mul(w, 32)), h)
                mstore(0, h)
                h := keccak256(0, 32)
            }
        }
        uint256 len = proofBytes;
        assembly {
            mstore(p, len)
        }
    }

    function verify(bytes calldata proof, uint256[] calldata publicInputs) external view returns (bool) {
        if (proof.length != proofBytes) return false;
        _burn();
        return keccak256(proof) == keccak256(proofFor(publicInputs));
    }

    function _burn() internal view {
        if (burnGas == 0) return;
        uint256 stop = gasleft() > burnGas ? gasleft() - burnGas : 0;
        uint256 x;
        while (gasleft() > stop) {
            x = uint256(keccak256(abi.encode(x)));
        }
    }
}
