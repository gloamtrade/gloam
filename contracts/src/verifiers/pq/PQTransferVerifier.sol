// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PQVerifier} from "./PQVerifier.sol";

/**
 * @title PQTransferVerifier
 * @notice Hash-based post-quantum verifier for the transfer circuit. Public inputs, in order:
 * [root, nullifier, newCommitment0, newCommitment1] (the same as the Groth16 verifier it replaces).
 * @dev `chunks` are the data contracts holding contracts/test/fixtures/pq/transfer.pqc in 24,544-byte
 * pieces (see PQDataStore). The constructor rejects any blob whose Keccak is not CIRCUIT_DIGEST or whose
 * header does not name R1CS_DIGEST. packages/pq-prover/scripts/check-circuits.sh proves, before deploy, that
 * the blob encodes circom's .r1cs (Keccak R1CS_DIGEST) entry for entry.
 */
contract PQTransferVerifier is PQVerifier {
    bytes32 public constant CIRCUIT_DIGEST = 0x07b1e92ba8e16ddc12847601879e27e890366db6183d189044fd8189f880103f;
    /// Keccak of circom's .r1cs file for this circuit (blob header word 16)
    bytes32 public constant R1CS_DIGEST = 0x418e25cb205372963955c3be5a0eabd81ebe55de4a255d37cc17901b4469debb;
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
                nValues: 1480,
                l: 8,
                nResCols: 403,
                nTemplates: 3,
                nSlots: 27,
                nResRows: 232,
                nTemplateRows: 622,
                r1csDigest: R1CS_DIGEST
            }),
            CIRCUIT_DIGEST,
            OMEGA,
            chunks
        )
    {}
}
