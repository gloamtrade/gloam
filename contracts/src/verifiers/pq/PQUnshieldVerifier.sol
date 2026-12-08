// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PQVerifier} from "./PQVerifier.sol";

/**
 * @title PQUnshieldVerifier
 * @notice Hash-based post-quantum verifier for the unshield circuit. Public inputs, in order:
 * [root, nullifier, asset, amount, recipient] (the same as the Groth16 verifier it replaces).
 * @dev `chunks` are the data contracts holding contracts/test/fixtures/pq/unshield.pqc in 24,544-byte
 * pieces (see PQDataStore). The constructor rejects any blob whose Keccak is not CIRCUIT_DIGEST.
 */
contract PQUnshieldVerifier is PQVerifier {
    bytes32 public constant CIRCUIT_DIGEST = 0x197660ea4057398bacad5c5591475cc31318861cb720134558d94f61b0f61b6a;
    /// generator of the order-2^14 subgroup of the BN254 scalar field
    uint256 public constant OMEGA = 0x2d965651cdd9e4811f4e51b80ddca8a8b4a93ee17420aae6adaa01c2617c6e85;

    constructor(address[] memory chunks)
        PQVerifier(
            CircuitParams({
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
                nTemplateRows: 238
            }),
            CIRCUIT_DIGEST,
            OMEGA,
            chunks
        )
    {}
}
