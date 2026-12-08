// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PQVerifier} from "./PQVerifier.sol";

/**
 * @title PQShieldVerifier
 * @notice Hash-based post-quantum verifier for the shield circuit. Public inputs, in order:
 * [commitment, amount, asset] (the same as the Groth16 verifier it replaces).
 * @dev `chunks` are the data contracts holding contracts/test/fixtures/pq/shield.pqc in 24,544-byte
 * pieces (see PQDataStore). The constructor rejects any blob whose Keccak is not CIRCUIT_DIGEST.
 */
contract PQShieldVerifier is PQVerifier {
    bytes32 public constant CIRCUIT_DIGEST = 0x2f303ec40f5d3dd699fd6e5841e17ac2f76c62d0b594cffeeca9a6525f95f263;
    /// generator of the order-2^13 subgroup of the BN254 scalar field
    uint256 public constant OMEGA = 0x006fab49b869ae62001deac878b2667bd31bf3e28e3a2d764aa49b8d9bbdd310;

    constructor(address[] memory chunks)
        PQVerifier(
            CircuitParams({
                id: 1,
                mu: 9,
                nu: 9,
                logM: 2,
                logK: 7,
                t: 90,
                logN: 13,
                grind: 16,
                nPub: 3,
                nWires: 393,
                nRows: 392,
                nValues: 903
            }),
            CIRCUIT_DIGEST,
            OMEGA,
            chunks
        )
    {}
}
