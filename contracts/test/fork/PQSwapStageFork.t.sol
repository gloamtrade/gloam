// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// A private swap on each mainnet's LIVE post-quantum vault, through the post-quantum swap
// router (script/DeployVaultSwapPQ.s.sol, deployed here on the fork through the same CREATE2
// factory, salt and init code the script sends) and the LIVE GloamProofStage, sent the way
// the relay sends it: the start of the swap's unshield proof written on chain first
// (stageMany), then GloamProofStage.forward(router, the rest). Real hash-based proofs from
// pq-core's prover, for every note, cash out and deposit that is checked.
//
// Why staged: the swap's call carries the unshield proof (about 150 KB) and the new note's
// deposit proof (about 60 KB). Base, BNB Chain, Tempo and Ethereum nodes refuse a
// transaction over 131,072 bytes; Robinhood Chain and Elysium 95,000. The cut lies wholly
// inside the unshield proof, so the written parts are the same as a cash out's would be.
// The refund note's proof is a 64-byte placeholder in the swap call: the router reads it
// only on the refund path, which is sent on its own (about 60 KB, one transaction).
//
// Per chain, every transaction checked against the chain's size limit (calldata plus an
// envelope margin) and per-transaction gas cap (the whole transaction, calldata included):
//  1. swap: copies that change the new note, the exit key, the deadline or the route, or
//     forward the call to a lookalike router, are refused before the real one lands; then
//     the exact accounting; a replay is refused.
//  2. refund: a copier forces the note's unshield alone through the written parts; the
//     staged swap can then only refund, and the refund (sent on its own) puts the note
//     back, less the vault's fee; a second refund and an exit are refused.
//  3. exit: same start; an exit before the note is spent, with another key, or to another
//     address is refused; the exit key's signed exit pays its address; a refund after it
//     is refused.
//  4. deadline: the staged swap sent after its deadline is refused and the note stays
//     unspent; the note's unshield forced after the deadline still refunds.
//
// Off by default (it reads mainnets over RPC and runs node and pq-cli). From contracts/
// (v4 chains: the PoolManager uses transient storage, so Cancun; this builds different
// bytecode from the pinned one, so the router here lands at pqPredicted() of this compile):
//   PQ_FORK=1 PQ_CLI=<pq-cli> forge test --match-path test/fork/PQSwapStageFork.t.sol --ffi --isolate \
//     --evm-version cancun --gas-limit 8000000000 --match-test 'robinhood|base|ethereum|elysium|bnb' -vv
//   PQ_FORK=1 PQ_CLI=<pq-cli> forge test --match-path test/fork/PQSwapStageFork.t.sol --ffi --isolate \
//     --match-test tempo --network tempo --gas-limit 8000000000 -vv
// <NAME>_FORK_URL overrides each RPC (RH, BASE, ETH, ELY, BNB, TEMPO). BNB Chain's public RPCs
// keep state for a few thousand blocks (about 15 minutes there), so its case reads the fork
// block while it is still served.

import {Test, console2} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {ShieldPoolPayments} from "../../src/ShieldPoolPayments.sol";
import {ShieldPoolCore} from "../../src/ShieldPoolCore.sol";
import {GloamProofStage} from "../../src/pq/GloamProofStage.sol";
import {GloamVaultSwap2} from "../../src/GloamVaultSwap2.sol";
import {PoolKey} from "../../src/GloamVaultSwapV4.sol";
import {GloamVaultSwapV4c} from "../../src/GloamVaultSwapV4c.sol";
import {GloamVaultSwapTempo2} from "../../src/GloamVaultSwapTempo2.sol";
import {DeployVaultSwapPQ} from "../../script/DeployVaultSwapPQ.s.sol";
import {CQuoter} from "./VaultSwapV4cFork.t.sol";

interface IUnshield {
    function unshield(bytes calldata proof, bytes32 root, bytes32 nullifier, address asset, address to, uint256 amount)
        external;
}

interface ITempoDex {
    function swapExactAmountOut(address tokenIn, address tokenOut, uint128 amountOut, uint128 maxAmountIn)
        external
        returns (uint128 amountIn);
}

