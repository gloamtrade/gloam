// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/Script.sol";
import {GloamNamesPQ} from "../src/GloamNamesPQ.sol";
import {DeployerBroadcast} from "./DeployerBroadcast.sol";

/**
 * Deploys GloamNamesPQ on Robinhood Chain mainnet (4663): a name's holder adds
 * the ML-KEM-768 half of a post-quantum Gloam address, so the name pays a gloamr2
 * address. No owner and no admin, so only the deployer is needed (no Safe
 * step). After deploy, set NAMES_PQ_ADDRESS in app/src/lib/gloamNames.ts and
 * record it in deployments/mainnet.json; until then the app reads names as
 * before and never shows the step.
 *
 * The USER runs this. It is NOT executed by CI or by any agent.
 *
 *   DEPLOYER=<deployer> forge script script/DeployGloamNamesPQ.s.sol:DeployGloamNamesPQ \
 *     --rpc-url https://rpc.mainnet.chain.robinhood.com --interactives 1 \
 *     --sender <deployer> --broadcast
 *
 * DEPLOYER must be set (DeployerBroadcast): without it the run stops at "set DEPLOYER_PK".
 */
contract DeployGloamNamesPQ is DeployerBroadcast {
    /// @notice The GloamNames registry (contracts/deployments/mainnet.json GloamNames).
    address constant NAMES = 0x62c435CE6886fa91e3b0e91500c6dC9219723457;

    function run() external returns (GloamNamesPQ pq) {
        require(block.chainid == 4663, "GloamNamesPQ deploys on Robinhood Chain mainnet only");
        require(NAMES.code.length > 0, "no GloamNames registry at NAMES");

        _startDeployerBroadcast();
        pq = new GloamNamesPQ(NAMES);
        vm.stopBroadcast();

        require(address(pq.names()) == NAMES, "wired to the wrong registry");
        // a name nobody holds reads back as nothing, through the live registry
        (address holder,,,, bytes memory key) = pq.resolve("zz_not_a_name_zz");
        require(holder == address(0) && key.length == 0, "unexpected read-back");
        console2.log("GloamNamesPQ", address(pq));
        console2.log("names", address(pq.names()));
    }
}
