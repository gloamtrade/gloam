// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Can a proof from one Gloam vault be replayed on another? Every EVM vault uses the
// same verifying keys, and the proofs bind no chain id and no vault address, so the
// only thing that ties a spend to its vault is its Merkle root. These tests replay
// real mainnet calldata across chains on local forks. Nothing is broadcast.
//
//  - Base -> Ethereum (same vault address 0x39E2...0194, same verifier addresses):
//    every Base send and cash out reverts UnknownRoot on Ethereum, and every Base
//    deposit proof checks out on Ethereum's shield verifier but the vault refuses it.
//  - BNB <-> Elysium (same vault address 0x89d3...2164, same verifier addresses):
//    the same, both ways.
//  - The worst case: a fresh vault on another chain wired to the live verifiers,
//    where someone replays the whole Base history in order. It reaches Base's root,
//    but only because the replayer paid in every deposit, and every cash out pays
//    the original recipient. The replayer ends with nothing.
//
// Off by default (it reads mainnet over RPC). From contracts/, with or without anvil:
//   CROSS_FORK=1 ETH_FORK_URL=... BNB_FORK_URL=... ELY_FORK_URL=... \
//     forge test --match-path test/fork/CrossChainReplayFork.t.sol -vv

import {Test, console2} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {ShieldPoolCore} from "../../src/ShieldPoolCore.sol";
import {ShieldPoolPayments} from "../../src/ShieldPoolPayments.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {MockERC20} from "../MockERC20.sol";

interface ILivePool {
    function poseidon2() external view returns (address);
    function verifier() external view returns (address);
    function shieldVerifier() external view returns (address);
    function currentRoot() external view returns (bytes32);
    function nextIndex() external view returns (uint256);
    function isKnownRoot(bytes32 root) external view returns (bool);
    function isSpent(bytes32 nullifier) external view returns (bool);
    function deposited(address asset) external view returns (uint256);
    function depositLimit(address asset) external view returns (uint128 perDeposit, uint128 total);
    function transfer(bytes calldata proof, bytes32 root, bytes32 nullifier, bytes32[2] calldata newCommitments) external;
    function unshield(bytes calldata proof, bytes32 root, bytes32 nullifier, address asset, address to, uint256 amount)
        external;
    function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes calldata proof) external payable;
}

