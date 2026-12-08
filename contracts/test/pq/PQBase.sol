// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {ShieldPoolPayments} from "../../src/ShieldPoolPayments.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {DualProofVerifier} from "../../src/verifiers/DualProofVerifier.sol";
import {VaultOwnerGuard} from "../../src/VaultOwnerGuard.sol";
import {PQInputCheck} from "../../src/pq/PQInputCheck.sol";
import {GloamVaultMigrate} from "../../src/pq/GloamVaultMigrate.sol";
import {PQVaultDeploy} from "../../script/PQVaultDeploy.sol";
import {StandInPQVerifier} from "./StandInPQVerifier.sol";
import {MockERC20} from "../MockERC20.sol";

/// The deploy's own wiring, run without a broadcast: the harness is the deployer.
contract PQWireHarness is PQVaultDeploy {
    function wire(Plan memory p, Verifiers memory v) external returns (Deployed memory) {
        return _wire(p, v, address(this));
    }

    function plan(string memory key) external view returns (Plan memory) {
        return _plan(key);
    }

    function gate(Verifiers memory v) external view {
        _gate(v);
    }

    function largestGateProof() external view returns (uint256) {
        return _largestGateProof();
    }

    function checkGateThroughPool(ShieldPoolPayments pool) external view {
        _checkGateThroughPool(pool);
    }

    function circuitCheckProblem(string memory out, string memory circuit, bytes32 blob, bytes32 r1cs)
        external
        pure
        returns (string memory)
    {
        return _circuitCheckProblem(out, circuit, blob, r1cs);
    }

    function requireCircuitCheck(Verifiers memory v) external view {
        _requireCircuitCheck(v);
    }
}

/// USDT on Ethereum: transfer, transferFrom and approve return nothing, and a
/// non-zero allowance must go to zero before it is set again.
contract NoReturnToken {
    uint8 public decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 v) external {
        balanceOf[to] += v;
    }

    function approve(address s, uint256 v) external {
        require(v == 0 || allowance[msg.sender][s] == 0, "USDT: reset first");
        allowance[msg.sender][s] = v;
    }

    function transfer(address to, uint256 v) external {
        balanceOf[msg.sender] -= v;
        balanceOf[to] += v;
    }

    function transferFrom(address f, address to, uint256 v) external {
        allowance[f][msg.sender] -= v;
        balanceOf[f] -= v;
        balanceOf[to] += v;
    }
}

/**
 * An old vault (the live source, stand-in checkers in place of Groth16, the
 * mainnet fee) and a post-quantum vault wired by the deploy's own code with
 * stand-in hash-based verifiers, plus the router between them.
 */
