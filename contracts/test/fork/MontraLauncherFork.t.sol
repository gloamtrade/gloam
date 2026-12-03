// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// GloamMontraLauncher against Montra's REAL contracts on Elysium mainnet (registry,
// factory, router, hook, Uniswap v4 PoolManager), on a local fork. A fresh vault
// with accept-all verifiers (and the unshield "proof" bound to its `to`) stands in
// for the live one, as in GloamNamesRegistrarFork.t.sol: the circuits are the live
// vault's, unchanged. Also runs the deploy script against the live vault.
//
// Off by default (it reads mainnet over RPC). From contracts/:
//   ELYSIUM_FORK=1 forge test --match-path test/fork/MontraLauncherFork.t.sol -vv

import {Test, console2} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {ShieldPoolPayments} from "../../src/ShieldPoolPayments.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {GloamMontraLauncher, IMontraFactory, MontraPoolKey} from "../../src/GloamMontraLauncher.sol";
import {DeployGloamMontraLauncher} from "../../script/DeployGloamMontraLauncher.s.sol";

interface IERC20M {
    function balanceOf(address) external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
}

interface IMontraRegistryM {
    function get(bytes32 key) external view returns (address);
}

interface ILaunchHookM {
    function poolKey(bytes32 poolId) external view returns (MontraPoolKey memory);
}

contract MAccept is IVerifier {
    function verify(bytes calldata, uint256[] calldata) external pure returns (bool) {
        return true;
    }
}

contract MBind is IVerifier {
    function verify(bytes calldata proof, uint256[] calldata inputs) external pure returns (bool) {
        if (inputs.length != 5) return true;
        return abi.decode(proof, (address)) == address(uint160(inputs[4]));
    }
}

