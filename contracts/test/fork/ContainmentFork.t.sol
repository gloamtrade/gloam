// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

// Containment for the live vaults if their proof system can no longer be trusted
// (BN254 warning, 6 Dec 2026). The vaults cannot be upgraded or paused, and no one
// can change their proof checkers. What the owner guard can do at once is close
// deposits (lowerDepositLimit to 0) and lower the cash-out fee. Nothing below is
// broadcast; every call runs on a local fork as the guard's real controller.
//
//  - On a Base fork just before real transactions: with deposits closed by the
//    guard, a real deposit is refused, and the next real private send and cash
//    out still land with their original proofs.
//  - On a fork of each mainnet: every call in test/fixtures/containment-calls.json
//    (one lowerDepositLimit(asset, 0, 0) per listed asset) runs as the guard's
//    controller and leaves every listed asset closed; on the five Safe chains the
//    same calls also run as one MultiSendCallOnly batch through the real Safe.
//  - What stays out of reach: raising a limit back, or touching the verifier,
//    needs the vault's 3-day timelock or is not forwarded at all.
//  - What closing deposits cannot stop: with a stand-in for the unshield key's
//    trapdoor, a stranger takes every deposit of an asset in one call. The owed
//    fees stay, and real notes are left unbacked.
//
// Off by default (it reads mainnet over RPC). From contracts/:
//   CONTAIN_FORK=1 forge test --match-path test/fork/ContainmentFork.t.sol -vv
// <NAME>_FORK_URL overrides each RPC (BASE, ETH, RH, TEMPO, BNB, ELY); BASE_ARCHIVE_URL for the replay.

import {Test, console2} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {ShieldPoolCore} from "../../src/ShieldPoolCore.sol";
import {VaultOwnerGuard} from "../../src/VaultOwnerGuard.sol";
import {ChangeTimelock} from "../../src/lib/ChangeTimelock.sol";

interface IVault {
    function owner() external view returns (address);
    function depositLimit(address asset) external view returns (uint128 perDeposit, uint128 total);
    function withdrawFeeBps() external view returns (uint16);
    function setDepositLimit(address asset, uint128 perDeposit, uint128 total) external;
    function setVerifier(address verifier) external;
    function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes calldata proof) external payable;
    function transfer(bytes calldata proof, bytes32 root, bytes32 nullifier, bytes32[2] calldata newCommitments) external;
    function unshield(bytes calldata proof, bytes32 root, bytes32 nullifier, address asset, address to, uint256 amount)
        external;
}

interface ISafe {
    function execTransactionFromModule(address to, uint256 value, bytes calldata data, uint8 operation)
        external
        returns (bool);
}

interface IERC20Bal {
    function balanceOf(address who) external view returns (uint256);
}

interface IVaultView {
    function verifier() external view returns (address);
    function deposited(address asset) external view returns (uint256);
    function feesOwed(address asset) external view returns (uint256);
    function currentRoot() external view returns (bytes32);
}

interface IDual {
    function unshieldVerifier() external view returns (address);
}

interface IGroth16Adapter {
    function groth16() external view returns (address);
}

