// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ShieldPoolCore} from "../../src/ShieldPoolCore.sol";
import {ShieldPoolPayments} from "../../src/ShieldPoolPayments.sol";
import {ChangeTimelock} from "../../src/lib/ChangeTimelock.sol";
import {VaultOwnerGuard} from "../../src/VaultOwnerGuard.sol";
import {IVerifier} from "../../src/interfaces/IVerifier.sol";
import {PQInputCheck} from "../../src/pq/PQInputCheck.sol";
import {PQVaultDeploy, IPQPins} from "../../script/PQVaultDeploy.sol";
import {StandInPQVerifier} from "./StandInPQVerifier.sol";
import {PQBase, PQWireHarness} from "./PQBase.sol";
import {PQDataStore} from "../../src/verifiers/pq/PQDataStore.sol";
import {PQShieldVerifier} from "../../src/verifiers/pq/PQShieldVerifier.sol";
import {PQTransferVerifier} from "../../src/verifiers/pq/PQTransferVerifier.sol";
import {PQUnshieldVerifier} from "../../src/verifiers/pq/PQUnshieldVerifier.sol";

contract RevertingVerifier is IVerifier {
    function verify(bytes calldata, uint256[] calldata) external pure returns (bool) {
        revert("boom");
    }
}

/// Answers with two words: not a plain bool.
contract OddVerifier {
    function verify(bytes calldata, uint256[] calldata) external pure returns (uint256, uint256) {
        return (1, 1);
    }
}

/// Answers 2: truthy to a careless decoder, not a valid ABI bool.
contract TwoVerifier {
    function verify(bytes calldata, uint256[] calldata) external pure returns (uint256) {
        return 2;
    }
}

/// Says yes only when its calldata is exactly the canonical ABI encoding of
/// what it decoded, so PQInputCheck's hand-built call can't differ from abi.encodeCall.
contract CanonicalVerifier {
    function verify(bytes calldata proof, uint256[] calldata inputs) external pure returns (bool) {
        return keccak256(msg.data) == keccak256(abi.encodeCall(IVerifier.verify, (proof, inputs)));
    }
}

/// Answers 1 with a short 31-byte return.
contract ShortVerifier {
    fallback() external {
        assembly {
            mstore(0, 1)
            return(1, 31)
        }
    }
}

/**
 * The post-quantum vault as the deploy wires it: the live vault source with
 * hash-based checkers behind PQInputCheck, born owned by the guard. And the
 * checks PQInputCheck adds in front of any backend.
 */
