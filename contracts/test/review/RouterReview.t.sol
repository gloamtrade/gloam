// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Review of 7 Dec 2026: hypotheses against the private-swap routers, their
// escrows and the memo board. Each test proves or kills one hypothesis. Mocks only
// (vault proofs are stood in by ToBindingVerifier / SwapAcceptVerifier, as the
// repo's own router tests do). No fork, no RPC.

import {Test, Vm} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {ShieldPoolCore} from "../../src/ShieldPoolCore.sol";
import {ShieldPoolPayments} from "../../src/ShieldPoolPayments.sol";
import {GloamVaultSwap} from "../../src/GloamVaultSwap.sol";
import {GloamVaultSwap2} from "../../src/GloamVaultSwap2.sol";
import {GloamVaultSwapV4, PoolKey} from "../../src/GloamVaultSwapV4.sol";
import {GloamVaultSwapV4b} from "../../src/GloamVaultSwapV4b.sol";
import {GloamVaultSwapV4c} from "../../src/GloamVaultSwapV4c.sol";
import {GloamVaultSwapTempo} from "../../src/GloamVaultSwapTempo.sol";
import {GloamPayMemo} from "../../src/GloamPayMemo.sol";
import {MockERC20} from "../MockERC20.sol";
import {MockPoolManager, MockStableDex, SwapAcceptVerifier, ToBindingVerifier} from "../VaultSwap.t.sol";
import {MockWETH} from "../VaultSwapV4b.t.sol";

/// USDT-style: transfer / transferFrom / approve return nothing.
contract NoBoolToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external {
        allowance[msg.sender][s] = a;
    }

    function transfer(address to, uint256 a) external {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
    }

    function transferFrom(address f, address to, uint256 a) external {
        if (allowance[f][msg.sender] != type(uint256).max) allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
    }
}

/// A token that can be paused: while paused, transfer returns false (no revert).
contract FalseToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public paused;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function setPaused(bool p) external {
        paused = p;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        if (paused) return false;
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        if (paused) return false;
        if (allowance[f][msg.sender] != type(uint256).max) allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }
}

/// Forces ETH into any address (shanghai: SELFDESTRUCT still sends without a call).
contract EthBomb {
    constructor() payable {}

    function boom(address to) external {
        selfdestruct(payable(to));
    }
}

/// Tempo's DEX as its spec reads: an exact-out swap takes the input from the caller's
/// internal DEX balance first and pulls only the shortfall. `credit` stands in for any
/// way a third party might credit the router's internal balance.
contract InternalBalanceDex {
    mapping(address => mapping(address => uint256)) public internalBalance; // user => token => amount

    function credit(address user, address token, uint256 a) external {
        MockERC20(token).transferFrom(msg.sender, address(this), a);
        internalBalance[user][token] += a;
    }

    function swapExactAmountOut(address tokenIn, address tokenOut, uint128 amountOut, uint128 maxAmountIn)
        external
        returns (uint128 amountIn)
    {
        uint256 need = (uint256(amountOut) * 1001 + 999) / 1000;
        require(need <= maxAmountIn, "max in");
        uint256 fromInternal = internalBalance[msg.sender][tokenIn];
        if (fromInternal > need) fromInternal = need;
        internalBalance[msg.sender][tokenIn] -= fromInternal;
        if (need > fromInternal) MockERC20(tokenIn).transferFrom(msg.sender, address(this), need - fromInternal);
        MockERC20(tokenOut).transfer(msg.sender, amountOut);
        return uint128(need);
    }
}

