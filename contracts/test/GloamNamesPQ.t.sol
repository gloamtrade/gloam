// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {GloamNames} from "../src/GloamNames.sol";
import {GloamNamesPQ} from "../src/GloamNamesPQ.sol";
import {MockERC20} from "./MockERC20.sol";

contract GloamNamesPQTest is Test {
    GloamNames names;
    GloamNamesPQ pq;
    MockERC20 gloam;

    address safe = makeAddr("safe");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address treasury = makeAddr("treasury");

    // P-256 generator G and 2G, as in GloamNames.t.sol.
    bytes32 constant GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296;
    bytes32 constant GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5;
    bytes32 constant G2X = 0x7cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc47669978;
    bytes32 constant G2Y = 0x07775510db8ed040293d9ac69f7430dbba7dade63ce982299e04b79d227873d1;

    /// @dev A real ML-KEM-768 encapsulation key (@noble/post-quantum keygen on seed 0..63).
    bytes ek;
    /// @dev Another valid key: coefficients j * 7 mod 3329 and a seed of 0x42s.
    bytes ek2;

    function setUp() public {
        gloam = new MockERC20();
        names = new GloamNames(address(gloam), safe, treasury, 50 ether, 15 ether, 5 ether);
        pq = new GloamNamesPQ(address(names));
        for (uint256 i; i < 2; ++i) {
            address who = [alice, bob][i];
            gloam.mint(who, 10_000 ether);
            vm.prank(who);
            gloam.approve(address(names), type(uint256).max);
        }
        ek = vm.parseBytes(vm.readFile("test/fixtures/mlkem768-ek.hex"));
        ek2 = _pattern(7);
    }

    /// @dev 768 coefficients c_j = (j * step) mod 3329 packed 12 bits each, then a 32-byte seed.
    function _pattern(uint256 step) internal pure returns (bytes memory out) {
        out = new bytes(1184);
        for (uint256 j; j < 768; j += 2) {
            uint256 a = (j * step) % 3329;
            uint256 b = ((j + 1) * step) % 3329;
            uint256 i = (j / 2) * 3;
            out[i] = bytes1(uint8(a & 0xff));
            out[i + 1] = bytes1(uint8((a >> 8) | ((b & 0x0f) << 4)));
            out[i + 2] = bytes1(uint8(b >> 4));
        }
        for (uint256 i = 1152; i < 1184; ++i) out[i] = 0x42;
    }

    function _register(address who, string memory name) internal returns (uint64) {
        vm.prank(who);
        return names.register(name, GX, GY, who, 1);
    }

    // ------------------------------------------------------------ the key check

    function test_valid_keys_pass() public view {
        assertEq(ek.length, 1184);
        assertTrue(pq.validMlkemKey(ek));
        assertTrue(pq.validMlkemKey(ek2));
    }

    function test_wrong_length_fails() public view {
        assertFalse(pq.validMlkemKey(new bytes(1183)));
        assertFalse(pq.validMlkemKey(new bytes(1185)));
        assertFalse(pq.validMlkemKey(""));
    }

    function test_coefficient_at_q_fails_low_and_high_half() public view {
        // first coefficient (low 12 bits of bytes 0..1) set to q = 3329 = 0xD01
        bytes memory bad = ek2;
        bad[0] = 0x01;
        bad[1] = bytes1((uint8(bad[1]) & 0xf0) | 0x0d);
        assertFalse(pq.validMlkemKey(bad));

        // the last coefficient (high 12 bits of bytes 1150..1151) set to 0xFFF
        bytes memory bad2 = _pattern(7);
        bad2[1150] = bytes1(uint8(bad2[1150]) | 0xf0);
        bad2[1151] = 0xff;
        assertFalse(pq.validMlkemKey(bad2));

        // q - 1 is fine
        bytes memory edge = _pattern(7);
        edge[0] = 0x00;
        edge[1] = bytes1((uint8(edge[1]) & 0xf0) | 0x0d);
        assertTrue(pq.validMlkemKey(edge));
    }

    function test_seed_bytes_are_not_checked() public view {
        // rho (the last 32 bytes) may be anything
        bytes memory k = _pattern(3);
        for (uint256 i = 1152; i < 1184; ++i) k[i] = 0xff;
        assertTrue(pq.validMlkemKey(k));
    }

    // ------------------------------------------------------------ set and resolve

    function test_holder_sets_key_and_it_resolves() public {
        uint64 exp = _register(alice, "duke");
        vm.prank(alice);
        address pointer = pq.setPQKey("duke", ek);
        assertEq(pointer, pq.pointerFor(ek));
        assertEq(pointer.code.length, 1185);

        (address holder, bytes32 x, bytes32 y, uint64 expires, bytes memory k) = pq.resolve("duke");
        assertEq(holder, alice);
        assertEq(x, GX);
        assertEq(y, GY);
        assertEq(expires, exp);
        assertEq(keccak256(k), keccak256(ek));
        assertEq(keccak256(pq.pqKey("duke")), keccak256(ek));

        (bytes32 keyHash, address p) = pq.recordOf("duke");
        assertEq(keyHash, keccak256(abi.encode(GX, GY)));
        assertEq(p, pointer);
    }

    function test_set_emits() public {
        _register(alice, "duke");
        vm.expectEmit(true, true, false, true, address(pq));
        emit GloamNamesPQ.PQKeySet(keccak256("duke"), alice, GX, GY, pq.pointerFor(ek));
        vm.prank(alice);
        pq.setPQKey("duke", ek);
    }

    function test_name_without_key_resolves_empty() public {
        _register(alice, "duke");
        (address holder,,,, bytes memory k) = pq.resolve("duke");
        assertEq(holder, alice);
        assertEq(k.length, 0);
    }

    function test_unknown_name_resolves_zero() public view {
        (address holder, bytes32 x, bytes32 y, uint64 expires, bytes memory k) = pq.resolve("nobody");
        assertEq(holder, address(0));
        assertEq(x, bytes32(0));
        assertEq(y, bytes32(0));
        assertEq(expires, 0);
        assertEq(k.length, 0);
    }

    function test_data_contract_does_nothing_when_called() public {
        _register(alice, "duke");
        vm.prank(alice);
        address pointer = pq.setPQKey("duke", ek);
        (bool ok, bytes memory ret) = pointer.call(abi.encodeWithSignature("anything()"));
        assertTrue(ok);
        assertEq(ret.length, 0);
    }

    // ------------------------------------------------------------ who may write

    function test_non_holder_refused() public {
        _register(alice, "duke");
        vm.prank(bob);
        vm.expectRevert(GloamNamesPQ.NotHolder.selector);
        pq.setPQKey("duke", ek);
        vm.prank(bob);
        vm.expectRevert(GloamNamesPQ.NotHolder.selector);
        pq.clearPQKey("duke");
    }

    function test_unregistered_name_refused() public {
        vm.prank(alice);
        vm.expectRevert(GloamNamesPQ.NotHolder.selector);
        pq.setPQKey("duke", ek);
    }

    function test_registry_owner_has_no_power() public {
        _register(alice, "duke");
        vm.prank(safe);
        vm.expectRevert(GloamNamesPQ.NotHolder.selector);
        pq.setPQKey("duke", ek2);
    }

    function test_bad_key_refused() public {
        _register(alice, "duke");
        vm.startPrank(alice);
        vm.expectRevert(GloamNamesPQ.BadKey.selector);
        pq.setPQKey("duke", new bytes(1183));
        bytes memory bad = _pattern(7);
        bad[0] = 0xff;
        bad[1] = 0xff;
        vm.expectRevert(GloamNamesPQ.BadKey.selector);
        pq.setPQKey("duke", bad);
        vm.stopPrank();
    }

    function test_new_holder_after_transfer_can_write_old_cannot() public {
        _register(alice, "duke");
        vm.prank(alice);
        pq.setPQKey("duke", ek);
        vm.prank(alice);
        names.transferName("duke", bob);
        // the key still goes with the same P-256 key
        assertEq(keccak256(pq.pqKey("duke")), keccak256(ek));
        vm.prank(alice);
        vm.expectRevert(GloamNamesPQ.NotHolder.selector);
        pq.setPQKey("duke", ek2);
        vm.prank(bob);
        pq.setPQKey("duke", ek2);
        assertEq(keccak256(pq.pqKey("duke")), keccak256(ek2));
    }

    // ------------------------------------------------------------ re-point and expiry

    function test_repoint_falls_back_to_classic() public {
        _register(alice, "duke");
        vm.prank(alice);
        pq.setPQKey("duke", ek);
        vm.prank(alice);
        names.setKey("duke", G2X, G2Y);

        (, bytes32 x, bytes32 y,, bytes memory k) = pq.resolve("duke");
        assertEq(x, G2X);
        assertEq(y, G2Y);
        assertEq(k.length, 0);

        // pointing back at the old key brings the old ML-KEM half back
        vm.prank(alice);
        names.setKey("duke", GX, GY);
        assertEq(keccak256(pq.pqKey("duke")), keccak256(ek));

        // and a new key needs its own
        vm.prank(alice);
        names.setKey("duke", G2X, G2Y);
        vm.prank(alice);
        pq.setPQKey("duke", ek2);
        assertEq(keccak256(pq.pqKey("duke")), keccak256(ek2));
        (bytes32 keyHash,) = pq.recordOf("duke");
        assertEq(keyHash, keccak256(abi.encode(G2X, G2Y)));
    }

    function test_grace_still_resolves_but_cannot_write() public {
        uint64 exp = _register(alice, "duke");
        vm.prank(alice);
        pq.setPQKey("duke", ek);
        vm.warp(uint256(exp) + 1);
        // in its grace period the name still pays, post-quantum too
        assertEq(keccak256(pq.pqKey("duke")), keccak256(ek));
        vm.prank(alice);
        vm.expectRevert(GloamNamesPQ.Expired.selector);
        pq.setPQKey("duke", ek2);
        vm.prank(alice);
        vm.expectRevert(GloamNamesPQ.Expired.selector);
        pq.clearPQKey("duke");
    }

    function test_lapsed_name_resolves_nothing() public {
        uint64 exp = _register(alice, "duke");
        vm.prank(alice);
        pq.setPQKey("duke", ek);
        vm.warp(uint256(exp) + 30 days + 1);
        (address holder,,,, bytes memory k) = pq.resolve("duke");
        assertEq(holder, address(0));
        assertEq(k.length, 0);
        assertEq(pq.pqKey("duke").length, 0);
    }

    function test_reregistered_with_other_key_does_not_inherit() public {
        uint64 exp = _register(alice, "duke");
        vm.prank(alice);
        pq.setPQKey("duke", ek);
        vm.warp(uint256(exp) + 30 days + 1);
        vm.prank(bob);
        names.register("duke", G2X, G2Y, bob, 1);
        (address holder, bytes32 x,,, bytes memory k) = pq.resolve("duke");
        assertEq(holder, bob);
        assertEq(x, G2X);
        assertEq(k.length, 0);
    }

    // ------------------------------------------------------------ replace and clear

    function test_replace_and_clear() public {
        _register(alice, "duke");
        vm.startPrank(alice);
        pq.setPQKey("duke", ek);
        pq.setPQKey("duke", ek2);
        assertEq(keccak256(pq.pqKey("duke")), keccak256(ek2));

        vm.expectEmit(true, true, false, false, address(pq));
        emit GloamNamesPQ.PQKeyCleared(keccak256("duke"), alice);
        pq.clearPQKey("duke");
        vm.stopPrank();
        assertEq(pq.pqKey("duke").length, 0);
        (bytes32 keyHash, address pointer) = pq.recordOf("duke");
        assertEq(keyHash, bytes32(0));
        assertEq(pointer, address(0));
    }

    function test_same_key_reuses_stored_copy() public {
        _register(alice, "duke");
        _register(bob, "bobby");
        vm.prank(alice);
        uint256 g0 = gasleft();
        address p1 = pq.setPQKey("duke", ek);
        uint256 first = g0 - gasleft();
        vm.prank(bob);
        g0 = gasleft();
        address p2 = pq.setPQKey("bobby", ek);
        uint256 second = g0 - gasleft();
        assertEq(p1, p2);
        assertLt(second, first / 3);
        emit log_named_uint("first attach gas", first);
        emit log_named_uint("attach of a key already stored, gas", second);
    }

    function test_constructor_checks() public {
        vm.expectRevert(GloamNamesPQ.ZeroAddress.selector);
        new GloamNamesPQ(address(0));
        vm.expectRevert(GloamNamesPQ.NotAContract.selector);
        new GloamNamesPQ(makeAddr("eoa"));
    }

    function testFuzz_valid_pattern_keys_round_trip(uint16 step) public {
        bytes memory k = _pattern(uint256(step) % 3329 + 1);
        _register(alice, "duke");
        vm.prank(alice);
        pq.setPQKey("duke", k);
        assertEq(keccak256(pq.pqKey("duke")), keccak256(k));
    }
}
