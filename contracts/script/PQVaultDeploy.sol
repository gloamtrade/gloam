// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/Script.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {DeployerBroadcast} from "./DeployerBroadcast.sol";
import {ShieldPoolPayments} from "../src/ShieldPoolPayments.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {DualProofVerifier} from "../src/verifiers/DualProofVerifier.sol";
import {VaultOwnerGuard} from "../src/VaultOwnerGuard.sol";
import {PQInputCheck} from "../src/pq/PQInputCheck.sol";
import {GloamVaultMigrate} from "../src/pq/GloamVaultMigrate.sol";

/// What each of pq-core's verifiers pins (PQShieldVerifier, PQUnshieldVerifier, PQTransferVerifier).
interface IPQPins {
    function CIRCUIT_DIGEST() external view returns (bytes32);
    function R1CS_DIGEST() external view returns (bytes32);
}

/**
 * The post-quantum vault deploy every network shares (DEPLOY-PQ.md). It puts up,
 * next to the live Groth16 vault, the SAME vault source (ShieldPoolPayments,
 * byte for byte the code on chain today and the code Kann Audits reviewed) with
 * only its proof checkers changed: the hash-based verifiers from pq/core, each
 * behind a PQInputCheck, the spend pair behind the same DualProofVerifier. Then
 * the same owner guard as today, and the router that moves notes across.
 *
 * In one broadcast, in this order: the three input checks, the
 * DualProofVerifier, the vault, deposit limits on, the shield checker, each
 * asset's limits, the cash-out fee, the guard (the deployer its first
 * controller), the vault handed to the guard, endSetup, the guard taking the
 * vault, the controller seat offered to the plan's controller, and last
 * GloamVaultMigrate (old vault to this one). Nothing in it touches the old
 * vault: users keep cashing out and sending there until they move.
 *
 * Gate before anything is sent (forge simulates the whole run first): each
 * verifier named in the environment accepts pq/core's real proof for its
 * circuit (test/fixtures/pq/<circuit>.proof with its public inputs in
 * <circuit>.pub, from pq-core's prover) and refuses the same proof with one byte
 * changed, with an input changed, and a stand-in proof. Without those files the
 * run stops: no verifier is trusted on its address alone. Then the circuit
 * check (DEPLOY-PQ.md step 1): pq-core's check-circuits.sh --recompile, saved
 * to contracts/pq-circuits-check.txt, must have printed ALL OK, rebuilt each circuit with
 * circom to the same .r1cs, and named the blob and .r1cs digests each verifier
 * pins (CIRCUIT_DIGEST, R1CS_DIGEST). Anything else stops the run.
 * After the broadcast every setting is read back from the chain, the gate
 * proofs are run through the vault's own checkers, and any mismatch fails the
 * run; then do not announce the vault: deploy a fresh one.
 *
 * Settings come from deployments/pq-plan.json (read on chain: the old vault,
 * PoseidonT3, the guard's controller, the fee and every listed asset's limits,
 * mirrored from the old vault). A network with no old vault (oldVaultKind
 * "none", oldVault 0x0: Arc, born post-quantum) gets the same stack without the
 * move router, and its limits come from the plan alone. The guard is created
 * through _newGuard, which a chain's own script may override (Arc's
 * VaultOwnerGuardArc has no sweepStrayNative), at the same point in the run.
 * The environment adds:
 *   DEPLOYER_PK / DEPLOYER   who sends it (script/DeployerBroadcast.sol)
 *   PQ_SHIELD_VERIFIER       pq/core's shield verifier on this chain (3 inputs)
 *   PQ_UNSHIELD_VERIFIER     pq/core's unshield verifier (5 inputs)
 *   PQ_TRANSFER_VERIFIER     pq/core's transfer verifier (4 inputs)
 *   PQ_MAX_PROOF_BYTES       optional: the largest proof the checks pass on;
 *                            default twice the largest gate proof
 *   GLOAM_ALLOW_REDEPLOY     1 deploys again on a network whose plan already
 *                            names a post-quantum vault with code. Unset: refused.
 */
