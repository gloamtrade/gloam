// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// The move to the post-quantum vault on a fork of each mainnet, against the live
// old vault and its real state. Nothing is broadcast.
//
//  1. The new stack is wired by the deploy's own code (script/PQVaultDeploy.sol)
//     from deployments/pq-plan.json: the live poseidon, controller, fee and
//     limits, and stand-in hash-based checkers in place of pq-core's (strict:
//     keccak of the inputs, never always-true). The new vault's runtime code is
//     the live old vault's, byte for byte.
//  2. A note is made in the live old vault with a real deposit proof
//     (ceremony final keys, through circuits/scripts/pq-migrate-prove.mjs), its
//     path read from the fork's tree, and a real cash-out proof made to the
//     move's escrow.
//  3. A copier of that proof can't take it: not through the router with another
//     note, not straight from the old vault, and sending the cash out alone
//     leaves the money for the owner's move.
//  4. The move lands: old note spent, the old vault keeps its fee, the new vault
//     holds the rest under the fresh note, the router holds nothing, and the
//     note cashes out of the new vault.
//  5. The fee calls in test/fixtures/pq-fee-calls.json run as the guard's real
//     controller (through the Safe's own code where it is a Safe): the fee goes
//     to 0, a second note moves whole, and the fee comes back after the 3-day
//     notice.
//  6. Gas: the move's execution, its calldata, and what is left under the
//     chain's per-transaction cap for pq-core's shield check. The stand-in
//     check's own cost is measured and taken out (labelled in the log).
//
// Off by default (it reads mainnets over RPC and runs node). From contracts/:
//   PQ_FORK=1 forge test --match-path test/fork/PQMigrateFork.t.sol --ffi --no-match-test tempo -vv
//   PQ_FORK=1 forge test --match-path test/fork/PQMigrateFork.t.sol --ffi --match-test tempo --network tempo --gas-limit 8000000000 -vv
// Tempo needs --network tempo (its stablecoins are precompiles), and more gas for
// the test itself: it keeps 160 KB proofs in its own storage, which Tempo prices far
// above Ethereum (the measured move is not affected: 1.53B for the whole test there,
// 0.27B elsewhere). <NAME>_FORK_URL
// overrides each RPC (BASE, ETH, RH, TEMPO, BNB, ELY). PQ_FORK_PROOF_BYTES sets
// the stand-in proof size (default 160,000, pq-core's estimate).

import {Test, console2} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {ShieldPoolPayments} from "../../src/ShieldPoolPayments.sol";
import {ShieldPoolCore} from "../../src/ShieldPoolCore.sol";
import {VaultOwnerGuard} from "../../src/VaultOwnerGuard.sol";
import {GloamVaultMigrate} from "../../src/pq/GloamVaultMigrate.sol";
import {PQVaultDeploy} from "../../script/PQVaultDeploy.sol";
import {PQWireHarness} from "../pq/PQBase.sol";
import {StandInPQVerifier} from "../pq/StandInPQVerifier.sol";

interface ISafeModule {
    function execTransactionFromModule(address to, uint256 value, bytes calldata data, uint8 operation)
        external
        returns (bool);
}

interface IERC20Fork {
    function balanceOf(address) external view returns (uint256);
}

contract GasProbe {
    function touch() external payable {} // a CALL that does almost nothing
}

