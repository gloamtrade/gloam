// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/Script.sol";
import {PQVaultDeploy, IPQPins} from "./PQVaultDeploy.sol";
import {ShieldPoolPayments} from "../src/ShieldPoolPayments.sol";
import {DualProofVerifier} from "../src/verifiers/DualProofVerifier.sol";
import {PQInputCheck} from "../src/pq/PQInputCheck.sol";

/**
 * Reads a deployed post-quantum vault back and checks its proof checkers, with
 * no key and nothing sent (arc-mainnet-after-deploy.sh runs it; it works for any
 * network's post-quantum vault):
 *  - the vault's shield checker and its DualProofVerifier's two spend checkers
 *    are PQInputChecks for 3, 5 and 4 public inputs with one proof cap, each in
 *    front of a different verifier;
 *  - each verifier pins pq-core's circuit data (the Keccak of
 *    test/fixtures/pq/<circuit>.pqc) and circom's .r1cs (the digests
 *    src/verifiers/pq/PQ*Verifier.sol and DEPLOY-PQ.md name, pq-core 242c9133),
 *    takes pq-core's real proof for its circuit (test/fixtures/pq/<circuit>.proof)
 *    and refuses it with a byte flipped, with an input changed, and a stand-in
 *    proof (the deploy's own gate);
 *  - the same proofs pass through the vault's own checkers, and an input at or
 *    above the field order is refused there.
 *
 *   POOL=0x... forge script script/CheckPQVault.s.sol:CheckPQVault --rpc-url $RPC_URL
 *
 * Prints "pq vault ok" and each address when all of it holds; reverts on the first
 * thing that does not.
 */
contract CheckPQVault is PQVaultDeploy {
    /// Keccak of circom's .r1cs per circuit, as each verifier's R1CS_DIGEST (pq-core 242c9133).
    bytes32 internal constant SHIELD_R1CS = 0x69ccbb6f244de829271019a9ce3f11b18e16a5d7706509139ee8a099529ae415;
    bytes32 internal constant UNSHIELD_R1CS = 0x8e76757afc4386ddc8a971820a3f4e529eda787fd26991ff1cd3bfe480c2e0ef;
    bytes32 internal constant TRANSFER_R1CS = 0x418e25cb205372963955c3be5a0eabd81ebe55de4a255d37cc17901b4469debb;

    function run() external view {
        check(vm.envAddress("POOL"));
    }

    /// @dev The same, for a pool named directly (test/DeployArc.t.sol, with no env var).
    function check(address vault) public view {
        ShieldPoolPayments pool = ShieldPoolPayments(payable(vault));
        require(address(pool).code.length > 0, "POOL has no code on this chain");
        DualProofVerifier dual = DualProofVerifier(address(pool.verifier()));
        PQInputCheck s = PQInputCheck(address(pool.shieldVerifier()));
        PQInputCheck u = PQInputCheck(address(dual.unshieldVerifier()));
        PQInputCheck t = PQInputCheck(address(dual.transferVerifier()));

        require(s.inputCount() == 3, "the shield checker does not take 3 inputs");
        require(u.inputCount() == 5, "the unshield checker does not take 5 inputs");
        require(t.inputCount() == 4, "the transfer checker does not take 4 inputs");
        require(
            u.maxProofBytes() == s.maxProofBytes() && t.maxProofBytes() == s.maxProofBytes(),
            "the checkers have different proof caps"
        );
        require(s.maxProofBytes() >= _largestGateProof(), "the proof cap is under pq-core's largest proof");

        Verifiers memory v = Verifiers({
            shield: address(s.inner()),
            unshield: address(u.inner()),
            transfer: address(t.inner()),
            maxProofBytes: s.maxProofBytes()
        });
        require(
            v.shield != v.unshield && v.shield != v.transfer && v.unshield != v.transfer,
            "one verifier behind two checkers"
        );
        _pins(v.shield, SHIELD_R1CS, "shield");
        _pins(v.unshield, UNSHIELD_R1CS, "unshield");
        _pins(v.transfer, TRANSFER_R1CS, "transfer");

        _gate(v);
        _checkGateThroughPool(pool);

        console2.log("PQ ShieldPoolPayments", address(pool));
        console2.log("DualProofVerifier", address(dual));
        console2.log("PQInputCheck shield", address(s));
        console2.log("PQInputCheck unshield", address(u));
        console2.log("PQInputCheck transfer", address(t));
        console2.log("PQShieldVerifier", v.shield);
        console2.log("PQUnshieldVerifier", v.unshield);
        console2.log("PQTransferVerifier", v.transfer);
        console2.log("proof cap (bytes)", v.maxProofBytes);
        console2.log("pq vault ok");
    }

    function _pins(address verifier, bytes32 r1cs, string memory circuit) internal view {
        require(verifier.code.length > 0, string.concat("the ", circuit, " verifier has no code"));
        bytes32 blob = keccak256(vm.readFileBinary(string.concat(GATE, circuit, ".pqc")));
        require(IPQPins(verifier).CIRCUIT_DIGEST() == blob, string.concat("the ", circuit, " verifier pins other circuit data"));
        require(IPQPins(verifier).R1CS_DIGEST() == r1cs, string.concat("the ", circuit, " verifier pins another .r1cs"));
    }
}
