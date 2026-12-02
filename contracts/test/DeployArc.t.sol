// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {ShieldPoolCore} from "../src/ShieldPoolCore.sol";
import {ShieldPoolPayments} from "../src/ShieldPoolPayments.sol";
import {VaultOwnerGuard} from "../src/VaultOwnerGuard.sol";
import {VaultOwnerGuardArc} from "../src/VaultOwnerGuardArc.sol";
import {DeployArcMainnet} from "../script/DeployArcMainnet.s.sol";
import {DeployGloamPayMemo} from "../script/DeployGloamPayMemo.s.sol";
import {KeyCheckProofs} from "../script/KeyCheckProofs.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {ControllerWallet} from "./DeployElysium.t.sol";
import {DecimalsToken} from "./DeployBnb.t.sol";

/**
 * The Arc deploy (DEPLOY-ARC.md), run in a local EVM from the planned deployer
 * 0xec99...6b60 at nonce 0 with no key, with the settings arc-mainnet-env.sh
 * writes: USDC through its ERC-20 0x3600...0000 (6 decimals) with no limit and
 * nothing else, the 0.5% fee to the treasury, and the vault born guarded by
 * VaultOwnerGuardArc with the Safe offered the controller seat. It lands at
 * Elysium's and BNB Chain's addresses (PoseidonT3 0x62c4...3457, vault
 * 0x89d3...2164), byte for byte the same vault code.
 *
 * Arc's own hazard is checked here too: USDC is Arc's gas coin, so the vault's
 * native balance is the USDC that backs its notes. The vault's sweepStrayNative
 * counts only native deposits as backed. Under VaultOwnerGuard its controller
 * could take all of it; under VaultOwnerGuardArc nobody can call it at all.
 *
 * Like Elysium's and BNB Chain's, these steps run inside DeployBaseTest's one
 * deploy test: the settings travel in process env vars that tests side by side
 * would overwrite.
 */
