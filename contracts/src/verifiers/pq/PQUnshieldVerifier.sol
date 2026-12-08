// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PQVerifier} from "./PQVerifier.sol";

/**
 * @title PQUnshieldVerifier
 * @notice Hash-based post-quantum verifier for the unshield circuit. Public inputs, in order:
 * [root, nullifier, asset, amount, recipient] (the same as the Groth16 verifier it replaces).
 * @dev `chunks` are the data contracts holding contracts/test/fixtures/pq/unshield.pqc in 24,544-byte
 * pieces (see PQDataStore). The constructor rejects any blob whose Keccak is not CIRCUIT_DIGEST or whose
 * header does not name R1CS_DIGEST. packages/pq-prover/scripts/check-circuits.sh proves, before deploy, that
 * the blob encodes circom's .r1cs (Keccak R1CS_DIGEST) entry for entry.
 */
contract PQUnshieldVerifier is PQVerifier {
    bytes32 public constant CIRCUIT_DIGEST = 0xa17d4bb3ba1fc736adb9a4203d263c3ccb23e2b1d764d3b5e85a6afeffe0b2ea;
    /// Keccak of circom's .r1cs file for this circuit (blob header word 16)
    bytes32 public constant R1CS_DIGEST = 0x8e76757afc4386ddc8a971820a3f4e529eda787fd26991ff1cd3bfe480c2e0ef;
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
                nTemplateRows: 238,
                r1csDigest: R1CS_DIGEST
            }),
            CIRCUIT_DIGEST,
            OMEGA,
            chunks
        )
    {}
}
