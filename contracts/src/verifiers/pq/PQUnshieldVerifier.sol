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
    bytes32 public constant CIRCUIT_DIGEST = 0x5d8250d53e7def7b1062bef3ab7aa6254fce85a57190ad244a0da654c1792337;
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
                t: 89,
                logN: 14,
                grind: 16,
                nPub: 5,
                nWires: 5515,
                nRows: 5493,
                nValues: 1479
            }),
            CIRCUIT_DIGEST,
            OMEGA,
            chunks
        )
    {}
}
