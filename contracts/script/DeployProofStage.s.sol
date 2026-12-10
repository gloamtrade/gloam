// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {DeployerBroadcast} from "./DeployerBroadcast.sol";
import {console2} from "forge-std/console2.sol";
import {GloamProofStage} from "../src/pq/GloamProofStage.sol";

/**
 * GloamProofStage, through the deterministic CREATE2 deployer (salt 0), so it has the same
 * address on every chain built from the same compile. It has no owner, no settings and holds
 * nothing; anyone may deploy it, and a second run on a chain where it already is sends nothing.
 *
 * The USER runs this. Nothing here is run by CI or by any agent.
 *
 *   forge script script/DeployProofStage.s.sol --rpc-url $RPC_URL                      # dry run
 *   forge script script/DeployProofStage.s.sol --rpc-url $RPC_URL --broadcast --slow    # with DEPLOYER_PK set
 *
 * Tempo: add --network tempo.
 */
contract DeployProofStage is DeployerBroadcast {
    address constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;

    function run() external returns (address stage) {
        bytes memory init = type(GloamProofStage).creationCode;
        stage = address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), CREATE2_DEPLOYER, bytes32(0), keccak256(init)))))
        );
        console2.log("chain", block.chainid);
        console2.log("GloamProofStage", stage);
        console2.log("init code hash");
        console2.logBytes32(keccak256(init));
        require(CREATE2_DEPLOYER.code.length > 0, "no CREATE2 deployer on this chain");
        if (stage.code.length > 0) {
            console2.log("already deployed here: nothing to send");
            return stage;
        }
        if (_deployerOrZero() == address(0)) {
            console2.log("not deployed here yet; set DEPLOYER_PK (or DEPLOYER on a fork) to send it");
            return stage;
        }
        _startDeployerBroadcast();
        (bool ok, bytes memory ret) = CREATE2_DEPLOYER.call(abi.encodePacked(bytes32(0), init));
        vm.stopBroadcast();
        require(ok && address(bytes20(ret)) == stage, "deploy failed");
        require(stage.code.length > 0, "no code");
        console2.log("deployed");
    }
}
