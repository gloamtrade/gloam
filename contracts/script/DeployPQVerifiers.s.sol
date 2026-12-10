// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/Script.sol";
import {PQVaultDeploy} from "./PQVaultDeploy.sol";
import {PQDataStore} from "../src/verifiers/pq/PQDataStore.sol";
import {PQShieldVerifier} from "../src/verifiers/pq/PQShieldVerifier.sol";
import {PQTransferVerifier} from "../src/verifiers/pq/PQTransferVerifier.sol";
import {PQUnshieldVerifier} from "../src/verifiers/pq/PQUnshieldVerifier.sol";

/**
 * pq-core's three hash-based verifiers on one network (DEPLOY-PQ.md, step 3):
 * each circuit's data (test/fixtures/pq/<circuit>.pqc) written to data
 * contracts of 24,544 bytes through one PQDataStore, then PQShieldVerifier,
 * PQUnshieldVerifier and PQTransferVerifier on them. Each verifier's
 * constructor refuses data whose Keccak is not the circuit digest it pins, so
 * who writes the data does not matter.
 *
 * Before anything is sent forge simulates the whole run, and the same gate the
 * vault deploy runs is run here on the simulated verifiers: each takes
 * pq-core's proof for its circuit (test/fixtures/pq/<circuit>.proof, .pub) and
 * refuses it with a byte flipped, an input changed, and a stand-in proof. Then
 * the circuit check: nothing is broadcast unless pq-core's
 * packages/pq-prover/scripts/check-circuits.sh --recompile (DEPLOY-PQ.md step
 * 1, saved to contracts/pq-circuits-check.txt) printed ALL OK,
 * rebuilt every circuit with circom, and named the R1CS_DIGEST and
 * CIRCUIT_DIGEST each verifier deployed here pins. The run ends by printing
 * the three export lines for the vault deploy.
 *
 * The USER runs this. Nothing here is run by CI or by any agent. From contracts/:
 *   (cd .. && packages/pq-prover/scripts/check-circuits.sh --recompile | tee contracts/pq-circuits-check.txt)
 *   export RPC_URL=...
 *   source pq-env.sh <network> verifiers     # chain check, circuit check read, the key read hidden
 *   forge script script/DeployPQVerifiers.s.sol:DeployPQVerifiers --rpc-url $RPC_URL                  # dry run
 *   forge script script/DeployPQVerifiers.s.sol:DeployPQVerifiers --rpc-url $RPC_URL --broadcast --slow
 * A run that stops part way resumes with the same command plus --resume.
 *
 * Arc (DEPLOY-ARC.md) runs this too, after PoseidonT3 and before its vault.
 *
 * Gas, measured on forks (contracts/test/fork/PQMigrateFork.t.sol): 17
 * transactions; 13 data contracts, 5.4M gas each at most (25.5M on Tempo: use
 * --gas-estimate-multiplier 110 there, under its 30M cap), and the verifiers 1.7M
 * each at most.
 */
contract DeployPQVerifiers is PQVaultDeploy {
    uint256 internal constant CHUNK = 24_544;

    function run() external {
        // Only a chain the plan knows: a typo'd RPC stops here, before the key is used.
        require(_planHasChain(block.chainid), "this chain is not in deployments/pq-plan.json");
        // No circuit check saved: stop before anything is simulated.
        string memory check = _circuitCheckPath();
        require(
            vm.exists(check),
            string.concat(
                "no ",
                check,
                ": run packages/pq-prover/scripts/check-circuits.sh --recompile first (DEPLOY-PQ.md step 1)"
            )
        );

        _startDeployerBroadcast();
        PQDataStore store = new PQDataStore();
        Verifiers memory v;
        v.shield = address(new PQShieldVerifier(_write(store, "shield")));
        v.unshield = address(new PQUnshieldVerifier(_write(store, "unshield")));
        v.transfer = address(new PQTransferVerifier(_write(store, "transfer")));
        vm.stopBroadcast();

        v.maxProofBytes = 2 * _largestGateProof();
        // forge runs all of this before it sends anything: a failure here broadcasts nothing
        _gate(v);
        _requireCircuitCheck(v);

        console2.log("chainId", block.chainid);
        console2.log("PQDataStore", address(store));
        console2.log("Verifiers deployed. For the vault deploy (DEPLOY-PQ.md step 4):");
        console2.log(string.concat("export PQ_SHIELD_VERIFIER=", vm.toString(v.shield)));
        console2.log(string.concat("export PQ_UNSHIELD_VERIFIER=", vm.toString(v.unshield)));
        console2.log(string.concat("export PQ_TRANSFER_VERIFIER=", vm.toString(v.transfer)));
    }

    /// The circuit's data in data contracts of CHUNK bytes, in order.
    function _write(PQDataStore store, string memory circuit) internal returns (address[] memory chunks) {
        bytes memory blob = vm.readFileBinary(string.concat("test/fixtures/pq/", circuit, ".pqc"));
        chunks = new address[]((blob.length + CHUNK - 1) / CHUNK);
        for (uint256 i = 0; i < chunks.length; i++) {
            uint256 start = i * CHUNK;
            uint256 len = blob.length - start;
            if (len > CHUNK) len = CHUNK;
            bytes memory part = new bytes(len);
            for (uint256 j = 0; j < len; j++) {
                part[j] = blob[start + j];
            }
            chunks[i] = store.write(part);
        }
    }

    function _planHasChain(uint256 id) internal view returns (bool) {
        string[11] memory keys = [
            "base-sepolia",
            "ethereum-sepolia",
            "robinhood-testnet",
            "tempo-moderato",
            "robinhood-mainnet",
            "tempo-mainnet",
            "base-mainnet",
            "ethereum-mainnet",
            "bnb-mainnet",
            "elysium-mainnet",
            "arc-mainnet"
        ];
        for (uint256 i = 0; i < keys.length; i++) {
            if (_plan(keys[i]).chainId == id) return true;
        }
        return false;
    }
}