abstract contract ArcDeploySteps is Test {
    using stdJson for string;

    uint256 constant ARC_ID = 5042;
    address constant A_DEPLOYER = 0xec9993765e249e8e9DC677B7BCB61F78b31c6b60;
    address constant A_TREASURY = 0xB3900ac9350903218e4c7597bAb0f008F01B30B8;
    address constant A_OWNER = 0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8;
    address constant A_SAFE = 0x8E74b2b85b40f36771f92392b42BBaeacDC75507;
    /// USDC's ERC-20 view on Arc (Circle's FiatToken proxy), 6 decimals.
    address constant A_USDC = 0x3600000000000000000000000000000000000000;
    /// Where the planned deployer's contracts land: the same as on Elysium and BNB Chain.
    address constant A_POSEIDON = 0x62c435CE6886fa91e3b0e91500c6dC9219723457;
    address constant A_POOL = 0x89d3042390204f57b8b4F8949D3c2203E4002164;
    address constant A_DUAL = 0x29053A713E3a7D37053374446869a6f55858FcEf;
    address constant A_SHIELD_I = 0xAEB8cb99B3BB43eB230F9fEB7293fB5E39080016;
    uint128 constant A_MAX = type(uint128).max;

    function _arcSteps() internal {
        uint256 snap = vm.snapshotState();
        _arcRefusals();
        vm.revertToState(snap);
        snap = vm.snapshotState();
        _arcDeployToSafe();
        vm.revertToState(snap);
        snap = vm.snapshotState();
        _arcStockGuardWouldSweep();
        vm.revertToState(snap);
        _arcEnvClear();
    }

    /// arc-mainnet-env.sh's settings with its defaults, from the planned deployer, no key.
    function _arcEnv(address controller, bool controllerIsWallet) internal {
        vm.chainId(ARC_ID);
        vm.etch(A_USDC, address(new DecimalsToken(6, "USDC")).code);
        vm.setEnv("DEPLOYER", vm.toString(A_DEPLOYER));
        vm.setEnv("DEPLOYER_PK", "");
        vm.setEnv("LIMIT_ASSETS", vm.toString(A_USDC));
        string memory max = vm.toString(uint256(A_MAX));
        vm.setEnv("LIMIT_PER_DEPOSIT", max);
        vm.setEnv("LIMIT_TOTAL", max);
        vm.setEnv("WITHDRAW_FEE_BPS", "50");
        vm.setEnv("FEE_RECIPIENT", vm.toString(A_TREASURY));
        vm.setEnv("NEW_OWNER", "");
        vm.setEnv("NEW_OWNER_EOA", "0");
        vm.setEnv("GUARD_CONTROLLER", controller == address(0) ? "" : vm.toString(controller));
        vm.setEnv("GUARD_CONTROLLER_EOA", controllerIsWallet ? "1" : "0");
    }

    function _arcEnvClear() internal {
        vm.setEnv("GUARD_CONTROLLER", "");
        vm.setEnv("GUARD_CONTROLLER_EOA", "0");
        vm.setEnv("DEPLOYER", "");
    }

    /// Step 4 of the runbook: PoseidonT3 is the deployer's first transaction.
    function _arcPoseidon() internal returns (address poseidon) {
        assertEq(vm.getNonce(A_DEPLOYER), 0, "a fresh deployer");
        bytes memory bytecode = vm.readFile("test/fixtures/Poseidon2.json").readBytes(".bytecode");
        vm.prank(A_DEPLOYER);
        assembly {
            poseidon := create(0, add(bytecode, 0x20), mload(bytecode))
        }
        assertEq(poseidon, A_POSEIDON, "PoseidonT3 where it is on Elysium");
        vm.setEnv("POSEIDON2", vm.toString(poseidon));
    }

    /// Every way the script must stop before it sends anything.
    function _arcRefusals() internal {
        ControllerWallet safe = new ControllerWallet();
        _arcEnv(address(safe), false);
        _arcPoseidon();
        DeployArcMainnet s = new DeployArcMainnet();

        // Only on 5042: Arc's testnet (5042002), every Gloam chain and the local chain are refused.
        uint256[11] memory others = [uint256(5042002), 1, 4663, 4217, 8453, 99901, 56, 84532, 11155111, 99801, 31337];
        for (uint256 i = 0; i < others.length; i++) {
            vm.chainId(others[i]);
            vm.expectRevert(bytes("wrong chain for this script"));
            s.run();
        }
        vm.chainId(ARC_ID);

        // The native coin is USDC itself on Arc: never listed, alone or next to the ERC-20.
        vm.setEnv("LIMIT_ASSETS", vm.toString(address(0)));
        vm.expectRevert(bytes("the native coin is USDC itself on Arc: list it through the ERC-20 0x3600...0000 only"));
        s.run();
        string memory max = vm.toString(uint256(A_MAX));
        vm.setEnv("LIMIT_ASSETS", string.concat(vm.toString(A_USDC), ",", vm.toString(address(0))));
        vm.setEnv("LIMIT_PER_DEPOSIT", string.concat(max, ",", max));
        vm.setEnv("LIMIT_TOTAL", string.concat(max, ",", max));
        vm.expectRevert(bytes("LIMIT_ASSETS must be USDC alone on Arc"));
        s.run();

        // Any other token.
        address stray = address(new DecimalsToken(6, "EURC"));
        vm.setEnv("LIMIT_ASSETS", vm.toString(stray));
        vm.setEnv("LIMIT_PER_DEPOSIT", max);
        vm.setEnv("LIMIT_TOTAL", max);
        vm.expectRevert(bytes("LIMIT_ASSETS lists a token that is not USDC"));
        s.run();
        vm.setEnv("LIMIT_ASSETS", vm.toString(A_USDC));

        // Under one whole USDC per deposit (a 6-decimal dust cap): refused.
        vm.setEnv("LIMIT_PER_DEPOSIT", "999999");
        vm.expectRevert(bytes("a per-deposit limit is under one whole USDC: limits must be in 6 decimals"));
        s.run();
        vm.setEnv("LIMIT_PER_DEPOSIT", max);

        // The guard is the owner on this path.
        vm.setEnv("NEW_OWNER", vm.toString(A_OWNER));
        vm.expectRevert(bytes("NEW_OWNER must be unset: the guard owns this vault"));
        s.run();
        vm.setEnv("NEW_OWNER", "");

        vm.setEnv("GUARD_CONTROLLER", "");
        vm.expectRevert(bytes("set GUARD_CONTROLLER: who runs the guard (a multisig)"));
        s.run();

        // The Safe not replayed yet: its address has no code, refused unless a wallet is named on purpose.
        vm.setEnv("GUARD_CONTROLLER", vm.toString(A_SAFE));
        vm.expectRevert(
            bytes("GUARD_CONTROLLER has no code: use a multisig, or set GUARD_CONTROLLER_EOA=1 to hand it to a plain key")
        );
        s.run();

        assertEq(vm.getNonce(A_DEPLOYER), 1, "nothing sent past PoseidonT3");
    }

    /// The runbook as written: the Safe runs the guard, which cannot sweep.
    function _arcDeployToSafe() internal {
        ControllerWallet safe = new ControllerWallet();
        _arcEnv(address(safe), false);
        address poseidon = _arcPoseidon();
        new DeployArcMainnet().run();

        ShieldPoolPayments pool = ShieldPoolPayments(payable(A_POOL));
        _checkArcPool(pool, poseidon);

        VaultOwnerGuardArc guard = VaultOwnerGuardArc(pool.owner());
        assertGt(address(guard).code.length, 0, "the owner is a contract");
        assertEq(
            keccak256(address(guard).code),
            keccak256(address(new VaultOwnerGuardArc(address(pool), A_DEPLOYER)).code),
            "the owner is VaultOwnerGuardArc"
        );
        assertEq(address(guard.vault()), address(pool), "the guard names this vault");
        assertEq(guard.controller(), A_DEPLOYER, "the deployer runs it until the Safe accepts");
        assertEq(guard.pendingController(), address(safe), "the Safe is offered the guard");

        // Step 6: the memo board, the deployer's next contract, the same code as on every chain.
        address memo = vm.computeCreateAddress(A_DEPLOYER, vm.getNonce(A_DEPLOYER));
        new DeployGloamPayMemo().run();
        assertEq(keccak256(memo.code), 0xf24e84ff514b7b8e3eba03c4b7ac70bbeb8b799b5fd3006d552a34362cf5edae, "the board's code, as on every chain");

        // Step 7: the Safe accepts (data 0x9bc21c0c); the deployer is out.
        assertEq(abi.encodeCall(VaultOwnerGuardArc.acceptController, ()), hex"9bc21c0c", "acceptController()'s calldata");
        safe.exec(address(guard), hex"9bc21c0c");
        assertEq(guard.controller(), address(safe));
        assertEq(guard.pendingController(), address(0));

        _checkArcGuardHolds(pool, guard, address(safe));
    }

    function _checkArcPool(ShieldPoolPayments pool, address poseidon) internal view {
        assertGt(address(pool).code.length, 0, "the vault at Elysium's address");
        assertEq(address(pool.poseidon2()), poseidon);
        assertEq(address(pool.verifier()), A_DUAL, "DualProofVerifier at Elysium's address");
        assertEq(address(pool.shieldVerifier()), A_SHIELD_I, "shield verifier at Elysium's address");
        // Byte for byte Elysium's (and BNB Chain's) code: same source, same addresses.
        assertEq(keccak256(address(pool).code), 0x6c08d853f894304930eb234dac17256cdbe0bf1141c3c0df2ef61690603c629d, "vault code = Elysium's");
        assertEq(keccak256(A_DUAL.code), 0xa3b1c3d3f4fc9393ffdee6ab52ec8590e2d07ba230dd236ee8837d97e81e45ef, "DualProofVerifier = Elysium's");
        assertEq(keccak256(A_SHIELD_I.code), 0xabdd6484a23bcb1c26d272c7ed95c616e6a55838f0d819ca33eb4f7ff276eadb, "ShieldIVerifierFinal = Elysium's");
        assertTrue(pool.depositLimitsOn(), "limits on");
        assertFalse(pool.setupMode(), "setup ended");
        assertEq(pool.withdrawFeeBps(), 50, "0.5% cash-out fee");
        assertEq(pool.feeRecipient(), A_TREASURY, "fee to the treasury");
        (uint128 per, uint128 total) = pool.depositLimit(A_USDC);
        assertEq(per, A_MAX, "USDC: no limit per deposit");
        assertEq(total, A_MAX, "USDC: no limit in total");
        (per, total) = pool.depositLimit(address(0));
        assertEq(per, 0, "the native coin is not listed");
        assertEq(total, 0, "the native coin is not listed");
        assertEq(pool.pendingOwner(), address(0), "nobody else offered the vault");

        IVerifier dual = pool.verifier();
        IVerifier shieldI = pool.shieldVerifier();
        (bytes memory p, uint256[] memory pub) = KeyCheckProofs.shieldFinal();
        assertTrue(shieldI.verify(p, pub), "shield: final-key proof");
        (p, pub) = KeyCheckProofs.shieldDev();
        assertFalse(shieldI.verify(p, pub), "shield: dev-key proof");
        (p, pub) = KeyCheckProofs.unshieldFinal();
        assertTrue(dual.verify(p, pub), "unshield: final-key proof");
        (p, pub) = KeyCheckProofs.transferDev();
        assertFalse(dual.verify(p, pub), "transfer: dev-key proof");
    }

    /// Nobody can swap a proof checker, move the vault or sweep its native balance; the Safe can still run limits and the fee.
    function _checkArcGuardHolds(ShieldPoolPayments pool, VaultOwnerGuardArc guard, address safe) internal {
        // On Arc the vault's native balance is its USDC. Stand in for it here.
        vm.deal(address(pool), 1_000_000e18);
        address[3] memory callers = [A_DEPLOYER, safe, address(0xCAFE)];
        for (uint256 i = 0; i < callers.length; i++) {
            vm.startPrank(callers[i]);
            vm.expectRevert(ShieldPoolCore.NotOwner.selector);
            pool.sweepStrayNative(callers[i]);
            vm.expectRevert(ShieldPoolCore.NotOwner.selector);
            pool.setVerifier(address(0xBAD));
            vm.expectRevert(ShieldPoolCore.NotOwner.selector);
            pool.transferOwnership(callers[i]);
            vm.stopPrank();
        }
        // The guard has no sweepStrayNative: the call falls through to no function and reverts.
        vm.expectRevert();
        ControllerWallet(safe).exec(address(guard), abi.encodeWithSignature("sweepStrayNative(address)", safe));
        assertEq(address(pool).balance, 1_000_000e18, "the vault's native balance is untouched");

        bytes memory setVerifier = abi.encodeCall(ShieldPoolCore.setVerifier, (address(0xBAD)));
        vm.expectRevert(VaultOwnerGuardArc.ChangeNotAllowed.selector);
        ControllerWallet(safe).exec(address(guard), abi.encodeCall(VaultOwnerGuardArc.queueChange, (setVerifier)));

        // An incident: the Safe closes USDC at once (no timelock to lower), and queues a reopen.
        ControllerWallet(safe).exec(
            address(guard), abi.encodeCall(VaultOwnerGuardArc.lowerDepositLimit, (A_USDC, uint128(0), uint128(0)))
        );
        (uint128 per,) = pool.depositLimit(A_USDC);
        assertEq(per, 0, "USDC closed at once");
        bytes memory reopen = abi.encodeCall(ShieldPoolCore.setDepositLimit, (A_USDC, A_MAX, A_MAX));
        ControllerWallet(safe).exec(address(guard), abi.encodeCall(VaultOwnerGuardArc.queueChange, (reopen)));
    }

    /// Why Arc gets its own guard: the same vault under VaultOwnerGuard lets its controller take the native balance, which on Arc is every note's USDC.
    function _arcStockGuardWouldSweep() internal {
        ControllerWallet safe = new ControllerWallet();
        _arcEnv(address(safe), false);
        _arcPoseidon();
        StockGuardArc s = new StockGuardArc();
        s.run();
        ShieldPoolPayments pool = ShieldPoolPayments(payable(A_POOL));
        VaultOwnerGuard guard = VaultOwnerGuard(pool.owner());
        vm.deal(address(pool), 1_000_000e18);
        vm.prank(A_DEPLOYER);
        guard.sweepStrayNative(address(0xBEEF));
        assertEq(address(pool).balance, 0, "the stock guard would empty the vault's native balance");
        assertEq(address(0xBEEF).balance, 1_000_000e18);
    }
}

/// The Arc deploy with the stock VaultOwnerGuard, only to show the hazard VaultOwnerGuardArc removes.
contract StockGuardArc is DeployArcMainnet {
    function _newGuard(address pool, address controller) internal override returns (address) {
        return address(new VaultOwnerGuard(pool, controller));
    }
}
