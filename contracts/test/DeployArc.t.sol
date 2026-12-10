// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {ShieldPoolCore} from "../src/ShieldPoolCore.sol";
import {ShieldPoolPayments} from "../src/ShieldPoolPayments.sol";
import {VaultOwnerGuard} from "../src/VaultOwnerGuard.sol";
import {VaultOwnerGuardArc} from "../src/VaultOwnerGuardArc.sol";
import {DualProofVerifier} from "../src/verifiers/DualProofVerifier.sol";
import {PQInputCheck} from "../src/pq/PQInputCheck.sol";
import {PQVaultDeploy} from "../script/PQVaultDeploy.sol";
import {DeployArcMainnet} from "../script/DeployArcMainnet.s.sol";
import {DeployPQVerifiers} from "../script/DeployPQVerifiers.s.sol";
import {DeployGloamPayMemo} from "../script/DeployGloamPayMemo.s.sol";
import {DeployProofStage} from "../script/DeployProofStage.s.sol";
import {CheckPQVault} from "../script/CheckPQVault.s.sol";
import {ControllerWallet} from "./DeployElysium.t.sol";
import {DecimalsToken} from "./DeployBnb.t.sol";

/**
 * The Arc deploy (DEPLOY-ARC.md), run in a local EVM from the planned deployer
 * 0xec99...6b60 at nonce 0 with no key: PoseidonT3, then the real
 * script/DeployPQVerifiers.s.sol, then the real script/DeployArcMainnet.s.sol with
 * the settings in deployments/pq-plan.json (arc-mainnet), the memo board and
 * GloamProofStage, then the Safe's acceptController(). Arc is born post-quantum: no
 * old vault, no move router. Every contract must land at the address the plan
 * names (arc-mainnet.plan), the vault's code byte for byte the other chains'.
 *
 * The scripts run as written, with one difference: they read the circuit check from
 * pq-core's sample output (test/fixtures/pq/check-circuits.sample.txt, the same
 * lines check-circuits.sh --recompile prints for these circuits) instead of the
 * gitignored contracts/pq-circuits-check.txt, which the real deploy needs.
 *
 * Arc's own hazard is checked here too: USDC is Arc's gas coin, so the vault's
 * native balance is the USDC that backs its notes. The vault's sweepStrayNative
 * counts only native deposits as backed. Under VaultOwnerGuard its controller
 * could take all of it; under VaultOwnerGuardArc nobody can call it at all, and
 * the deploy's read-back refuses a guard whose code has it.
 *
 * Like Elysium's and BNB Chain's, these steps run inside DeployBaseTest's one
 * deploy test: DEPLOYER and the verifier addresses travel in process env vars
 * that tests side by side would overwrite.
 */
