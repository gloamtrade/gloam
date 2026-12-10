// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PQVaultDeploy} from "./PQVaultDeploy.sol";
import {VaultOwnerGuardArc} from "../src/VaultOwnerGuardArc.sol";
import {ShieldPoolPayments} from "../src/ShieldPoolPayments.sol";

interface IERC20Meta {
    function decimals() external view returns (uint8);
    function symbol() external view returns (string memory);
}

/**
 * Gloam on Arc (Circle's stablecoin chain, mainnet, chain id 5042, gas paid in
 * USDC), born post-quantum. Arc has no old vault, so there is nothing to move:
 * its one vault is the post-quantum vault every other EVM mainnet moved to on
 * 8 and 9 December 2026. The same ShieldPoolPayments source (its runtime code
 * byte for byte the other chains'), pq-core's hash-based verifiers
 * (script/DeployPQVerifiers.s.sol, run first), each behind a PQInputCheck, the
 * spend pair behind a DualProofVerifier, and the vault owned by its guard from
 * the deploy, so its proof checkers can never be replaced and its ownership can
 * never move. No move router (script/PQVaultDeploy.sol skips it when the plan
 * names no old vault). Settings: "arc-mainnet" in deployments/pq-plan.json.
 *
 * The USER runs this. It is NOT executed by CI or by any agent. Runbook: DEPLOY-ARC.md.
 *
 * What is different on Arc. USDC is the gas coin: an account's native balance
 * (18 decimals) and its balance through the ERC-20 at
 * 0x3600000000000000000000000000000000000000 (symbol USDC, 6 decimals; Circle's
 * FiatToken proxy, which moves the native balance through Arc's native-coin
 * precompile) are the same money read two ways. So:
 *  - The plan lists USDC through the ERC-20 alone, never the native coin
 *    (address(0)): this script refuses any other plan before anything is
 *    simulated, and after the broadcast refuses a vault that lists address(0).
 *  - The guard is VaultOwnerGuardArc, VaultOwnerGuard without sweepStrayNative.
 *    The vault's sweepStrayNative counts only native deposits as backed, so on
 *    Arc it would count every USDC note as stray; with this guard as the owner
 *    it can never be called. The read-back checks the guard's code has no
 *    sweepStrayNative selector.
 *  - Limits are in USDC's 6 decimals, never the native coin's 18: the plan's
 *    per-deposit limit must be at least one whole USDC (1e6).
 *
 * Where it lands, from the deployer 0xec9993765e249e8e9DC677B7BCB61F78b31c6b60
 * (nonce 0 on Arc, checked 10 December 2026; DEPLOY-ARC.md has the whole table):
 * PoseidonT3 at nonce 0, the verifiers at nonces 1 to 17, then this script's 14
 * transactions at nonces 18 to 31: the vault at nonce 22,
 * 0xe4AC8ed1B6B0B6a7e74D2182A9B658A771C81210, and its guard at nonce 27,
 * 0xEA326913e4CC1ff1C1d61e766Cc28853d4ecaC14.
 * Deployed already (the plan's arc-mainnet.pqVault has code): a rerun stops
 * before it reads a key. GLOAM_ALLOW_REDEPLOY=1 is only for a second vault on purpose.
 *
 *   source arc-mainnet-env.sh vault    # the verifiers, the plan and the key read hidden
 *   forge script script/DeployArcMainnet.s.sol:DeployArcMainnet --rpc-url $RPC_URL            # dry run
 *   forge script script/DeployArcMainnet.s.sol:DeployArcMainnet --rpc-url $RPC_URL --broadcast --slow
 *
 * After: the memo board, GloamProofStage, the Safe's acceptController() on the
 * guard, then arc-mainnet-after-deploy.sh reads it all back and writes the pool
 * and its block into packages/sdk/src/arc.ts.
 */
contract DeployArcMainnet is PQVaultDeploy {
    /// @notice Arc mainnet.
    uint256 public constant ARC_MAINNET = 5042;

    /// @notice USDC's ERC-20 view on Arc: 6 decimals over the native balance.
    address public constant USDC = 0x3600000000000000000000000000000000000000;

    /// @notice The plan's key in deployments/pq-plan.json.
    string public constant KEY = "arc-mainnet";

    function run() external {
        require(block.chainid == ARC_MAINNET, "wrong chain for this script");
        _checkArcPlan(_plan(KEY));
        _run(KEY);
    }

    /// @dev Arc's guard: no sweepStrayNative, since the native coin is the USDC that backs the notes.
    function _newGuard(address pool, address controller) internal virtual override returns (address) {
        return address(new VaultOwnerGuardArc(pool, controller));
    }

    /**
     * @dev Arc's plan, before anything is simulated: no old vault, USDC through its
     *      ERC-20 and nothing else, listed once, with a per-deposit limit of at least
     *      one whole USDC, and the mainnet fee to the treasury. The native coin
     *      (address(0)) is refused with its own reason.
     */
    function _checkArcPlan(Plan memory p) internal view {
        require(p.chainId == ARC_MAINNET, "the plan's arc-mainnet is not chain 5042");
        require(p.oldVault == address(0), "Arc has no old vault: the plan must name none");
        for (uint256 i = 0; i < p.assets.length; i++) {
            require(
                p.assets[i] != address(0),
                "the native coin is USDC itself on Arc: list it through the ERC-20 0x3600...0000 only"
            );
        }
        require(p.assets.length == 1, "the plan must list USDC alone on Arc");
        require(p.assets[0] == USDC, "the plan lists a token that is not USDC");
        require(USDC.code.length > 0, "USDC has no code here");
        uint8 dec = IERC20Meta(USDC).decimals();
        require(dec == 6, "USDC's ERC-20 on Arc should have 6 decimals");
        require(
            p.perDeposit[0] >= 10 ** uint256(dec),
            "a per-deposit limit is under one whole USDC: limits must be in 6 decimals"
        );
        require(p.feeBps == 50 && p.feeRecipient == p.treasury, "Arc takes the mainnet fee: 0.5% to the treasury");
    }

    /// @dev The shared read-back, then Arc's own: no native listing, and a guard with no sweep.
    function _check(Plan memory p, Verifiers memory v, Deployed memory d, address deployer)
        internal
        view
        virtual
        override
    {
        super._check(p, v, d, deployer);
        _checkArcOwn(address(d.pool), address(d.guard));
    }

    /// @dev Arc's own read-back: the native coin unlisted, and a guard whose code cannot sweep.
    function _checkArcOwn(address pool, address guard) internal view {
        (uint128 per, uint128 total) = ShieldPoolPayments(payable(pool)).depositLimit(address(0));
        require(per == 0 && total == 0, "the native coin is listed: on Arc it is the same USDC");
        require(
            !_hasSelector(guard.code, bytes4(keccak256("sweepStrayNative(address)"))),
            "the guard's code has sweepStrayNative: it is not VaultOwnerGuardArc"
        );
    }

    /// @dev Whether `code` pushes `sel` as a PUSH4 (how the dispatcher compares a selector).
    function _hasSelector(bytes memory code, bytes4 sel) internal pure returns (bool) {
        for (uint256 i = 0; i + 4 < code.length; i++) {
            if (
                code[i] == 0x63 && code[i + 1] == sel[0] && code[i + 2] == sel[1] && code[i + 3] == sel[2]
                    && code[i + 4] == sel[3]
            ) return true;
        }
        return false;
    }
}