contract RouterReviewTest is Test {
    using stdJson for string;

    ShieldPoolPayments pool;
    ToBindingVerifier bindV;
    SwapAcceptVerifier acceptV;
    MockERC20 usd;
    MockERC20 gloam;
    MockPoolManager pm;
    MockWETH weth;

    GloamVaultSwapV4 v4;
    GloamVaultSwapV4b v4b;
    GloamVaultSwapV4c v4c;

    PoolKey direct;
    PoolKey ethUsd;

    address treasury = address(0x7EA5);
    address depositor = address(0xD0D0);
    address attacker = address(0xBAD0);
    address relayer = address(0x5E1A);
    address feeTo = address(0xFEE);
    address owner = address(0x0B0B);
    address constant NATIVE = address(0);

    uint256 constant EXIT_PK = 0xE817;
    uint256 constant NOTE = 100e6;
    uint256 constant FEE_BPS = 50; // live since 2026-11-03
    uint256 constant ARRIVES = NOTE - (NOTE * FEE_BPS) / 10_000;
    uint256 constant ENOTE = 0.05 ether;

    struct Call {
        GloamVaultSwap.Spend s;
        GloamVaultSwap.Deposit d;
        GloamVaultSwap.Deposit r;
        bytes route;
    }

    function setUp() public {
        vm.warp(1_900_000_000);
        bindV = new ToBindingVerifier();
        acceptV = new SwapAcceptVerifier();
        pool = new ShieldPoolPayments(_deployPoseidon(), address(bindV));
        pool.setShieldVerifier(address(acceptV));
        usd = new MockERC20();
        gloam = new MockERC20();
        weth = new MockWETH();
        pool.setWithdrawFee(uint16(FEE_BPS), feeTo);
        pool.turnOnDepositLimits();
        pool.setDepositLimit(address(usd), 500e6, 25_000e6);
        pool.setDepositLimit(address(gloam), 25_000e18, 250_000e18);
        pool.setDepositLimit(NATIVE, 10 ether, 100 ether);

        usd.mint(depositor, 1_000_000e6);
        vm.deal(depositor, 10 ether);
        vm.startPrank(depositor);
        usd.approve(address(pool), type(uint256).max);
        for (uint256 i = 0; i < 6; i++) pool.shieldBound(address(usd), NOTE, bytes32(uint256(0xC0FFEE + i)), hex"00");
        for (uint256 i = 0; i < 4; i++) pool.shieldBound{value: ENOTE}(NATIVE, ENOTE, bytes32(uint256(0xEEE0 + i)), hex"00");
        vm.stopPrank();

        pm = new MockPoolManager();
        usd.mint(address(pm), 1_000_000e6);
        gloam.mint(address(pm), 1_000_000e18);
        vm.deal(address(pm), 100 ether);

        (address a, address b) = address(usd) < address(gloam) ? (address(usd), address(gloam)) : (address(gloam), address(usd));
        direct = PoolKey(a, b, 3000, 60, address(0));
        ethUsd = PoolKey(address(0), address(usd), 87, 1, address(0));
        _rate(direct, address(usd), 25, 10 ** 13); // 1 gloam = 2.5 usd
        _rate(direct, address(gloam), 10 ** 13, 25);
        _rate(ethUsd, address(usd), 2400, 10 ** 12); // 1 eth = 2400 usd
        _rate(ethUsd, address(0), 10 ** 12, 2400);

        PoolKey[] memory allow = new PoolKey[](2);
        allow[0] = direct;
        allow[1] = ethUsd;
        v4 = new GloamVaultSwapV4(address(pool), treasury, address(pm), allow);
        v4b = new GloamVaultSwapV4b(address(pool), treasury, address(pm), address(weth), owner, allow);
        v4c = new GloamVaultSwapV4c(address(pool), treasury, address(pm), address(weth), owner, allow);
    }

    // ───────────────────────────────────────────────────────────── helpers

    function _rate(PoolKey memory k, address inCurrency, uint256 num, uint256 den) internal {
        pm.setRate(k, k.currency0 == inCurrency, num, den);
    }

    function _route1(PoolKey memory k) internal pure returns (bytes memory) {
        PoolKey[] memory r = new PoolKey[](1);
        r[0] = k;
        return abi.encode(r);
    }

    function _key1(Call memory k) internal pure returns (GloamVaultSwap.EscrowKey memory) {
        return GloamVaultSwap.EscrowKey(
            k.s.nullifier, k.s.amount, k.d.commitment, k.d.asset, k.d.amount, k.r.commitment, k.r.amount, keccak256(k.route)
        );
    }

    function _key2(Call memory k, address exitKey, uint256 deadline) internal pure returns (GloamVaultSwap2.EscrowKey memory) {
        return GloamVaultSwap2.EscrowKey(
            k.s.nullifier, k.s.amount, k.d.commitment, k.d.asset, k.d.amount, k.r.commitment, k.r.amount, keccak256(k.route), exitKey, deadline
        );
    }

    /// A v1-family swap (V4 / V4b / Tempo1) whose unshield "proof" names its escrow on `on`.
    function _call1(GloamVaultSwap on, uint256 nul, address assetIn, uint256 amount, address assetOut, uint256 amountOut, uint256 c, bytes memory route)
        internal
        view
        returns (Call memory k)
    {
        k.d = GloamVaultSwap.Deposit(hex"00", bytes32(c), assetOut, amountOut);
        k.r = GloamVaultSwap.Deposit(hex"00", bytes32(c + 0x1000), assetIn, amount - amount / 100);
        k.route = route;
        k.s = GloamVaultSwap.Spend(hex"", pool.currentRoot(), bytes32(nul), assetIn, amount);
        k.s.proof = abi.encode(on.escrowFor(assetIn, _key1(k)));
    }

    /// A v3 swap (V4c) with an exit key and a deadline.
    function _call2(uint256 nul, address assetIn, uint256 amount, address assetOut, uint256 amountOut, uint256 c, bytes memory route)
        internal
        view
        returns (Call memory k)
    {
        k.d = GloamVaultSwap.Deposit(hex"00", bytes32(c), assetOut, amountOut);
        k.r = GloamVaultSwap.Deposit(hex"00", bytes32(c + 0x1000), assetIn, amount - amount / 100);
        k.route = route;
        k.s = GloamVaultSwap.Spend(hex"", pool.currentRoot(), bytes32(nul), assetIn, amount);
        k.s.proof = abi.encode(v4c.escrowFor(assetIn, _key2(k, vm.addr(EXIT_PK), type(uint64).max)));
    }

    function _go1(GloamVaultSwap on, Call memory k) internal returns (uint256) {
        return on.swap(k.s, k.d, k.r, k.route);
    }

    function _s2(GloamVaultSwap.Spend memory s) internal pure returns (GloamVaultSwap2.Spend memory) {
        return GloamVaultSwap2.Spend(s.proof, s.root, s.nullifier, s.asset, s.amount);
    }

    function _d2(GloamVaultSwap.Deposit memory d) internal pure returns (GloamVaultSwap2.Deposit memory) {
        return GloamVaultSwap2.Deposit(d.proof, d.commitment, d.asset, d.amount);
    }

    function _go2(Call memory k) internal returns (uint256) {
        return v4c.swap(_s2(k.s), _d2(k.d), _d2(k.r), k.route, vm.addr(EXIT_PK), type(uint64).max);
    }

    function _escrow1(GloamVaultSwap on, Call memory k) internal view returns (address) {
        return on.escrowFor(k.s.asset, _key1(k));
    }

    function _escrow2(Call memory k) internal view returns (address) {
        return v4c.escrowFor(k.s.asset, _key2(k, vm.addr(EXIT_PK), type(uint64).max));
    }

    function _deployPoseidon() internal returns (address addr) {
        string memory json = vm.readFile("test/fixtures/Poseidon2.json");
        bytes memory bytecode = json.readBytes(".bytecode");
        assembly {
            addr := create(0, add(bytecode, 0x20), mload(bytecode))
        }
        require(addr != address(0), "poseidon deploy failed");
    }

    // ─────────────────────────── H1: squat the refund commitment after an unshield-alone (LIVE V4b)
    //
    // Claim tested: a third party with a reverted swap's public calldata sends the
    // unshield alone, then shields the refund commitment itself, so the router's refund
    // can never land and (no exit on V4/V4b/Tempo1) the escrow is stranded for good.
    // Result: it holds mechanically, but the squatter must pay exactly r.amount into a
    // note only the user can spend. The user ends where an ordinary refund leaves them.
    // KILLED as a loss to the user; the attacker burns ~the note's value to do it.

    function test_H1_refund_squat_strands_escrow_but_the_squatter_pays_the_user() public {
        Call memory k = _call1(v4b, 1, address(usd), NOTE, address(gloam), 39e18, 0xA1, _route1(direct));
        address escrow = _escrow1(v4b, k);

        // 1. the unshield alone, from the public proof
        vm.prank(attacker);
        pool.unshield(k.s.proof, k.s.root, k.s.nullifier, k.s.asset, escrow, k.s.amount);
        assertEq(usd.balanceOf(escrow), ARRIVES);

        // 2. the squat: shield the refund commitment with the refund note's public proof
        usd.mint(attacker, k.r.amount);
        vm.startPrank(attacker);
        usd.approve(address(pool), k.r.amount);
        pool.shieldBound(k.r.asset, k.r.amount, k.r.commitment, k.r.proof);
        vm.stopPrank();
        assertEq(usd.balanceOf(attacker), 0, "squatter paid the whole refund amount");
        assertTrue(pool.commitmentSeen(k.r.commitment), "the user's refund note is in the vault, paid by the squatter");

        // 3. the router's refund can never land now
        vm.prank(relayer);
        vm.expectRevert(ShieldPoolCore.DuplicateCommitment.selector);
        _go1(v4b, k);
        assertEq(usd.balanceOf(escrow), ARRIVES, "escrow stranded (no exit on v1-family routers)");

        // The user's position: a spendable note of r.amount, exactly what a refund gives.
        // The squatter: -r.amount. The stranded ARRIVES is lost to everyone, the squatter included.
    }

    /// Same idea on the swap itself: shield d.commitment first. The swap reverts whole,
    /// the input note stays unspent, and the user also owns the squatter-funded output note.
    function test_H1b_output_squat_reverts_the_swap_and_gifts_the_user() public {
        Call memory k = _call1(v4b, 2, address(usd), NOTE, address(gloam), 39e18, 0xA2, _route1(direct));
        gloam.mint(attacker, k.d.amount);
        vm.startPrank(attacker);
        gloam.approve(address(pool), k.d.amount);
        pool.shieldBound(k.d.asset, k.d.amount, k.d.commitment, k.d.proof);
        vm.stopPrank();

        vm.prank(relayer);
        vm.expectRevert(ShieldPoolCore.DuplicateCommitment.selector);
        _go1(v4b, k);
        assertFalse(pool.isSpent(k.s.nullifier), "input note untouched");
    }

    // ─────────────────────────── H2: one note, three routers, one escrow? (LIVE V4/V4b, NEXT V4c)

    function test_H2_escrows_differ_across_v4_v4b_v4c_for_one_note() public {
        Call memory k = _call1(v4b, 3, address(usd), NOTE, address(gloam), 39e18, 0xA3, _route1(direct));
        address eV4 = v4.escrowFor(address(usd), _key1(k));
        address eV4b = v4b.escrowFor(address(usd), _key1(k));
        address eV4c = v4c.escrowFor(address(usd), _key2(k, address(0), 0));
        assertTrue(eV4 != eV4b && eV4 != eV4c && eV4b != eV4c, "router address is in every escrow address");

        // a proof made for V4b's escrow is useless through V4: the vault rejects it
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        _go1(v4, k);
        // and the same key with another input asset is another escrow on the same router
        assertTrue(v4b.escrowFor(address(gloam), _key1(k)) != eV4b, "token is in the init code");
    }

    // ─────────────────────────── H3: same router address on two chains (LIVE: V4b on RH and Tempo1 on Tempo are both 0xfCa1...F2DC)

    function test_H3_same_router_address_gives_the_same_escrow_but_proofs_need_a_local_root() public {
        Call memory k = _call1(v4b, 4, address(usd), NOTE, address(gloam), 39e18, 0xA4, _route1(direct));
        address onRh = v4b.escrowFor(address(usd), _key1(k));

        // "Tempo": the Tempo1 router's runtime at the very same address
        MockStableDex dex = new MockStableDex();
        GloamVaultSwapTempo t = new GloamVaultSwapTempo(address(pool), treasury, address(dex));
        uint256 snap = vm.snapshotState();
        vm.etch(address(v4b), address(t).code);
        address onTempo = GloamVaultSwap(address(v4b)).escrowFor(address(usd), _key1(k));
        assertEq(onTempo, onRh, "same router address + same SwapEscrow code = same escrow on both chains");
        vm.revertToState(snap);

        // What stops a cross-chain replay is only the vault's root: a second vault (same
        // verifiers, different leaves) knows nothing of this root.
        ShieldPoolPayments other = new ShieldPoolPayments(_deployPoseidon(), address(bindV));
        vm.expectRevert(ShieldPoolCore.UnknownRoot.selector);
        other.unshield(k.s.proof, k.s.root, k.s.nullifier, k.s.asset, onRh, k.s.amount);
        // Tempo's assets are TIP-20 (0x20c0...), RH's are not, and Tempo1's route is empty:
        // no real key can be the same on both chains anyway.
    }

    // ─────────────────────────── H4: re-open an escrow after its swap (double refund)

    function test_H4_refund_after_a_done_swap_cannot_reopen_the_v1_escrow() public {
        Call memory k = _call1(v4b, 5, address(usd), NOTE, address(gloam), 39e18, 0xA5, _route1(direct));
        address escrow = _escrow1(v4b, k);
        vm.prank(relayer);
        _go1(v4b, k);

        // someone refills the opened escrow with enough for the refund
        usd.mint(escrow, k.r.amount);
        vm.prank(attacker);
        vm.expectRevert(GloamVaultSwap.EscrowUsed.selector);
        _go1(v4b, k);
        assertFalse(pool.commitmentSeen(k.r.commitment), "no second note");
    }

    function test_H4b_refund_after_a_done_swap_cannot_reopen_the_v3_escrow() public {
        Call memory k = _call2(6, address(usd), NOTE, address(gloam), 39e18, 0xA6, _route1(direct));
        address escrow = _escrow2(k);
        vm.prank(relayer);
        _go2(k);
        assertEq(escrow.code.length, 1, "0xFE left behind");

        usd.mint(escrow, k.r.amount);
        vm.prank(attacker);
        vm.expectRevert(GloamVaultSwap2.EscrowUsed.selector);
        _go2(k);
        // and the exit refuses too, signature or not
        bytes memory sig;
        {
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(EXIT_PK, v4c.exitDigest(escrow, address(0xE417)));
            sig = abi.encodePacked(r, s, v);
        }
        vm.expectRevert(GloamVaultSwap2.EscrowUsed.selector);
        v4c.exit(address(usd), _key2(k, vm.addr(EXIT_PK), type(uint64).max), address(0xE417), sig);
    }

    /// INFO (LIVE V4/V4b/Tempo1): a v1 escrow whose constructor fails (token paused, router
    /// blocked) reports EscrowUsed, and a CREATE2 collision burns the gas handed to it.
    function test_H4c_v1_escrow_failure_reads_as_EscrowUsed_and_collision_burns_gas() public {
        FalseToken ft = new FalseToken();
        pool.setDepositLimit(address(ft), 500e6, 25_000e6);
        ft.mint(depositor, NOTE);
        vm.startPrank(depositor);
        ft.approve(address(pool), type(uint256).max);
        pool.shieldBound(address(ft), NOTE, bytes32(uint256(0xF7F7)), hex"00");
        vm.stopPrank();

        Call memory k = _call1(v4b, 7, address(ft), NOTE, address(gloam), 1e18, 0xA7, _route1(direct));
        address escrow = _escrow1(v4b, k);
        vm.prank(attacker);
        pool.unshield(k.s.proof, k.s.root, k.s.nullifier, k.s.asset, escrow, k.s.amount);

        // the token pauses: the escrow constructor's transfer returns false
        ft.setPaused(true);
        vm.expectRevert(GloamVaultSwap.EscrowUsed.selector); // misleading: the escrow was never opened
        _go1(v4b, k);
        assertEq(escrow.code.length, 0);
        assertEq(vm.getNonce(escrow), 0, "never deployed");

        // later the token unpauses and the refund lands: the money was only waiting
        ft.setPaused(false);
        _go1(v4b, k);
        assertTrue(pool.commitmentSeen(k.r.commitment));

        // a real collision now: refill and try again with 3M gas; nearly all of it is burned
        ft.mint(escrow, k.r.amount);
        bytes memory data = abi.encodeCall(GloamVaultSwap.swap, (k.s, k.d, k.r, k.route));
        uint256 g0 = gasleft();
        (bool ok, ) = address(v4b).call{gas: 3_000_000}(data);
        uint256 used = g0 - gasleft();
        assertFalse(ok);
        assertGt(used, 2_500_000, "create2 collision burns the forwarded gas");
    }

    // ─────────────────────────── H5: the router's own (stuck) balance spent on someone's behalf (LIVE V4b)

    function test_H5_stuck_router_balance_is_never_spent_by_a_swap_or_a_refund() public {
        // tokens stuck at the router (e.g. a treasury the issuer blocks)
        usd.mint(address(v4b), 500e6);

        // swap: the pool asks for one unit more than the note brought in
        Call memory k = _call1(v4b, 8, address(usd), NOTE, address(gloam), 39e18, 0xA8, _route1(direct));
        pm.setExtraIn(ARRIVES - 97_500_000 + 1);
        vm.expectRevert(abi.encodeWithSelector(GloamVaultSwap.OverInput.selector, ARRIVES + 1, ARRIVES));
        _go1(v4b, k);
        pm.setExtraIn(0);

        // refund: the escrow holds one unit less than the refund note
        Call memory k2 = _call1(v4b, 9, address(usd), NOTE, address(gloam), 39e18, 0xA9, _route1(direct));
        address escrow = _escrow1(v4b, k2);
        vm.prank(attacker);
        pool.unshield(k2.s.proof, k2.s.root, k2.s.nullifier, k2.s.asset, escrow, k2.s.amount);
        // move all but r.amount - 1 out of the escrow (stand-in for "less arrived")
        vm.prank(escrow);
        usd.transfer(address(0xDEAD), ARRIVES - (k2.r.amount - 1));
        vm.expectRevert(GloamVaultSwap.BadRefund.selector);
        _go1(v4b, k2);
        assertEq(usd.balanceOf(address(v4b)), 500e6, "stuck balance untouched");
    }

    // ─────────────────────────── H6: tokens that return no bool (LIVE V4b)

    function test_H6_no_bool_token_swaps_and_refunds_with_zero_approvals_left() public {
        NoBoolToken nb = new NoBoolToken();
        pool.setDepositLimit(address(nb), 500e6, 25_000e6);
        nb.mint(depositor, 2 * NOTE);
        vm.startPrank(depositor);
        nb.approve(address(pool), type(uint256).max);
        pool.shieldBound(address(nb), NOTE, bytes32(uint256(0xB0B1)), hex"00");
        pool.shieldBound(address(nb), NOTE, bytes32(uint256(0xB0B2)), hex"00");
        vm.stopPrank();

        (address a, address b) = address(nb) < address(gloam) ? (address(nb), address(gloam)) : (address(gloam), address(nb));
        PoolKey memory nbPool = PoolKey(a, b, 3000, 60, address(0));
        pm.setRate(nbPool, nbPool.currency0 == address(nb), 25, 10 ** 13);
        pm.setRate(nbPool, nbPool.currency0 == address(gloam), 10 ** 13, 25);
        nb.mint(address(pm), 1_000_000e6);
        PoolKey[] memory allow = new PoolKey[](1);
        allow[0] = nbPool;
        GloamVaultSwapV4b r = new GloamVaultSwapV4b(address(pool), treasury, address(pm), address(weth), owner, allow);

        // swap a no-bool note: the escrow hands it on and the router pays the pool by transfer
        // (the mock PoolManager can't pay a no-bool token out, so the output is gloam)
        Call memory k = _call1(r, 10, address(nb), NOTE, address(gloam), 39e18, 0xAA, _route1(nbPool));
        _go1(r, k);
        assertTrue(pool.commitmentSeen(k.d.commitment), "swap of a no-bool note landed");
        assertEq(nb.balanceOf(address(r)), 0);

        // refund of a no-bool note through its escrow: the router approves the vault and resets it
        Call memory k2 = _call1(r, 11, address(nb), NOTE, address(gloam), 39e18, 0xAB, _route1(nbPool));
        address escrow = _escrow1(r, k2);
        vm.prank(attacker);
        pool.unshield(k2.s.proof, k2.s.root, k2.s.nullifier, k2.s.asset, escrow, k2.s.amount);
        _go1(r, k2);
        assertTrue(pool.commitmentSeen(k2.r.commitment), "no-bool refund landed");
        assertEq(nb.balanceOf(escrow), 0);
        assertEq(nb.allowance(address(r), address(pool)), 0);
    }

    // ─────────────────────────── H7: ETH forced into an unopened escrow / the router (NEXT V4c)

    function test_H7_forced_eth_into_a_native_escrow_only_adds_to_the_refund_leftover() public {
        vm.deal(address(this), 10 ether);
        // an ETH note's swap to usd, through ETH/USD
        Call memory k = _call2(12, NATIVE, ENOTE, address(usd), 110e6, 0xAC, _route1(ethUsd));
        address escrow = _escrow2(k);

        // ETH forced in before anything happens, and ETH forced into the router
        new EthBomb{value: 1 ether}().boom(escrow);
        new EthBomb{value: 0.5 ether}().boom(address(v4c));

        // unshield alone, then the refund
        vm.prank(attacker);
        pool.unshield(k.s.proof, k.s.root, k.s.nullifier, k.s.asset, escrow, k.s.amount);
        uint256 tBefore = treasury.balance;
        vm.prank(attacker);
        _go2(k);
        assertTrue(pool.commitmentSeen(k.r.commitment), "refund note exactly r.amount");
        uint256 arrived = ENOTE - (ENOTE * FEE_BPS) / 10_000;
        assertEq(treasury.balance - tBefore, 1 ether + 0.5 ether + arrived - k.r.amount, "forced ETH swept, nothing taken from anyone");
        assertEq(address(v4c).balance, 0);
        assertEq(escrow.balance, 0);
    }

    // ─────────────────────────── H8: exit's stop-list vs another swap's escrow (NEXT V4c)
    //
    // An exit may name a not-yet-opened escrow of another swap. The money then rides that
    // swap's open (leftover to the treasury). Only the exit key holder can sign `to`, so this
    // is a user error, not an attack surface. KILLED (Info).

    function test_H8_exit_into_another_swaps_escrow_is_only_a_signed_user_error() public {
        Call memory a = _call2(13, address(usd), NOTE, address(gloam), 39e18, 0xAD, _route1(direct));
        Call memory b = _call2(14, address(usd), NOTE, address(gloam), 39e18, 0xAE, _route1(direct));
        address ea = _escrow2(a);
        address eb = _escrow2(b);
        vm.prank(attacker);
        pool.unshield(a.s.proof, a.s.root, a.s.nullifier, a.s.asset, ea, a.s.amount);

        // a third party cannot exit a's money anywhere (no key)
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(0xBAD, v4c.exitDigest(ea, attacker));
        vm.expectRevert(GloamVaultSwap2.BadExit.selector);
        v4c.exit(address(usd), _key2(a, vm.addr(EXIT_PK), type(uint64).max), attacker, abi.encodePacked(r, s, v));

        // the key holder can (mistakenly) send it to b's escrow: not blocked by the stop-list
        (v, r, s) = vm.sign(EXIT_PK, v4c.exitDigest(ea, eb));
        v4c.exit(address(usd), _key2(a, vm.addr(EXIT_PK), type(uint64).max), eb, abi.encodePacked(r, s, v));
        assertEq(usd.balanceOf(eb), ARRIVES);
    }

    // ─────────────────────────── H9: the memo board leaks the poster (LIVE, every chain)

    function test_H9_memo_log_carries_no_poster() public {
        GloamPayMemo board = new GloamPayMemo();
        address poster = address(0xA11CE);
        vm.recordLogs();
        vm.prank(poster);
        board.postMemo(keccak256("c"), hex"0102");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].topics.length, 2, "topic0 + commitment only");
        assertEq(logs[0].topics[0], keccak256("PaymentMemo(bytes32,bytes)"));
        bytes memory blob = abi.encodePacked(logs[0].topics[1], logs[0].data);
        bytes20 p = bytes20(poster);
        for (uint256 i = 0; i + 20 <= blob.length; i++) {
            bytes20 w;
            assembly {
                w := mload(add(add(blob, 32), i))
            }
            assertTrue(w != p, "poster address appears nowhere in the log");
        }
    }

    // ─────────────────────────── H10: Tempo1 leaves an approval to the DEX (LIVE Tempo1)

    function test_H10_tempo1_leaves_no_approval_and_spends_only_what_arrived() public {
        MockStableDex dex = new MockStableDex();
        MockERC20 usdt = new MockERC20();
        pool.setDepositLimit(address(usdt), 500e6, 25_000e6);
        usdt.mint(address(dex), 1_000_000e6);
        GloamVaultSwapTempo t = new GloamVaultSwapTempo(address(pool), treasury, address(dex));
        usd.mint(address(t), 777); // stuck balance

        Call memory k = _call1(GloamVaultSwap(address(t)), 15, address(usd), NOTE, address(usdt), 99e6, 0xAF, "");
        _go1(GloamVaultSwap(address(t)), k);
        assertTrue(pool.commitmentSeen(k.d.commitment));
        assertEq(usd.allowance(address(t), address(dex)), 0, "dex approval cleared");
        assertEq(usd.allowance(address(t), address(pool)), 0);
        // leftover and the stuck 777 both went to the treasury; nothing left for a later caller
        assertEq(usd.balanceOf(address(t)), 0);

        // a route can't be slipped in
        Call memory k2 = _call1(GloamVaultSwap(address(t)), 16, address(usd), NOTE, address(usdt), 99e6, 0xB0, hex"01");
        vm.expectRevert(GloamVaultSwapTempo.BadRoute.selector);
        _go1(GloamVaultSwap(address(t)), k2);
    }

    // ─────────────────────────── H11: Tempo DEX internal balance / held output (LIVE Tempo1)

    function test_H11_tempo1_internal_dex_balance_or_held_output_never_moves_a_note_wrongly() public {
        InternalBalanceDex dex = new InternalBalanceDex();
        MockERC20 usdt = new MockERC20();
        pool.setDepositLimit(address(usdt), 500e6, 25_000e6);
        usdt.mint(address(dex), 1_000_000e6);
        GloamVaultSwapTempo t = new GloamVaultSwapTempo(address(pool), treasury, address(dex));

        // a third party credits the router's internal DEX balance: the swap spends that first
        usd.mint(attacker, 50e6);
        vm.startPrank(attacker);
        usd.approve(address(dex), 50e6);
        dex.credit(address(t), address(usd), 50e6);
        vm.stopPrank();

        Call memory k = _call1(GloamVaultSwap(address(t)), 17, address(usd), NOTE, address(usdt), 99e6, 0xB1, "");
        uint256 tBefore = usd.balanceOf(treasury);
        _go1(GloamVaultSwap(address(t)), k);
        assertTrue(pool.commitmentSeen(k.d.commitment), "new note exactly d.amount");
        // what the internal balance paid for stays as tokens and leaves as leftover
        assertEq(usd.balanceOf(treasury) - tBefore, ARRIVES - (99_099_000 - 50e6));
        assertEq(usd.balanceOf(address(t)), 0);

        // output held instead of sent (a receive policy on the router, if one could exist):
        MockStableDex short = new MockStableDex();
        usdt.mint(address(short), 1_000_000e6);
        short.setShortBy(99e6); // nothing arrives
        GloamVaultSwapTempo t2 = new GloamVaultSwapTempo(address(pool), treasury, address(short));
        Call memory k2 = _call1(GloamVaultSwap(address(t2)), 18, address(usd), NOTE, address(usdt), 99e6, 0xB2, "");
        vm.expectRevert(abi.encodeWithSelector(GloamVaultSwap.ShortOutput.selector, 0, 99e6));
        _go1(GloamVaultSwap(address(t2)), k2);
        assertFalse(pool.isSpent(k2.s.nullifier), "note stays put");
    }
}