contract PQMigrateForkTest is Test {
    using stdJson for string;

    uint256 constant R = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    address constant NATIVE = address(0);
    address constant SAFE = 0x8E74b2b85b40f36771f92392b42BBaeacDC75507;
    address constant SENTINEL = address(1);
    uint256 constant DEPTH = 20;
    // ShieldPoolPayments storage (forge inspect ShieldPoolPayments storageLayout):
    // tree at slot 4 = nextIndex, 5 = currentRoot, 6..25 = filledSubtrees, 26..45 = zeros
    uint256 constant SLOT_NEXT = 4;
    uint256 constant SLOT_ROOT = 5;
    uint256 constant SLOT_FILLED = 6;
    uint256 constant SLOT_ZEROS = 26;

    // Tokens
    address constant BASE_USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant ETH_USDT = 0xdAC17F958D2ee523a2206206994597C13D831ec7;
    address constant BNB_USDT = 0x55d398326f99059fF775485246999027B3197955;
    address constant RH_WETH = 0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73;
    address constant ELY_USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;
    address constant TEMPO_PATHUSD = 0x20C0000000000000000000000000000000000000;

    string fees;
    uint256 proofBytes;

    // the chain under test
    string key;
    uint256 txCap;
    bool fundFromVault;
    PQVaultDeploy.Plan p;
    ShieldPoolPayments old;
    VaultOwnerGuard oldGuard;
    PQVaultDeploy.Deployed d;
    GloamVaultMigrate router;
    StandInPQVerifier sv;
    StandInPQVerifier uv;
    StandInPQVerifier tv;

    // the note being moved
    uint256 secret;
    address asset;
    uint256 amount;
    uint256 leaf;
    bytes32 oldCommitment;
    uint256[DEPTH] sibs;
    bytes32 newCommitment;
    uint256 amountOut;
    address escrow;
    GloamVaultMigrate.Spend spend;
    GloamVaultMigrate.Deposit dep;

    address payer = makeAddr("payer");
    address relayer = makeAddr("relayer");
    address thief = makeAddr("thief");
    address recipient = makeAddr("recipient");

    function setUp() public {
        if (!vm.envOr("PQ_FORK", false)) {
            vm.skip(true);
            return;
        }
        fees = vm.readFile("test/fixtures/pq-fee-calls.json");
        proofBytes = vm.envOr("PQ_FORK_PROOF_BYTES", uint256(160_000));
    }

    // ───────────────────────────────────────────────────────────── each mainnet

    function test_fork_base() public {
        _chain("base-mainnet", "BASE_FORK_URL", "https://base-rpc.publicnode.com", 16_777_216, false);
        _moveWithChecks(BASE_USDC, 25e6);
        _feeOffMoveWholeAndRestore(NATIVE, 0.01 ether);
    }

    function test_fork_ethereum() public {
        _chain("ethereum-mainnet", "ETH_FORK_URL", "https://ethereum-rpc.publicnode.com", 16_777_216, false);
        _moveWithChecks(ETH_USDT, 25e6); // USDT: no return values, allowance reset to 0
        _feeOffMoveWholeAndRestore(NATIVE, 0.01 ether);
    }

    function test_fork_robinhood() public {
        _chain("robinhood-mainnet", "RH_FORK_URL", "https://rpc.mainnet.chain.robinhood.com", 32_000_000, false);
        _moveWithChecks(NATIVE, 0.01 ether);
        _feeOffMoveWholeAndRestore(RH_WETH, 0.01 ether);
    }

    function test_fork_bnb() public {
        _chain("bnb-mainnet", "BNB_FORK_URL", "https://bsc-rpc.publicnode.com", 16_777_216, false);
        _moveWithChecks(BNB_USDT, 25e18);
        _feeOffMoveWholeAndRestore(NATIVE, 0.01 ether);
    }

    function test_fork_elysium() public {
        _chain("elysium-mainnet", "ELY_FORK_URL", "https://rpc.elysium.kinetiq.xyz", 32_000_000, false);
        _moveWithChecks(ELY_USDC, 25e6);
        _feeOffMoveWholeAndRestore(NATIVE, 0.01 ether);
    }

    /// Run with --network tempo. pathUSD is a TIP-20 precompile; the payer is
    /// funded from the vault's own balance on the fork (deal can't write it).
    function test_fork_tempo() public {
        _chain("tempo-mainnet", "TEMPO_FORK_URL", "https://rpc.tempo.xyz", 30_000_000, true);
        _moveWithChecks(TEMPO_PATHUSD, 0.5e6);
        _feeOffMoveWholeAndRestore(TEMPO_PATHUSD, 0.5e6);
    }

    // ───────────────────────────────────────────────────────────── the stack

    function _chain(string memory k, string memory env, string memory dflt, uint256 cap, bool fromVault) internal {
        key = k;
        txCap = cap;
        fundFromVault = fromVault;
        vm.createSelectFork(vm.envOr(env, dflt));

        PQWireHarness harness = new PQWireHarness();
        p = harness.plan(k);
        assertEq(block.chainid, p.chainId, "the fork is the plan's chain");
        old = ShieldPoolPayments(payable(p.oldVault));
        oldGuard = VaultOwnerGuard(_feeChain(".guard").length == 0 ? address(0) : _feeAddress(".guard"));
        assertEq(old.owner(), address(oldGuard), "the guard owns the old vault");
        assertEq(oldGuard.controller(), p.controller, "the plan names the guard's controller");
        assertEq(address(old.poseidon2()), p.poseidon2, "the plan names the old vault's poseidon");
        assertEq(old.withdrawFeeBps(), p.feeBps, "the plan has the live fee");

        // the tree's storage is where the layout says
        assertEq(uint256(vm.load(address(old), bytes32(SLOT_NEXT))), old.nextIndex(), "nextIndex slot");
        assertEq(vm.load(address(old), bytes32(SLOT_ROOT)), old.currentRoot(), "currentRoot slot");

        sv = new StandInPQVerifier("shield", proofBytes, 0, false);
        uv = new StandInPQVerifier("unshield", proofBytes, 0, false);
        tv = new StandInPQVerifier("transfer", proofBytes, 0, false);
        PQVaultDeploy.Verifiers memory v =
            PQVaultDeploy.Verifiers({shield: address(sv), unshield: address(uv), transfer: address(tv), maxProofBytes: 2 * proofBytes});
        PQVaultDeploy.Deployed memory got = harness.wire(p, v);
        d = got;
        router = got.migrator;

        assertEq(keccak256(address(d.pool).code), keccak256(address(old).code), "new vault code = live old vault code");
        assertEq(address(router.from()), address(old));
        assertEq(address(router.to()), address(d.pool));
        assertEq(d.guard.pendingController(), p.controller, "the controller is offered the new guard");
        assertEq(d.pool.owner(), address(d.guard));
        assertFalse(d.pool.setupMode());
        console2.log(k, "old vault leaves:", old.nextIndex());
    }

    // ───────────────────────────────────────────────────────────── one move

    function _moveWithChecks(address a, uint256 amt) internal {
        _oldNote(a, amt, "first");
        _prepareMove("first");

        // 3a. A copier's own note through the router: the proof pays only this move's escrow.
        uint256 snap = vm.snapshotState();
        bytes32 theirs = _field("thief note");
        GloamVaultMigrate.Deposit memory td = GloamVaultMigrate.Deposit({
            proof: sv.proofFor(_in3(uint256(theirs), amountOut, uint160(asset))),
            commitment: theirs,
            amount: amountOut
        });
        GloamVaultMigrate.Spend memory s = spend;
        vm.prank(thief);
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        router.migrate(s, td);

        // 3b. Straight from the old vault to the copier.
        vm.prank(thief);
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        old.unshield(s.proof, s.root, s.nullifier, asset, thief, amount);

        // 3c. A griefer's dust at the escrow first, then the copier sends the cash
        // out alone: it lands at the escrow once (the old vault's nullifier refuses
        // a second), the copier's own move finds nothing there, and a stranger
        // finishes the owner's move from the public calldata: the owner's note is
        // made and the dust goes to the treasury.
        uint256 dust = _dust(escrow);
        vm.prank(thief);
        old.unshield(s.proof, s.root, s.nullifier, asset, escrow, amount);
        uint256 groth16CashOut = vm.lastFrameGas().gasTotalUsed;
        assertEq(_bal(asset, escrow), amountOut + dust, "the money waits at the escrow");
        vm.prank(thief);
        vm.expectRevert(ShieldPoolCore.AlreadySpent.selector);
        old.unshield(s.proof, s.root, s.nullifier, asset, escrow, amount);
        vm.prank(thief);
        vm.expectRevert(abi.encodeWithSelector(GloamVaultMigrate.ShortArrival.selector, 0, amountOut));
        router.migrate(s, td);
        GloamVaultMigrate.Deposit memory mine = dep;
        uint256 toTreasury = _bal(asset, p.treasury);
        vm.prank(makeAddr("stranger"));
        assertEq(router.migrate(s, mine), dust, "the dust is the only surplus");
        assertEq(_bal(asset, p.treasury) - toTreasury, dust, "and it went to the treasury");
        assertTrue(d.pool.commitmentSeen(newCommitment), "the owner's note");
        assertFalse(d.pool.commitmentSeen(theirs));
        assertEq(_bal(asset, address(d.pool)), amountOut);
        assertEq(_bal(asset, address(router)), 0);
        assertEq(_bal(asset, thief), 0);
        vm.prank(thief);
        vm.expectRevert(GloamVaultMigrate.EscrowUsed.selector);
        router.migrate(s, mine);
        vm.revertToState(snap);
        console2.log("  sent-alone cash out + dust: paid once, finished by a stranger into the owner's note");

        // 4. The move.
        _land(true);
        console2.log("  old-vault cash out alone (Groth16, real proof), gas:", groth16CashOut);

        // 4. The moved note cashes out of the new vault (stand-in hash-based proof).
        bytes32 root = d.pool.currentRoot();
        bytes32 nul = _field("moved note nullifier");
        bytes memory up = uv.proofFor(_in5(uint256(root), uint256(nul), uint160(asset), amountOut, uint160(recipient)));
        uint256 fee = _fee(amountOut, d.pool.withdrawFeeBps());
        uint256 before = _bal(asset, recipient);
        vm.prank(relayer);
        d.pool.unshield(up, root, nul, asset, recipient, amountOut);
        uint256 newCashOut = vm.lastFrameGas().gasTotalUsed;
        assertEq(_bal(asset, recipient) - before, amountOut - fee, "cashed out of the new vault, less its fee");
        assertEq(d.pool.feesOwed(asset), fee);
        vm.prank(relayer);
        vm.expectRevert(ShieldPoolCore.AlreadySpent.selector);
        d.pool.unshield(up, root, nul, asset, recipient, amountOut);
        uint256 checkGas = _standInGas(uv, up, _in5(uint256(root), uint256(nul), uint160(asset), amountOut, uint160(recipient)));
        console2.log("  new-vault cash out, gas without the stand-in check:", newCashOut - checkGas);
    }

    /// The move as the relay sends it, with every balance and flag checked.
    function _land(bool logGas) internal {
        uint256 oldBal = _bal(asset, address(old));
        uint256 newBal = _bal(asset, address(d.pool));
        uint256 owed = old.feesOwed(asset);
        GloamVaultMigrate.Spend memory s = spend;
        GloamVaultMigrate.Deposit memory dd = dep;

        vm.prank(relayer);
        uint256 surplus = router.migrate(s, dd);
        uint256 used = vm.lastFrameGas().gasTotalUsed; // the router's own frame and below, as in a transaction

        assertEq(surplus, 0);
        assertTrue(old.isSpent(s.nullifier), "old note spent");
        assertTrue(d.pool.commitmentSeen(newCommitment), "new note made");
        assertEq(oldBal - _bal(asset, address(old)), amountOut, "the old vault paid out the note less its fee");
        assertEq(old.feesOwed(asset) - owed, amount - amountOut, "the old vault kept its fee");
        assertEq(_bal(asset, address(d.pool)) - newBal, amountOut, "the new vault holds the moved amount");
        assertEq(_bal(asset, address(router)), 0, "the router holds nothing");
        assertEq(escrow.code, hex"fe", "the escrow is spent");
        assertEq(d.pool.currentRoot(), _rootOf(newCommitment, d.pool.nextIndex() - 1), "the new note is in the new tree");

        vm.prank(relayer);
        vm.expectRevert(GloamVaultMigrate.EscrowUsed.selector);
        router.migrate(s, dd);

        if (!logGas) return;
        bytes memory data = abi.encodeCall(GloamVaultMigrate.migrate, (s, dd));
        (uint256 cdStd, uint256 cdFloor) = _calldataGas(data);
        uint256 check = _standInGas(sv, dd.proof, _in3(uint256(newCommitment), amountOut, uint160(asset)));
        // Foundry reports a test's top-level state-changing call as a transaction:
        // 21k and the calldata are already in `used` (measured here, not assumed).
        uint256 overhead = (_topLevelCountsIntrinsic() ? used : 21_000 + cdStd + used) - check;
        uint256 floor = 21_000 + cdFloor;
        console2.log(string.concat("  ", key, " move: execution gas (stand-in check included):"), used);
        console2.log("  stand-in check gas, taken out:", check);
        console2.log("  calldata bytes / gas (standard, floor):", data.length, cdStd, cdFloor);
        console2.log("  move gas without the post-quantum check (21k + calldata + execution):", overhead);
        console2.log("  per-transaction cap / block gas limit:", txCap, block.gaslimit);
        uint256 worst = overhead > floor ? overhead : floor;
        console2.log("  room left for the post-quantum shield check:", txCap > worst ? txCap - worst : 0);
    }

    // ───────────────────────────────────────────────────────────── fee to 0, and back

    function _feeOffMoveWholeAndRestore(address a, uint256 amt) internal {
        bytes memory lower = fees.readBytes(".lower.data");
        _asController(address(oldGuard), lower);
        assertEq(old.withdrawFeeBps(), 0, "fee off");

        _oldNote(a, amt, "second");
        _prepareMove("second");
        assertEq(amountOut, amount, "with the fee off the note moves whole");
        _land(false);
        console2.log("  fee off: moved whole", amount);

        // Back to 50 bps: a public 3-day change, then executed.
        _asController(address(oldGuard), fees.readBytes(".restore.queue"));
        bytes memory execute = fees.readBytes(".restore.execute");
        vm.prank(p.controller);
        (bool early,) = address(oldGuard).call(execute);
        assertFalse(early, "not before the notice ends");
        vm.warp(block.timestamp + fees.readUint(".restore.delaySeconds"));
        _asController(address(oldGuard), fees.readBytes(".restore.execute"));
        assertEq(old.withdrawFeeBps(), 50, "fee restored");
        assertEq(old.feeRecipient(), p.treasury);
    }

    /// One call as the guard's real controller: on a Safe through the Safe's own
    /// code (this test enabled as a module on the fork only), else pranked.
    function _asController(address to, bytes memory data) internal {
        if (p.controller == SAFE) {
            _enableTestModule();
            bool ok = ISafeModule(SAFE).execTransactionFromModule(to, 0, data, 0);
            assertTrue(ok, "the Safe call ran");
        } else {
            vm.prank(p.controller);
            (bool ok,) = to.call(data);
            assertTrue(ok, "the controller call ran");
        }
    }

    // ───────────────────────────────────────────────────────────── notes and proofs

    function _oldNote(address a, uint256 amt, string memory label) internal {
        asset = a;
        amount = amt;
        secret = uint256(keccak256(abi.encode("pq fork note", block.chainid, a, label))) % R;
        (uint128 per, uint128 total) = old.depositLimit(a);
        assertTrue(amt <= per && old.deposited(a) + amt <= total, "the old vault takes this deposit");

        bytes memory out = _ffi3("shield", vm.toString(secret), vm.toString(amt), vm.toString(a));
        (bytes32 c,, bytes memory proof) = abi.decode(out, (bytes32, bytes32, bytes));
        oldCommitment = c;
        _fund(a, amt);
        vm.prank(payer);
        old.shieldBound{value: a == NATIVE ? amt : 0}(a, amt, c, proof);
        leaf = old.nextIndex() - 1;
        for (uint256 l = 0; l < DEPTH; l++) {
            uint256 slot = ((leaf >> l) & 1) == 1 ? SLOT_FILLED + l : SLOT_ZEROS + l;
            sibs[l] = uint256(vm.load(address(old), bytes32(slot)));
        }
        assertEq(_rootOf(c, leaf), old.currentRoot(), "the path read from storage hashes to the live root");
    }

    function _prepareMove(string memory label) internal {
        amountOut = router.arrivalFor(amount);
        assertEq(amountOut, amount - _fee(amount, old.withdrawFeeBps()));
        uint256 newSecret = uint256(keccak256(abi.encode("pq fork new note", block.chainid, label))) % R;
        (bytes32 c,) = abi.decode(_ffi3("commit", vm.toString(newSecret), vm.toString(amountOut), vm.toString(asset)), (bytes32, bytes32));
        newCommitment = c;
        bytes32 nul;
        escrow = router.escrowFor(_nullifierOf(), asset, amount, c, amountOut);

        string[] memory cmd = new string[](9);
        cmd[0] = "node";
        cmd[1] = "circuits/scripts/pq-migrate-prove.mjs";
        cmd[2] = "unshield";
        cmd[3] = vm.toString(secret);
        cmd[4] = vm.toString(amount);
        cmd[5] = vm.toString(asset);
        cmd[6] = vm.toString(escrow);
        cmd[7] = vm.toString(leaf);
        cmd[8] = _joinSibs();
        (bytes32 root, bytes32 n, bytes memory proof) = abi.decode(vm.ffi(cmd), (bytes32, bytes32, bytes));
        nul = n;
        assertEq(root, old.currentRoot());
        assertFalse(old.isSpent(nul));
        spend = GloamVaultMigrate.Spend({proof: proof, root: root, nullifier: nul, asset: asset, amount: amount});
        dep = GloamVaultMigrate.Deposit({
            proof: sv.proofFor(_in3(uint256(c), amountOut, uint160(asset))),
            commitment: c,
            amount: amountOut
        });
    }

    /// The old note's nullifier, from the prover (Poseidon(secret, commitment)).
    function _nullifierOf() internal returns (bytes32 n) {
        (, n) = abi.decode(_ffi3("commit", vm.toString(secret), vm.toString(amount), vm.toString(asset)), (bytes32, bytes32));
    }

    function _ffi3(string memory mode, string memory a, string memory b, string memory c) internal returns (bytes memory) {
        string[] memory cmd = new string[](6);
        cmd[0] = "node";
        cmd[1] = "circuits/scripts/pq-migrate-prove.mjs";
        cmd[2] = mode;
        cmd[3] = a;
        cmd[4] = b;
        cmd[5] = c;
        return vm.ffi(cmd);
    }

    function _joinSibs() internal view returns (string memory s) {
        for (uint256 l = 0; l < DEPTH; l++) {
            s = l == 0 ? vm.toString(sibs[l]) : string.concat(s, ",", vm.toString(sibs[l]));
        }
    }

    /// The root of `c` at `index` with the siblings read for the old note, or (for
    /// the new vault's first leaf) its zeros.
    function _rootOf(bytes32 c, uint256 index) internal view returns (bytes32) {
        bool fresh = c == newCommitment;
        address v = fresh ? address(d.pool) : address(old);
        uint256 node = uint256(c);
        for (uint256 l = 0; l < DEPTH; l++) {
            bool right = ((index >> l) & 1) == 1;
            uint256 sib = fresh
                ? uint256(vm.load(v, bytes32(right ? SLOT_FILLED + l : SLOT_ZEROS + l)))
                : sibs[l];
            node = right ? old.poseidon2().poseidon([sib, node]) : old.poseidon2().poseidon([node, sib]);
        }
        return bytes32(node);
    }

    // ───────────────────────────────────────────────────────────── helpers

    function _fund(address a, uint256 amt) internal {
        if (a == NATIVE) {
            vm.deal(payer, amt);
            return;
        }
        if (fundFromVault) {
            // fork only: the payer's tokens come from the vault's own balance, then go back in
            vm.prank(address(old));
            (bool ok,) = a.call(abi.encodeWithSignature("transfer(address,uint256)", payer, amt));
            assertTrue(ok, "funded from the vault on the fork");
        } else {
            deal(a, payer, amt);
        }
        vm.prank(payer);
        (bool ok2,) = a.call(abi.encodeWithSignature("approve(address,uint256)", address(old), amt));
        assertTrue(ok2, "approved");
    }

    /// A griefer's few units of the asset at `at` before the move.
    function _dust(address at) internal returns (uint256 dust) {
        dust = 1234;
        if (asset == NATIVE) {
            vm.deal(at, dust);
        } else if (fundFromVault) {
            vm.prank(address(old));
            (bool ok,) = asset.call(abi.encodeWithSignature("transfer(address,uint256)", at, dust));
            assertTrue(ok);
        } else {
            deal(asset, at, dust);
        }
    }

    /// Whether a test's top-level state-changing call is reported with 21k and its
    /// calldata included, as a transaction's gas is (Foundry 1.x does).
    function _topLevelCountsIntrinsic() internal returns (bool) {
        GasProbe probe = new GasProbe();
        probe.touch();
        return vm.lastFrameGas().gasTotalUsed >= 21_000;
    }

    function _standInGas(StandInPQVerifier v, bytes memory proof, uint256[] memory inputs) internal view returns (uint256 used) {
        bool ok = v.verify(proof, inputs);
        used = vm.lastFrameGas().gasTotalUsed;
        assertTrue(ok);
    }

    function _calldataGas(bytes memory data) internal pure returns (uint256 standard, uint256 floor) {
        uint256 zeros;
        for (uint256 i = 0; i < data.length; i++) {
            if (data[i] == 0) zeros++;
        }
        uint256 tokens = zeros + 4 * (data.length - zeros);
        standard = 4 * tokens; // 4 per zero byte, 16 per other byte
        floor = 10 * tokens; // EIP-7623
    }

    function _fee(uint256 amt, uint16 bps) internal pure returns (uint256) {
        return (amt / 10_000) * bps + ((amt % 10_000) * bps) / 10_000;
    }

    function _bal(address a, address who) internal view returns (uint256) {
        return a == NATIVE ? who.balance : IERC20Fork(a).balanceOf(who);
    }

    function _field(string memory label) internal pure returns (bytes32) {
        return bytes32(uint256(keccak256(bytes(label))) % R);
    }

    function _in3(uint256 a, uint256 b, uint256 c) internal pure returns (uint256[] memory x) {
        x = new uint256[](3);
        (x[0], x[1], x[2]) = (a, b, c);
    }

    function _in5(uint256 a, uint256 b, uint256 c, uint256 e, uint256 f) internal pure returns (uint256[] memory x) {
        x = new uint256[](5);
        (x[0], x[1], x[2], x[3], x[4]) = (a, b, c, e, f);
    }

    function _feeChain(string memory field) internal view returns (bytes memory out) {
        for (uint256 i = 0; ; i++) {
            string memory c = string.concat(".chains[", vm.toString(i), "]");
            if (!vm.keyExistsJson(fees, c)) return "";
            if (keccak256(bytes(fees.readString(string.concat(c, ".network")))) == keccak256(bytes(key))) {
                return abi.encode(fees.readAddress(string.concat(c, field)));
            }
        }
    }

    function _feeAddress(string memory field) internal view returns (address) {
        return abi.decode(_feeChain(field), (address));
    }

    /// Fork only: make this test contract a module of the Safe (modules is slot 1,
    /// a linked list from SENTINEL), so a call runs through the Safe's own code
    /// without its owners' signatures.
    function _enableTestModule() internal {
        bytes32 mine = keccak256(abi.encode(address(this), uint256(1)));
        if (vm.load(SAFE, mine) != bytes32(0)) return;
        bytes32 headSlot = keccak256(abi.encode(SENTINEL, uint256(1)));
        address head = address(uint160(uint256(vm.load(SAFE, headSlot))));
        vm.store(SAFE, mine, bytes32(uint256(uint160(head))));
        vm.store(SAFE, headSlot, bytes32(uint256(uint160(address(this)))));
    }
}