abstract contract ArcDeploySteps is Test {
    using stdJson for string;

    uint256 constant ARC_ID = 5042;
    address constant A_DEPLOYER = 0xec9993765e249e8e9DC677B7BCB61F78b31c6b60;
    address constant A_TREASURY = 0xB3900ac9350903218e4c7597bAb0f008F01B30B8;
    address constant A_SAFE = 0x8E74b2b85b40f36771f92392b42BBaeacDC75507;
    /// USDC's ERC-20 view on Arc (Circle's FiatToken proxy), 6 decimals.
    address constant A_USDC = 0x3600000000000000000000000000000000000000;
    uint128 constant A_MAX = type(uint128).max;
    /// The vault's runtime code on every chain (old and post-quantum vaults alike).
    bytes32 constant A_POOL_CODE = 0x6c08d853f894304930eb234dac17256cdbe0bf1141c3c0df2ef61690603c629d;
    bytes32 constant A_MEMO_CODE = 0xf24e84ff514b7b8e3eba03c4b7ac70bbeb8b799b5fd3006d552a34362cf5edae;

    function _arcSteps() internal {
        uint256 snap = vm.snapshotState();
        _arcRefusals();
        vm.revertToState(snap);
        snap = vm.snapshotState();
        _arcDeploy();
        vm.revertToState(snap);
        _arcEnvClear();
    }

    /// Where the plan says each contract lands (deployments/pq-plan.json, arc-mainnet.plan).
    function _arcPlanned(string memory name) internal view returns (address) {
        return vm.readFile("deployments/pq-plan.json").readAddress(string.concat(".networks.arc-mainnet.plan.", name));
    }

    /// Arc as the scripts see it: chain 5042, USDC's ERC-20 with 6 decimals, the planned deployer, no key.
    function _arcChain() internal {
        vm.chainId(ARC_ID);
        vm.etch(A_USDC, address(new DecimalsToken(6, "USDC")).code);
        vm.setEnv("DEPLOYER", vm.toString(A_DEPLOYER));
        vm.setEnv("DEPLOYER_PK", "");
        vm.setEnv("GLOAM_ALLOW_REDEPLOY", "0");
    }

    function _arcEnvClear() internal {
        vm.setEnv("DEPLOYER", "");
        vm.setEnv("PQ_SHIELD_VERIFIER", "");
        vm.setEnv("PQ_UNSHIELD_VERIFIER", "");
        vm.setEnv("PQ_TRANSFER_VERIFIER", "");
    }

    /// The runbook's PoseidonT3 step: the deployer's first transaction.
    function _arcPoseidon() internal returns (address poseidon) {
        assertEq(vm.getNonce(A_DEPLOYER), 0, "a fresh deployer");
        bytes memory bytecode = vm.readFile("test/fixtures/Poseidon2.json").readBytes(".bytecode");
        vm.prank(A_DEPLOYER);
        assembly {
            poseidon := create(0, add(bytecode, 0x20), mload(bytecode))
        }
        assertEq(poseidon, _arcPlanned("PoseidonT3"), "PoseidonT3 where the plan says");
    }

    /// Every plan the script must refuse before it simulates anything, and the run's own stops.
    function _arcRefusals() internal {
        _arcChain();
        ArcDeployHarness h = new ArcDeployHarness();
        PQVaultDeploy.Plan memory p = h.plan();
        h.checkArcPlan(p);
        assertEq(p.oldVault, address(0), "no old vault");
        assertEq(p.assets.length, 1, "USDC alone");
        assertEq(p.assets[0], A_USDC, "USDC through its ERC-20");
        assertEq(p.controller, A_SAFE, "the Gloam Owner Safe runs the guard");
        assertEq(p.feeBps, 50, "0.5% cash-out fee");
        assertEq(p.feeRecipient, A_TREASURY, "to the treasury");

        string memory native = "the native coin is USDC itself on Arc: list it through the ERC-20 0x3600...0000 only";
        PQVaultDeploy.Plan memory q = h.plan();
        q.assets[0] = address(0);
        vm.expectRevert(bytes(native));
        h.checkArcPlan(q);
        // next to the ERC-20 too
        q = _arcWithSecond(h.plan(), address(0));
        vm.expectRevert(bytes(native));
        h.checkArcPlan(q);

        address eurc = address(new DecimalsToken(6, "EURC"));
        q = _arcWithSecond(h.plan(), eurc);
        vm.expectRevert(bytes("the plan must list USDC alone on Arc"));
        h.checkArcPlan(q);
        q = h.plan();
        q.assets[0] = eurc;
        vm.expectRevert(bytes("the plan lists a token that is not USDC"));
        h.checkArcPlan(q);

        q = h.plan();
        q.oldVault = address(0xB0B);
        vm.expectRevert(bytes("Arc has no old vault: the plan must name none"));
        h.checkArcPlan(q);

        // a limit written in the native coin's thinking, or a dust cap: under one whole USDC
        q = h.plan();
        q.perDeposit[0] = 999_999;
        vm.expectRevert(bytes("a per-deposit limit is under one whole USDC: limits must be in 6 decimals"));
        h.checkArcPlan(q);

        q = h.plan();
        q.feeBps = 0;
        vm.expectRevert(bytes("Arc takes the mainnet fee: 0.5% to the treasury"));
        h.checkArcPlan(q);
        q = h.plan();
        q.feeRecipient = address(0xFEE);
        vm.expectRevert(bytes("Arc takes the mainnet fee: 0.5% to the treasury"));
        h.checkArcPlan(q);

        // Something else at USDC's address.
        vm.etch(A_USDC, address(new DecimalsToken(18, "USDC")).code);
        vm.expectRevert(bytes("USDC's ERC-20 on Arc should have 6 decimals"));
        h.checkArcPlan(p);
        vm.etch(A_USDC, "");
        vm.expectRevert(bytes("USDC has no code here"));
        h.checkArcPlan(p);
        vm.etch(A_USDC, address(new DecimalsToken(6, "USDC")).code);

        // The run, in the runbook's order: no PoseidonT3 yet, then no Safe yet.
        vm.expectRevert(bytes("the plan's PoseidonT3 has no code on this chain"));
        h.run();
        _arcPoseidon();
        vm.expectRevert(bytes("the plan's controller has no code but is not marked EOA: replay the Safe first"));
        h.run();
        assertEq(vm.getNonce(A_DEPLOYER), 1, "nothing sent past PoseidonT3");
    }

    function _arcWithSecond(PQVaultDeploy.Plan memory p, address second)
        internal
        pure
        returns (PQVaultDeploy.Plan memory)
    {
        address[] memory assets = new address[](2);
        uint128[] memory per = new uint128[](2);
        uint128[] memory total = new uint128[](2);
        assets[0] = p.assets[0];
        per[0] = p.perDeposit[0];
        total[0] = p.total[0];
        assets[1] = second;
        per[1] = A_MAX;
        total[1] = A_MAX;
        p.assets = assets;
        p.perDeposit = per;
        p.total = total;
        return p;
    }

    /**
     * The plan's address table follows the chain's rule: every transaction the deployer
     * sends, a create or a call, takes one nonce. PoseidonT3 at 0; DeployPQVerifiers'
     * 17 transactions at 1 to 17 (the PQDataStore, each circuit's data contracts of
     * 24,544 bytes written through it, then that circuit's verifier: shield, unshield,
     * transfer); DeployArcMainnet's 14 at 18 to 31 (three input checks, the
     * DualProofVerifier, the vault, four settings, the guard, transferOwnership,
     * endSetup, acceptVaultOwnership, transferController); the memo board at 32.
     * (A forge test counts creates only, so the run below lands elsewhere; the fork
     * rehearsal, arc-mainnet-rehearsal.sh, sends real transactions and checks every
     * planned address.)
     */
    function _arcPlanTable() internal view {
        uint256 shieldChunks = _arcChunks("shield");
        uint256 unshieldChunks = _arcChunks("unshield");
        uint256 transferChunks = _arcChunks("transfer");
        assertEq(shieldChunks + unshieldChunks + transferChunks, 13, "13 data contracts");
        uint256 store = 1;
        uint256 vShield = store + shieldChunks + 1;
        uint256 vUnshield = vShield + unshieldChunks + 1;
        uint256 vTransfer = vUnshield + transferChunks + 1;
        assertEq(vTransfer, 17, "the verifiers end at nonce 17");
        uint256 first = vTransfer + 1;
        string[12] memory names = [
            "PoseidonT3",
            "PQDataStore",
            "PQShieldVerifier",
            "PQUnshieldVerifier",
            "PQTransferVerifier",
            "PQInputCheckShield",
            "PQInputCheckUnshield",
            "PQInputCheckTransfer",
            "DualProofVerifier",
            "ShieldPoolPayments",
            "VaultOwnerGuardArc",
            "GloamPayMemo"
        ];
        // the vault's 14: checks +0..+2, dual +3, vault +4, four settings +5..+8, guard +9, four handover calls +10..+13
        uint256[12] memory nonces =
            [uint256(0), store, vShield, vUnshield, vTransfer, first, first + 1, first + 2, first + 3, first + 4, first + 9, first + 14];
        for (uint256 i = 0; i < names.length; i++) {
            assertEq(
                _arcPlanned(names[i]),
                vm.computeCreateAddress(A_DEPLOYER, nonces[i]),
                string.concat(names[i], ": the plan's address is not the deployer's nonce ", vm.toString(nonces[i]))
            );
        }
        assertEq(nonces[9], 22, "the vault at nonce 22");
        assertEq(nonces[10], 27, "the guard at nonce 27");
        assertEq(nonces[11], 32, "the memo board at nonce 32");
    }

    function _arcChunks(string memory circuit) internal view returns (uint256) {
        uint256 n = vm.readFileBinary(string.concat("test/fixtures/pq/", circuit, ".pqc")).length;
        return (n + 24_543) / 24_544;
    }

    /// The runbook as written, from the planned deployer at nonce 0.
    function _arcDeploy() internal {
        _arcPlanTable();
        _arcChain();
        _arcPoseidon();
        // The Safe replayed on Arc (step 1): a stand-in at its address that sends what it is given.
        vm.etch(A_SAFE, address(new ControllerWallet()).code);

        // The verifiers (in a forge test only creates take a nonce: the store, then the three verifiers).
        uint256 n = vm.getNonce(A_DEPLOYER);
        new ArcVerifiersHarness().run();
        assertEq(vm.getNonce(A_DEPLOYER), n + 4, "the store and three verifiers");
        address vShield = vm.computeCreateAddress(A_DEPLOYER, n + 1);
        address vUnshield = vm.computeCreateAddress(A_DEPLOYER, n + 2);
        address vTransfer = vm.computeCreateAddress(A_DEPLOYER, n + 3);
        vm.setEnv("PQ_SHIELD_VERIFIER", vm.toString(vShield));
        vm.setEnv("PQ_UNSHIELD_VERIFIER", vm.toString(vUnshield));
        vm.setEnv("PQ_TRANSFER_VERIFIER", vm.toString(vTransfer));

        // The vault (creates: three checks, the DualProofVerifier, the vault, the guard).
        n = vm.getNonce(A_DEPLOYER);
        new ArcDeployHarness().run();
        assertEq(vm.getNonce(A_DEPLOYER), n + 6, "six contracts, no move router");
        ShieldPoolPayments pool = ShieldPoolPayments(payable(vm.computeCreateAddress(A_DEPLOYER, n + 4)));
        _checkArcPool(pool, n, vShield, vUnshield, vTransfer);

        VaultOwnerGuardArc guard = VaultOwnerGuardArc(vm.computeCreateAddress(A_DEPLOYER, n + 5));
        assertEq(pool.owner(), address(guard), "the guard owns the vault");
        assertEq(
            keccak256(address(guard).code),
            keccak256(address(new VaultOwnerGuardArc(address(pool), A_DEPLOYER)).code),
            "the owner is VaultOwnerGuardArc"
        );
        assertEq(address(guard.vault()), address(pool), "the guard names this vault");
        assertEq(guard.controller(), A_DEPLOYER, "the deployer runs it until the Safe accepts");
        assertEq(guard.pendingController(), A_SAFE, "the Safe is offered the guard");

        // The memo board, the deployer's next contract, the same code as on every chain.
        address memo = vm.computeCreateAddress(A_DEPLOYER, vm.getNonce(A_DEPLOYER));
        new DeployGloamPayMemo().run();
        assertEq(keccak256(memo.code), A_MEMO_CODE, "the board's code, as on every chain");

        // GloamProofStage through the CREATE2 deployer: the address the plan names, as on every chain.
        address stage = new DeployProofStage().run();
        assertEq(stage, _arcPlanned("GloamProofStage"), "GloamProofStage where it is on every chain");
        assertGt(stage.code.length, 0, "GloamProofStage deployed");

        // The Safe accepts (data 0x9bc21c0c); the deployer is out.
        assertEq(abi.encodeCall(VaultOwnerGuardArc.acceptController, ()), hex"9bc21c0c", "acceptController()'s calldata");
        ControllerWallet(A_SAFE).exec(address(guard), hex"9bc21c0c");
        assertEq(guard.controller(), A_SAFE);
        assertEq(guard.pendingController(), address(0));

        _checkArcGuardHolds(pool, guard);
        _arcStockGuard(pool);

        // The after-deploy read-back's proof check (script/CheckPQVault.s.sol) passes on it.
        new CheckPQVault().check(address(pool));
    }

    /// `n`: the deployer's nonce when the vault deploy started (its first create).
    function _checkArcPool(ShieldPoolPayments pool, uint256 n, address vShield, address vUnshield, address vTransfer)
        internal
        view
    {
        assertGt(address(pool).code.length, 0, "the vault has code");
        assertEq(keccak256(address(pool).code), A_POOL_CODE, "vault code = every other chain's");
        assertEq(address(pool.poseidon2()), _arcPlanned("PoseidonT3"));
        DualProofVerifier dual = DualProofVerifier(address(pool.verifier()));
        assertEq(address(dual), vm.computeCreateAddress(A_DEPLOYER, n + 3), "the deploy's DualProofVerifier");
        PQInputCheck s = PQInputCheck(address(pool.shieldVerifier()));
        PQInputCheck u = PQInputCheck(address(dual.unshieldVerifier()));
        PQInputCheck t = PQInputCheck(address(dual.transferVerifier()));
        assertEq(address(s), vm.computeCreateAddress(A_DEPLOYER, n), "the deploy's shield check");
        assertEq(address(u), vm.computeCreateAddress(A_DEPLOYER, n + 1), "the deploy's unshield check");
        assertEq(address(t), vm.computeCreateAddress(A_DEPLOYER, n + 2), "the deploy's transfer check");
        assertEq(address(s.inner()), vShield, "the shield check wraps PQShieldVerifier");
        assertEq(address(u.inner()), vUnshield, "the unshield check wraps PQUnshieldVerifier");
        assertEq(address(t.inner()), vTransfer, "the transfer check wraps PQTransferVerifier");
        assertEq(s.inputCount(), 3);
        assertEq(u.inputCount(), 5);
        assertEq(t.inputCount(), 4);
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
    }

    /// Nobody can swap a proof checker, move the vault or sweep its native balance; the Safe can still run limits.
    function _checkArcGuardHolds(ShieldPoolPayments pool, VaultOwnerGuardArc guard) internal {
        // On Arc the vault's native balance is its USDC. Stand in for it here.
        vm.deal(address(pool), 1_000_000e18);
        address[3] memory callers = [A_DEPLOYER, A_SAFE, address(0xCAFE)];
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
        ControllerWallet(A_SAFE).exec(address(guard), abi.encodeWithSignature("sweepStrayNative(address)", A_SAFE));
        assertEq(address(pool).balance, 1_000_000e18, "the vault's native balance is untouched");

        bytes memory setVerifier = abi.encodeCall(ShieldPoolCore.setVerifier, (address(0xBAD)));
        vm.expectRevert(VaultOwnerGuardArc.ChangeNotAllowed.selector);
        ControllerWallet(A_SAFE).exec(address(guard), abi.encodeCall(VaultOwnerGuardArc.queueChange, (setVerifier)));

        // An incident: the Safe closes USDC at once (no timelock to lower), and queues a reopen.
        ControllerWallet(A_SAFE).exec(
            address(guard), abi.encodeCall(VaultOwnerGuardArc.lowerDepositLimit, (A_USDC, uint128(0), uint128(0)))
        );
        (uint128 per,) = pool.depositLimit(A_USDC);
        assertEq(per, 0, "USDC closed at once");
        bytes memory reopen = abi.encodeCall(ShieldPoolCore.setDepositLimit, (A_USDC, A_MAX, A_MAX));
        ControllerWallet(A_SAFE).exec(address(guard), abi.encodeCall(VaultOwnerGuardArc.queueChange, (reopen)));
    }

    /// Why Arc gets its own guard: the same vault under VaultOwnerGuard lets its controller take
    /// the native balance, which on Arc is every note's USDC. The deploy's read-back refuses that guard.
    function _arcStockGuard(ShieldPoolPayments arcPool) internal {
        ArcDeployHarness h = new ArcDeployHarness();
        h.checkArcOwn(address(arcPool), arcPool.owner());

        // A second vault, the same code and the same proof checkers, under the stock guard.
        ShieldPoolPayments pool = new ShieldPoolPayments(address(arcPool.poseidon2()), address(arcPool.verifier()));
        VaultOwnerGuard guard = new VaultOwnerGuard(address(pool), address(this));
        vm.expectRevert(bytes("the guard's code has sweepStrayNative: it is not VaultOwnerGuardArc"));
        h.checkArcOwn(address(pool), address(guard));

        pool.turnOnDepositLimits();
        pool.setShieldVerifier(address(arcPool.shieldVerifier()));
        pool.transferOwnership(address(guard));
        pool.endSetup();
        guard.acceptVaultOwnership();
        vm.deal(address(pool), 1_000_000e18);
        guard.sweepStrayNative(address(0xBEEF));
        assertEq(address(pool).balance, 0, "the stock guard would empty the vault's native balance");
        assertEq(address(0xBEEF).balance, 1_000_000e18);
    }
}

/// The real Arc vault deploy, reading the circuit check from pq-core's sample output.
contract ArcDeployHarness is DeployArcMainnet {
    function _circuitCheckPath() internal pure override returns (string memory) {
        return "test/fixtures/pq/check-circuits.sample.txt";
    }

    function plan() external view returns (Plan memory) {
        return _plan(KEY);
    }

    function checkArcPlan(Plan memory p) external view {
        _checkArcPlan(p);
    }

    function checkArcOwn(address pool, address guard) external view {
        _checkArcOwn(pool, guard);
    }
}

/// The real verifiers deploy, reading the circuit check from pq-core's sample output.
contract ArcVerifiersHarness is DeployPQVerifiers {
    function _circuitCheckPath() internal pure override returns (string memory) {
        return "test/fixtures/pq/check-circuits.sample.txt";
    }
}
