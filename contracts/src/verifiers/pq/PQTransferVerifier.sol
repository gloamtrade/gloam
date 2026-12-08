// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PQVerifier} from "./PQVerifier.sol";

/**
 * @title PQTransferVerifier
 * @notice Hash-based post-quantum verifier for the transfer circuit. Public inputs, in order:
 * [root, nullifier, newCommitment0, newCommitment1] (the same as the Groth16 verifier it replaces).
 * @dev `chunks` are the data contracts holding contracts/test/fixtures/pq/transfer.pqc in 24,544-byte
 * pieces (see PQDataStore). The constructor rejects any blob whose Keccak is not CIRCUIT_DIGEST.
 */
contract PQTransferVerifier is PQVerifier {
    bytes32 public constant CIRCUIT_DIGEST = 0x766fb9a26567ed798ea7d9a35eebf0ead4617b08c1e02d23a992af62fb7e4cb9;
    /// generator of the order-2^14 subgroup of the BN254 scalar field
    uint256 public constant OMEGA = 0x2d965651cdd9e4811f4e51b80ddca8a8b4a93ee17420aae6adaa01c2617c6e85;

    constructor(address[] memory chunks)
        PQVerifier(
            CircuitParams({
                id: 2,
                mu: 13,
                nu: 13,
                logM: 5,
                logK: 8,
                t: 89,
                logN: 14,
                grind: 16,
                nPub: 4,
                nWires: 6294,
                nRows: 6272,
                nValues: 1479
            }),
            CIRCUIT_DIGEST,
            OMEGA,
            chunks
        )
    {}
}
