// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {DeployVaultSwapV4c} from "./DeployVaultSwapV4c.s.sol";
import {DeployVaultSwapPQ} from "./DeployVaultSwapPQ.s.sol";

/**
 * The runtime code hash each post-quantum swap router has once deployed, from this checkout's
 * compile. It deploys the router only in forge's own simulation (the CREATE2 factory, the vault
 * and the venue stood in with vm.etch) and sends nothing, with or without a key: there is no
 * broadcast here. A router's immutables are its constructor's addresses alone, so the code a
 * deploy leaves on chain is this code, byte for byte.
 *
 * launch/router-pq-fixture.mjs pins it in test/fixtures/router-pq.json (runtimeCodeHash),
 * VaultSwapPQDeploy.t.sol checks it, and app/scripts/check-pq-routers-live.mts compares a
 * deployed router's code against it.
 *
 *   forge script script/PQRouterCodeHash.s.sol:PQRouterCodeHash --sig "codeHash(uint256)" 4663
 */
contract PQRouterCodeHash is Script {
    /// The keyless CREATE2 factory's runtime code (0x4e59b448...4956C on every chain).
    bytes constant FACTORY_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

    function codeHash(uint256 id) external returns (bytes32) {
        DeployVaultSwapPQ pq = new DeployVaultSwapPQ();
        DeployVaultSwapV4c v3 = new DeployVaultSwapV4c();
        vm.etch(pq.factory(), FACTORY_CODE);
        vm.etch(pq.pqVaultOf(id), hex"00");
        if (id != 4217) {
            (address pm, address weth,) = v3.config(id);
            vm.etch(pm, hex"00");
            vm.etch(weth, hex"00");
        }
        address router = pq.deploy(id);
        require(router.code.length > 0, "no code at the router");
        return keccak256(router.code);
    }
}
