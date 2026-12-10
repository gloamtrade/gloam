// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// A post-quantum cash-out and private send on each mainnet's LIVE post-quantum vault, sent
// the way the relay will send them: part of the call (the start of its proof) written on chain
// first (GloamProofStage.stageMany), then the call with that part cut out, which
// GloamProofStage.forward puts back before calling the vault. Real hash-based proofs from
// pq-core's prover.
//
// Why: an unshield or transfer proof is about 150 KB; Base, BNB Chain, Tempo and Ethereum
// nodes refuse a transaction over 131,072 bytes, and Arbitrum-based chains (Robinhood
// Chain, Elysium) 95,000 by default. Every transaction here is checked against its chain's
// size limit (calldata plus an envelope margin) and per-transaction gas cap.
//
//  1. GloamProofStage goes in through the deterministic CREATE2 deployer (same address on
//     every chain), as script/DeployProofStage.s.sol does.
//  2. A note goes into the live vault with a real hash-based deposit proof.
//  3. Its cash out is proved, split (parts of at most 24,575 bytes, then the rest), the
//     parts are written, and a copier's call with another recipient is refused before the
//     real one pays out, less the vault's fee. A replay is refused.
//  4. A second note is sent privately the same way; both new notes land in the tree.
//
// Arc (test_fork_arc) has no vault yet: the fork first gets the runbook's deploy (DEPLOY-ARC.md)
// from the planned deployer, through the real scripts (test/DeployArc.t.sol's harnesses), then
// the same deposit, cash out and send in USDC, Arc's gas coin, through its ERC-20 0x3600...0000.
// A local EVM lacks Arc's native-coin precompiles, which that ERC-20 moves balances through,
// so the fork gets a stand-in for them (ArcNativeCoinStandIn below).
//
// Off by default (it reads mainnets over RPC and runs node and pq-cli). From contracts/:
//   PQ_FORK=1 PQ_CLI=<pq-cli> forge test --match-path test/fork/PQStageFork.t.sol --ffi --isolate \
//     --no-match-test tempo -vv
//   PQ_FORK=1 PQ_CLI=<pq-cli> forge test --match-path test/fork/PQStageFork.t.sol --ffi --isolate \
//     --match-test tempo --network tempo --gas-limit 8000000000 -vv
//   PQ_FORK=1 PQ_CLI=<pq-cli> forge test --match-path test/fork/PQStageFork.t.sol --ffi --isolate \
//     --match-test arc -vv
// <NAME>_FORK_URL overrides each RPC (BASE, ETH, RH, TEMPO, BNB, ELY, ARC).

import {Test, console2} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {ShieldPoolPayments} from "../../src/ShieldPoolPayments.sol";
import {ShieldPoolCore} from "../../src/ShieldPoolCore.sol";
import {GloamProofStage} from "../../src/pq/GloamProofStage.sol";
import {VaultOwnerGuardArc} from "../../src/VaultOwnerGuardArc.sol";
import {ArcDeployHarness, ArcVerifiersHarness} from "../DeployArc.t.sol";

interface IStageVault {
    function unshield(
        bytes calldata proof,
        bytes32 root,
        bytes32 nullifier,
        address asset,
        address to,
        uint256 amount
    ) external;

    function transfer(bytes calldata proof, bytes32 root, bytes32 nullifier, bytes32[2] calldata newCommitments)
        external;
}