abstract contract PQVaultDeploy is DeployerBroadcast {
    using stdJson for string;

    string internal constant PLAN = "deployments/pq-plan.json";
    string internal constant GATE = "test/fixtures/pq/";
    string internal constant CIRCUIT_CHECK = "pq-circuits-check.txt";
    uint256 internal constant R = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    struct Plan {
        string key;
        uint256 chainId;
        bool testnet;
        /// address(0) on a network born post-quantum (oldVaultKind "none"): no old vault, no move router
        address oldVault;
        address poseidon2;
        address controller;
        bool controllerIsEOA;
        uint16 feeBps;
        address feeRecipient;
        address treasury;
        address[] assets;
        uint128[] perDeposit;
        uint128[] total;
    }

    struct Verifiers {
        address shield;
        address unshield;
        address transfer;
        uint256 maxProofBytes;
    }

    struct Deployed {
        PQInputCheck shieldCheck;
        PQInputCheck unshieldCheck;
        PQInputCheck transferCheck;
        DualProofVerifier dual;
        ShieldPoolPayments pool;
        VaultOwnerGuard guard;
        GloamVaultMigrate migrator;
    }

    struct GateProof {
        bytes proof;
        uint256[] inputs;
    }

    // ───────────────────────────────────────────────────────────── the run

    function _run(string memory key) internal {
        Plan memory p = _plan(key);
        require(block.chainid == p.chainId, string.concat("wrong chain for ", key));
        _refusePQRedeploy(key);
        require(
            p.oldVault == address(0) || p.oldVault.code.length > 0, "the plan's old vault has no code on this chain"
        );
        require(p.poseidon2.code.length > 0, "the plan's PoseidonT3 has no code on this chain");
        require(
            p.controller.code.length > 0 || p.controllerIsEOA,
            "the plan's controller has no code but is not marked EOA: replay the Safe first"
        );

        Verifiers memory v = _verifiersFromEnv();
        _gate(v);
        _requireCircuitCheck(v);

        address deployer = _deployerAddress();
        _startDeployerBroadcast();
        Deployed memory d = _wire(p, v, deployer);
        vm.stopBroadcast();

        _check(p, v, d, deployer);
        _report(p, d);
    }

    /// @dev Every contract creation and call of the deploy, sent as `deployer` (the caller).
    function _wire(Plan memory p, Verifiers memory v, address deployer) internal returns (Deployed memory d) {
        d.shieldCheck = new PQInputCheck(IVerifier(v.shield), 3, v.maxProofBytes, "shield");
        d.unshieldCheck = new PQInputCheck(IVerifier(v.unshield), 5, v.maxProofBytes, "unshield");
        d.transferCheck = new PQInputCheck(IVerifier(v.transfer), 4, v.maxProofBytes, "transfer");
        d.dual = new DualProofVerifier(IVerifier(address(d.unshieldCheck)), IVerifier(address(d.transferCheck)));
        d.pool = new ShieldPoolPayments(p.poseidon2, address(d.dual));
        // Limits on before deposits can work at all (shieldBound needs the shield
        // checker): with nothing listed yet every deposit is refused.
        d.pool.turnOnDepositLimits();
        d.pool.setShieldVerifier(address(d.shieldCheck));
        for (uint256 i = 0; i < p.assets.length; i++) {
            d.pool.setDepositLimit(p.assets[i], p.perDeposit[i], p.total[i]);
        }
        if (p.feeBps != 0) {
            d.pool.setWithdrawFee(p.feeBps, p.feeRecipient);
        }
        // The guard comes after the pool, so a fork rehearsal lands where the deploy will.
        d.guard = VaultOwnerGuard(_newGuard(address(d.pool), deployer));
        d.pool.transferOwnership(address(d.guard));
        // FINAL STEP of setup: irreversible. The guard refuses a vault still in setup.
        d.pool.endSetup();
        d.guard.acceptVaultOwnership();
        if (p.controller != deployer) {
            d.guard.transferController(p.controller);
        }
        // No old vault (born post-quantum): nothing to move from, so no router.
        if (p.oldVault != address(0)) {
            d.migrator = new GloamVaultMigrate(p.oldVault, address(d.pool), p.treasury);
        }
    }

    /**
     * @dev The owner guard the new vault gets, created in the broadcast with the
     *      deployer as its first controller. VaultOwnerGuard everywhere but Arc, whose
     *      script returns VaultOwnerGuardArc: the same functions minus
     *      sweepStrayNative (there the native coin is the USDC behind the notes), so
     *      the calls made through the VaultOwnerGuard type work on either.
     */
    function _newGuard(address pool, address controller) internal virtual returns (address) {
        return address(new VaultOwnerGuard(pool, controller));
    }

    // ───────────────────────────────────────────────────────────── settings

    function _plan(string memory key) internal view returns (Plan memory p) {
        string memory json = vm.readFile(PLAN);
        string memory n = string.concat(".networks.", key);
        require(vm.keyExistsJson(json, n), string.concat("no network '", key, "' in ", PLAN));
        p.key = key;
        p.chainId = json.readUint(string.concat(n, ".chainId"));
        p.testnet = json.readBool(string.concat(n, ".testnet"));
        p.oldVault = json.readAddress(string.concat(n, ".oldVault"));
        bool none = keccak256(bytes(json.readString(string.concat(n, ".oldVaultKind")))) == keccak256("none");
        require(none == (p.oldVault == address(0)), "oldVaultKind is \"none\" exactly when oldVault is 0x0");
        p.poseidon2 = json.readAddress(string.concat(n, ".poseidon2"));
        p.controller = json.readAddress(string.concat(n, ".controller"));
        p.controllerIsEOA = keccak256(bytes(json.readString(string.concat(n, ".controllerKind")))) == keccak256("EOA");
        p.feeBps = uint16(json.readUint(string.concat(n, ".withdrawFeeBps")));
        p.treasury = json.readAddress(".treasury");
        p.feeRecipient = p.feeBps == 0 ? address(0) : json.readAddress(string.concat(n, ".feeRecipient"));
        require(p.feeBps <= 100, "fee above the vault's 1% cap");

        uint256 count;
        while (vm.keyExistsJson(json, string.concat(n, ".assets[", vm.toString(count), "]"))) count++;
        require(count > 0, "the plan lists no asset");
        p.assets = new address[](count);
        p.perDeposit = new uint128[](count);
        p.total = new uint128[](count);
        for (uint256 i = 0; i < count; i++) {
            string memory a = string.concat(n, ".assets[", vm.toString(i), "]");
            p.assets[i] = json.readAddress(string.concat(a, ".address"));
            uint256 per = vm.parseUint(json.readString(string.concat(a, ".perDeposit")));
            uint256 tot = vm.parseUint(json.readString(string.concat(a, ".total")));
            require(per > 0 && per <= tot && tot <= type(uint128).max, "need 0 < perDeposit <= total <= uint128 max");
            p.perDeposit[i] = uint128(per);
            p.total[i] = uint128(tot);
            for (uint256 j = 0; j < i; j++) {
                require(p.assets[j] != p.assets[i], "an asset is listed twice");
            }
        }
    }

    function _verifiersFromEnv() internal view returns (Verifiers memory v) {
        v.shield = vm.envAddress("PQ_SHIELD_VERIFIER");
        v.unshield = vm.envAddress("PQ_UNSHIELD_VERIFIER");
        v.transfer = vm.envAddress("PQ_TRANSFER_VERIFIER");
        require(v.shield.code.length > 0, "PQ_SHIELD_VERIFIER has no code on this chain");
        require(v.unshield.code.length > 0, "PQ_UNSHIELD_VERIFIER has no code on this chain");
        require(v.transfer.code.length > 0, "PQ_TRANSFER_VERIFIER has no code on this chain");
        require(
            v.shield != v.unshield && v.shield != v.transfer && v.unshield != v.transfer, "one verifier named twice"
        );
        v.maxProofBytes = vm.envOr("PQ_MAX_PROOF_BYTES", uint256(0));
        if (v.maxProofBytes == 0) v.maxProofBytes = 2 * _largestGateProof();
    }

    /// @dev Stops when the plan already names a post-quantum vault with code here.
    function _refusePQRedeploy(string memory key) internal view {
        if (vm.envOr("GLOAM_ALLOW_REDEPLOY", uint256(0)) == 1) {
            console2.log("GLOAM_ALLOW_REDEPLOY=1: redeploy check skipped, this run deploys another vault");
            return;
        }
        string memory json = vm.readFile(PLAN);
        string memory path = string.concat(".networks.", key, ".pqVault");
        if (!vm.keyExistsJson(json, path)) return;
        address made = json.readAddress(path);
        require(
            made == address(0) || made.code.length == 0,
            string.concat("already deployed: this network's post-quantum vault ", vm.toString(made), " has code")
        );
    }

    // ───────────────────────────────────────────────────────────── the gate

    /**
     * @dev Each verifier takes pq/core's real proof for its circuit and refuses it
     *      with a byte flipped, with its first input changed, and a stand-in proof
     *      of the same length. Reads only, run before anything is sent.
     */
    function _gate(Verifiers memory v) internal view virtual {
        _gateOne(v.shield, "shield", 3);
        _gateOne(v.unshield, "unshield", 5);
        _gateOne(v.transfer, "transfer", 4);
        console2.log("Gate passed: each verifier takes pq/core's proof and refuses changed ones.");
    }

    function _gateOne(address verifier, string memory circuit, uint256 inputCount) internal view {
        GateProof memory g = _gateProof(circuit);
        require(g.inputs.length == inputCount, string.concat("gate proof for ", circuit, " has the wrong input count"));
        IVerifier ver = IVerifier(verifier);
        require(ver.verify(g.proof, g.inputs), string.concat(circuit, " verifier rejects pq/core's proof"));

        bytes memory flipped = bytes.concat(g.proof);
        flipped[flipped.length / 2] = bytes1(uint8(flipped[flipped.length / 2]) ^ 0x01);
        require(
            !_answers(ver, flipped, g.inputs), string.concat(circuit, " verifier takes a proof with a byte flipped")
        );

        uint256[] memory moved = new uint256[](g.inputs.length);
        for (uint256 i = 0; i < moved.length; i++) {
            moved[i] = g.inputs[i];
        }
        moved[0] = (moved[0] + 1) % R;
        require(!_answers(ver, g.proof, moved), string.concat(circuit, " verifier takes a proof for other inputs"));

        bytes memory standIn = new bytes(g.proof.length);
        bytes32 head = keccak256(abi.encode(keccak256("gloam.pq.standin.v1"), bytes32(bytes(circuit)), g.inputs));
        for (uint256 i = 0; i < 32 && i < standIn.length; i++) {
            standIn[i] = head[i];
        }
        require(!_answers(ver, standIn, g.inputs), string.concat(circuit, " verifier takes a stand-in proof"));
    }

    /// @dev True only for a plain ABI true; a revert counts as a refusal.
    function _answers(IVerifier ver, bytes memory proof, uint256[] memory inputs) internal view returns (bool) {
        (bool ok, bytes memory ret) = address(ver).staticcall(abi.encodeCall(IVerifier.verify, (proof, inputs)));
        return ok && ret.length == 32 && abi.decode(ret, (uint256)) == 1;
    }

    /// @dev pq-core's fixture for `circuit`: the proof bytes, and the public inputs
    ///      as 32-byte big-endian words.
    function _gateProof(string memory circuit) internal view returns (GateProof memory g) {
        string memory proofFile = string.concat(GATE, circuit, ".proof");
        string memory pubFile = string.concat(GATE, circuit, ".pub");
        require(
            vm.exists(proofFile) && vm.exists(pubFile),
            string.concat("no ", proofFile, ": pq/core's verifiers are not merged")
        );
        g.proof = vm.readFileBinary(proofFile);
        bytes memory pub = vm.readFileBinary(pubFile);
        require(pub.length % 32 == 0, string.concat(pubFile, " is not whole words"));
        g.inputs = new uint256[](pub.length / 32);
        for (uint256 i = 0; i < g.inputs.length; i++) {
            uint256 w;
            assembly {
                w := mload(add(add(pub, 32), shl(5, i)))
            }
            g.inputs[i] = w;
        }
    }

    function _largestGateProof() internal view returns (uint256 n) {
        string[3] memory cs = ["shield", "unshield", "transfer"];
        for (uint256 i = 0; i < 3; i++) {
            uint256 len = _gateProof(cs[i]).proof.length;
            if (len > n) n = len;
        }
    }

    // ───────────────────────────────────────────────────────────── the circuit check

    /**
     * @dev DEPLOY-PQ.md step 1. Stops unless pq-core's
     *      packages/pq-prover/scripts/check-circuits.sh --recompile, saved to
     *      contracts/pq-circuits-check.txt (no other path is read), printed ALL OK, says circom
     *      rebuilt each circuit to the same .r1cs, and names for each circuit exactly the
     *      blob digest and .r1cs digest that verifier pins. Reads only.
     */
    function _requireCircuitCheck(Verifiers memory v) internal view {
        string memory path = _circuitCheckPath();
        require(
            vm.exists(path),
            string.concat(
                "no ",
                path,
                ": run packages/pq-prover/scripts/check-circuits.sh --recompile first (DEPLOY-PQ.md step 1)"
            )
        );
        string memory out = vm.readFile(path);
        _requireCheckNames(out, "shield", IPQPins(v.shield));
        _requireCheckNames(out, "unshield", IPQPins(v.unshield));
        _requireCheckNames(out, "transfer", IPQPins(v.transfer));
        console2.log(
            "Circuit check matches: each verifier pins the blob and the .r1cs check-circuits.sh --recompile passed."
        );
    }

    /// @dev Where the circuit check is read: contracts/pq-circuits-check.txt for every deploy
    ///      script. Only a test harness points it elsewhere (test/DeployArc.t.sol reads
    ///      pq-core's sample output, test/fixtures/pq/check-circuits.sample.txt, so the whole
    ///      run is exercised in CI, where the gitignored file does not exist).
    function _circuitCheckPath() internal view virtual returns (string memory) {
        return CIRCUIT_CHECK;
    }

    function _requireCheckNames(string memory out, string memory circuit, IPQPins ver) internal view {
        string memory why = _circuitCheckProblem(out, circuit, ver.CIRCUIT_DIGEST(), ver.R1CS_DIGEST());
        require(bytes(why).length == 0, why);
    }

    /// @dev "" when `out` (check-circuits.sh --recompile's output) passes `circuit` with
    ///      exactly these digests; otherwise why not.
    function _circuitCheckProblem(string memory out, string memory circuit, bytes32 blob, bytes32 r1cs)
        internal
        pure
        returns (string memory)
    {
        string memory text = string.concat("\n", out);
        if (!_contains(text, "\nALL OK: circuit data equals circom's R1CS")) {
            return
                "the circuit check did not print ALL OK: run check-circuits.sh --recompile again and fix what it names";
        }
        if (_contains(text, "MISMATCH")) return "the circuit check names a MISMATCH";
        if (!_contains(text, string.concat("\n", circuit, ": circom rebuild matches circuits/", circuit, ".r1cs"))) {
            return string.concat("the circuit check did not rebuild ", circuit, " with circom: run it with --recompile");
        }
        string memory line = string.concat(
            "\n", circuit, " OK: blob ", vm.toString(blob), " encodes the .r1cs ", vm.toString(r1cs), " exactly"
        );
        if (!_contains(text, line)) {
            return string.concat(
                "the ",
                circuit,
                " verifier pins blob ",
                vm.toString(blob),
                " and .r1cs ",
                vm.toString(r1cs),
                ", not what the circuit check passed"
            );
        }
        return "";
    }

    function _contains(string memory hay, string memory needle) internal pure returns (bool) {
        bytes memory h = bytes(hay);
        bytes memory n = bytes(needle);
        if (n.length == 0) return true;
        if (n.length > h.length) return false;
        for (uint256 i = 0; i + n.length <= h.length; i++) {
            uint256 j = 0;
            while (j < n.length && h[i + j] == n[j]) j++;
            if (j == n.length) return true;
        }
        return false;
    }

    // ───────────────────────────────────────────────────────────── read back

    /// @dev GATE 1: the deploy as the chain now reads it. Any mismatch fails the run.
    function _check(Plan memory p, Verifiers memory v, Deployed memory d, address deployer) internal view virtual {
        ShieldPoolPayments pool = d.pool;
        require(pool.owner() == address(d.guard), "the guard does not own the vault");
        require(pool.pendingOwner() == address(0), "someone is offered the vault");
        require(!pool.setupMode(), "setup not ended");
        require(pool.depositLimitsOn(), "deposit limits not on");
        require(address(pool.poseidon2()) == p.poseidon2, "PoseidonT3 mismatch");
        require(address(pool.shieldVerifier()) == address(d.shieldCheck), "shield checker mismatch");
        require(address(pool.verifier()) == address(d.dual), "spend checker mismatch");
        require(address(d.dual.unshieldVerifier()) == address(d.unshieldCheck), "unshield checker mismatch");
        require(address(d.dual.transferVerifier()) == address(d.transferCheck), "transfer checker mismatch");
        _checkInput(d.shieldCheck, v.shield, 3, v.maxProofBytes);
        _checkInput(d.unshieldCheck, v.unshield, 5, v.maxProofBytes);
        _checkInput(d.transferCheck, v.transfer, 4, v.maxProofBytes);
        require(pool.withdrawFeeBps() == p.feeBps, "fee mismatch");
        require(pool.feeRecipient() == p.feeRecipient, "fee recipient mismatch");
        for (uint256 i = 0; i < p.assets.length; i++) {
            (uint128 per, uint128 tot) = pool.depositLimit(p.assets[i]);
            require(per == p.perDeposit[i] && tot == p.total[i], "a deposit limit differs from the plan");
        }
        require(address(d.guard.vault()) == address(pool), "the guard names another vault");
        require(d.guard.controller() == deployer, "the guard has an unexpected controller");
        if (p.controller != deployer) {
            require(d.guard.pendingController() == p.controller, "the plan's controller is not offered the guard");
        }
        require(
            !d.guard.isAllowedChange(abi.encodeWithSignature("setVerifier(address)", address(1))),
            "guard allows setVerifier"
        );
        require(
            !d.guard.isAllowedChange(abi.encodeWithSignature("setShieldVerifier(address)", address(1))),
            "guard allows setShieldVerifier"
        );
        if (p.oldVault == address(0)) {
            require(address(d.migrator) == address(0), "a router with no old vault");
        } else {
            require(address(d.migrator.from()) == p.oldVault, "the router takes from another vault");
            require(address(d.migrator.to()) == address(pool), "the router puts into another vault");
            require(d.migrator.treasury() == p.treasury, "the router's treasury differs");
        }
        _checkGateThroughPool(pool);
    }

    function _checkInput(PQInputCheck c, address inner, uint256 count, uint256 maxBytes) internal view {
        require(address(c.inner()) == inner, "an input check wraps another verifier");
        require(c.inputCount() == count, "an input check has the wrong input count");
        require(c.maxProofBytes() == maxBytes, "an input check has another proof cap");
    }

    /// @dev The gate proofs through the vault's own checkers, and their inputs + r refused.
    function _checkGateThroughPool(ShieldPoolPayments pool) internal view virtual {
        GateProof memory s = _gateProof("shield");
        GateProof memory u = _gateProof("unshield");
        GateProof memory t = _gateProof("transfer");
        require(pool.shieldVerifier().verify(s.proof, s.inputs), "the vault's shield checker rejects pq/core's proof");
        require(pool.verifier().verify(u.proof, u.inputs), "the vault's spend checker rejects pq/core's unshield proof");
        require(pool.verifier().verify(t.proof, t.inputs), "the vault's spend checker rejects pq/core's transfer proof");
        u.inputs[1] += R; // the nullifier, aliased: a second spend of the same note if it passed
        require(!pool.verifier().verify(u.proof, u.inputs), "the vault's spend checker takes an input at or above r");
    }

    function _report(Plan memory p, Deployed memory d) internal view {
        console2.log("network", p.key);
        console2.log("chainId", block.chainid);
        console2.log("PQ ShieldPoolPayments", address(d.pool));
        console2.log("PQ deploy block", block.number);
        console2.log("DualProofVerifier", address(d.dual));
        console2.log("PQInputCheck shield", address(d.shieldCheck));
        console2.log("PQInputCheck unshield", address(d.unshieldCheck));
        console2.log("PQInputCheck transfer", address(d.transferCheck));
        console2.log("VaultOwnerGuard", address(d.guard));
        if (p.oldVault != address(0)) {
            console2.log("GloamVaultMigrate", address(d.migrator));
            console2.log("old vault (untouched)", p.oldVault);
        } else {
            console2.log("no old vault: born post-quantum, no move router");
        }
        console2.log(
            string.concat(
                "All checks passed. Next: the controller ",
                vm.toString(p.controller),
                " calls acceptController() on the new guard ",
                vm.toString(address(d.guard))
            )
        );
    }
}