abstract contract PQBase is Test {
    using stdJson for string;

    uint256 constant R = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    address constant NATIVE = address(0);
    address constant TREASURY = 0xB3900ac9350903218e4c7597bAb0f008F01B30B8;
    address constant SAFE = 0x8E74b2b85b40f36771f92392b42BBaeacDC75507;
    /// Stand-in sizes: a Groth16 proof is 256 bytes; the hash-based ones are larger.
    uint256 constant OLD_PROOF = 256;
    uint256 constant PQ_PROOF = 8192;

    address poseidon;
    MockERC20 usd;
    NoReturnToken usdt;
    address user = makeAddr("user");
    address attacker = makeAddr("attacker");

    // old vault
    ShieldPoolPayments oldVault;
    StandInPQVerifier oldShieldV;
    StandInPQVerifier oldUnshieldV;
    StandInPQVerifier oldTransferV;

    // new vault
    PQWireHarness harness;
    PQVaultDeploy.Deployed nv;
    StandInPQVerifier pqShieldV;
    StandInPQVerifier pqUnshieldV;
    StandInPQVerifier pqTransferV;
    GloamVaultMigrate router;

    function setUp() public virtual {
        poseidon = _deployPoseidon();
        usd = new MockERC20();
        usdt = new NoReturnToken();
        vm.deal(user, 1_000 ether);
        usd.mint(user, 10_000_000e18);
        usdt.mint(user, 10_000_000e6);

        _deployOld();
        _deployNew(0);
        router = nv.migrator;
    }

    function _deployOld() internal {
        oldShieldV = new StandInPQVerifier("g16-shield", OLD_PROOF, 0, false);
        oldUnshieldV = new StandInPQVerifier("g16-unshield", OLD_PROOF, 0, false);
        oldTransferV = new StandInPQVerifier("g16-transfer", OLD_PROOF, 0, false);
        DualProofVerifier dual =
            new DualProofVerifier(IVerifier(address(oldUnshieldV)), IVerifier(address(oldTransferV)));
        oldVault = new ShieldPoolPayments(poseidon, address(dual));
        oldVault.turnOnDepositLimits();
        oldVault.setShieldVerifier(address(oldShieldV));
        oldVault.setDepositLimit(address(usd), type(uint128).max, type(uint128).max);
        oldVault.setDepositLimit(address(usdt), type(uint128).max, type(uint128).max);
        oldVault.setDepositLimit(NATIVE, type(uint128).max, type(uint128).max);
        oldVault.setWithdrawFee(50, TREASURY);
        oldVault.endSetup();
    }

    function _deployNew(uint256 burn) internal {
        pqShieldV = new StandInPQVerifier("shield", PQ_PROOF, burn, false);
        pqUnshieldV = new StandInPQVerifier("unshield", PQ_PROOF, burn, false);
        pqTransferV = new StandInPQVerifier("transfer", PQ_PROOF, burn, false);
        harness = new PQWireHarness();
        nv = harness.wire(_plan(), _verifiers());
    }

    function _plan() internal view returns (PQVaultDeploy.Plan memory p) {
        p.key = "unit";
        p.chainId = block.chainid;
        p.oldVault = address(oldVault);
        p.poseidon2 = poseidon;
        p.controller = SAFE;
        p.feeBps = 50;
        p.feeRecipient = TREASURY;
        p.treasury = TREASURY;
        p.assets = new address[](3);
        p.perDeposit = new uint128[](3);
        p.total = new uint128[](3);
        p.assets[0] = address(usd);
        p.assets[1] = address(usdt);
        p.assets[2] = NATIVE;
        p.perDeposit[0] = 50_000e18;
        p.total[0] = 2_500_000e18;
        p.perDeposit[1] = type(uint128).max;
        p.total[1] = type(uint128).max;
        p.perDeposit[2] = 20 ether;
        p.total[2] = 1_000 ether;
    }

    function _verifiers() internal view returns (PQVaultDeploy.Verifiers memory v) {
        v.shield = address(pqShieldV);
        v.unshield = address(pqUnshieldV);
        v.transfer = address(pqTransferV);
        v.maxProofBytes = 2 * PQ_PROOF;
    }

    // ───────────────────────────────────────────────────────────── notes

    function _f(string memory label) internal pure returns (bytes32) {
        return bytes32(uint256(keccak256(bytes(label))) % R);
    }

    function _in(uint256 a, uint256 b, uint256 c) internal pure returns (uint256[] memory x) {
        x = new uint256[](3);
        (x[0], x[1], x[2]) = (a, b, c);
    }

    function _in5(uint256 a, uint256 b, uint256 c, uint256 d, uint256 e) internal pure returns (uint256[] memory x) {
        x = new uint256[](5);
        (x[0], x[1], x[2], x[3], x[4]) = (a, b, c, d, e);
    }

    function _in4(uint256 a, uint256 b, uint256 c, uint256 d) internal pure returns (uint256[] memory x) {
        x = new uint256[](4);
        (x[0], x[1], x[2], x[3]) = (a, b, c, d);
    }

    /// A note in the old vault, deposited by `user`.
    function _oldNote(address asset, uint256 amount, string memory label) internal returns (bytes32 commitment) {
        commitment = _f(label);
        bytes memory proof = oldShieldV.proofFor(_in(uint256(commitment), amount, uint256(uint160(asset))));
        vm.startPrank(user);
        if (asset == NATIVE) {
            oldVault.shieldBound{value: amount}(NATIVE, amount, commitment, proof);
        } else {
            _approve(asset, address(oldVault), amount);
            oldVault.shieldBound(asset, amount, commitment, proof);
        }
        vm.stopPrank();
    }

    function _approve(address asset, address spender, uint256 amount) internal {
        if (asset == address(usdt)) {
            usdt.approve(spender, 0);
            usdt.approve(spender, amount);
        } else {
            usd.approve(spender, amount);
        }
    }

    struct Move {
        GloamVaultMigrate.Spend s;
        GloamVaultMigrate.Deposit d;
        address escrow;
    }

    /// The calls the owner of `nullifier`'s note makes to move it into a new note `label`.
    function _move(bytes32 nullifier, address asset, uint256 amountIn, string memory label)
        internal
        view
        returns (Move memory m)
    {
        return _moveTo(nullifier, asset, amountIn, _f(label), router.arrivalFor(amountIn));
    }

    function _moveTo(bytes32 nullifier, address asset, uint256 amountIn, bytes32 commitment, uint256 amountOut)
        internal
        view
        returns (Move memory m)
    {
        m.escrow = router.escrowFor(nullifier, asset, amountIn, commitment, amountOut);
        bytes32 root = oldVault.currentRoot();
        m.s = GloamVaultMigrate.Spend({
            proof: oldUnshieldV.proofFor(
                _in5(uint256(root), uint256(nullifier), uint256(uint160(asset)), amountIn, uint256(uint160(m.escrow)))
            ),
            root: root,
            nullifier: nullifier,
            asset: asset,
            amount: amountIn
        });
        m.d = GloamVaultMigrate.Deposit({
            proof: pqShieldV.proofFor(_in(uint256(commitment), amountOut, uint256(uint160(asset)))),
            commitment: commitment,
            amount: amountOut
        });
    }

    function _spendOn(ShieldPoolPayments v, bytes32 nul, address asset, uint256 amount, address to)
        internal
        view
        returns (GloamVaultMigrate.Spend memory sp)
    {
        bytes32 root = v.currentRoot();
        sp.proof = oldUnshieldV.proofFor(
            _in5(uint256(root), uint256(nul), uint256(uint160(asset)), amount, uint256(uint160(to)))
        );
        sp.root = root;
        sp.nullifier = nul;
        sp.asset = asset;
        sp.amount = amount;
    }

    function _depositOf(bytes32 c, address asset, uint256 amount)
        internal
        view
        returns (GloamVaultMigrate.Deposit memory dp)
    {
        dp.proof = pqShieldV.proofFor(_in(uint256(c), amount, uint256(uint160(asset))));
        dp.commitment = c;
        dp.amount = amount;
    }

    function _bal(address asset, address who) internal view returns (uint256) {
        if (asset == NATIVE) return who.balance;
        if (asset == address(usdt)) return usdt.balanceOf(who);
        return usd.balanceOf(who);
    }

    function _deployPoseidon() internal returns (address addr) {
        string memory json = vm.readFile("test/fixtures/Poseidon2.json");
        bytes memory bytecode = json.readBytes(".bytecode");
        assembly {
            addr := create(0, add(bytecode, 0x20), mload(bytecode))
        }
        require(addr != address(0), "poseidon");
    }
}