contract PQStageForkTest is Test {
    using stdJson for string;

    uint256 constant R = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    address constant NATIVE = address(0);
    address constant CREATE2_DEPLOYER = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    uint256 constant DEPTH = 20;
    uint256 constant SLOT_FILLED = 6;
    uint256 constant SLOT_ZEROS = 26;
    /// Room for the transaction envelope (type, nonce, fees, gas, to, value, signature).
    uint256 constant ENVELOPE = 512;
    address constant TEMPO_PATHUSD = 0x20C0000000000000000000000000000000000000;
    address constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    address constant ARC_DEPLOYER = 0xec9993765e249e8e9DC677B7BCB61F78b31c6b60;
    address constant ARC_SAFE = 0x8E74b2b85b40f36771f92392b42BBaeacDC75507;

    string key;
    uint256 maxTx; // the chain's transaction size limit, bytes
    uint256 txCap; // the chain's per-transaction gas cap
    ShieldPoolPayments vault;
    address oldVault;
    GloamProofStage stage;
    address asset;
    uint256 amount;
    bool fundFromOld;

    address payer = makeAddr("payer");
    address relayer = makeAddr("relayer");
    address recipient = makeAddr("recipient");
    address thief = makeAddr("thief");

    function setUp() public {
        if (!vm.envOr("PQ_FORK", false)) {
            vm.skip(true);
            return;
        }
    }

    function test_fork_base() public {
        _chain("base-mainnet", "BASE_FORK_URL", "https://base-rpc.publicnode.com", 131_072, 16_777_216);
        _run(NATIVE, 0.01 ether, false);
    }

    function test_fork_ethereum() public {
        _chain("ethereum-mainnet", "ETH_FORK_URL", "https://ethereum-rpc.publicnode.com", 131_072, 16_777_216);
        _run(NATIVE, 0.01 ether, false);
    }

    function test_fork_bnb() public {
        _chain("bnb-mainnet", "BNB_FORK_URL", "https://bsc-rpc.publicnode.com", 131_072, 16_777_216);
        _run(NATIVE, 0.01 ether, false);
    }

    function test_fork_robinhood() public {
        _chain("robinhood-mainnet", "RH_FORK_URL", "https://rpc.mainnet.chain.robinhood.com", 95_000, 32_000_000);
        _run(NATIVE, 0.01 ether, false);
    }

    function test_fork_elysium() public {
        _chain("elysium-mainnet", "ELY_FORK_URL", "https://rpc.elysium.kinetiq.xyz", 95_000, 32_000_000);
        _run(NATIVE, 0.01 ether, false);
    }

    /// Run with --network tempo. pathUSD is a TIP-20 precompile: the payer is funded from
    /// the old vault's balance on the fork (deal can't write it).
    function test_fork_tempo() public {
        _chain("tempo-mainnet", "TEMPO_FORK_URL", "https://rpc.tempo.xyz", 131_072, 30_000_000);
        _run(TEMPO_PATHUSD, 0.5e6, true);
    }

    /// Arc: the runbook's deploy on the fork first, then the cash out and the send, in USDC.
    function test_fork_arc() public {
        key = "arc-mainnet";
        maxTx = 131_072;
        txCap = 16_777_216;
        vm.createSelectFork(vm.envOr("ARC_FORK_URL", string("https://rpc.mainnet.arc.io")));
        assertEq(block.chainid, 5042, "the fork is Arc");
        _arcNativeCoinStandIn();
        // The deploy runs every check the runbook's scripts run (each verifier takes pq-core's
        // proofs before the vault is wired): over a billion gas, past a forge test's own limit.
        // Each of its transactions fits Arc's cap (the rehearsal measures them); unmetered here.
        vm.pauseGasMetering();
        vault = _arcDeploy();
        vm.resumeGasMetering();
        _deployStage();
        // 1 USDC a note (6 decimals): the deposit pulls it through the ERC-20
        _run(ARC_USDC, 1e6, false);
        // The sent note's 1 USDC stays; the cashed-out one left but its 0.5% fee, owed to the
        // treasury until collectFees. Then the treasury's USDC arrives through the ERC-20 too.
        uint256 owed = vault.feesOwed(ARC_USDC);
        assertEq(owed, 5_000, "0.5% of 1 USDC owed to the treasury");
        assertEq(_bal(address(vault)), 1e6 + owed, "the vault holds the sent note and the fee owed");
        address treasury = vault.feeRecipient();
        uint256 t0 = _bal(treasury);
        vault.collectFees(ARC_USDC);
        assertEq(_bal(treasury) - t0, owed, "the fee reaches the treasury");
        assertEq(_bal(address(vault)), 1e6, "and the vault holds the sent note alone");
    }

    /// The runbook from the planned deployer at its live nonce, through the real scripts: the
    /// Safe replayed, PoseidonT3, the verifiers, the vault (born guarded, no move router), and
    /// the Safe accepting the guard. Returns the vault.
    function _arcDeploy() internal returns (ShieldPoolPayments pool) {
        string memory safe = vm.readFile("test/fixtures/arc-safe-replay.json");
        (bool ok,) = safe.readAddress(".factory").call(safe.readBytes(".calldata"));
        assertTrue(ok && ARC_SAFE.code.length > 0, "the Safe replayed on Arc");

        string memory plan = vm.readFile("deployments/pq-plan.json");
        assertEq(vm.getNonce(ARC_DEPLOYER), 0, "the planned deployer is fresh on Arc");
        bytes memory poseidon = vm.readFile("test/fixtures/Poseidon2.json").readBytes(".bytecode");
        address p2;
        vm.prank(ARC_DEPLOYER);
        assembly {
            p2 := create(0, add(poseidon, 0x20), mload(poseidon))
        }
        assertEq(p2, plan.readAddress(".networks.arc-mainnet.poseidon2"), "PoseidonT3 where the plan says");

        vm.setEnv("DEPLOYER", vm.toString(ARC_DEPLOYER));
        vm.setEnv("DEPLOYER_PK", "");
        // (a forge test counts creates only: the store, then the three verifiers)
        uint256 n = vm.getNonce(ARC_DEPLOYER);
        new ArcVerifiersHarness().run();
        vm.setEnv("PQ_SHIELD_VERIFIER", vm.toString(vm.computeCreateAddress(ARC_DEPLOYER, n + 1)));
        vm.setEnv("PQ_UNSHIELD_VERIFIER", vm.toString(vm.computeCreateAddress(ARC_DEPLOYER, n + 2)));
        vm.setEnv("PQ_TRANSFER_VERIFIER", vm.toString(vm.computeCreateAddress(ARC_DEPLOYER, n + 3)));
        n = vm.getNonce(ARC_DEPLOYER);
        new ArcDeployHarness().run();
        pool = ShieldPoolPayments(payable(vm.computeCreateAddress(ARC_DEPLOYER, n + 4)));
        VaultOwnerGuardArc guard = VaultOwnerGuardArc(vm.computeCreateAddress(ARC_DEPLOYER, n + 5));
        assertEq(pool.owner(), address(guard), "the vault, owned by its guard");
        vm.prank(ARC_SAFE);
        guard.acceptController();
        assertEq(guard.controller(), ARC_SAFE, "the Safe runs the guard");
        assertFalse(pool.setupMode(), "the vault is live");
        console2.log("arc-mainnet vault (fork) at", address(pool));
    }

    /// Arc's native-coin precompiles (0x1800...00 moves native balances for USDC's ERC-20,
    /// 0x1800...01 answers its blocklist), which a local EVM lacks, as a stand-in.
    function _arcNativeCoinStandIn() internal {
        bytes memory code = address(new ArcNativeCoinStandIn()).code;
        vm.etch(0x1800000000000000000000000000000000000000, code);
        vm.etch(0x1800000000000000000000000000000000000001, code);
        vm.allowCheatcodes(0x1800000000000000000000000000000000000000);
        // USDC's ERC-20 now moves Arc's native balance: 1 USDC through it is 1e18 natively
        address a = makeAddr("standin check a");
        address b = makeAddr("standin check b");
        vm.deal(a, 2e18);
        vm.prank(a);
        (bool ok,) = ARC_USDC.call(abi.encodeWithSignature("transfer(address,uint256)", b, 1e6));
        assertTrue(ok, "USDC's ERC-20 moves through the stand-in");
        assertEq(b.balance, 1e18, "one USDC is 1e18 natively");
        assertEq(_balOf(ARC_USDC, b), 1e6, "and 1e6 through the ERC-20");
    }

    function _balOf(address token, address who) internal view returns (uint256) {
        (, bytes memory r) = token.staticcall(abi.encodeWithSignature("balanceOf(address)", who));
        return abi.decode(r, (uint256));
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
        oldVault = plan.readAddress(string.concat(base, ".oldVault"));
        assertEq(block.chainid, plan.readUint(string.concat(base, ".chainId")), "the fork is the plan's chain");
        assertFalse(vault.setupMode(), "the live vault");
        _deployStage();
    }

    /// GloamProofStage through the deterministic deployer, salt 0: the same address on every chain.
    function _deployStage() internal {
        (bool ok, bytes memory ret) =
            CREATE2_DEPLOYER.call(abi.encodePacked(bytes32(0), type(GloamProofStage).creationCode));
        assertTrue(ok, "deployed");
        stage = GloamProofStage(address(bytes20(ret)));
        assertGt(address(stage).code.length, 0);
        console2.log(key, "GloamProofStage at", address(stage));
        console2.log("  vault leaves before:", vault.nextIndex());
    }

    function _run(address a, uint256 amt, bool fromOld) internal {
        asset = a;
        amount = amt;
        fundFromOld = fromOld;
        _cashOut();
        _send();
    }

    // ───────────────────────────────────────────────────────────── the cash out

    struct Cut {
        bytes data; // the call with the written part cut out
        uint256 at; // where it goes back in
        address[] parts;
    }

    function _cashOut() internal {
        uint256 secret = uint256(keccak256(bytes(string.concat(key, " cash out note")))) % R;
        _deposit(secret);
        (uint256 idx, string memory path) = _lastLeafPath();
        (bytes32 root, bytes32 n, bytes memory proof) = _proveCash(secret, idx, path);
        assertEq(root, vault.currentRoot(), "proved against the live vault's root");
        console2.log("  unshield proof bytes:", proof.length);

        bytes memory call = abi.encodeCall(IStageVault.unshield, (proof, root, n, asset, recipient, amount));
        assertGt(call.length + ENVELOPE, maxTx, "too large for one transaction, as on chain");
        Cut memory c = _cut(call, proof.length);
        assertEq(stage.join(c.data, c.at, c.parts), call, "the parts put back make the call");

        // a copier sending it to itself (same proof, so the same written parts): refused
        bytes memory theirs = abi.encodeCall(IStageVault.unshield, (proof, root, n, asset, thief, amount));
        Cut memory t = _cutOnly(theirs, c);
        vm.prank(thief);
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        stage.forward(address(vault), t.data, t.at, t.parts);

        uint256 fee = (amount * vault.withdrawFeeBps()) / 10_000;
        uint256 before = _bal(recipient);
        vm.prank(relayer);
        stage.forward(address(vault), c.data, c.at, c.parts);
        uint256 used = vm.lastFrameGas().gasTotalUsed;
        assertEq(_bal(recipient) - before, amount - fee, "paid out of the live vault, less its fee");
        assertTrue(vault.isSpent(n), "the note is spent");
        _gasLine("unshield (the rest)", used);

        vm.prank(relayer);
        vm.expectRevert(ShieldPoolCore.AlreadySpent.selector);
        stage.forward(address(vault), c.data, c.at, c.parts);
    }

    // ───────────────────────────────────────────────────────────── the private send

    struct Sent {
        bytes32 root;
        bytes32 n;
        bytes32[2] outs;
        bytes proof;
    }

    function _send() internal {
        uint256 secretIn = uint256(keccak256(bytes(string.concat(key, " send note")))) % R;
        _deposit(secretIn);
        Sent memory s = _proveSend(secretIn);
        assertEq(s.root, vault.currentRoot());
        console2.log("  transfer proof bytes:", s.proof.length);

        Cut memory c = _cut(abi.encodeCall(IStageVault.transfer, (s.proof, s.root, s.n, s.outs)), s.proof.length);

        // a copier swapping in its own notes: refused
        bytes32[2] memory other =
            [bytes32(uint256(keccak256("copier 0")) % R), bytes32(uint256(keccak256("copier 1")) % R)];
        Cut memory t = _cutOnly(abi.encodeCall(IStageVault.transfer, (s.proof, s.root, s.n, other)), c);
        vm.prank(thief);
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        stage.forward(address(vault), t.data, t.at, t.parts);

        uint256 leaves = vault.nextIndex();
        vm.prank(relayer);
        stage.forward(address(vault), c.data, c.at, c.parts);
        uint256 used = vm.lastFrameGas().gasTotalUsed;
        assertTrue(vault.commitmentSeen(s.outs[0]) && vault.commitmentSeen(s.outs[1]), "both new notes");
        assertEq(vault.nextIndex(), leaves + 2);
        assertTrue(vault.isSpent(s.n));
        _gasLine("transfer (the rest)", used);
    }

    function _proveSend(uint256 secretIn) internal returns (Sent memory t) {
        (uint256 idx, string memory path) = _lastLeafPath();
        string[] memory cmd = new string[](11);
        cmd[0] = "node";
        cmd[1] = "circuits/scripts/pq-migrate-prove.mjs";
        cmd[2] = "pqtransfer";
        cmd[3] = vm.toString(secretIn);
        cmd[4] = vm.toString(amount);
        cmd[5] = vm.toString(asset);
        cmd[6] = vm.toString(idx);
        cmd[7] = path;
        cmd[8] = vm.toString(uint256(keccak256(bytes(string.concat(key, " pay")))) % R);
        cmd[9] = vm.toString(amount / 3);
        cmd[10] = vm.toString(uint256(keccak256(bytes(string.concat(key, " change")))) % R);
        (t.root, t.n, t.outs[0], t.outs[1], t.proof) =
            abi.decode(vm.ffi(cmd), (bytes32, bytes32, bytes32, bytes32, bytes));
    }

    // ───────────────────────────────────────────────────────────── cutting and writing

    /// Cut from the start of the call's first argument (the proof, `proofLen` bytes) as much
    /// as keeps forward() within one transaction, write the cut part first, in as few
    /// transactions as the size limit and gas cap allow, and log both.
    function _cut(bytes memory call, uint256 proofLen) internal returns (Cut memory c) {
        uint256 maxPart = stage.MAX_PART();
        c.at = 4 + _word(call, 4) + 32; // the proof's first byte
        uint256 g;
        uint256 nParts;
        for (nParts = 1; nParts < 16; nParts++) {
            // forward(target, data, at, parts): selector, 4 head words, data length + padded data,
            // parts length + one word each
            uint256 room = maxTx - ENVELOPE - (4 + 4 * 32 + 32 + 32 + 32 * nParts);
            uint256 keep = (room / 32) * 32;
            g = call.length > keep ? call.length - keep : 0;
            if (g <= nParts * maxPart) break;
        }
        require(g > 0 && g <= proofLen, "cut");
        nParts = (g + maxPart - 1) / maxPart;
        bytes memory cutOut = _slice(call, c.at, g);
        c.data = bytes.concat(_slice(call, 0, c.at), _slice(call, c.at + g, call.length - c.at - g));
        bytes[] memory parts = new bytes[](nParts);
        for (uint256 i = 0; i < nParts; i++) {
            uint256 from = i * maxPart;
            parts[i] = _slice(cutOut, from, g - from < maxPart ? g - from : maxPart);
        }
        c.parts = _write(parts);
        _sizeLine("forward", abi.encodeCall(GloamProofStage.forward, (address(vault), c.data, c.at, c.parts)).length);
    }

    /// Another call over the same proof: the same cut, the same written parts.
    function _cutOnly(bytes memory call, Cut memory like) internal pure returns (Cut memory c) {
        uint256 g = call.length - like.data.length; // the same proof, so the same cut
        c.at = like.at;
        c.parts = like.parts;
        c.data = bytes.concat(_slice(call, 0, c.at), _slice(call, c.at + g, call.length - c.at - g));
    }

    function _write(bytes[] memory parts) internal returns (address[] memory head) {
        head = new address[](parts.length);
        uint256 i0 = 0;
        while (i0 < parts.length) {
            uint256 i1 = i0 + 1;
            while (i1 < parts.length) {
                bytes[] memory tryParts = _sub(parts, i0, i1 + 1);
                if (abi.encodeCall(GloamProofStage.stageMany, (tryParts)).length + ENVELOPE > maxTx) break;
                if (_writeGasGuess(tryParts) > (txCap * 9) / 10) break;
                i1++;
            }
            bytes[] memory batch = _sub(parts, i0, i1);
            for (uint256 j = 0; j < batch.length; j++) {
                assertEq(stage.partAddress(batch[j]), _predict(batch[j]), "a part's address follows from its bytes");
            }
            vm.prank(relayer);
            address[] memory got = stage.stageMany(batch);
            uint256 used = vm.lastFrameGas().gasTotalUsed;
            for (uint256 j = 0; j < got.length; j++) {
                head[i0 + j] = got[j];
                assertTrue(stage.isStaged(got[j]));
            }
            _sizeLine("write parts", abi.encodeCall(GloamProofStage.stageMany, (batch)).length);
            _gasLine("write parts", used);
            i0 = i1;
        }
        // writing the same bytes again changes nothing
        vm.prank(thief);
        assertEq(stage.stage(parts[0]), head[0], "idempotent");
    }

    function _word(bytes memory b, uint256 at) internal pure returns (uint256 w) {
        assembly ("memory-safe") {
            w := mload(add(add(b, 32), at))
        }
    }

    function _writeGasGuess(bytes[] memory parts) internal pure returns (uint256 g) {
        g = 21_000;
        for (uint256 i = 0; i < parts.length; i++) {
            g += 32_000 + 200 * (parts[i].length + 1) + 16 * parts[i].length + 6 * ((parts[i].length + 31) / 32) + 10_000;
        }
    }

    function _predict(bytes memory data) internal view returns (address) {
        bytes memory init = abi.encodePacked(hex"61", uint16(data.length + 1), hex"80600c6000396000f3", hex"00", data);
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(stage), bytes32(0), keccak256(init))))));
    }

    function _sub(bytes[] memory a, uint256 from, uint256 to) internal pure returns (bytes[] memory out) {
        out = new bytes[](to - from);
        for (uint256 i = from; i < to; i++) {
            out[i - from] = a[i];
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

    // ───────────────────────────────────────────────────────────── notes and proofs

    function _deposit(uint256 secret) internal {
        (bytes32 c,, bytes memory proof) = abi.decode(_ffi3("pqshield", secret), (bytes32, bytes32, bytes));
        if (asset == NATIVE) {
            vm.deal(payer, amount);
            vm.prank(payer);
            vault.shieldBound{value: amount}(asset, amount, c, proof);
        } else {
            if (asset == ARC_USDC) {
                // Arc: the ERC-20 balance is the native balance (18 decimals) read in 6
                vm.deal(payer, payer.balance + amount * 1e12);
            } else if (fundFromOld) {
                vm.prank(oldVault);
                (bool ok,) = asset.call(abi.encodeWithSignature("transfer(address,uint256)", payer, amount));
                assertTrue(ok, "funded from the old vault on the fork");
            } else {
                deal(asset, payer, amount);
            }
            vm.startPrank(payer);
            (bool ok2,) = asset.call(abi.encodeWithSignature("approve(address,uint256)", address(vault), amount));
            assertTrue(ok2);
            vault.shieldBound(asset, amount, c, proof);
            vm.stopPrank();
        }
        assertTrue(vault.commitmentSeen(c), "deposited");
    }

    function _proveCash(uint256 secret, uint256 idx, string memory path)
        internal
        returns (bytes32 root, bytes32 n, bytes memory proof)
    {
        string[] memory cmd = new string[](9);
        cmd[0] = "node";
        cmd[1] = "circuits/scripts/pq-migrate-prove.mjs";
        cmd[2] = "pqunshield";
        cmd[3] = vm.toString(secret);
        cmd[4] = vm.toString(amount);
        cmd[5] = vm.toString(asset);
        cmd[6] = vm.toString(recipient);
        cmd[7] = vm.toString(idx);
        cmd[8] = path;
        (root, n, proof) = abi.decode(vm.ffi(cmd), (bytes32, bytes32, bytes));
    }

    function _ffi3(string memory mode, uint256 secret) internal returns (bytes memory) {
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

    function _bal(address who) internal view returns (uint256) {
        if (asset == NATIVE) return who.balance;
        (, bytes memory r) = asset.staticcall(abi.encodeWithSignature("balanceOf(address)", who));
        return abi.decode(r, (uint256));
    }

    function _sizeLine(string memory op, uint256 calldataLen) internal view {
        assertLe(calldataLen + ENVELOPE, maxTx, string.concat(op, ": fits the chain's transaction size limit"));
        console2.log(string.concat("  SIZE ", op, " calldata bytes / limit:"), calldataLen, maxTx);
    }

    function _gasLine(string memory op, uint256 used) internal view {
        assertLt(used, txCap, string.concat(op, ": under the chain's per-transaction gas cap"));
        console2.log(string.concat("  GAS ", op, ":"), used);
    }
}

/// Arc's native-coin precompiles for a local EVM (test_fork_arc): USDC's ERC-20 calls
/// transfer(from, to, value) on 0x1800...00 to move the native balance (18 decimals), and
/// isBlocklisted on 0x1800...01. Here nobody is blocklisted.
contract ArcNativeCoinStandIn {
    Vm constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function transfer(address from, address to, uint256 value) external returns (bool) {
        require(from.balance >= value, "native balance");
        VM.deal(from, from.balance - value);
        VM.deal(to, to.balance + value);
        return true;
    }

    function isBlocklisted(address) external pure returns (bool) {
        return false;
    }
}
