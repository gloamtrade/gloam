// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ShieldPoolCore} from "../../src/ShieldPoolCore.sol";
import {ShieldPoolPayments} from "../../src/ShieldPoolPayments.sol";
import {ChangeTimelock} from "../../src/lib/ChangeTimelock.sol";
import {VaultOwnerGuard} from "../../src/VaultOwnerGuard.sol";
import {GloamVaultMigrate} from "../../src/pq/GloamVaultMigrate.sol";
import {PQBase} from "./PQBase.sol";

/// A token that calls back into the router while it moves (a hostile asset).
contract ReenterToken {
    GloamVaultMigrate public router;
    GloamVaultMigrate.Spend s;
    GloamVaultMigrate.Deposit d;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function arm(GloamVaultMigrate r, GloamVaultMigrate.Spend memory s_, GloamVaultMigrate.Deposit memory d_) external {
        router = r;
        s = s_;
        d = d_;
    }

    function mint(address to, uint256 v) external {
        balanceOf[to] += v;
    }

    function approve(address sp, uint256 v) external returns (bool) {
        allowance[msg.sender][sp] = v;
        return true;
    }

    function transfer(address to, uint256 v) external returns (bool) {
        balanceOf[msg.sender] -= v;
        balanceOf[to] += v;
        if (address(router) != address(0)) router.migrate(s, d);
        return true;
    }

    function transferFrom(address f, address to, uint256 v) external returns (bool) {
        allowance[f][msg.sender] -= v;
        balanceOf[f] -= v;
        balanceOf[to] += v;
        return true;
    }
}

/**
 * GloamVaultMigrate between a vault on the live source and the post-quantum
 * vault the deploy wires: one note out, one note in, in one call, and what a
 * copier, a front-runner or a griefer can and cannot do with the calldata.
 */