contract MontraLauncherForkTest is Test {
    using stdJson for string;

    address constant REGISTRY = 0xF1E2FA75422F889e565F3142bdbf60B28dce2aa7;
    address constant LIVE_VAULT = 0x89d3042390204f57b8b4F8949D3c2203E4002164;
    address constant TREASURY = 0xB3900ac9350903218e4c7597bAb0f008F01B30B8;
    address constant NATIVE = address(0);
    address constant HOLDERS = address(1);
    uint16 constant FEE_BPS = 50;
    bytes32 constant LAUNCHED_SIG =
        keccak256("TokenLaunched(address,address,bytes32,uint256,address,bool,uint256,int24,address,bool,uint256,uint256)");

    bool on;
    ShieldPoolPayments pool;
    GloamMontraLauncher launcher;
    IMontraFactory factory;
    address router;
    uint256 hypeRow = type(uint256).max;
    uint256 otherRow = type(uint256).max;

    address depositor = makeAddr("depositor");
    address relayer = makeAddr("relayer");
    address dev = makeAddr("fresh-launch-wallet");
    address buyer = makeAddr("fresh-buy-wallet");
    uint256 exitPk = 0xE417;

    struct L {
        GloamMontraLauncher.Spend s;
        IMontraFactory.LaunchParams p;
        address to;
        GloamMontraLauncher.Refund r;
        address exitKey;
        uint256 deadline;
    }

    struct B {
        GloamMontraLauncher.Spend s;
        GloamMontraLauncher.Buy b;
        GloamMontraLauncher.Refund r;
        address exitKey;
        uint256 deadline;
    }

    function setUp() public {
        if (!vm.envOr("ELYSIUM_FORK", false)) return;
        on = true;
        vm.createSelectFork("https://rpc.elysium.kinetiq.xyz");
        pool = new ShieldPoolPayments(_deployPoseidon(), address(new MBind()));
        pool.setShieldVerifier(address(new MAccept()));
        pool.setWithdrawFee(FEE_BPS, makeAddr("feeTo"));
        pool.turnOnDepositLimits();
        pool.setDepositLimit(NATIVE, 50 ether, 500 ether);
        vm.deal(depositor, 100 ether);
        vm.startPrank(depositor);
        for (uint256 i = 0; i < 4; i++) pool.shieldBound{value: 10 ether}(NATIVE, 10 ether, bytes32(uint256(0xF00D + i)), hex"00");
        vm.stopPrank();
        launcher = new GloamMontraLauncher(address(pool), REGISTRY, TREASURY);
        factory = launcher.factory();
        router = IMontraRegistryM(REGISTRY).get(bytes32("router"));
        // the first enabled HYPE row, and the first enabled row paid in something else
        uint256 n = 12;
        for (uint256 i = 0; i < n; i++) {
            IMontraFactory.LaunchConfig memory c = factory.getConfig(i);
            if (c.enabled && c.quote == NATIVE && hypeRow == type(uint256).max) hypeRow = i;
        }
        uint256 count = _configCount();
        for (uint256 i = count; i > count - 12; i--) {
            IMontraFactory.LaunchConfig memory c = factory.getConfig(i - 1);
            if (c.enabled && c.quote != NATIVE) {
                otherRow = i - 1;
                break;
            }
        }
        require(hypeRow != type(uint256).max, "no enabled HYPE row");
    }

    // ───────────────────────────────────────────────────────────── launch

    function test_private_launch_names_the_launcher_as_creator_and_pays_the_fresh_wallet() public {
        if (!on) return;
        L memory k = _launchCall(1, 1 ether, 0.5 ether, dev, _single(dev));
        vm.recordLogs();
        vm.prank(relayer);
        address token = launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);

        (address creator, address feeRecipient, uint256 firstBuyIn, uint256 firstBuyOut, bytes32 poolId) = _launched(token);
        assertEq(creator, address(launcher), "Montra records the shared launcher as creator");
        assertEq(feeRecipient, dev, "the creator's share pays the address the launch named");
        assertEq(firstBuyIn, 0.5 ether, "first buy as asked");
        assertGt(firstBuyOut, 0, "first buy bought tokens");
        assertEq(IERC20M(token).balanceOf(dev), firstBuyOut, "the whole first buy reached the fresh wallet");
        // the note was 1 HYPE: 0.5 HYPE launched, the rest (less the vault's fee) is gas for the fresh wallet
        uint256 arrived = 1 ether - _fee(1 ether);
        assertEq(dev.balance, arrived - 0.5 ether - factory.launchFee(), "leftover HYPE went to the fresh wallet");
        assertTrue(pool.isSpent(k.s.nullifier), "note spent");
        assertEq(IERC20M(token).balanceOf(address(launcher)), 0, "launcher keeps no tokens");
        assertEq(address(launcher).balance, 0, "launcher keeps no HYPE");
        assertTrue(poolId != bytes32(0), "a pool was made");
        console2.log("launched", token, "tokens to fresh wallet", firstBuyOut);
    }

    function test_private_launch_can_pay_the_holders() public {
        if (!on) return;
        L memory k = _launchCall(2, 0.2 ether, 0.1 ether, dev, _single(HOLDERS));
        vm.recordLogs();
        vm.prank(relayer);
        address token = launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);
        (, address feeRecipient,,,) = _launched(token);
        assertEq(feeRecipient, token, "HOLDERS names the token itself");
    }

    function test_launch_with_no_first_buy_just_hands_the_note_to_the_fresh_wallet() public {
        if (!on) return;
        L memory k = _launchCall(3, 0.05 ether, 0, dev, _single(dev));
        vm.prank(relayer);
        address token = launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);
        assertEq(IERC20M(token).balanceOf(dev), 0);
        assertEq(dev.balance, 0.05 ether - _fee(0.05 ether) - factory.launchFee());
    }

    function test_copied_launch_with_another_wallet_is_refused_by_the_vault() public {
        if (!on) return;
        L memory k = _launchCall(4, 1 ether, 0.5 ether, dev, _single(dev));
        vm.prank(relayer);
        vm.expectRevert(); // InvalidProof: the proof names the honest launch's escrow
        launcher.launch(k.s, k.p, makeAddr("thief"), k.r, k.exitKey, k.deadline);

        // changing what the launch pays, or its name, breaks it the same way
        k.p.feeRecipients = _single(makeAddr("thief"));
        vm.prank(relayer);
        vm.expectRevert();
        launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);
        assertFalse(pool.isSpent(bytes32(uint256(4))), "note stays in the vault");
    }

    function test_launch_refuses_fee_routes_that_pay_the_launcher_or_nobody() public {
        if (!on) return;
        L memory k = _launchCall(5, 1 ether, 0.5 ether, dev, new address[](0));
        vm.expectRevert(GloamMontraLauncher.BadFeeRoute.selector);
        launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);

        k = _launchCall(5, 1 ether, 0.5 ether, dev, _single(address(launcher)));
        vm.expectRevert(GloamMontraLauncher.BadFeeRoute.selector);
        launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);
    }

    function test_launch_refuses_a_row_paid_in_another_asset() public {
        if (!on || otherRow == type(uint256).max) return;
        L memory k = _launchCall(6, 1 ether, 0.5 ether, dev, _single(dev));
        k.p.configId = otherRow;
        k = _rebind(k);
        vm.expectRevert(GloamMontraLauncher.WrongAsset.selector);
        launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);
    }

    function test_launch_after_its_deadline_is_refused() public {
        if (!on) return;
        L memory k = _launchCall(7, 1 ether, 0.5 ether, dev, _single(dev));
        vm.warp(k.deadline + 1);
        vm.expectRevert(GloamMontraLauncher.Expired.selector);
        launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);
    }

    function test_launch_stops_when_montra_repoints_its_factory() public {
        if (!on) return;
        L memory k = _launchCall(8, 1 ether, 0.5 ether, dev, _single(dev));
        vm.mockCall(REGISTRY, abi.encodeWithSignature("get(bytes32)", bytes32("factory")), abi.encode(makeAddr("other")));
        vm.expectRevert(GloamMontraLauncher.MontraMoved.selector);
        launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);
    }

    function test_launch_too_big_for_the_note_reverts_and_keeps_the_note() public {
        if (!on) return;
        L memory k = _launchCall(9, 1 ether, 1 ether, dev, _single(dev));
        vm.expectRevert(); // ShortInput: the vault kept its fee
        launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);
        assertFalse(pool.isSpent(bytes32(uint256(9))));
    }

    // ──────────────────────────────────────────────────────────────── buy

    function test_private_buy_sends_tokens_and_gas_to_the_fresh_wallet() public {
        if (!on) return;
        (address token, MontraPoolKey memory key) = _launchOne(20);
        bool zeroForOne = key.currency0 == NATIVE;
        B memory k = _buyCall(21, 1 ether, key, zeroForOne, buyer, 0.01 ether, 1);
        vm.prank(relayer);
        uint256 out = launcher.buy(k.s, k.b, k.r, k.exitKey, k.deadline);
        assertGt(out, 0);
        assertEq(IERC20M(token).balanceOf(buyer), out, "tokens went straight to the fresh wallet");
        assertEq(buyer.balance, 0.01 ether, "the kept HYPE is gas for the fresh wallet");
        assertEq(address(launcher).balance, 0, "launcher keeps no HYPE");
        assertEq(IERC20M(token).balanceOf(address(launcher)), 0, "launcher keeps no tokens");
    }

    function test_buy_below_its_minimum_reverts_and_keeps_the_note() public {
        if (!on) return;
        (, MontraPoolKey memory key) = _launchOne(22);
        B memory k = _buyCall(23, 0.1 ether, key, key.currency0 == NATIVE, buyer, 0, type(uint128).max);
        vm.expectRevert();
        launcher.buy(k.s, k.b, k.r, k.exitKey, k.deadline);
        assertFalse(pool.isSpent(bytes32(uint256(23))));
    }

    function test_buy_refuses_a_pool_montra_does_not_know() public {
        if (!on) return;
        (, MontraPoolKey memory key) = _launchOne(24);
        key.hooks = makeAddr("not-a-montra-hook");
        B memory k = _buyCall(25, 0.1 ether, key, key.currency0 == NATIVE, buyer, 0, 1);
        vm.expectRevert(GloamMontraLauncher.UnknownPool.selector);
        launcher.buy(k.s, k.b, k.r, k.exitKey, k.deadline);
    }

    function test_buy_refuses_selling_into_hype() public {
        if (!on) return;
        (, MontraPoolKey memory key) = _launchOne(26);
        // the note is HYPE, but this side spends the token
        B memory k = _buyCall(27, 0.1 ether, key, key.currency0 != NATIVE, buyer, 0, 1);
        vm.expectRevert(GloamMontraLauncher.WrongAsset.selector);
        launcher.buy(k.s, k.b, k.r, k.exitKey, k.deadline);
    }

    function test_buy_through_a_router_montra_replaced_is_refused() public {
        if (!on) return;
        (, MontraPoolKey memory key) = _launchOne(28);
        B memory k = _buyCall(29, 0.1 ether, key, key.currency0 == NATIVE, buyer, 0, 1);
        vm.mockCall(REGISTRY, abi.encodeWithSignature("get(bytes32)", bytes32("router")), abi.encode(makeAddr("new-router")));
        vm.expectRevert(GloamMontraLauncher.MontraMoved.selector);
        launcher.buy(k.s, k.b, k.r, k.exitKey, k.deadline);
    }

    // ───────────────────────────────────────────── refund and exit

    function test_unshield_sent_alone_is_put_back_as_the_refund_note() public {
        if (!on) return;
        L memory k = _launchCall(40, 1 ether, 0.5 ether, dev, _single(dev));
        address escrow = launcher.escrowFor(NATIVE, _key(k.s, launcher.launchHash(k.p, k.to), k.r, k.exitKey, k.deadline));
        // a watcher copies the unshield out of the launch and sends it alone
        pool.unshield(k.s.proof, k.s.root, k.s.nullifier, NATIVE, escrow, k.s.amount);
        assertEq(escrow.balance, 1 ether - _fee(1 ether));

        vm.prank(relayer);
        address token = launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);
        assertEq(token, address(0), "no launch on a refund");
        assertTrue(pool.commitmentSeen(k.r.commitment), "the refund note is back in the vault");
        assertEq(escrow.balance, 0);
        assertEq(address(launcher).balance, 0, "the rounding went to the treasury");
        // and it can't run twice
        vm.expectRevert(GloamMontraLauncher.BadRefund.selector);
        launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);
    }

    function test_exit_pays_the_signed_address_when_the_refund_cannot_land() public {
        if (!on) return;
        L memory k = _launchCall(41, 1 ether, 0.5 ether, dev, _single(dev));
        GloamMontraLauncher.EscrowKey memory key = _key(k.s, launcher.launchHash(k.p, k.to), k.r, k.exitKey, k.deadline);
        address escrow = launcher.escrowFor(NATIVE, key);
        pool.unshield(k.s.proof, k.s.root, k.s.nullifier, NATIVE, escrow, k.s.amount);

        address out = makeAddr("exit-to");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(exitPk, launcher.exitDigest(escrow, out));
        // a signature for another address is refused
        vm.expectRevert(GloamMontraLauncher.BadExit.selector);
        launcher.exit(NATIVE, key, makeAddr("thief"), abi.encodePacked(r, s, v));

        uint256 amount = launcher.exit(NATIVE, key, out, abi.encodePacked(r, s, v));
        assertEq(amount, 1 ether - _fee(1 ether));
        assertEq(out.balance, amount, "the escrow paid the exit address itself");
        assertEq(address(launcher).balance, 0);
    }

    // ─────────────────────────────────────────────────────────── deploy

    function test_deploy_script_against_the_live_vault() public {
        if (!on) return;
        vm.setEnv("DEPLOYER", vm.toString(makeAddr("deployer")));
        GloamMontraLauncher live = new DeployGloamMontraLauncher().run();
        assertEq(address(live.vault()), LIVE_VAULT);
        assertEq(address(live.registry()), REGISTRY);
        assertEq(address(live.factory()), IMontraRegistryM(REGISTRY).get(bytes32("factory")));
        assertEq(live.treasury(), TREASURY);
    }

    // ─────────────────────────────────────────────────────────── helpers

    function _launchOne(uint256 nul) internal returns (address token, MontraPoolKey memory key) {
        L memory k = _launchCall(nul, 0.2 ether, 0.1 ether, dev, _single(dev));
        vm.recordLogs();
        vm.prank(relayer);
        token = launcher.launch(k.s, k.p, k.to, k.r, k.exitKey, k.deadline);
        (,,,, bytes32 poolId) = _launched(token);
        key = ILaunchHookM(_hookOf(k.p.configId)).poolKey(poolId);
    }

    function _hookOf(uint256 configId) internal view returns (address hook) {
        uint256 moduleSetId = factory.getConfig(configId).moduleSetId;
        (bool ok, bytes memory ret) = address(factory).staticcall(abi.encodeWithSignature("getModuleSet(uint256)", moduleSetId));
        require(ok, "getModuleSet");
        (hook,,,) = abi.decode(ret, (address, address, address, bool));
    }

    function _launchCall(uint256 nul, uint256 amount, uint256 firstBuy, address to, address[] memory fees)
        internal
        view
        returns (L memory k)
    {
        k.p.name = "Quiet Launch";
        k.p.symbol = "QUIET";
        k.p.metadataURI = "";
        k.p.configId = hypeRow;
        k.p.salt = keccak256(abi.encode("gloam-fork", nul));
        k.p.feeRecipients = fees;
        k.p.feeShares = new uint16[](fees.length);
        if (fees.length == 1) k.p.feeShares[0] = 10_000;
        k.p.firstBuyAmount = firstBuy;
        k.to = to;
        k.r = GloamMontraLauncher.Refund(hex"00", bytes32(nul + 0x1000), amount - amount / 100);
        k.exitKey = vm.addr(exitPk);
        k.deadline = block.timestamp + 10 minutes;
        k.s = GloamMontraLauncher.Spend(hex"", pool.currentRoot(), bytes32(nul), NATIVE, amount);
        k = _rebind(k);
    }

    /// The unshield "proof" names the escrow this exact launch derives.
    function _rebind(L memory k) internal view returns (L memory) {
        address escrow = launcher.escrowFor(NATIVE, _key(k.s, launcher.launchHash(k.p, k.to), k.r, k.exitKey, k.deadline));
        k.s.proof = abi.encode(escrow);
        return k;
    }

    function _buyCall(
        uint256 nul,
        uint256 amount,
        MontraPoolKey memory key,
        bool zeroForOne,
        address to,
        uint256 keep,
        uint128 minOut
    ) internal view returns (B memory k) {
        k.b = GloamMontraLauncher.Buy(key, zeroForOne, minOut, to, keep, router);
        k.r = GloamMontraLauncher.Refund(hex"00", bytes32(nul + 0x1000), amount - amount / 100);
        k.exitKey = vm.addr(exitPk);
        k.deadline = block.timestamp + 10 minutes;
        k.s = GloamMontraLauncher.Spend(hex"", pool.currentRoot(), bytes32(nul), NATIVE, amount);
        address escrow = launcher.escrowFor(NATIVE, _key(k.s, launcher.buyHash(k.b), k.r, k.exitKey, k.deadline));
        k.s.proof = abi.encode(escrow);
    }

    function _key(
        GloamMontraLauncher.Spend memory s,
        bytes32 actionHash,
        GloamMontraLauncher.Refund memory r,
        address exitKey,
        uint256 deadline
    ) internal pure returns (GloamMontraLauncher.EscrowKey memory) {
        return GloamMontraLauncher.EscrowKey(s.nullifier, s.amount, actionHash, r.commitment, r.amount, exitKey, deadline);
    }

    function _launched(address token)
        internal
        returns (address creator, address feeRecipient, uint256 firstBuyIn, uint256 firstBuyOut, bytes32 poolId)
    {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics.length == 4 && logs[i].topics[0] == LAUNCHED_SIG && address(uint160(uint256(logs[i].topics[1]))) == token) {
                creator = address(uint160(uint256(logs[i].topics[2])));
                poolId = logs[i].topics[3];
                (,,,,, feeRecipient,, firstBuyIn, firstBuyOut) =
                    abi.decode(logs[i].data, (uint256, address, bool, uint256, int24, address, bool, uint256, uint256));
                return (creator, feeRecipient, firstBuyIn, firstBuyOut, poolId);
            }
        }
        revert("no TokenLaunched");
    }

    function _single(address a) internal pure returns (address[] memory xs) {
        xs = new address[](1);
        xs[0] = a;
    }

    function _configCount() internal view returns (uint256 n) {
        (bool ok, bytes memory ret) = address(factory).staticcall(abi.encodeWithSignature("configCount()"));
        require(ok, "configCount");
        n = abi.decode(ret, (uint256));
    }

    function _fee(uint256 amount) internal pure returns (uint256) {
        return (amount / 10_000) * FEE_BPS + ((amount % 10_000) * FEE_BPS) / 10_000;
    }

    function _deployPoseidon() internal returns (address addr) {
        string memory json = vm.readFile("test/fixtures/Poseidon2.json");
        bytes memory bytecode = json.readBytes(".bytecode");
        assembly {
            addr := create(0, add(bytecode, 0x20), mload(bytecode))
        }
        require(addr != address(0), "poseidon deploy failed");
    }
}
