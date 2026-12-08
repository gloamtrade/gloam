// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PQVerifier} from "./PQVerifier.sol";

/**
 * @title PQShieldVerifier
 * @notice Hash-based post-quantum verifier for the shield circuit. Public inputs, in order:
 * [commitment, amount, asset] (the same as the Groth16 verifier it replaces).
 * @dev `chunks` are the data contracts holding contracts/test/fixtures/pq/shield.pqc in 24,544-byte
 * pieces (see PQDataStore). The constructor rejects any blob whose Keccak is not CIRCUIT_DIGEST or whose
 * header does not name R1CS_DIGEST. packages/pq-prover/scripts/check-circuits.sh proves, before deploy, that
 * the blob encodes circom's .r1cs (Keccak R1CS_DIGEST) entry for entry.
 */
contract PQShieldVerifier is PQVerifier {
    bytes32 public constant CIRCUIT_DIGEST = 0x92504eb73b56dade906b2bc961ecffb2bc615d2a959f386001a8aadee770e217;
    /// Keccak of circom's .r1cs file for this circuit (blob header word 16)
    bytes32 public constant R1CS_DIGEST = 0x69ccbb6f244de829271019a9ce3f11b18e16a5d7706509139ee8a099529ae415;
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
                t: 86,
                logN: 13,
                grind: 20,
                nPub: 3,
                nWires: 393,
                nValues: 903,
                l: 8,
                nResCols: 399,
                nTemplates: 0,
                nSlots: 0,
                nResRows: 392,
                nTemplateRows: 0,
                r1csDigest: R1CS_DIGEST
            }),
            CIRCUIT_DIGEST,
            OMEGA,
            chunks
        )
    {}
}
