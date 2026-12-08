// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IVerifier} from "../interfaces/IVerifier.sol";

/**
 * @title PQInputCheck
 * @notice The proof checker the post-quantum vault calls for one circuit: the
 *         circuit's hash-based verifier (IVerifier, built in pq/core) behind the
 *         checks the vault relies on and that no backend should be trusted to make
 *         on its own. The Groth16 adapters on the live vaults make the same ones.
 *
 *  - Exactly `inputCount` public inputs: 3 for shield, 4 for transfer, 5 for
 *    unshield. DualProofVerifier routes a spend by the number of inputs, so a
 *    checker that answered for another count could be reached by the wrong call.
 *  - Every input below r, the BN254 scalar field order the circuits work in. The
 *    vault keys spent notes and seen commitments by the raw 256-bit word, so a
 *    backend that reduced an input mod r would take nullifier n and n + r as the
 *    same note: one note, two spends. snarkjs verifiers refuse such inputs; this
 *    keeps that rule whatever the backend does.
 *  - A proof of at most `maxProofBytes`, so a junk proof cannot make the
 *    backend decode an unbounded buffer.
 *
 * Then it asks the circuit's verifier and passes on a plain true only: a revert,
 * an empty answer or anything but the ABI word 1 is false, and the vault then
 * refuses the call with InvalidProof. It holds no state and has no owner.
 */
contract PQInputCheck is IVerifier {
    /// @notice The BN254 scalar field order: every public input must be below it.
    uint256 public constant R = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    /// @notice The circuit's hash-based verifier.
    IVerifier public immutable inner;
    /// @notice How many public inputs the circuit has.
    uint256 public immutable inputCount;
    /// @notice The largest proof passed on, in bytes.
    uint256 public immutable maxProofBytes;
    /// @notice Which circuit, for readers: "shield", "transfer" or "unshield".
    bytes32 public immutable circuit;

    error ZeroAddress();
    error NotAContract();
    error BadInputCount();
    error BadMaxProof();

    constructor(IVerifier inner_, uint256 inputCount_, uint256 maxProofBytes_, bytes32 circuit_) {
        if (address(inner_) == address(0)) revert ZeroAddress();
        if (address(inner_).code.length == 0) revert NotAContract();
        if (inputCount_ < 3 || inputCount_ > 5) revert BadInputCount();
        if (maxProofBytes_ == 0) revert BadMaxProof();
        inner = inner_;
        inputCount = inputCount_;
        maxProofBytes = maxProofBytes_;
        circuit = circuit_;
    }

    function verify(bytes calldata proof, uint256[] calldata publicInputs) external view returns (bool) {
        if (publicInputs.length != inputCount) return false;
        if (proof.length == 0 || proof.length > maxProofBytes) return false;
        for (uint256 i = 0; i < publicInputs.length; i++) {
            if (publicInputs[i] >= R) return false;
        }
        return _ask(proof, publicInputs);
    }

    /**
     * @dev inner.verify(proof, publicInputs) in its canonical ABI encoding, built
     *      with calldatacopy: abi.encodeCall copies a large proof word by word, about
     *      0.6M gas for a 160 KB proof against 0.07M here. True only for a call that
     *      succeeded and answered exactly the 32-byte word 1. Uses memory from the
     *      free pointer on and returns at once, so nothing after it reads that memory.
     */
    function _ask(bytes calldata proof, uint256[] calldata publicInputs) private view returns (bool yes) {
        address target = address(inner);
        bytes4 selector = IVerifier.verify.selector;
        assembly {
            let ptr := mload(0x40)
            let plen := proof.length
            let ppad := and(add(plen, 31), not(31))
            let n := publicInputs.length
            mstore(ptr, selector)
            mstore(add(ptr, 0x04), 0x40) // the proof's offset
            mstore(add(ptr, 0x24), add(0x60, ppad)) // the inputs' offset
            mstore(add(ptr, 0x44), plen)
            calldatacopy(add(ptr, 0x64), proof.offset, plen)
            mstore(add(add(ptr, 0x64), plen), 0) // zero padding, before the inputs' length goes in
            let q := add(add(ptr, 0x64), ppad)
            mstore(q, n)
            calldatacopy(add(q, 0x20), publicInputs.offset, mul(n, 0x20))
            let ok := staticcall(gas(), target, ptr, add(add(0x84, ppad), mul(n, 0x20)), 0, 0x20)
            yes := and(and(ok, eq(returndatasize(), 0x20)), eq(mload(0), 1))
        }
    }
}
