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
    bytes32 public constant CIRCUIT_DIGEST = 0x5e3ca8f61d5f70efecc01065db564894d48912201395e2203aeb85a1a54ede43;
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
                t: 85,
                logN: 14,
                grind: 20,
                nPub: 4,
                nWires: 6294,
                nValues: 1479,
                l: 8,
                nResCols: 1520,
                nTemplates: 1,
                nSlots: 20,
                nResRows: 1492,
                nTemplateRows: 240
            }),
            CIRCUIT_DIGEST,
            OMEGA,
            chunks
        )
    {}
}