contract ContainmentForkTest is Test {
    using stdJson for string;

    address constant BASE_VAULT = 0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194;
    address constant BASE_GUARD = 0x183e915113cbeF42Bc15a342EC48307e184ECEAB;
    address constant SAFE = 0x8E74b2b85b40f36771f92392b42BBaeacDC75507;
    address constant BASE_USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant SENTINEL = address(1);

    string calls;

    function setUp() public {
        if (!vm.envOr("CONTAIN_FORK", false)) {
            vm.skip(true);
            return;
        }
        calls = vm.readFile("test/fixtures/containment-calls.json");
    }

    // ───────────────────────────────────────────── closed deposits, live sends and cash outs

    /// Real Base transactions after the guard took the vault (block 56467293). A
    /// deposit made at block 56989556, sent again on a fork one block earlier with
    /// deposits closed, is refused.
    function test_base_closed_deposits_refuse_a_real_deposit() public {
        _baseFork(56989555);
        _closeBase();
        string memory fx = vm.readFile("test/fixtures/containment-base-ops.json");
        string memory d = ".ops[0]";
        assertEq(fx.readString(string.concat(d, ".kind")), "shield");
        vm.prank(makeAddr("depositor")); // refused before any token moves, so who sends it does not matter
        vm.expectRevert(ShieldPoolCore.OverDepositLimit.selector);
        IVault(BASE_VAULT).shieldBound(
            fx.readAddress(string.concat(d, ".asset")),
            fx.readUint(string.concat(d, ".amount")),
            fx.readBytes32(string.concat(d, ".commitment")),
            fx.readBytes(string.concat(d, ".proof"))
        );
    }

    /// With deposits closed one block before them, the next real private send
    /// (block 56994950) and cash out (block 56996750) land with their own proofs,
    /// and the cash out pays its recipient the amount less the fee in force.
    function test_base_closed_deposits_keep_sends_and_cash_outs() public {
        _baseFork(56994949);
        _closeBase();
        string memory fx = vm.readFile("test/fixtures/containment-base-ops.json");
        IVault v = IVault(BASE_VAULT);

        string memory t = ".ops[1]";
        assertEq(fx.readString(string.concat(t, ".kind")), "transfer");
        v.transfer(
            fx.readBytes(string.concat(t, ".proof")),
            fx.readBytes32(string.concat(t, ".root")),
            fx.readBytes32(string.concat(t, ".nullifier")),
            [fx.readBytes32(string.concat(t, ".payment")), fx.readBytes32(string.concat(t, ".change"))]
        );

        string memory u = ".ops[2]";
        assertEq(fx.readString(string.concat(u, ".kind")), "unshield");
        address to = fx.readAddress(string.concat(u, ".to"));
        uint256 amount = fx.readUint(string.concat(u, ".amount"));
        uint256 before = IERC20Bal(BASE_USDC).balanceOf(to);
        v.unshield(
            fx.readBytes(string.concat(u, ".proof")),
            fx.readBytes32(string.concat(u, ".root")),
            fx.readBytes32(string.concat(u, ".nullifier")),
            fx.readAddress(string.concat(u, ".asset")),
            to,
            amount
        );
        uint256 fee = (amount * v.withdrawFeeBps()) / 10_000;
        assertEq(IERC20Bal(BASE_USDC).balanceOf(to) - before, amount - fee, "the cash out paid in full, less the fee");
    }

    // ───────────────────────────────────────────── what closing deposits cannot stop

    /// The snarkjs keys use gamma = the G2 generator, so whoever knows the discrete
    /// log d of the unshield key's delta can make a proof for any public inputs:
    /// A = alpha, B = beta, C = -(1/d) * vk_x. A full BN254 break gives d. Here a
    /// stand-in for that: the live unshield verifier's code with delta swapped for
    /// the generator (d = 1), etched over it on a Base fork, so C = -vk_x.
    /// With deposits already closed, one call by a stranger takes every USDC
    /// deposit (less the fee). The owed fees stay, and the next real cash out,
    /// with its real proof on the real verifier, finds nothing left.
    /// Nothing the guard can do stops this: the vault has no pause, and the
    /// verifier cannot be replaced (test_close_* checks setVerifier is refused).
    function test_a_forger_with_the_unshield_trapdoor_takes_every_deposit_but_not_the_fees() public {
        _baseFork(56994949);
        _closeBase();
        IVault v = IVault(BASE_VAULT);
        address g16 = IGroth16Adapter(IDual(address(IVaultView(BASE_VAULT).verifier())).unshieldVerifier()).groth16();
        bytes memory real = g16.code;

        address forger = makeAddr("forger");
        uint256 pot = IVaultView(BASE_VAULT).deposited(BASE_USDC);
        uint256 owed = IVaultView(BASE_VAULT).feesOwed(BASE_USDC);
        assertGt(pot, 0, "USDC in the vault at this block");
        bytes32 root = IVaultView(BASE_VAULT).currentRoot();
        bytes32 nullifier = bytes32(uint256(keccak256("any unspent nullifier")) % R);
        uint256[5] memory pub =
            [uint256(root), uint256(nullifier), uint256(uint160(BASE_USDC)), pot, uint256(uint160(forger))];
        uint256 fee = (pot * v.withdrawFeeBps()) / 10_000;

        bytes memory forged = _forge(pub);

        // Without the trapdoor the same proof is refused by the real verifier.
        vm.prank(forger);
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        v.unshield(forged, root, nullifier, BASE_USDC, forger, pot);

        vm.etch(g16, _withDeltaOne(real));
        vm.prank(forger);
        v.unshield(forged, root, nullifier, BASE_USDC, forger, pot);
        assertEq(IERC20Bal(BASE_USDC).balanceOf(forger), pot - fee, "every deposit, less the fee");
        assertEq(IVaultView(BASE_VAULT).deposited(BASE_USDC), 0, "nothing left behind the notes");
        assertEq(IVaultView(BASE_VAULT).feesOwed(BASE_USDC), owed + fee, "owed fees untouched");
        assertGe(IERC20Bal(BASE_USDC).balanceOf(BASE_VAULT), owed + fee, "and still in the vault");
        console2.log("USDC deposits taken, fees left in the vault", pot - fee, owed + fee);

        // The real verifier back. The next real private send (block 56994950) still
        // goes through, but the note it makes is backed by nothing: the real cash out
        // after it (block 56996750) passes its proof check and is refused for want
        // of funds (the vault checks the balance after the proof).
        vm.etch(g16, real);
        string memory fx = vm.readFile("test/fixtures/containment-base-ops.json");
        string memory t = ".ops[1]";
        v.transfer(
            fx.readBytes(string.concat(t, ".proof")),
            fx.readBytes32(string.concat(t, ".root")),
            fx.readBytes32(string.concat(t, ".nullifier")),
            [fx.readBytes32(string.concat(t, ".payment")), fx.readBytes32(string.concat(t, ".change"))]
        );
        string memory u = ".ops[2]";
        vm.expectRevert(ShieldPoolCore.InsufficientPoolBalance.selector);
        v.unshield(
            fx.readBytes(string.concat(u, ".proof")),
            fx.readBytes32(string.concat(u, ".root")),
            fx.readBytes32(string.concat(u, ".nullifier")),
            fx.readAddress(string.concat(u, ".asset")),
            fx.readAddress(string.concat(u, ".to")),
            fx.readUint(string.concat(u, ".amount"))
        );
    }

    uint256 constant Q = 21888242871839275222246405745257275088696311157297823662689037894645226208583;
    uint256 constant R = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    /// The live unshield key (src/verifiers/final/UnshieldVerifierFinal.sol).
    function _forge(uint256[5] memory pub) internal view returns (bytes memory) {
        uint256[2][6] memory ic = [
            [
                20838418268279168556145930575195586593976196933624430428532424406399443256595,
                6646433762414743762574500194312323078361528128281643461085370807855616153113
            ],
            [
                1863438634490706589858696765070451531236546715969606089081840779534508885902,
                3124345980385654550181440007015400768236489596317908461587508157175882991099
            ],
            [
                16839730743310896867332374114185860184401062045879059302610744124986335600460,
                21453722426599998633417211531605502349804235434220888066643567046222108087780
            ],
            [
                6087365087009395996609119419823949077289448834358444308404611948983187083876,
                16546724300695912892883006356904406444424437102101167823451658318640711627730
            ],
            [
                12549801587349140039564734849869941963258838925341587371441071915367312712583,
                13515555218041019249454710764235117625661308078598818773021262948325999430640
            ],
            [
                11844274717441402441265796918976641751296470640752078621346172567373513757163,
                6355823077911597907644200729193943272196164037749700335090044354458331952188
            ]
        ];
        uint256[2] memory x = ic[0];
        for (uint256 i = 0; i < 5; i++) {
            x = _ecAdd(x, _ecMul(ic[i + 1], pub[i]));
        }
        uint256[2] memory a = [
            uint256(20491192805390485299153009773594534940189261866228447918068658471970481763042),
            9383485363053290200918347156157836566562967994039712273449902621266178545958
        ];
        uint256[2][2] memory b = [
            [
                uint256(4252822878758300859123897981450591353533073413197771768651442665752259397132),
                6375614351688725206403948262868962793625744043794305715222011528459656738731
            ],
            [
                uint256(21847035105528745403288232691147584728191162732299865338377159692350059136679),
                10505242626370262277552901082094356697409835680220590971873171140371331206856
            ]
        ];
        uint256[2] memory c = [x[0], (Q - x[1]) % Q];
        return abi.encode(a, b, c);
    }

    /// The verifier's code with delta2's four words replaced by gamma2's (the G2 generator).
    function _withDeltaOne(bytes memory code) internal pure returns (bytes memory out) {
        uint256[4] memory from = [
            uint256(14557022325232333371553768522125076794840035609225726037727715110098870049795),
            2893893762040718922456788253678740791459429342783400958064798906119631764241,
            21665248367429462335642007343111894235345157353143556704587646480646765829882,
            11508794061171873413084222768361479661216206756956198688921248182008240517782
        ];
        uint256[4] memory to = [
            uint256(11559732032986387107991004021392285783925812861821192530917403151452391805634),
            10857046999023057135944570762232829481370756359578518086990519993285655852781,
            4082367875863433681332203403145435568316851327593401208105741076214120093531,
            8495653923123431417604973247489272438418190587263600148770280649306958101930
        ];
        out = bytes.concat(code); // a copy: the caller keeps the real code
        for (uint256 k = 0; k < 4; k++) {
            uint256 hits;
            for (uint256 i = 0; i + 32 <= out.length; i++) {
                uint256 w;
                assembly {
                    w := mload(add(add(out, 32), i))
                }
                if (w == from[k]) {
                    uint256 t = to[k];
                    assembly {
                        mstore(add(add(out, 32), i), t)
                    }
                    hits++;
                }
            }
            assertEq(hits, 1, "each delta word once in the live code");
        }
    }

    function _ecAdd(uint256[2] memory p, uint256[2] memory q) internal view returns (uint256[2] memory r) {
        (bool ok, bytes memory ret) = address(6).staticcall(abi.encode(p[0], p[1], q[0], q[1]));
        require(ok, "ecAdd");
        (r[0], r[1]) = abi.decode(ret, (uint256, uint256));
    }

    function _ecMul(uint256[2] memory p, uint256 s) internal view returns (uint256[2] memory r) {
        (bool ok, bytes memory ret) = address(7).staticcall(abi.encode(p[0], p[1], s));
        require(ok, "ecMul");
        (r[0], r[1]) = abi.decode(ret, (uint256, uint256));
    }

    function _baseFork(uint256 blockNumber) internal {
        vm.createSelectFork(vm.envOr("BASE_ARCHIVE_URL", string("https://mainnet.base.org")), blockNumber);
        assertEq(IVault(BASE_VAULT).owner(), BASE_GUARD, "the guard owns the Base vault at this block");
    }

    /// The Base calls from the fixture, as the Safe, one by one.
    function _closeBase() internal {
        string memory c = ".chains[0]";
        assertEq(calls.readUint(string.concat(c, ".chainId")), 8453);
        _runCalls(c, SAFE);
    }

    // ───────────────────────────────────────────── the calldata, on every mainnet

    function test_close_base() public {
        _checkChain(0, "BASE_FORK_URL", "https://base-rpc.publicnode.com");
    }

    function test_close_ethereum() public {
        _checkChain(1, "ETH_FORK_URL", "https://ethereum-rpc.publicnode.com");
    }

    function test_close_robinhood() public {
        _checkChain(2, "RH_FORK_URL", "https://rpc.mainnet.chain.robinhood.com");
    }

    function test_close_tempo() public {
        _checkChain(3, "TEMPO_FORK_URL", "https://rpc.tempo.xyz");
    }

    function test_close_bnb() public {
        _checkChain(4, "BNB_FORK_URL", "https://bsc-rpc.publicnode.com");
    }

    function test_close_elysium() public {
        _checkChain(5, "ELY_FORK_URL", "https://rpc.elysium.kinetiq.xyz");
    }

    function _checkChain(uint256 i, string memory env, string memory dflt) internal {
        string memory c = string.concat(".chains[", vm.toString(i), "]");
        vm.createSelectFork(vm.envOr(env, dflt));
        assertEq(block.chainid, calls.readUint(string.concat(c, ".chainId")), "the fork is the fixture's chain");
        IVault v = IVault(calls.readAddress(string.concat(c, ".vault")));
        VaultOwnerGuard g = VaultOwnerGuard(calls.readAddress(string.concat(c, ".guard")));
        address controller = calls.readAddress(string.concat(c, ".controller"));
        assertEq(v.owner(), address(g), "the guard owns the vault");
        assertEq(g.controller(), controller, "the fixture names the guard's controller");
        assertEq(address(g.vault()), address(v));

        uint256 snap = vm.snapshotState();
        uint256 n = _runCalls(c, controller);
        console2.log(calls.readString(string.concat(c, ".network")), "assets closed one by one:", n);

        // On a Safe, the same calls as one batch through the Safe's own code: a
        // delegatecall to MultiSendCallOnly, as a Safe transaction with operation 1.
        if (controller == SAFE) {
            vm.revertToState(snap);
            _enableTestModule();
            string memory b = string.concat(c, ".safeBatch");
            assertEq(calls.readUint(string.concat(b, ".operation")), 1);
            vm.prank(address(this));
            bool ok = ISafe(SAFE).execTransactionFromModule(
                calls.readAddress(string.concat(b, ".to")), 0, calls.readBytes(string.concat(b, ".data")), 1
            );
            assertTrue(ok, "the Safe batch ran");
            _assertAllClosed(c, v);
            console2.log("  and as one Safe batch");
        }

        // Out of reach without notice: raising a limit and replacing the verifier.
        address a0 = calls.readAddress(string.concat(c, ".calls[0].asset"));
        vm.prank(address(g));
        vm.expectRevert(ChangeTimelock.TimelockRequired.selector);
        v.setDepositLimit(a0, 1, 1);
        vm.prank(controller);
        vm.expectRevert(VaultOwnerGuard.ChangeNotAllowed.selector);
        g.queueChange(abi.encodeCall(IVault.setVerifier, (address(0xdead))));
    }

    function _runCalls(string memory c, address controller) internal returns (uint256 n) {
        IVault v = IVault(calls.readAddress(string.concat(c, ".vault")));
        for (n = 0; ; n++) {
            string memory k = string.concat(c, ".calls[", vm.toString(n), "]");
            if (!vm.keyExistsJson(calls, k)) break;
            address to = calls.readAddress(string.concat(k, ".to"));
            assertEq(to, calls.readAddress(string.concat(c, ".guard")), "every call goes to the guard");
            address asset = calls.readAddress(string.concat(k, ".asset"));
            (uint128 per, uint128 total) = v.depositLimit(asset);
            assertTrue(per != 0 || total != 0, "a listed asset");
            vm.prank(controller);
            (bool ok,) = to.call(calls.readBytes(string.concat(k, ".data")));
            assertTrue(ok, "the call runs as the controller");
        }
        _assertAllClosed(c, v);
    }

    function _assertAllClosed(string memory c, IVault v) internal view {
        for (uint256 n = 0; ; n++) {
            string memory k = string.concat(c, ".calls[", vm.toString(n), "]");
            if (!vm.keyExistsJson(calls, k)) break;
            (uint128 per, uint128 total) = v.depositLimit(calls.readAddress(string.concat(k, ".asset")));
            assertEq(uint256(per) + total, 0, "closed");
        }
    }

    /// Fork only: make this test contract a module of the Safe (modules is slot 1,
    /// a linked list from SENTINEL), so a batch can run through the Safe's code
    /// without its owners' signatures.
    function _enableTestModule() internal {
        bytes32 headSlot = keccak256(abi.encode(SENTINEL, uint256(1)));
        address head = address(uint160(uint256(vm.load(SAFE, headSlot))));
        vm.store(SAFE, keccak256(abi.encode(address(this), uint256(1))), bytes32(uint256(uint160(head))));
        vm.store(SAFE, headSlot, bytes32(uint256(uint160(address(this)))));
    }
}