contract CrossChainReplayForkTest is Test {
    using stdJson for string;

    address constant VAULT_A = 0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194; // Base, Ethereum, Robinhood Chain, Tempo
    address constant VAULT_B = 0x89d3042390204f57b8b4F8949D3c2203E4002164; // BNB Chain, Elysium
    address constant BASE_USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;

    address relayer = makeAddr("relayer");
    address replayer = makeAddr("replayer");
    /// Deposit proofs from the other chain that landed here, paid by the replayer.
    uint256 gifts;

    function setUp() public {
        if (!vm.envOr("CROSS_FORK", false)) vm.skip(true);
    }

    // ───────────────────────────────────────────── spends from one chain, sent to another

    function test_base_proofs_do_not_replay_on_ethereum() public {
        vm.createSelectFork(vm.envOr("ETH_FORK_URL", string("https://ethereum-rpc.publicnode.com")));
        assertEq(block.chainid, 1);
        string memory fx = vm.readFile("test/fixtures/next-vault-base-replay.json");
        (uint256 spends, uint256 deposits) = _replayAll(ILivePool(VAULT_A), fx);
        console2.log("Base -> Ethereum: spends refused, deposit proofs refused", spends, deposits);
        assertGt(spends, 50);
        assertEq(gifts, 0, "Base's deposits are USDC, which Ethereum's vault does not list at that address");
    }

    function test_bnb_proofs_do_not_replay_on_elysium() public {
        vm.createSelectFork(vm.envOr("ELY_FORK_URL", string("https://rpc.elysium.kinetiq.xyz")));
        assertEq(block.chainid, 99901);
        (uint256 spends,) = _replayAll(ILivePool(VAULT_B), vm.readFile("test/fixtures/cross-replay-bnb.json"));
        console2.log("BNB -> Elysium: spends refused", spends);
        assertGt(spends, 0);
    }

    function test_elysium_proofs_do_not_replay_on_bnb() public {
        vm.createSelectFork(vm.envOr("BNB_FORK_URL", string("https://bsc-rpc.publicnode.com")));
        assertEq(block.chainid, 56);
        (uint256 spends, uint256 deposits) = _replayAll(ILivePool(VAULT_B), vm.readFile("test/fixtures/cross-replay-elysium.json"));
        console2.log("Elysium -> BNB: spends refused, deposit proofs, of which landed as gifts", spends, deposits, gifts);
        assertGt(spends, 0);
    }

    /// Sends every op of a fixture from another chain to `pool` on this fork. Each
    /// spend must revert UnknownRoot (its nullifier is unspent here, so nothing else
    /// stops it). Each deposit proof must check out on this chain's shield verifier
    /// (same keys everywhere) and still be refused by the vault.
    function _replayAll(ILivePool pool, string memory fx) internal returns (uint256 spends, uint256 deposits) {
        vm.pauseGasMetering();
        IVerifier shieldV = IVerifier(pool.shieldVerifier());
        for (uint256 i = 0; ; i++) {
            string memory at = string.concat(".ops[", vm.toString(i), "]");
            if (!vm.keyExistsJson(fx, at)) break;
            bytes32 kind = keccak256(bytes(fx.readString(string.concat(at, ".kind"))));
            if (kind == keccak256("shield")) {
                _replayDeposit(pool, shieldV, fx, at);
                deposits++;
                continue;
            }
            _replaySpend(pool, fx, at, kind == keccak256("transfer"));
            spends++;
        }
        vm.resumeGasMetering();
    }

    function _replaySpend(ILivePool pool, string memory fx, string memory at, bool isTransfer) internal {
        bytes32 root = fx.readBytes32(string.concat(at, ".root"));
        bytes32 nullifier = fx.readBytes32(string.concat(at, ".nullifier"));
        assertFalse(pool.isKnownRoot(root), "the other chain's root is unknown here");
        assertFalse(pool.isSpent(nullifier), "and its nullifier is unspent here");
        bytes memory proof = fx.readBytes(string.concat(at, ".proof"));
        if (isTransfer) {
            bytes32[2] memory out =
                [fx.readBytes32(string.concat(at, ".payment")), fx.readBytes32(string.concat(at, ".change"))];
            vm.prank(relayer);
            vm.expectRevert(ShieldPoolCore.UnknownRoot.selector);
            pool.transfer(proof, root, nullifier, out);
        } else {
            address asset = fx.readAddress(string.concat(at, ".asset"));
            address to = fx.readAddress(string.concat(at, ".to"));
            uint256 amount = fx.readUint(string.concat(at, ".amount"));
            vm.prank(relayer);
            vm.expectRevert(ShieldPoolCore.UnknownRoot.selector);
            pool.unshield(proof, root, nullifier, asset, to, amount);
        }
    }

    function _replayDeposit(ILivePool pool, IVerifier shieldV, string memory fx, string memory at) internal {
        address asset = fx.readAddress(string.concat(at, ".asset"));
        uint256 amount = fx.readUint(string.concat(at, ".amount"));
        bytes32 c = fx.readBytes32(string.concat(at, ".commitment"));
        bytes memory proof = fx.readBytes(string.concat(at, ".proof"));
        uint256[] memory inputs = new uint256[](3);
        (inputs[0], inputs[1], inputs[2]) = (uint256(c), amount, uint256(uint160(asset)));
        assertTrue(shieldV.verify(proof, inputs), "a deposit proof holds on any chain");
        (uint128 per, uint128 total) = pool.depositLimit(asset);
        if (asset == address(0) && amount <= per && pool.deposited(asset) + amount <= total) {
            // Native coin is address(0) on both chains and listed here, so the deposit
            // lands: the replayer pays `amount` in this chain's coin, and the note
            // belongs to whoever holds its secret on the first chain.
            vm.deal(replayer, amount);
            uint256 before = pool.nextIndex();
            vm.prank(replayer);
            pool.shieldBound{value: amount}(asset, amount, c, proof);
            assertEq(replayer.balance, 0, "the replayer paid the whole deposit");
            assertEq(pool.nextIndex(), before + 1);
            gifts++;
        } else {
            vm.prank(replayer);
            vm.expectRevert(ShieldPoolCore.OverDepositLimit.selector);
            pool.shieldBound(asset, amount, c, proof);
        }
    }

    // ───────────────────────────────────────────── the worst case: replay a whole history

    /// A fresh vault on Ethereum, on Ethereum's live Poseidon and verifiers, with a
    /// token at Base's USDC address (a chain where that address holds a token). The
    /// replayer sends Base's whole history in order and reaches Base's root. What
    /// that costs and who gets paid shows replay is a gift, not a theft.
    function test_replaying_a_whole_history_only_gifts_the_original_owners() public {
        vm.createSelectFork(vm.envOr("ETH_FORK_URL", string("https://ethereum-rpc.publicnode.com")));
        string memory fx = vm.readFile("test/fixtures/next-vault-base-replay.json");
        ILivePool live = ILivePool(VAULT_A);

        vm.etch(BASE_USDC, address(new MockERC20()).code);
        MockERC20 usdc = MockERC20(BASE_USDC);

        ShieldPoolPayments fresh = new ShieldPoolPayments(live.poseidon2(), live.verifier());
        fresh.turnOnDepositLimits();
        fresh.setShieldVerifier(live.shieldVerifier());
        fresh.setDepositLimit(BASE_USDC, type(uint128).max, type(uint128).max);
        fresh.setWithdrawFee(25, makeAddr("feeRecipient"));
        fresh.endSetup();

        uint256 funded = 1e15;
        usdc.mint(replayer, funded);
        vm.prank(replayer);
        usdc.approve(address(fresh), type(uint256).max);

        vm.pauseGasMetering();
        for (uint256 i = 0; ; i++) {
            string memory at = string.concat(".ops[", vm.toString(i), "]");
            if (!vm.keyExistsJson(fx, at)) break;
            _replayInto(fresh, fx, at);
        }
        vm.resumeGasMetering();

        assertEq(fresh.currentRoot(), fx.readBytes32(".root"), "Base's root, rebuilt on another chain");
        assertEq(fresh.nextIndex(), fx.readUint(".nextIndex"));
        assertEq(toReplayer, 0, "no cash out pays the replayer");
        assertEq(usdc.balanceOf(replayer), funded - paidIn, "the replayer paid every deposit");
        assertLe(paidOut, paidIn, "cash outs never exceed what the replayer put in");
        assertEq(usdc.balanceOf(address(fresh)), paidIn - paidOut, "the rest backs notes only their owners can spend");
        console2.log("replayer paid in, original recipients got, left in notes", paidIn, paidOut, paidIn - paidOut);
    }

    uint256 paidIn;
    uint256 paidOut;
    uint256 toReplayer;

    function _replayInto(ShieldPoolPayments fresh, string memory fx, string memory at) internal {
        bytes32 kind = keccak256(bytes(fx.readString(string.concat(at, ".kind"))));
        if (kind == keccak256("shield")) {
            uint256 amount = fx.readUint(string.concat(at, ".amount"));
            vm.prank(replayer);
            fresh.shieldBound(
                fx.readAddress(string.concat(at, ".asset")),
                amount,
                fx.readBytes32(string.concat(at, ".commitment")),
                fx.readBytes(string.concat(at, ".proof"))
            );
            paidIn += amount;
        } else if (kind == keccak256("transfer")) {
            vm.prank(replayer);
            fresh.transfer(
                fx.readBytes(string.concat(at, ".proof")),
                fx.readBytes32(string.concat(at, ".root")),
                fx.readBytes32(string.concat(at, ".nullifier")),
                [fx.readBytes32(string.concat(at, ".payment")), fx.readBytes32(string.concat(at, ".change"))]
            );
        } else {
            address to = fx.readAddress(string.concat(at, ".to"));
            uint256 before = MockERC20(BASE_USDC).balanceOf(to);
            vm.prank(replayer);
            fresh.unshield(
                fx.readBytes(string.concat(at, ".proof")),
                fx.readBytes32(string.concat(at, ".root")),
                fx.readBytes32(string.concat(at, ".nullifier")),
                BASE_USDC,
                to,
                fx.readUint(string.concat(at, ".amount"))
            );
            uint256 got = MockERC20(BASE_USDC).balanceOf(to) - before;
            paidOut += got;
            if (to == replayer) toReplayer += got;
        }
    }
}
