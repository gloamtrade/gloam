// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/Script.sol";
import {GloamMontraLauncher} from "../src/GloamMontraLauncher.sol";
import {DeployerBroadcast} from "./DeployerBroadcast.sol";

interface IVaultCheckM {
    function isSpent(bytes32 nullifier) external view returns (bool);
    function withdrawFeeBps() external view returns (uint16);
}

interface IMontraRegistryCheck {
    function get(bytes32 key) external view returns (address);
}

/**
 * Deploys GloamMontraLauncher on Elysium mainnet (99901): launch a token on
 * Montra, or buy one, from a private Gloam balance in one relayed transaction.
 * No owner and no admin, so only the deployer is needed (no Safe step). After
 * deploy, set MONTRA_LAUNCHER_ADDRESS in app/src/lib/montra.ts and the relay
 * starts accepting private launches and buys. Then register the launcher on
 * Montra's builder desk (montramarkets.xyz/builders/join) so launches sent
 * through it are credited to Gloam.
 *
 * The USER runs this. It is NOT executed by CI or by any agent.
 *
 *   forge script script/DeployGloamMontraLauncher.s.sol:DeployGloamMontraLauncher \
 *     --rpc-url https://rpc.elysium.kinetiq.xyz --interactives 1 \
 *     --sender 0xec9993765e249e8e9DC677B7BCB61F78b31c6b60 --broadcast
 */
contract DeployGloamMontraLauncher is DeployerBroadcast {
    /// @notice The Elysium mainnet vault (contracts/deployments/elysium-mainnet.json ShieldPoolPayments).
    address constant VAULT = 0x89d3042390204f57b8b4F8949D3c2203E4002164;
    /// @notice Montra's LaunchpadRegistry on Elysium: the one address its own interface is built with.
    address constant REGISTRY = 0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7;
    /// @notice Gloam's treasury: where a refund's rounding goes (the vault's fee recipient).
    address constant TREASURY = 0xB3900ac9350903218e4c7597bAb0f008F01B30B8;

    function run() external returns (GloamMontraLauncher launcher) {
        require(block.chainid == 99901, "the launcher deploys on Elysium mainnet only");
        // the vault and Montra answer the calls a launch makes
        IVaultCheckM(VAULT).isSpent(bytes32(0));
        uint16 fee = IVaultCheckM(VAULT).withdrawFeeBps();
        address factory = IMontraRegistryCheck(REGISTRY).get(bytes32("factory"));
        address router = IMontraRegistryCheck(REGISTRY).get(bytes32("router"));
        require(factory.code.length != 0 && router.code.length != 0, "Montra's registry names no factory or router");

        _startDeployerBroadcast();
        launcher = new GloamMontraLauncher(VAULT, REGISTRY, TREASURY);
        vm.stopBroadcast();

        require(address(launcher.factory()) == factory, "factory read back wrong");
        console2.log("GloamMontraLauncher", address(launcher));
        console2.log("vault", address(launcher.vault()));
        console2.log("montra registry", address(launcher.registry()));
        console2.log("montra factory", factory);
        console2.log("montra router", router);
        console2.log("treasury", launcher.treasury());
        console2.log("vault cash-out fee (bps)", fee);
    }
}
