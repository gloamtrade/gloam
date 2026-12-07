// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MainnetDeploy} from "./MainnetDeploy.sol";
import {VaultOwnerGuardArc} from "../src/VaultOwnerGuardArc.sol";

interface IERC20Meta {
    function decimals() external view returns (uint8);
    function symbol() external view returns (string memory);
}

/**
 * Gloam on Arc (Circle's stablecoin chain, mainnet, chain id 5042, gas paid in
 * USDC). The payments pool wired the same way as on every other chain
 * (MainnetDeploy) and, like Elysium and BNB Chain, born guarded: its owner is a
 * guard from the deploy itself, so its proof checkers can never be replaced
 * and its ownership can never move (Kann I-02).
 *
 * The USER runs this. It is NOT executed by CI or by any agent. Runbook: DEPLOY-ARC.md.
 *
 * What is different on Arc. USDC is the gas coin: an account's native balance
 * (18 decimals) and its balance through the ERC-20 at
 * 0x3600000000000000000000000000000000000000 (symbol USDC, 6 decimals; Circle's
 * FiatToken proxy, version "2", with permit) are the same money read two ways. So:
 *  - The vault lists USDC through the ERC-20 alone, never the native coin
 *    (address(0)): this script refuses any other asset, and runs
 *    _deployMainnetGuarded with allowNative false.
 *  - The guard is VaultOwnerGuardArc, VaultOwnerGuard without sweepStrayNative.
 *    The vault's sweepStrayNative counts only native deposits as backed, so on
 *    Arc it would count every USDC note as stray; with this guard as the owner
 *    it can never be called.
 *  - Limits are in USDC's 6 decimals, never the native coin's 18:
 *    arc-mainnet-env.sh writes them from the ERC-20's own decimals(), and this
 *    script refuses a per-deposit limit under one whole USDC.
 *
 * Where it lands: from the deployer 0xec9993765e249e8e9DC677B7BCB61F78b31c6b60,
 * which has no transactions on Arc (nonce 0, checked 2 December 2026),
 * PoseidonT3 first (deploy-poseidon.mjs) lands at 0x62c435CE6886fa91e3b0e91500c6dC9219723457
 * and this script's vault at 0x89d3042390204f57b8b4F8949D3c2203E4002164, the same
 * addresses as on Elysium and BNB Chain. With one listing the guard is the
 * deployer's nonce 13, 0x268D7CAd645282D1e77461b5B2dd997bd54eFAf5 (Elysium's guard
 * address, but VaultOwnerGuardArc's code), and the memo board after the deploy
 * nonce 18, 0x6f9fB06e7aF1e15193CC0C1E5fd2Aa923967B9DB.
 * Deployed already (contracts/deployments/arc-mainnet.json names a vault with code,
 * or this deployer made one): a rerun stops before it reads a key or sends
 * anything (script/RedeployGuard.sol). GLOAM_ALLOW_REDEPLOY=1 is only for a second
 * vault on purpose.
 *
 *   source arc-mainnet-env.sh          # sets everything, reads the key hidden
 *   forge script script/DeployArcMainnet.s.sol:DeployArcMainnet --rpc-url $RPC_URL            # dry run
 *   forge script script/DeployArcMainnet.s.sol:DeployArcMainnet --rpc-url $RPC_URL --broadcast --slow
 *
 * After: arc-mainnet-after-deploy.sh reads the deploy back and writes the pool and
 * its block into packages/sdk/src/arc.ts. Then GUARD_CONTROLLER (the Safe) calls
 * acceptController() on the guard.
 */
contract DeployArcMainnet is MainnetDeploy {
    /// @notice Arc mainnet.
    uint256 public constant ARC_MAINNET = 5042;

    /// @notice USDC's ERC-20 view on Arc: 6 decimals over the native balance.
    address public constant USDC = 0x3600000000000000000000000000000000000000;

    function run() external {
        require(block.chainid == ARC_MAINNET, "wrong chain for this script");
        _checkArcAssets();
        _deployMainnetGuarded(ARC_MAINNET, false);
    }

    /// @dev Arc's guard: no sweepStrayNative, since the native coin is the USDC that backs the notes.
    function _newGuard(address pool, address controller) internal virtual override returns (address) {
        return address(new VaultOwnerGuardArc(pool, controller));
    }

    /**
     * @dev USDC through its ERC-20 and nothing else, listed once, with a
     *      per-deposit limit of at least one USDC and no more than the ERC-20's
     *      whole supply could be. The native coin (address(0)) is refused here
     *      with its own reason, before MainnetDeploy's generic one.
     */
    function _checkArcAssets() internal view {
        address[] memory assets = vm.envAddress("LIMIT_ASSETS", ",");
        uint256[] memory per = vm.envUint("LIMIT_PER_DEPOSIT", ",");
        require(assets.length == per.length, "limit lists differ in length");
        require(assets.length == 1, "LIMIT_ASSETS must be USDC alone on Arc");
        require(assets[0] != address(0), "the native coin is USDC itself on Arc: list it through the ERC-20 0x3600...0000 only");
        require(assets[0] == USDC, "LIMIT_ASSETS lists a token that is not USDC");
        require(USDC.code.length > 0, "USDC has no code here");
        uint8 dec = IERC20Meta(USDC).decimals();
        require(dec == 6, "USDC's ERC-20 on Arc should have 6 decimals");
        require(per[0] >= 10 ** uint256(dec), "a per-deposit limit is under one whole USDC: limits must be in 6 decimals");
    }
}