contract PQSwapStageForkTest is Test {
    using stdJson for string;

    uint256 constant R = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    address constant NATIVE = address(0);
    uint256 constant DEPTH = 20;
    uint256 constant SLOT_FILLED = 6;
    uint256 constant SLOT_ZEROS = 26;
    /// Room for the transaction envelope (type, nonce, fees, gas, to, value, signature).
    uint256 constant ENVELOPE = 512;
    uint256 constant EXIT_PK = 0xE817;
    uint256 constant THIEF_PK = 0x7E1F;
    address constant PROOF_STAGE = 0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2;
    address constant TREASURY = 0xB3900ac9350903218e4c7597bAb0f008F01B30B8;
    address constant TEMPO_DEX = 0xDEc0000000000000000000000000000000000000;
    address constant TEMPO_PATHUSD = 0x20C0000000000000000000000000000000000000;
    address constant TEMPO_USDCE = 0x20C000000000000000000000b9537d11c60E8b50;
    /// Tempo's fee manager: holds the pathUSD that funds notes on the fork (the old vault's is spent).
    address constant TEMPO_FEE_MANAGER = 0xfeEC000000000000000000000000000000000000;

    string key;
    uint256 maxTx; // the chain's transaction size limit, bytes
    uint256 txCap; // the chain's per-transaction gas cap
    bool tempo;
    ShieldPoolPayments vault;
    address funder; // where a token note's money comes from on the fork
    GloamProofStage stage;
    DeployVaultSwapPQ pq;
    GloamVaultSwap2 router;
    CQuoter quoter;
    PoolKey[] pools;
    address assetIn;
    address assetOut;
    uint256 want;
    uint256 feeBps;

    address payer = makeAddr("payer");
    address relayer = makeAddr("relayer");
    address thief;
    address exitTo = makeAddr("exit to");

    struct Swap {
        string label;
        uint256 note;
        uint256 arrives;
        uint256 secretRefund;
        GloamVaultSwap2.Spend s;
        GloamVaultSwap2.Deposit d;
        GloamVaultSwap2.Deposit r;
        bytes route;
        uint256 deadline;
        address escrow;
    }

    struct Cut {
        bytes data; // the call with the written part cut out
        uint256 at; // where it goes back in
        uint256 g; // how much was cut
        address[] parts;
    }

    function setUp() public {
        if (!vm.envOr("PQ_FORK", false)) {
            vm.skip(true);
            return;
        }
        thief = vm.addr(THIEF_PK);
    }

    function test_fork_robinhood() public {
        _chainV4("robinhood-mainnet", "RH_FORK_URL", "https://rpc.mainnet.chain.robinhood.com", 95_000, 32_000_000, 2e6);
        _all();
    }

    function test_fork_base() public {
        _chainV4("base-mainnet", "BASE_FORK_URL", "https://base-rpc.publicnode.com", 131_072, 16_777_216, 2e6);
        _all();
    }

    function test_fork_ethereum() public {
        _chainV4("ethereum-mainnet", "ETH_FORK_URL", "https://ethereum-rpc.publicnode.com", 131_072, 16_777_216, 2e6);
        _all();
    }

    function test_fork_elysium() public {
        _chainV4("elysium-mainnet", "ELY_FORK_URL", "https://rpc.elysium.kinetiq.xyz", 95_000, 32_000_000, 2e6);
        _all();
    }

    /// BNB Chain: native BNB into USDT, which has 18 decimals there, so 2 USDT is 2e18.
    function test_fork_bnb() public {
        _chainV4("bnb-mainnet", "BNB_FORK_URL", "https://bsc-rpc.publicnode.com", 131_072, 16_777_216, 2e18);
        _all();
    }

    /// Run with --network tempo. pathUSD is a TIP-20 precompile: notes are funded from the
    /// fee manager's balance on the fork (deal can't write it).
    function test_fork_tempo() public {
        _chain("tempo-mainnet", "TEMPO_FORK_URL", "https://rpc.tempo.xyz", 131_072, 30_000_000);
        tempo = true;
        funder = TEMPO_FEE_MANAGER;
        assetIn = TEMPO_PATHUSD;
        assetOut = TEMPO_USDCE;
        want = 1e6;
        _all();
    }

    function _all() internal {
        _caseSwap();
        _caseRefund();
        _caseExit();
        _caseDeadline();
    }

    // ───────────────────────────────────────────────────────────── setup

    function _chain(string memory k, string memory env, string memory dflt, uint256 size, uint256 cap) internal {
        key = k;
        maxTx = size;
        txCap = cap;
        vm.createSelectFork(vm.envOr(env, dflt));
        string memory plan = vm.readFile("deployments/pq-plan.json");
        string memory base = string.concat(".networks.", k);
        vault = ShieldPoolPayments(payable(plan.readAddress(string.concat(base, ".pqVault"))));
        assertEq(block.chainid, plan.readUint(string.concat(base, ".chainId")), "the fork is the plan's chain");
        assertFalse(vault.setupMode(), "the live vault");
        feeBps = vault.withdrawFeeBps();

        stage = GloamProofStage(PROOF_STAGE);
        assertGt(PROOF_STAGE.code.length, 0, "GloamProofStage is live on this chain");

        // the router as the deploy script sends it: its checks, the factory, its read-back
        pq = new DeployVaultSwapPQ();
        pq.checkChain(block.chainid);
        router = GloamVaultSwap2(payable(pq.deploy(block.chainid)));
        assertEq(address(router), pq.pqPredicted(block.chainid), "where the script says");
        address pinned = vm.parseJsonAddress(
            vm.readFile("test/fixtures/router-pq.json"), string.concat(".chains.", vm.toString(block.chainid), ".address")
        );
        // true only in a plain (shanghai) build: the Cancun build the v4 chains need differs
        console2.log("  the pinned router's own bytes:", address(router) == pinned);
        pq.verify(block.chainid, address(router));
        console2.log(k, "router at", address(router));
        console2.log("  vault fee bps, leaves before:", feeBps, vault.nextIndex());
    }

    function _chainV4(string memory k, string memory env, string memory dflt, uint256 size, uint256 cap, uint256 w)
        internal
    {
        _chain(k, env, dflt, size, cap);
        (address pm,, PoolKey[] memory ps) = pq.config(block.chainid);
        // pools[0] is the chain's native coin against its main stablecoin; pools[1] the same pair at another fee
        for (uint256 i = 0; i < ps.length; i++) {
            pools.push(ps[i]);
        }
        assertEq(ps[0].currency0, NATIVE);
        assertEq(ps[1].currency0, NATIVE);
        assertEq(ps[1].currency1, ps[0].currency1);
        assetIn = NATIVE;
        assetOut = ps[0].currency1;
        want = w;
        quoter = new CQuoter(pm);
    }

    // ───────────────────────────────────────────────────────────── 1. the swap

    function _caseSwap() internal {
        Swap memory w = _newSwap("swap", block.timestamp + 1 hours, true);
        bytes memory call = _swapCall(w);
        assertGt(call.length + ENVELOPE, maxTx, "too large for one transaction, as on chain");
        Cut memory c = _cut(call, _spendProofAt(call), w.s.proof.length);
        assertEq(stage.join(c.data, c.at, c.parts), call, "the parts put back make the call");

        // copies that change what the proof's escrow is derived from: another escrow, refused
        _refusedCopy(w, 0, c);
        _refusedCopy(w, 1, c);
        _refusedCopy(w, 2, c);
        _refusedCopy(w, 3, c);
        // the same call to a lookalike router that pays the thief: its escrow differs, refused
        address fake = _lookalike();
        vm.prank(thief);
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        stage.forward(fake, c.data, c.at, c.parts);
        assertFalse(vault.isSpent(w.s.nullifier), "nothing above spent the note");

        uint256 depIn = vault.deposited(assetIn);
        uint256 depOut = vault.deposited(assetOut);
        uint256 tIn = _bal(assetIn, TREASURY);
        vm.prank(relayer);
        bytes memory ret = stage.forward(address(router), c.data, c.at, c.parts);
        uint256 used = vm.lastFrameGas().gasTotalUsed;
        uint256 spent = abi.decode(ret, (uint256));
        _gasLine("forward swap", used, _fwdCalldata(address(router), c));

        assertTrue(vault.isSpent(w.s.nullifier), "the note is spent");
        assertTrue(vault.commitmentSeen(w.d.commitment), "the new note is in the vault");
        assertEq(vault.deposited(assetIn), depIn - w.note, "the note left");
        assertEq(vault.deposited(assetOut), depOut + want, "the new note is exact");
        assertEq(_bal(assetIn, TREASURY) - tIn, w.arrives - spent, "the leftover goes to the treasury");
        assertEq(_bal(assetIn, address(router)), 0, "router holds no input");
        assertEq(_bal(assetOut, address(router)), 0, "router holds no output");
        assertEq(_bal(assetIn, w.escrow), 0, "escrow empty");
        assertGt(w.escrow.code.length, 0, "escrow opened");
        console2.log("  swap spent / note:", spent, w.note);

        // a replay finds the note spent and nothing waiting: refused
        vm.prank(thief);
        vm.expectRevert(GloamVaultSwap2.BadRefund.selector);
        stage.forward(address(router), c.data, c.at, c.parts);
        console2.log("  CASE swap ok");
    }

    /// kind 0: another new note; 1: the thief's exit key; 2: a later deadline; 3: another route
    /// (Tempo has none: another refund note instead).
    function _refusedCopy(Swap memory w, uint256 kind, Cut memory like) internal {
        GloamVaultSwap2.Deposit memory d = w.d;
        GloamVaultSwap2.Deposit memory r = w.r;
        address exitKey = vm.addr(EXIT_PK);
        uint256 deadline = w.deadline;
        bytes memory route = w.route;
        if (kind == 0) d = GloamVaultSwap2.Deposit(w.d.proof, bytes32(uint256(keccak256("copier note")) % R), d.asset, d.amount);
        if (kind == 1) exitKey = thief;
        if (kind == 2) deadline = w.deadline + 1 days;
        if (kind == 3 && tempo) r = GloamVaultSwap2.Deposit(w.r.proof, bytes32(uint256(keccak256("copier refund")) % R), r.asset, r.amount);
        if (kind == 3 && !tempo) {
            PoolKey[] memory other = new PoolKey[](1);
            other[0] = pools[1];
            route = abi.encode(other);
        }
        bytes memory theirs = abi.encodeCall(GloamVaultSwap2.swap, (w.s, d, r, route, exitKey, deadline));
        Cut memory t = _cutLike(theirs, like);
        vm.prank(thief);
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        stage.forward(address(router), t.data, t.at, t.parts);
    }

    function _lookalike() internal returns (address) {
        if (tempo) return address(new GloamVaultSwapTempo2(address(vault), thief, TEMPO_DEX));
        (address pm, address weth,) = pq.config(block.chainid);
        return address(new GloamVaultSwapV4c(address(vault), thief, pm, weth, thief, pools));
    }

    // ───────────────────────────────────────────────────────────── 2. the refund

    function _caseRefund() internal {
        Swap memory w = _newSwap("refund", block.timestamp + 1 hours, false);
        bytes memory call = _swapCall(w);
        Cut memory c = _cut(call, _spendProofAt(call), w.s.proof.length);

        _forceUnshield(w, c);

        // the staged swap now takes the refund path, whose proof it carries only as a placeholder
        vm.prank(relayer);
        vm.expectRevert();
        stage.forward(address(router), c.data, c.at, c.parts);

        _refund(w);

        vm.prank(thief);
        vm.expectRevert(GloamVaultSwap2.BadRefund.selector);
        stage.forward(address(router), c.data, c.at, c.parts);
        bytes memory sig = _sign(EXIT_PK, router.exitDigest(w.escrow, exitTo));
        vm.prank(relayer);
        vm.expectRevert(GloamVaultSwap2.BadExit.selector);
        router.exit(assetIn, _key(w), exitTo, sig);
        console2.log("  CASE refund ok");
    }

    // ───────────────────────────────────────────────────────────── 3. the exit

    function _caseExit() internal {
        Swap memory w = _newSwap("exit", block.timestamp + 1 hours, false);
        bytes memory call = _swapCall(w);
        Cut memory c = _cut(call, _spendProofAt(call), w.s.proof.length);
        GloamVaultSwap2.EscrowKey memory k = _key(w);
        bytes memory sig = _sign(EXIT_PK, router.exitDigest(w.escrow, exitTo));

        // the note is still in the vault: nothing to take out
        vm.prank(relayer);
        vm.expectRevert(GloamVaultSwap2.BadExit.selector);
        router.exit(assetIn, k, exitTo, sig);

        _forceUnshield(w, c);

        // another key, or another address than the one signed: refused
        bytes memory thiefSig = _sign(THIEF_PK, router.exitDigest(w.escrow, thief));
        vm.prank(thief);
        vm.expectRevert(GloamVaultSwap2.BadExit.selector);
        router.exit(assetIn, k, thief, thiefSig);
        vm.prank(thief);
        vm.expectRevert(GloamVaultSwap2.BadExit.selector);
        router.exit(assetIn, k, thief, sig);

        uint256 before = _bal(assetIn, exitTo);
        bytes memory exitCall = abi.encodeCall(GloamVaultSwap2.exit, (assetIn, k, exitTo, sig));
        vm.prank(relayer);
        uint256 got = router.exit(assetIn, k, exitTo, sig);
        uint256 used = vm.lastFrameGas().gasTotalUsed;
        _gasLine("exit", used, exitCall);
        assertEq(got, w.arrives, "all that waited");
        assertEq(_bal(assetIn, exitTo) - before, w.arrives, "paid to the signed address");
        assertEq(_bal(assetIn, w.escrow), 0, "escrow empty");
        assertEq(_bal(assetIn, address(router)), 0, "never through the router");

        // nothing waits now: the refund and the staged swap are refused
        bytes memory late = _refundCall(w, _proveRefund(w));
        vm.prank(relayer);
        (bool ok,) = address(router).call(late);
        assertFalse(ok, "no refund after the exit");
        vm.prank(relayer);
        vm.expectRevert(GloamVaultSwap2.BadRefund.selector);
        stage.forward(address(router), c.data, c.at, c.parts);
        console2.log("  CASE exit ok");
    }

    // ───────────────────────────────────────────────────────────── 4. the deadline

    function _caseDeadline() internal {
        Swap memory w = _newSwap("deadline", block.timestamp + 10 minutes, true);
        bytes memory call = _swapCall(w);
        Cut memory c = _cut(call, _spendProofAt(call), w.s.proof.length);

        vm.warp(w.deadline + 1);
        vm.prank(relayer);
        vm.expectRevert(GloamVaultSwap2.SwapExpired.selector);
        stage.forward(address(router), c.data, c.at, c.parts);
        assertFalse(vault.isSpent(w.s.nullifier), "a late swap leaves the note in the vault");

        // the call is public: a copier can still force the unshield to the escrow after the
        // deadline. The refund has no deadline and puts the note back.
        _forceUnshield(w, c);
        _refund(w);
        console2.log("  CASE deadline ok");
    }

    // ───────────────────────────────────────────────────────────── the forced unshield and the refund

    /// A copier sends the note's unshield alone, to the swap's escrow, reusing the written parts.
    function _forceUnshield(Swap memory w, Cut memory like) internal {
        bytes memory u =
            abi.encodeCall(IUnshield.unshield, (w.s.proof, w.s.root, w.s.nullifier, w.s.asset, w.escrow, w.s.amount));
        uint256 at = 4 + _word(u, 4) + 32;
        assertLe(like.g, w.s.proof.length);
        Cut memory t;
        t.at = at;
        t.g = like.g;
        t.parts = like.parts;
        t.data = bytes.concat(_slice(u, 0, at), _slice(u, at + like.g, u.length - at - like.g));
        assertEq(stage.join(t.data, t.at, t.parts), u, "the written parts are the proof's start");
        uint256 dep = vault.deposited(assetIn);
        vm.prank(thief);
        stage.forward(address(vault), t.data, t.at, t.parts);
        uint256 used = vm.lastFrameGas().gasTotalUsed;
        _gasLine("forward unshield alone", used, _fwdCalldata(address(vault), t));
        assertTrue(vault.isSpent(w.s.nullifier));
        assertEq(vault.deposited(assetIn), dep - w.note);
        assertEq(_bal(assetIn, w.escrow), w.arrives, "the note waits at the escrow, less the vault's fee");
        assertEq(_bal(assetIn, thief), 0, "nothing for the copier");
    }

    function _refund(Swap memory w) internal {
        bytes memory rc = _refundCall(w, _proveRefund(w));
        _sizeLine("refund (one transaction)", rc.length);
        uint256 dep = vault.deposited(assetIn);
        vm.prank(relayer);
        (bool ok, bytes memory ret) = address(router).call(rc);
        uint256 used = vm.lastFrameGas().gasTotalUsed;
        assertTrue(ok, "refunded");
        assertEq(abi.decode(ret, (uint256)), 0, "a refund spends nothing");
        _gasLine("refund", used, rc);
        assertTrue(vault.commitmentSeen(w.r.commitment), "the refund note is in the vault");
        assertEq(vault.deposited(assetIn), dep + w.arrives, "the note is back, less the vault's fee");
        assertEq(_bal(assetIn, w.escrow), 0, "escrow empty");
        assertEq(_bal(assetIn, address(router)), 0, "router holds nothing");
    }

    /// The refund as the relay sends it: the refund note's real proof, placeholders for the two
    /// proofs the refund path never reads.
    function _refundCall(Swap memory w, bytes memory refundProof) internal pure returns (bytes memory) {
        GloamVaultSwap2.Spend memory s = GloamVaultSwap2.Spend(new bytes(64), w.s.root, w.s.nullifier, w.s.asset, w.s.amount);
        GloamVaultSwap2.Deposit memory d = GloamVaultSwap2.Deposit(new bytes(64), w.d.commitment, w.d.asset, w.d.amount);
        GloamVaultSwap2.Deposit memory r = GloamVaultSwap2.Deposit(refundProof, w.r.commitment, w.r.asset, w.r.amount);
        return abi.encodeCall(GloamVaultSwap2.swap, (s, d, r, w.route, vm.addr(EXIT_PK), w.deadline));
    }

    function _proveRefund(Swap memory w) internal returns (bytes memory proof) {
        bytes32 c;
        (c,, proof) = abi.decode(_ffi3("pqshield", w.secretRefund, w.arrives, assetIn), (bytes32, bytes32, bytes));
        assertEq(c, w.r.commitment, "the refund note made in advance");
    }

    // ───────────────────────────────────────────────────────────── a swap's notes and proofs

    function _newSwap(string memory label, uint256 deadline, bool realOut) internal returns (Swap memory w) {
        w.label = label;
        w.deadline = deadline;
        w.note = _noteFor();
        w.arrives = w.note - (w.note * feeBps) / 10_000;
        if (!tempo) {
            PoolKey[] memory hop = new PoolKey[](1);
            hop[0] = pools[0];
            w.route = abi.encode(hop);
        }
        uint256 secretIn = _secret(label, "in");
        _deposit(secretIn, w.note);
        (uint256 idx, string memory path) = _lastLeafPath();

        uint256 secretOut = _secret(label, "out");
        if (realOut) {
            (bytes32 cOut,, bytes memory pOut) = abi.decode(_ffi3("pqshield", secretOut, want, assetOut), (bytes32, bytes32, bytes));
            w.d = GloamVaultSwap2.Deposit(pOut, cOut, assetOut, want);
        } else {
            (bytes32 cOut,) = abi.decode(_ffi3("commit", secretOut, want, assetOut), (bytes32, bytes32));
            w.d = GloamVaultSwap2.Deposit(new bytes(64), cOut, assetOut, want);
        }
        w.secretRefund = _secret(label, "refund");
        (bytes32 cRefund,) = abi.decode(_ffi3("commit", w.secretRefund, w.arrives, assetIn), (bytes32, bytes32));
        w.r = GloamVaultSwap2.Deposit(new bytes(64), cRefund, assetIn, w.arrives);

        (, bytes32 nullifier) = abi.decode(_ffi3("commit", secretIn, w.note, assetIn), (bytes32, bytes32));
        w.s.nullifier = nullifier;
        w.s.amount = w.note;
        w.escrow = router.escrowFor(assetIn, _key(w));
        (bytes32 root, bytes32 n, bytes memory pIn) = _proveCash(secretIn, w.note, w.escrow, idx, path);
        assertEq(n, nullifier, "the cash out spends the note");
        assertEq(root, vault.currentRoot(), "proved against the live vault's root");
        w.s = GloamVaultSwap2.Spend(pIn, root, n, assetIn, w.note);
        console2.log(string.concat("  ", label, ": note, proof bytes in / out:"), w.note, pIn.length, w.d.proof.length);
    }

    /// A note that leaves 1% over the swap's cost after the vault's fee.
    function _noteFor() internal returns (uint256) {
        uint256 cost;
        if (tempo) {
            cost = _tempoCost();
        } else {
            PoolKey[] memory hop = new PoolKey[](1);
            hop[0] = pools[0];
            bool[] memory z = new bool[](1);
            z[0] = true; // the native coin is currency0
            (cost,) = quoter.quote(hop, z, want);
        }
        return ((cost * 10_100) / 10_000 * 10_000) / (10_000 - feeBps) + 2;
    }

    /// What the Stablecoin DEX takes for `want` right now: a real swap, then the fork put back.
    function _tempoCost() internal returns (uint256 cost) {
        uint256 snap = vm.snapshotState();
        address probe = makeAddr("probe");
        uint256 cap = want * 2;
        vm.prank(funder);
        (bool ok,) = assetIn.call(abi.encodeWithSignature("transfer(address,uint256)", probe, cap));
        assertTrue(ok, "probe funded");
        vm.startPrank(probe);
        (ok,) = assetIn.call(abi.encodeWithSignature("approve(address,uint256)", TEMPO_DEX, cap));
        cost = ITempoDex(TEMPO_DEX).swapExactAmountOut(assetIn, assetOut, uint128(want), uint128(cap));
        vm.stopPrank();
        vm.revertToState(snap);
    }

    function _key(Swap memory w) internal pure returns (GloamVaultSwap2.EscrowKey memory) {
        return GloamVaultSwap2.EscrowKey(
            w.s.nullifier,
            w.s.amount,
            w.d.commitment,
            w.d.asset,
            w.d.amount,
            w.r.commitment,
            w.r.amount,
            keccak256(w.route),
            vm.addr(EXIT_PK),
            w.deadline
        );
    }

    function _swapCall(Swap memory w) internal pure returns (bytes memory) {
        return abi.encodeCall(GloamVaultSwap2.swap, (w.s, w.d, w.r, w.route, vm.addr(EXIT_PK), w.deadline));
    }

    /// Where s.proof's first byte is in a swap call: the selector, then s's offset, then the
    /// proof's offset inside s, then its length word.
    function _spendProofAt(bytes memory call) internal pure returns (uint256 at) {
        uint256 sAt = 4 + _word(call, 4);
        at = sAt + _word(call, sAt) + 32;
    }

    function _secret(string memory label, string memory what) internal view returns (uint256) {
        return uint256(keccak256(bytes(string.concat(key, " ", label, " ", what)))) % R;
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    // ───────────────────────────────────────────────────────────── cutting and writing

    /// Cut from `at` (the unshield proof's first byte) as much as keeps forward() within one
    /// transaction, write the cut part first, in as few transactions as the size limit and gas
    /// cap allow, and log both. The cut stays inside the proof.
    function _cut(bytes memory call, uint256 at, uint256 proofLen) internal returns (Cut memory c) {
        uint256 maxPart = stage.MAX_PART();
        c.at = at;
        uint256 nParts;
        for (nParts = 1; nParts < 16; nParts++) {
            // forward(target, data, at, parts): selector, 4 head words, data length + padded data,
            // parts length + one word each
            uint256 room = maxTx - ENVELOPE - (4 + 4 * 32 + 32 + 32 + 32 * nParts);
            uint256 keep = (room / 32) * 32;
            c.g = call.length > keep ? call.length - keep : 0;
            if (c.g <= nParts * maxPart) break;
        }
        require(c.g > 0 && c.g <= proofLen, "the cut stays inside the unshield proof");
        nParts = (c.g + maxPart - 1) / maxPart;
        bytes memory cutOut = _slice(call, c.at, c.g);
        c.data = bytes.concat(_slice(call, 0, c.at), _slice(call, c.at + c.g, call.length - c.at - c.g));
        bytes[] memory parts = new bytes[](nParts);
        for (uint256 i = 0; i < nParts; i++) {
            uint256 from = i * maxPart;
            parts[i] = _slice(cutOut, from, c.g - from < maxPart ? c.g - from : maxPart);
        }
        c.parts = _write(parts);
        _sizeLine("forward", _fwdCalldata(address(router), c).length);
    }

    /// Another call over the same proof at the same place: the same cut, the same written parts.
    function _cutLike(bytes memory call, Cut memory like) internal view returns (Cut memory c) {
        c.at = like.at;
        c.g = like.g;
        c.parts = like.parts;
        c.data = bytes.concat(_slice(call, 0, c.at), _slice(call, c.at + c.g, call.length - c.at - c.g));
        assertEq(stage.join(c.data, c.at, c.parts), call, "the same proof, the same parts");
    }

    /// Writes the parts: the first alone, to measure what one costs on this chain, then the
    /// rest in batches that fit the size limit and stay under 90% of the gas cap.
    function _write(bytes[] memory parts) internal returns (address[] memory head) {
        head = new address[](parts.length);
        uint256 perPart;
        uint256 i0 = 0;
        while (i0 < parts.length) {
            uint256 i1 = i0 + 1;
            while (perPart != 0 && i1 < parts.length) {
                bytes[] memory tryParts = _sub(parts, i0, i1 + 1);
                bytes memory cd = abi.encodeCall(GloamProofStage.stageMany, (tryParts));
                if (cd.length + ENVELOPE > maxTx) break;
                // perPart is a whole one-part transaction, so this over-counts by 21,000 a part
                if (perPart * tryParts.length > (txCap * 9) / 10) break;
                i1++;
            }
            bytes[] memory batch = _sub(parts, i0, i1);
            for (uint256 j = 0; j < batch.length; j++) {
                assertEq(stage.partAddress(batch[j]), _predict(batch[j]), "a part's address follows from its bytes");
            }
            bytes memory batchCd = abi.encodeCall(GloamProofStage.stageMany, (batch));
            vm.prank(relayer);
            address[] memory got = stage.stageMany(batch);
            uint256 used = vm.lastFrameGas().gasTotalUsed;
            for (uint256 j = 0; j < got.length; j++) {
                head[i0 + j] = got[j];
                assertTrue(stage.isStaged(got[j]));
            }
            if (perPart == 0) perPart = used;
            _sizeLine("write parts", batchCd.length);
            _gasLine(string.concat("write ", vm.toString(batch.length), " part(s)"), used, batchCd);
            i0 = i1;
        }
    }

    function _fwdCalldata(address target, Cut memory c) internal pure returns (bytes memory) {
        return abi.encodeCall(GloamProofStage.forward, (target, c.data, c.at, c.parts));
    }

    function _predict(bytes memory data) internal pure returns (address) {
        bytes memory init = abi.encodePacked(hex"61", uint16(data.length + 1), hex"80600c6000396000f3", hex"00", data);
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), PROOF_STAGE, bytes32(0), keccak256(init))))));
    }

    function _sub(bytes[] memory a, uint256 from, uint256 to) internal pure returns (bytes[] memory out) {
        out = new bytes[](to - from);
        for (uint256 i = from; i < to; i++) {
            out[i - from] = a[i];
        }
    }

    function _word(bytes memory b, uint256 at) internal pure returns (uint256 w) {
        assembly ("memory-safe") {
            w := mload(add(add(b, 32), at))
        }
    }

    function _slice(bytes memory b, uint256 from, uint256 len) internal pure returns (bytes memory out) {
        out = new bytes(len);
        assembly ("memory-safe") {
            let src := add(add(b, 32), from)
            let dst := add(out, 32)
            for { let i := 0 } lt(i, len) { i := add(i, 32) } { mstore(add(dst, i), mload(add(src, i))) }
            mstore(0x40, add(dst, and(add(len, 63), not(31)))) // keep the free pointer past any overrun
        }
    }

    // ───────────────────────────────────────────────────────────── notes, proofs, balances

    function _deposit(uint256 secret, uint256 amount) internal {
        (bytes32 c,, bytes memory proof) = abi.decode(_ffi3("pqshield", secret, amount, assetIn), (bytes32, bytes32, bytes));
        if (assetIn == NATIVE) {
            vm.deal(payer, amount);
            vm.prank(payer);
            vault.shieldBound{value: amount}(assetIn, amount, c, proof);
        } else {
            vm.prank(funder);
            (bool ok,) = assetIn.call(abi.encodeWithSignature("transfer(address,uint256)", payer, amount));
            assertTrue(ok, "funded on the fork");
            vm.startPrank(payer);
            (ok,) = assetIn.call(abi.encodeWithSignature("approve(address,uint256)", address(vault), amount));
            assertTrue(ok);
            vault.shieldBound(assetIn, amount, c, proof);
            vm.stopPrank();
        }
        assertTrue(vault.commitmentSeen(c), "deposited");
    }

    function _proveCash(uint256 secret, uint256 amount, address to, uint256 idx, string memory path)
        internal
        returns (bytes32 root, bytes32 n, bytes memory proof)
    {
        string[] memory cmd = new string[](9);
        cmd[0] = "node";
        cmd[1] = "circuits/scripts/pq-migrate-prove.mjs";
        cmd[2] = "pqunshield";
        cmd[3] = vm.toString(secret);
        cmd[4] = vm.toString(amount);
        cmd[5] = vm.toString(assetIn);
        cmd[6] = vm.toString(to);
        cmd[7] = vm.toString(idx);
        cmd[8] = path;
        (root, n, proof) = abi.decode(vm.ffi(cmd), (bytes32, bytes32, bytes));
    }

    function _ffi3(string memory mode, uint256 secret, uint256 amount, address asset) internal returns (bytes memory) {
        string[] memory cmd = new string[](6);
        cmd[0] = "node";
        cmd[1] = "circuits/scripts/pq-migrate-prove.mjs";
        cmd[2] = mode;
        cmd[3] = vm.toString(secret);
        cmd[4] = vm.toString(amount);
        cmd[5] = vm.toString(asset);
        return vm.ffi(cmd);
    }

    function _lastLeafPath() internal view returns (uint256 idx, string memory path) {
        idx = vault.nextIndex() - 1;
        for (uint256 l = 0; l < DEPTH; l++) {
            uint256 slot = ((idx >> l) & 1) == 1 ? SLOT_FILLED + l : SLOT_ZEROS + l;
            string memory sib = vm.toString(uint256(vm.load(address(vault), bytes32(slot))));
            path = l == 0 ? sib : string.concat(path, ",", sib);
        }
    }

    function _bal(address token, address who) internal view returns (uint256) {
        if (token == NATIVE) return who.balance;
        (, bytes memory r) = token.staticcall(abi.encodeWithSignature("balanceOf(address)", who));
        return abi.decode(r, (uint256));
    }

    /// A transaction's calldata gas (21,000, 16 a nonzero byte, 4 a zero byte) and the
    /// EIP-7623 floor (10 a zero byte, 40 a nonzero byte), which it pays instead when more.
    function _txGas(bytes memory cd) internal pure returns (uint256 std, uint256 floor) {
        uint256 zeros;
        assembly ("memory-safe") {
            let p := add(cd, 32)
            let end := add(p, mload(cd))
            for {} lt(p, end) { p := add(p, 1) } { zeros := add(zeros, iszero(byte(0, mload(p)))) }
        }
        uint256 nonzero = cd.length - zeros;
        std = 21_000 + 16 * nonzero + 4 * zeros;
        floor = 21_000 + 10 * zeros + 40 * nonzero;
    }

    function _sizeLine(string memory op, uint256 calldataLen) internal view {
        assertLe(calldataLen + ENVELOPE, maxTx, string.concat(op, ": fits the chain's transaction size limit"));
        console2.log(string.concat("  SIZE ", op, " calldata bytes / limit:"), calldataLen, maxTx);
    }

    /// The whole transaction's gas against the chain's cap. lastFrameGas already counts the
    /// 21,000 and the calldata; a transaction pays the EIP-7623 floor instead when that is more.
    function _gasLine(string memory op, uint256 used, bytes memory cd) internal view {
        (, uint256 floor) = _txGas(cd);
        uint256 total = floor > used ? floor : used;
        assertLt(total, txCap, string.concat(op, ": under the chain's per-transaction gas cap"));
        console2.log(string.concat("  GAS ", op, " / cap:"), total, txCap);
    }
}