contract PQMigrateTest is PQBase {
    event Migrated(
        bytes32 indexed nullifier,
        bytes32 indexed commitment,
        address indexed asset,
        uint256 amountIn,
        uint256 amountOut,
        uint256 surplus
    );

    // ───────────────────────────────────────────────────────────── the move

    function test_moves_a_token_note_less_the_old_fee() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "note");
        bytes32 nul = _f("nul");
        Move memory m = _move(nul, address(usd), amount, "new");
        assertEq(m.d.amount, amount - (amount * 50) / 10_000, "the new note is the old one less 0.5%");

        uint256 oldDeposited = oldVault.deposited(address(usd));
        uint256 rootsBefore = ShieldPoolPayments(payable(address(nv.pool))).nextIndex();
        vm.expectEmit(true, true, true, true, address(router));
        emit Migrated(nul, m.d.commitment, address(usd), amount, m.d.amount, 0);
        vm.prank(makeAddr("relayer"));
        uint256 surplus = router.migrate(m.s, m.d);

        assertEq(surplus, 0);
        assertTrue(oldVault.isSpent(nul), "old note spent");
        assertEq(oldVault.deposited(address(usd)), oldDeposited - amount, "old vault backs the note no more");
        assertEq(oldVault.feesOwed(address(usd)), amount - m.d.amount, "the old fee is owed to the treasury");
        assertTrue(nv.pool.commitmentSeen(m.d.commitment), "new note in the new vault");
        assertEq(nv.pool.deposited(address(usd)), m.d.amount, "new vault backs the new note");
        assertEq(nv.pool.nextIndex(), rootsBefore + 1, "one leaf");
        assertEq(usd.balanceOf(address(nv.pool)), m.d.amount);
        assertEq(usd.balanceOf(address(router)), 0, "nothing stays in the router");
        assertEq(usd.balanceOf(m.escrow), 0, "nothing stays at the escrow");
        assertEq(m.escrow.code, hex"fe", "the escrow is opened, for good");
        assertEq(usd.allowance(address(router), address(nv.pool)), 0, "approval back to zero");
    }

    function test_moves_a_native_note() public {
        uint256 amount = 3 ether;
        _oldNote(NATIVE, amount, "eth");
        Move memory m = _move(_f("nul-eth"), NATIVE, amount, "new-eth");
        router.migrate(m.s, m.d);
        assertEq(nv.pool.deposited(NATIVE), m.d.amount);
        assertEq(address(nv.pool).balance, m.d.amount);
        assertEq(address(router).balance, 0);
        assertEq(m.escrow.balance, 0);
        assertEq(oldVault.feesOwed(NATIVE), amount - m.d.amount);
    }

    function test_moves_a_usdt_style_note() public {
        uint256 amount = 777e6;
        _oldNote(address(usdt), amount, "usdt");
        Move memory m = _move(_f("nul-usdt"), address(usdt), amount, "new-usdt");
        router.migrate(m.s, m.d);
        assertEq(nv.pool.deposited(address(usdt)), m.d.amount);
        assertEq(usdt.allowance(address(router), address(nv.pool)), 0);
        // a second one works too: the allowance went back to 0 in between
        _oldNote(address(usdt), amount, "usdt-2");
        Move memory m2 = _move(_f("nul-usdt-2"), address(usdt), amount, "new-usdt-2");
        router.migrate(m2.s, m2.d);
        assertEq(nv.pool.deposited(address(usdt)), 2 * m.d.amount);
    }

    function test_the_moved_note_is_spendable_in_the_new_vault() public {
        uint256 amount = 500e18;
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "moved");
        router.migrate(m.s, m.d);

        // a private send in the new vault: 1 note in, 2 out
        bytes32 root = nv.pool.currentRoot();
        bytes32 n2 = _f("moved-nul");
        bytes32[2] memory outs = [_f("pay"), _f("change")];
        nv.pool.transfer(
            pqTransferV.proofFor(_in4(uint256(root), uint256(n2), uint256(outs[0]), uint256(outs[1]))), root, n2, outs
        );
        // and a cash out of one of them, at the new vault's 0.5%
        address to = makeAddr("payee");
        root = nv.pool.currentRoot();
        bytes32 n3 = _f("pay-nul");
        uint256 out = 100e18;
        nv.pool.unshield(
            pqUnshieldV.proofFor(_in5(uint256(root), uint256(n3), uint256(uint160(address(usd))), out, uint256(uint160(to)))),
            root,
            n3,
            address(usd),
            to,
            out
        );
        assertEq(usd.balanceOf(to), out - (out * 50) / 10_000);
    }

    // ───────────────────────────────────────────────────────────── copying the calldata

    /// The calldata is in the mempool. Swapping in another new note moves the
    /// escrow, so the old vault rejects the unshield proof: nothing moves.
    function test_a_copier_cannot_redirect_the_new_note() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        bytes32 nul = _f("nul");
        Move memory m = _move(nul, address(usd), amount, "victim");

        Move memory theirs = _move(nul, address(usd), amount, "attacker");
        GloamVaultMigrate.Spend memory s = m.s; // the victim's proof
        vm.prank(attacker);
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        router.migrate(s, theirs.d);

        // another amount (keep the change themselves) or another asset: the same
        GloamVaultMigrate.Deposit memory less = _moveTo(nul, address(usd), amount, m.d.commitment, m.d.amount - 1).d;
        vm.prank(attacker);
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        router.migrate(s, less);

        GloamVaultMigrate.Spend memory other = GloamVaultMigrate.Spend(m.s.proof, m.s.root, m.s.nullifier, address(usdt), m.s.amount);
        vm.prank(attacker);
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        router.migrate(other, m.d);

        assertFalse(oldVault.isSpent(nul), "the note is still the owner's");
        router.migrate(m.s, m.d);
        assertTrue(nv.pool.commitmentSeen(m.d.commitment));
        assertFalse(nv.pool.commitmentSeen(theirs.d.commitment));
    }

    /// The unshield proof alone, sent to the old vault with another recipient, fails.
    function test_the_unshield_proof_pays_only_its_escrow() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");
        vm.prank(attacker);
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        oldVault.unshield(m.s.proof, m.s.root, m.s.nullifier, address(usd), attacker, amount);
    }

    /// Someone sends the unshield alone, to the escrow. The money waits there; the
    /// owner's move (sent again, or still pending) opens it into the owner's note.
    function test_an_unshield_sent_alone_still_ends_in_the_owners_note() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");

        vm.prank(attacker);
        oldVault.unshield(m.s.proof, m.s.root, m.s.nullifier, address(usd), m.escrow, amount);
        assertEq(usd.balanceOf(m.escrow), m.d.amount, "waiting at the escrow");
        assertEq(m.escrow.code.length, 0, "not opened");

        // the attacker cannot open it into another note
        Move memory theirs = _move(_f("nul"), address(usd), amount, "attacker");
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(GloamVaultMigrate.ShortArrival.selector, 0, theirs.d.amount));
        router.migrate(theirs.s, theirs.d);

        router.migrate(m.s, m.d);
        assertTrue(nv.pool.commitmentSeen(m.d.commitment));
        assertEq(nv.pool.deposited(address(usd)), m.d.amount);
        assertEq(usd.balanceOf(m.escrow), 0);
        assertEq(usd.balanceOf(attacker), 0);
    }

    /// The same move twice (a copier front-runs with the owner's own call): the
    /// owner's note is made once and the second call reverts, changing nothing.
    function test_the_same_move_twice_runs_once() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");
        vm.prank(attacker);
        router.migrate(m.s, m.d);
        // refused before CREATE2, whose collision would burn the sender's gas
        uint256 g = gasleft();
        vm.expectRevert(GloamVaultMigrate.EscrowUsed.selector);
        router.migrate{gas: 10_000_000}(m.s, m.d);
        assertLt(g - gasleft(), 500_000, "a cheap refusal, not the 10M sent");
        assertEq(nv.pool.deposited(address(usd)), m.d.amount);
    }

    // ───────────────────────────────────────────────────────────── a cash out sent alone

    /// A copier sends the old-vault cash out alone, to the escrow. A stranger (not
    /// the owner, not the relay) finishes the move from the public calldata, into
    /// the owner's note; the old vault's nullifier stops the escrow being paid
    /// twice, and only after the finish does the escrow count as used.
    function test_a_cash_out_sent_alone_is_finished_by_anyone_into_the_owners_note() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");

        vm.prank(attacker);
        oldVault.unshield(m.s.proof, m.s.root, m.s.nullifier, address(usd), m.escrow, amount);
        vm.prank(attacker);
        vm.expectRevert(ShieldPoolCore.AlreadySpent.selector);
        oldVault.unshield(m.s.proof, m.s.root, m.s.nullifier, address(usd), m.escrow, amount);
        assertEq(usd.balanceOf(m.escrow), m.d.amount, "paid once");

        address stranger = makeAddr("stranger");
        vm.prank(stranger);
        assertEq(router.migrate(m.s, m.d), 0);
        assertTrue(nv.pool.commitmentSeen(m.d.commitment), "the owner's note");
        assertEq(_bal(address(usd), address(nv.pool)), m.d.amount);
        assertEq(usd.balanceOf(stranger), 0);
        assertEq(usd.balanceOf(address(router)), 0);

        vm.prank(stranger);
        vm.expectRevert(GloamVaultMigrate.EscrowUsed.selector);
        router.migrate(m.s, m.d);
    }

    /// Tokens sent to the escrow address before the move go out with it, to the
    /// treasury; the move and the owner's note are the same.
    function test_token_dust_sent_to_the_escrow_first_goes_to_the_treasury() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");
        usd.mint(m.escrow, 7);
        uint256 before = usd.balanceOf(TREASURY);
        vm.prank(attacker);
        uint256 surplus = router.migrate(m.s, m.d);
        assertEq(surplus, 7);
        assertEq(usd.balanceOf(TREASURY) - before, 7);
        assertEq(nv.pool.deposited(address(usd)), m.d.amount);
        assertEq(usd.balanceOf(address(router)), 0);
    }

    /// Dust first, then the cash out sent alone, then anyone finishes.
    function test_dust_then_a_cash_out_sent_alone_still_finishes() public {
        uint256 amount = 2 ether;
        _oldNote(NATIVE, amount, "n");
        Move memory m = _move(_f("nul"), NATIVE, amount, "victim");
        vm.deal(m.escrow, 3 wei);
        vm.prank(attacker);
        oldVault.unshield(m.s.proof, m.s.root, m.s.nullifier, NATIVE, m.escrow, amount);
        assertEq(m.escrow.balance, m.d.amount + 3);
        uint256 before = TREASURY.balance;
        vm.prank(makeAddr("stranger"));
        assertEq(router.migrate(m.s, m.d), 3);
        assertEq(TREASURY.balance - before, 3);
        assertEq(nv.pool.deposited(NATIVE), m.d.amount);
        assertEq(address(router).balance, 0);
    }

    /// Native coin sent to a token move's escrow stays there (the sender's loss);
    /// the move is the same.
    function test_native_sent_to_a_token_escrow_does_not_stop_the_move() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");
        vm.deal(m.escrow, 1 ether);
        assertEq(router.migrate(m.s, m.d), 0);
        assertTrue(nv.pool.commitmentSeen(m.d.commitment));
        assertEq(address(router).balance, 0);
    }

    /// The old fee went up (3-day notice) after a cash out was sent alone, so less
    /// waits at the escrow than the new note holds. Anyone sends the shortfall to
    /// the escrow address and finishes the move.
    function test_fee_raised_after_a_cash_out_sent_alone_is_topped_up_and_finished() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");
        bytes memory call_ = abi.encodeCall(ShieldPoolCore.setWithdrawFee, (100, TREASURY));
        oldVault.queueChange(call_);
        vm.warp(block.timestamp + 3 days + 1);
        oldVault.executeChange(call_);

        vm.prank(attacker);
        oldVault.unshield(m.s.proof, m.s.root, m.s.nullifier, address(usd), m.escrow, amount);
        uint256 waiting = usd.balanceOf(m.escrow);
        assertEq(waiting, amount - amount / 100);
        vm.expectRevert(abi.encodeWithSelector(GloamVaultMigrate.ShortArrival.selector, waiting, m.d.amount));
        router.migrate(m.s, m.d);

        usd.mint(address(this), m.d.amount - waiting);
        usd.transfer(m.escrow, m.d.amount - waiting);
        assertEq(router.migrate(m.s, m.d), 0);
        assertTrue(nv.pool.commitmentSeen(m.d.commitment));
    }

    /// The asset refuses the escrow's transfer (a pause, a block): the move reverts
    /// whole, the old note stays unspent, and it goes through once the asset moves.
    function test_an_asset_that_refuses_the_escrow_reverts_the_move_whole() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");
        vm.mockCallRevert(
            address(usd), abi.encodeWithSelector(usd.transfer.selector, address(router), m.d.amount), "paused"
        );
        vm.expectRevert(GloamVaultMigrate.EscrowNotOpened.selector);
        router.migrate(m.s, m.d);
        assertFalse(oldVault.isSpent(m.s.nullifier));
        assertEq(m.escrow.code.length, 0);
        vm.clearMockedCalls();
        router.migrate(m.s, m.d);
        assertTrue(nv.pool.commitmentSeen(m.d.commitment));
    }

    /// A note already cashed out the ordinary way: the escrow is empty, the move stops.
    function test_a_note_spent_elsewhere_moves_nothing() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        bytes32 nul = _f("nul");
        bytes32 root = oldVault.currentRoot();
        address to = makeAddr("wallet");
        oldVault.unshield(
            oldUnshieldV.proofFor(_in5(uint256(root), uint256(nul), uint256(uint160(address(usd))), amount, uint256(uint160(to)))),
            root,
            nul,
            address(usd),
            to,
            amount
        );
        Move memory m = _move(nul, address(usd), amount, "late");
        vm.expectRevert(abi.encodeWithSelector(GloamVaultMigrate.ShortArrival.selector, 0, m.d.amount));
        router.migrate(m.s, m.d);
    }

    /// A griefer puts the owner's new note into the new vault first, with their own
    /// money (the shield proof is public). The move reverts whole: the old note is
    /// unspent and the owner now also holds the griefer's deposit.
    function test_a_griefer_who_takes_the_commitment_pays_for_it() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");
        usd.mint(attacker, m.d.amount);
        vm.startPrank(attacker);
        usd.approve(address(nv.pool), m.d.amount);
        nv.pool.shieldBound(address(usd), m.d.amount, m.d.commitment, m.d.proof);
        vm.stopPrank();

        vm.expectRevert(ShieldPoolCore.DuplicateCommitment.selector);
        router.migrate(m.s, m.d);
        assertFalse(oldVault.isSpent(m.s.nullifier), "the old note is untouched");
        // the owner moves it again into another fresh note
        Move memory again = _move(_f("nul"), address(usd), amount, "victim-2");
        router.migrate(again.s, again.d);
        assertEq(nv.pool.deposited(address(usd)), 2 * m.d.amount);
    }

    /// A hostile token that calls the router again from inside a move: refused,
    /// and the same move with the token quiet goes through.
    function test_cannot_enter_twice() public {
        (ReenterToken t, ShieldPoolPayments old2, GloamVaultMigrate r) = _hostile();
        uint256 amount = 5e18;
        bytes32 nul = _f("hostile-nul");
        bytes32 nc = _f("hostile-new");
        GloamVaultMigrate.Spend memory s = _spendOn(old2, nul, address(t), amount, r.escrowFor(nul, address(t), amount, nc, amount));
        GloamVaultMigrate.Deposit memory d = _depositOf(nc, address(t), amount);
        t.arm(r, s, d);
        vm.expectRevert(); // Reentrancy() inside the token's transfer, surfacing as the vault's TransferFailed
        r.migrate(s, d);
        assertFalse(old2.isSpent(nul));

        t.arm(GloamVaultMigrate(payable(address(0))), s, d);
        r.migrate(s, d);
        assertTrue(nv.pool.commitmentSeen(nc));
    }

    /// The hostile token, listed on a vault of the old kind (in setup, so at once)
    /// and on the new vault (through its guard's timelock), with a 5e18 note in it.
    function _hostile() internal returns (ReenterToken t, ShieldPoolPayments old2, GloamVaultMigrate r) {
        t = new ReenterToken();
        old2 = new ShieldPoolPayments(poseidon, address(oldVault.verifier()));
        old2.turnOnDepositLimits();
        old2.setShieldVerifier(address(oldShieldV));
        old2.setDepositLimit(address(t), type(uint128).max, type(uint128).max);
        old2.endSetup();
        r = new GloamVaultMigrate(address(old2), address(nv.pool), TREASURY);
        bytes memory listing = abi.encodeCall(ShieldPoolCore.setDepositLimit, (address(t), type(uint128).max, type(uint128).max));
        vm.prank(address(harness));
        nv.guard.queueChange(listing);
        vm.warp(block.timestamp + 3 days + 1);
        vm.prank(address(harness));
        nv.guard.executeChange(listing);

        uint256 amount = 5e18;
        bytes32 c = _f("hostile");
        t.mint(user, amount);
        vm.prank(user);
        t.approve(address(old2), amount);
        bytes memory proof = oldShieldV.proofFor(_in(uint256(c), amount, uint256(uint160(address(t)))));
        vm.prank(user);
        old2.shieldBound(address(t), amount, c, proof);
    }

    // ───────────────────────────────────────────────────────────── the fee

    function test_fee_lowered_while_waiting_sends_the_difference_to_the_treasury() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");
        oldVault.lowerWithdrawFee(0);
        uint256 before = usd.balanceOf(TREASURY);
        uint256 surplus = router.migrate(m.s, m.d);
        assertEq(surplus, amount - m.d.amount);
        assertEq(usd.balanceOf(TREASURY) - before, surplus, "the fee the owner agreed to, to the treasury");
        assertEq(oldVault.feesOwed(address(usd)), 0);
    }

    function test_fee_off_moves_everything() public {
        oldVault.lowerWithdrawFee(0);
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        assertEq(router.arrivalFor(amount), amount);
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");
        router.migrate(m.s, m.d);
        assertEq(nv.pool.deposited(address(usd)), amount);
    }

    function test_fee_raised_while_waiting_reverts_and_keeps_the_note() public {
        uint256 amount = 1_000e18;
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");
        bytes memory call_ = abi.encodeCall(ShieldPoolCore.setWithdrawFee, (100, TREASURY));
        oldVault.queueChange(call_);
        vm.warp(block.timestamp + 3 days + 1);
        oldVault.executeChange(call_);
        vm.expectRevert(abi.encodeWithSelector(GloamVaultMigrate.ShortArrival.selector, amount - amount / 100, m.d.amount));
        router.migrate(m.s, m.d);
        assertFalse(oldVault.isSpent(m.s.nullifier));
    }

    function testFuzz_arrival_matches_the_vault(uint96 raw, uint16 bpsRaw) public {
        uint256 amount = bound(uint256(raw), 1, 50_000e18); // the new vault's per-deposit cap for usd
        uint16 bps = uint16(bound(bpsRaw, 0, 50));
        oldVault.lowerWithdrawFee(bps);
        _oldNote(address(usd), amount, "n");
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");
        router.migrate(m.s, m.d);
        assertEq(nv.pool.deposited(address(usd)), m.d.amount);
        assertEq(oldVault.feesOwed(address(usd)) + m.d.amount, amount, "nothing lost, nothing made");
    }

    // ───────────────────────────────────────────────────────────── the new vault's rules

    function test_over_the_new_limit_reverts_whole() public {
        uint256 amount = 60_000e18; // the plan caps usd at 50,000 per deposit
        _oldNote(address(usd), amount, "big");
        Move memory m = _move(_f("nul"), address(usd), amount, "big-new");
        vm.expectRevert(ShieldPoolCore.OverDepositLimit.selector);
        router.migrate(m.s, m.d);
        assertFalse(oldVault.isSpent(m.s.nullifier), "the note stays in the old vault");
    }

    function test_new_deposits_closed_by_the_guard_hold_moves_back() public {
        uint256 amount = 10e18;
        _oldNote(address(usd), amount, "n");
        // the deployer (harness) is still the guard's controller until the Safe accepts
        vm.prank(address(harness));
        nv.guard.lowerDepositLimit(address(usd), 0, 0);
        Move memory m = _move(_f("nul"), address(usd), amount, "victim");
        vm.expectRevert(ShieldPoolCore.OverDepositLimit.selector);
        router.migrate(m.s, m.d);
    }

    function test_bad_amounts_are_refused_before_anything_moves() public {
        _oldNote(address(usd), 10e18, "n");
        Move memory m = _move(_f("nul"), address(usd), 10e18, "victim");
        m.d.amount = 0;
        vm.expectRevert(GloamVaultMigrate.InvalidAmount.selector);
        router.migrate(m.s, m.d);
        m.d.amount = 10e18 + 1;
        vm.expectRevert(GloamVaultMigrate.InvalidAmount.selector);
        router.migrate(m.s, m.d);
    }

    function test_receive_refuses_stray_native() public {
        vm.deal(attacker, 1 ether);
        vm.prank(attacker);
        (bool ok,) = address(router).call{value: 1}("");
        assertFalse(ok);
    }

    function test_escrow_address_depends_on_every_field() public view {
        bytes32 n = _f("n");
        bytes32 c = _f("c");
        address base = router.escrowFor(n, address(usd), 100, c, 99);
        assertTrue(base != router.escrowFor(_f("n2"), address(usd), 100, c, 99));
        assertTrue(base != router.escrowFor(n, address(usdt), 100, c, 99));
        assertTrue(base != router.escrowFor(n, address(usd), 101, c, 99));
        assertTrue(base != router.escrowFor(n, address(usd), 100, _f("c2"), 99));
        assertTrue(base != router.escrowFor(n, address(usd), 100, c, 98));
    }

    function test_escrow_address_differs_per_chain() public {
        address here = router.escrowFor(_f("n"), address(usd), 100, _f("c"), 99);
        vm.chainId(block.chainid + 1);
        assertTrue(here != router.escrowFor(_f("n"), address(usd), 100, _f("c"), 99));
    }

    function test_constructor_checks() public {
        vm.expectRevert(GloamVaultMigrate.ZeroAddress.selector);
        new GloamVaultMigrate(address(0), address(nv.pool), TREASURY);
        vm.expectRevert(GloamVaultMigrate.ZeroAddress.selector);
        new GloamVaultMigrate(address(oldVault), address(nv.pool), address(0));
        vm.expectRevert(GloamVaultMigrate.NotAContract.selector);
        new GloamVaultMigrate(makeAddr("eoa"), address(nv.pool), TREASURY);
        vm.expectRevert(GloamVaultMigrate.SameVault.selector);
        new GloamVaultMigrate(address(oldVault), address(oldVault), TREASURY);
    }

    /// The older testnet vaults have no fee getters: the router reads that as fee off.
    function test_arrival_on_a_vault_without_fee_getters() public {
        GloamVaultMigrate r = new GloamVaultMigrate(address(new NoFeeVault()), address(nv.pool), TREASURY);
        assertEq(r.arrivalFor(123), 123);
    }
}

/// A vault with unshield and isSpent but no fee getters (ShieldPoolPoseidon, 29 Sep 2026).
contract NoFeeVault {
    function isSpent(bytes32) external pure returns (bool) {
        return false;
    }
}