contract PQVaultTest is PQBase {
    // ───────────────────────────────────────────────────────────── the wiring

    function test_wiring_matches_the_live_vaults_but_the_checkers() public view {
        ShieldPoolPayments pool = nv.pool;
        assertEq(pool.owner(), address(nv.guard), "born owned by the guard");
        assertEq(pool.pendingOwner(), address(0));
        assertFalse(pool.setupMode(), "setup over");
        assertTrue(pool.depositLimitsOn());
        assertEq(address(pool.shieldVerifier()), address(nv.shieldCheck));
        assertEq(address(pool.verifier()), address(nv.dual));
        assertEq(address(nv.dual.unshieldVerifier()), address(nv.unshieldCheck));
        assertEq(address(nv.dual.transferVerifier()), address(nv.transferCheck));
        assertEq(address(nv.shieldCheck.inner()), address(pqShieldV));
        assertEq(address(nv.unshieldCheck.inner()), address(pqUnshieldV));
        assertEq(address(nv.transferCheck.inner()), address(pqTransferV));
        assertEq(nv.shieldCheck.inputCount(), 3);
        assertEq(nv.unshieldCheck.inputCount(), 5);
        assertEq(nv.transferCheck.inputCount(), 4);
        assertEq(pool.withdrawFeeBps(), 50);
        assertEq(pool.feeRecipient(), TREASURY);
        (uint128 per, uint128 tot) = pool.depositLimit(address(usd));
        assertEq(per, 50_000e18);
        assertEq(tot, 2_500_000e18);
        (per, tot) = pool.depositLimit(NATIVE);
        assertEq(per, 20 ether);
        assertEq(tot, 1_000 ether);
        assertEq(address(nv.guard.vault()), address(pool));
        assertEq(nv.guard.pendingController(), SAFE, "the Safe is offered the guard");
        assertEq(address(nv.migrator.from()), address(oldVault));
        assertEq(address(nv.migrator.to()), address(pool));
        assertEq(nv.migrator.treasury(), TREASURY);
        assertEq(pool.sealedSwapVerifier(), address(0));
    }

    /// The vault code is the live code: the same contract, nothing added.
    function test_the_vault_is_the_live_source() public view {
        assertEq(
            keccak256(_strip(address(nv.pool).code, address(nv.pool))),
            keccak256(_strip(address(oldVault).code, address(oldVault))),
            "the new vault's code is the old vault's but for immutables"
        );
    }

    function test_the_guard_can_never_change_a_checker() public {
        vm.prank(SAFE);
        nv.guard.acceptController();
        vm.startPrank(SAFE);
        vm.expectRevert(VaultOwnerGuard.ChangeNotAllowed.selector);
        nv.guard.queueChange(abi.encodeWithSignature("setVerifier(address)", address(1)));
        vm.expectRevert(VaultOwnerGuard.ChangeNotAllowed.selector);
        nv.guard.queueChange(abi.encodeWithSignature("setShieldVerifier(address)", address(1)));
        vm.stopPrank();
        vm.prank(address(nv.guard));
        vm.expectRevert(ChangeTimelock.TimelockRequired.selector);
        nv.pool.setVerifier(address(1));
        // limits and the fee, as on the live vaults
        vm.prank(SAFE);
        nv.guard.lowerDepositLimit(address(usd), 0, 0);
        vm.prank(SAFE);
        nv.guard.lowerWithdrawFee(0);
        assertEq(nv.pool.withdrawFeeBps(), 0);
    }

    function test_shield_send_and_cash_out_with_hash_based_proofs() public {
        uint256 amount = 2_000e18;
        bytes32 c = _f("deposit");
        vm.startPrank(user);
        usd.approve(address(nv.pool), amount);
        nv.pool
            .shieldBound(
                address(usd), amount, c, pqShieldV.proofFor(_in(uint256(c), amount, uint256(uint160(address(usd)))))
            );
        vm.stopPrank();

        bytes32 root = nv.pool.currentRoot();
        bytes32 n = _f("deposit-nul");
        bytes32[2] memory outs = [_f("a"), _f("b")];
        uint256 g = gasleft();
        nv.pool
            .transfer(
                pqTransferV.proofFor(_in4(uint256(root), uint256(n), uint256(outs[0]), uint256(outs[1]))), root, n, outs
            );
        emit log_named_uint("transfer gas, stand-in verifier (not a measurement of pq/core)", g - gasleft());

        root = nv.pool.currentRoot();
        address to = makeAddr("to");
        bytes32 n2 = _f("a-nul");
        nv.pool
            .unshield(
                pqUnshieldV.proofFor(
                    _in5(uint256(root), uint256(n2), uint256(uint160(address(usd))), 500e18, uint256(uint160(to)))
                ),
                root,
                n2,
                address(usd),
                to,
                500e18
            );
        assertEq(usd.balanceOf(to), 500e18 - (500e18 * 50) / 10_000);
        assertEq(nv.pool.feesOwed(address(usd)), (500e18 * 50) / 10_000);

        // the same nullifier twice
        bytes memory again = pqUnshieldV.proofFor(
            _in5(uint256(root), uint256(n2), uint256(uint160(address(usd))), 500e18, uint256(uint160(to)))
        );
        vm.expectRevert(ShieldPoolCore.AlreadySpent.selector);
        nv.pool.unshield(again, root, n2, address(usd), to, 500e18);
    }

    function test_a_proof_bound_to_other_inputs_is_refused() public {
        bytes32 c = _f("deposit");
        vm.startPrank(user);
        usd.approve(address(nv.pool), 10e18);
        bytes memory proof = pqShieldV.proofFor(_in(uint256(c), 1e18, uint256(uint160(address(usd)))));
        vm.expectRevert(ShieldPoolCore.InvalidProof.selector);
        nv.pool.shieldBound(address(usd), 10e18, c, proof); // proved for 1, sends 10
        vm.stopPrank();
    }

    // ───────────────────────────────────────────────────────────── PQInputCheck

    /// A backend that reduces inputs mod r would take nullifier n + r as n: two
    /// spends of one note. PQInputCheck refuses every input at or above r.
    function test_an_input_at_or_above_r_is_refused_even_by_a_lax_backend() public {
        StandInPQVerifier lax = new StandInPQVerifier("unshield", PQ_PROOF, 0, true);
        PQInputCheck check = new PQInputCheck(IVerifier(address(lax)), 5, 2 * PQ_PROOF, "unshield");
        uint256 n = uint256(_f("n"));
        uint256[] memory x = _in5(1, n, 2, 3, 4);
        bytes memory proof = lax.proofFor(x);
        assertTrue(check.verify(proof, x));
        x[1] = n + R;
        assertTrue(lax.verify(proof, x), "the lax backend takes the aliased nullifier");
        assertFalse(check.verify(proof, x), "the check does not");
        x[1] = R;
        assertFalse(check.verify(lax.proofFor(x), x));
        x[1] = R - 1;
        assertTrue(check.verify(lax.proofFor(x), x));
    }

    function test_input_count_proof_size_and_odd_answers() public {
        StandInPQVerifier v = new StandInPQVerifier("t", 64, 0, false);
        PQInputCheck check = new PQInputCheck(IVerifier(address(v)), 4, 64, "transfer");
        uint256[] memory four = _in4(1, 2, 3, 4);
        assertTrue(check.verify(v.proofFor(four), four));
        uint256[] memory five = _in5(1, 2, 3, 4, 5);
        assertFalse(check.verify(v.proofFor(five), five), "wrong count");
        assertFalse(check.verify("", four), "empty proof");
        StandInPQVerifier big = new StandInPQVerifier("t", 65, 0, false);
        assertFalse(check.verify(big.proofFor(four), four), "over the cap");
        // a tampered byte
        bytes memory p = v.proofFor(four);
        p[40] = bytes1(uint8(p[40]) ^ 1);
        assertFalse(check.verify(p, four));

        assertFalse(
            new PQInputCheck(IVerifier(address(new RevertingVerifier())), 4, 64, "x").verify(hex"01", four),
            "a revert is no"
        );
        assertFalse(
            new PQInputCheck(IVerifier(address(new OddVerifier())), 4, 64, "x").verify(hex"01", four), "two words is no"
        );
        assertFalse(
            new PQInputCheck(IVerifier(address(new TwoVerifier())), 4, 64, "x").verify(hex"01", four), "2 is no"
        );
    }

    /// The checker's call to its backend is the canonical encoding for every proof
    /// length (padding included) and input count, and only an exact word 1 is yes.
    function testFuzz_the_backend_call_is_canonical(uint16 len, uint8 count, bytes32 seed) public {
        uint256 n = bound(len, 1, 2_000);
        uint256 k = bound(count, 3, 5);
        CanonicalVerifier c = new CanonicalVerifier();
        PQInputCheck check = new PQInputCheck(IVerifier(address(c)), k, 2_000, "any");
        bytes memory proof = new bytes(n);
        for (uint256 i = 0; i < n; i++) {
            proof[i] = bytes1(uint8(uint256(keccak256(abi.encode(seed, i)))));
        }
        uint256[] memory x = new uint256[](k);
        for (uint256 i = 0; i < k; i++) {
            x[i] = uint256(keccak256(abi.encode(seed, "in", i))) % R;
        }
        assertTrue(check.verify(proof, x));
        assertFalse(
            new PQInputCheck(IVerifier(address(new ShortVerifier())), k, 2_000, "x").verify(proof, x), "31 bytes is no"
        );
    }

    /// A non-canonical outer call (extra bytes after the inputs) still reaches the
    /// backend canonically: the checker re-encodes rather than passing msg.data on.
    function test_a_padded_outer_call_reaches_the_backend_canonically() public {
        CanonicalVerifier c = new CanonicalVerifier();
        PQInputCheck check = new PQInputCheck(IVerifier(address(c)), 3, 64, "shield");
        bytes memory data =
            abi.encodePacked(abi.encodeCall(IVerifier.verify, (hex"0102", _in(1, 2, 3))), bytes32(uint256(7)));
        (bool ok, bytes memory ret) = address(check).staticcall(data);
        assertTrue(ok);
        assertTrue(abi.decode(ret, (bool)));
    }

    function testFuzz_any_input_at_or_above_r_is_no(uint256 bad, uint8 at) public {
        bad = bound(bad, R, type(uint256).max);
        StandInPQVerifier v = new StandInPQVerifier("t", 64, 0, true);
        PQInputCheck check = new PQInputCheck(IVerifier(address(v)), 3, 64, "shield");
        uint256[] memory x = _in(7, 8, 9);
        x[at % 3] = bad;
        assertFalse(check.verify(v.proofFor(x), x));
    }

    function test_input_check_constructor() public {
        vm.expectRevert(PQInputCheck.ZeroAddress.selector);
        new PQInputCheck(IVerifier(address(0)), 3, 1, "x");
        vm.expectRevert(PQInputCheck.NotAContract.selector);
        new PQInputCheck(IVerifier(makeAddr("eoa")), 3, 1, "x");
        vm.expectRevert(PQInputCheck.BadInputCount.selector);
        new PQInputCheck(IVerifier(address(pqShieldV)), 2, 1, "x");
        vm.expectRevert(PQInputCheck.BadInputCount.selector);
        new PQInputCheck(IVerifier(address(pqShieldV)), 6, 1, "x");
        vm.expectRevert(PQInputCheck.BadMaxProof.selector);
        new PQInputCheck(IVerifier(address(pqShieldV)), 3, 0, "x");
    }

    // ───────────────────────────────────────────────────────────── the deploy's gate and plan

    /// pq-core's verifiers, their circuit data written the way the deploy writes it.
    function _realVerifiers() internal returns (PQVaultDeploy.Verifiers memory v) {
        PQDataStore store = new PQDataStore();
        v.shield = address(new PQShieldVerifier(_writeCircuit(store, "shield")));
        v.unshield = address(new PQUnshieldVerifier(_writeCircuit(store, "unshield")));
        v.transfer = address(new PQTransferVerifier(_writeCircuit(store, "transfer")));
        v.maxProofBytes = 2 * harness.largestGateProof();
    }

    function _writeCircuit(PQDataStore store, string memory circuit) internal returns (address[] memory chunks) {
        bytes memory blob = vm.readFileBinary(string.concat("test/fixtures/pq/", circuit, ".pqc"));
        uint256 size = 24_544;
        chunks = new address[]((blob.length + size - 1) / size);
        for (uint256 i = 0; i < chunks.length; i++) {
            uint256 len = blob.length - i * size;
            if (len > size) len = size;
            bytes memory part = new bytes(len);
            for (uint256 j = 0; j < len; j += 32) {
                assembly {
                    mstore(add(add(part, 32), j), mload(add(add(blob, 32), add(mul(i, size), j))))
                }
            }
            assembly {
                mstore(add(add(part, 32), len), 0)
            }
            chunks[i] = store.write(part);
        }
    }

    /// The deploy's gate takes pq-core's verifiers with pq-core's fixture proofs.
    function test_the_gate_takes_pq_cores_verifiers() public {
        PQVaultDeploy.Verifiers memory v = _realVerifiers();
        harness.gate(v);
        uint256 largest;
        string[3] memory cs = ["shield", "unshield", "transfer"];
        for (uint256 i = 0; i < 3; i++) {
            uint256 n = vm.readFileBinary(string.concat("test/fixtures/pq/", cs[i], ".proof")).length;
            if (n > largest) largest = n;
        }
        assertEq(v.maxProofBytes, 2 * largest, "twice the largest fixture proof");
    }

    /// Stand-ins, or pq-core's verifiers in the wrong seats, stop the deploy.
    function test_the_gate_refuses_stand_ins_and_swapped_verifiers() public {
        vm.expectRevert(bytes("shield verifier rejects pq/core's proof"));
        harness.gate(_verifiers());

        PQVaultDeploy.Verifiers memory v = _realVerifiers();
        (v.unshield, v.transfer) = (v.transfer, v.unshield);
        vm.expectRevert(bytes("unshield verifier rejects pq/core's proof"));
        harness.gate(v);

        v = _realVerifiers();
        (v.shield, v.unshield) = (v.unshield, v.shield);
        vm.expectRevert(bytes("shield verifier rejects pq/core's proof"));
        harness.gate(v);
    }

    /// Wired into a new vault, the vault's own checkers take pq-core's proofs and
    /// refuse an input aliased by r (the deploy's read-back, after the broadcast).
    function test_the_vault_checkers_take_pq_cores_proofs() public {
        PQVaultDeploy.Deployed memory got = harness.wire(_plan(), _realVerifiers());
        harness.checkGateThroughPool(got.pool);
    }

    // ───────────────────────────────────────────────────────────── the circuit check (DEPLOY-PQ.md step 1)

    /// check-circuits.sh --recompile's output as pq-core's script prints it (run on 242c9133,
    /// circom 2.1.9, circomlib 2.0.5). A sample for the parser only: the deploys read
    /// contracts/pq-circuits-check.txt and nothing else.
    string internal constant CHECK_SAMPLE = "test/fixtures/pq/check-circuits.sample.txt";

    function _problem(string memory out, string memory circuit, address verifier)
        internal
        view
        returns (string memory)
    {
        IPQPins pins = IPQPins(verifier);
        return harness.circuitCheckProblem(out, circuit, pins.CIRCUIT_DIGEST(), pins.R1CS_DIGEST());
    }

    /// pq-core's check, as its script prints it, passes each verifier with the digests that
    /// verifier pins.
    function test_the_circuit_check_names_what_each_verifier_pins() public {
        PQVaultDeploy.Verifiers memory v = _realVerifiers();
        string memory out = vm.readFile(CHECK_SAMPLE);
        assertEq(_problem(out, "shield", v.shield), "");
        assertEq(_problem(out, "unshield", v.unshield), "");
        assertEq(_problem(out, "transfer", v.transfer), "");
        assertEq(IPQPins(v.shield).R1CS_DIGEST(), PQShieldVerifier(v.shield).R1CS_DIGEST());
    }

    /// The deploy stops on a check that failed, was run without --recompile, or passed other
    /// digests than the verifier pins (another circuit's, a changed .r1cs, a changed blob).
    function test_the_deploy_refuses_a_circuit_check_that_does_not_match() public {
        PQVaultDeploy.Verifiers memory v = _realVerifiers();
        string memory out = vm.readFile(CHECK_SAMPLE);
        IPQPins s = IPQPins(v.shield);

        // nothing, or no ALL OK line
        assertGt(bytes(_problem("", "shield", v.shield)).length, 0);
        string memory noAllOk = vm.replace(out, "ALL OK: circuit data equals circom's R1CS", "1 failed");
        assertEq(
            _problem(noAllOk, "shield", v.shield),
            "the circuit check did not print ALL OK: run check-circuits.sh --recompile again and fix what it names"
        );
        // a MISMATCH anywhere, even with an ALL OK line pasted in
        string memory mismatch =
            string.concat("unshield: MISMATCH, circom rebuild differs from circuits/unshield.r1cs\n", out);
        assertEq(_problem(mismatch, "shield", v.shield), "the circuit check names a MISMATCH");
        // run without --recompile: no circom rebuild line
        string memory noRebuild = vm.replace(out, "shield: circom rebuild matches circuits/shield.r1cs", "");
        assertEq(
            _problem(noRebuild, "shield", v.shield),
            "the circuit check did not rebuild shield with circom: run it with --recompile"
        );
        // another circuit's verifier in this seat, a changed .r1cs, a changed blob
        assertGt(bytes(_problem(out, "shield", v.unshield)).length, 0);
        assertGt(bytes(_problem(out, "transfer", v.unshield)).length, 0);
        assertGt(
            bytes(harness.circuitCheckProblem(out, "shield", s.CIRCUIT_DIGEST(), bytes32(uint256(s.R1CS_DIGEST()) ^ 1)))
            .length,
            0
        );
        assertGt(
            bytes(harness.circuitCheckProblem(out, "shield", bytes32(uint256(s.CIRCUIT_DIGEST()) ^ 1), s.R1CS_DIGEST()))
            .length,
            0
        );
        // the unshield line does not pass for shield (no prefix match)
        assertGt(
            bytes(
                harness.circuitCheckProblem(
                    vm.replace(out, "\nshield OK", "\nxshield OK"), "shield", s.CIRCUIT_DIGEST(), s.R1CS_DIGEST()
                )
            )
            .length,
            0
        );
    }

    function test_the_plan_reads_every_network() public view {
        string[10] memory keys = [
            "base-sepolia",
            "ethereum-sepolia",
            "robinhood-testnet",
            "tempo-moderato",
            "robinhood-mainnet",
            "tempo-mainnet",
            "base-mainnet",
            "ethereum-mainnet",
            "bnb-mainnet",
            "elysium-mainnet"
        ];
        uint256[10] memory ids = [uint256(84532), 11155111, 46630, 42431, 4663, 4217, 8453, 1, 56, 99901];
        for (uint256 i = 0; i < keys.length; i++) {
            PQVaultDeploy.Plan memory p = harness.plan(keys[i]);
            assertEq(p.chainId, ids[i], keys[i]);
            assertTrue(p.oldVault != address(0) && p.poseidon2 != address(0) && p.controller != address(0), keys[i]);
            assertGt(p.assets.length, 0, keys[i]);
            assertEq(p.treasury, TREASURY);
            if (!p.testnet) {
                assertEq(p.feeBps, 50, keys[i]);
                assertEq(p.feeRecipient, TREASURY, keys[i]);
            }
        }
        PQVaultDeploy.Plan memory rh = harness.plan("robinhood-mainnet");
        assertEq(rh.assets.length, 34, "every Robinhood Chain listing");
        PQVaultDeploy.Plan memory ely = harness.plan("elysium-mainnet");
        assertTrue(ely.controllerIsEOA, "Elysium's guard is run by the owner wallet, as today");
        assertEq(ely.controller, 0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8);
        PQVaultDeploy.Plan memory base = harness.plan("base-mainnet");
        assertFalse(base.controllerIsEOA);
        assertEq(base.controller, SAFE);
    }

    /// Runtime code with its immutables zeroed (the vault's only one is poseidon2).
    function _strip(bytes memory code, address pool) internal view returns (bytes memory out) {
        out = bytes.concat(code);
        uint256 p = uint256(uint160(address(ShieldPoolPayments(payable(pool)).poseidon2())));
        for (uint256 i = 0; i + 32 <= out.length; i++) {
            uint256 w;
            assembly {
                w := mload(add(add(out, 32), i))
            }
            if (w == p) {
                assembly {
                    mstore(add(add(out, 32), i), 0)
                }
            }
        }
    }
}
