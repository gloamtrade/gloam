// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {GloamProofStage} from "../../src/pq/GloamProofStage.sol";

/// Records the last call it got, answers with its length, refuses on a marker byte.
contract Echo {
    bytes public last;
    uint256 public lastValue;
    address public lastSender;

    error Refused(uint256 len);

    fallback(bytes calldata data) external payable returns (bytes memory) {
        if (data.length > 0 && data[0] == 0xee) revert Refused(data.length);
        last = data;
        lastValue = msg.value;
        lastSender = msg.sender;
        return abi.encode(data.length);
    }
}

contract GloamProofStageTest is Test {
    GloamProofStage stage;
    Echo echo;

    function setUp() public {
        stage = new GloamProofStage();
        echo = new Echo();
    }

    function _bytes(uint256 n, uint256 seed) internal pure returns (bytes memory b) {
        b = new bytes(n);
        for (uint256 i = 0; i < n; i++) {
            b[i] = bytes1(uint8(uint256(keccak256(abi.encode(seed, i)))));
        }
    }

    function _cut(bytes memory call, uint256 at, uint256 len) internal pure returns (bytes memory out, bytes memory gone) {
        gone = new bytes(len);
        out = new bytes(call.length - len);
        for (uint256 i = 0; i < at; i++) {
            out[i] = call[i];
        }
        for (uint256 i = 0; i < len; i++) {
            gone[i] = call[at + i];
        }
        for (uint256 i = at + len; i < call.length; i++) {
            out[i - len] = call[i];
        }
    }

    function _slice(bytes memory b, uint256 from, uint256 len) internal pure returns (bytes memory out) {
        out = new bytes(len);
        for (uint256 i = 0; i < len; i++) {
            out[i] = b[from + i];
        }
    }

    // ───────────────────────────────────────────────────────────── writing

    function test_stage_addressFollowsFromBytes() public {
        bytes memory d = _bytes(100, 1);
        address want = stage.partAddress(d);
        vm.expectEmit(true, true, false, true, address(stage));
        emit GloamProofStage.Staged(want, keccak256(d), 100);
        address got = stage.stage(d);
        assertEq(got, want);
        assertTrue(stage.isStaged(got));
        assertEq(got.code, bytes.concat(hex"00", d), "0x00 then the bytes");
        // a second write of the same bytes is a no-op, from anyone
        vm.prank(makeAddr("anyone"));
        vm.recordLogs();
        assertEq(stage.stage(d), got);
        assertEq(vm.getRecordedLogs().length, 0, "no second write");
    }

    function test_stage_sizes() public {
        vm.expectRevert(GloamProofStage.EmptyOrTooLong.selector);
        stage.stage("");
        vm.expectRevert(GloamProofStage.EmptyOrTooLong.selector);
        stage.stage(new bytes(24_576));
        address p = stage.stage(_bytes(24_575, 2));
        assertEq(p.code.length, 24_576, "the largest part fits under the code limit");
        address one = stage.stage(hex"aa");
        assertEq(one.code, hex"00aa");
    }

    function test_stage_partsNeverRun() public {
        address p = stage.stage(hex"6001600155"); // PUSH1 1 PUSH1 1 SSTORE, if it ever ran
        (bool ok, bytes memory ret) = p.call(hex"12345678");
        assertTrue(ok, "the leading 0x00 is STOP");
        assertEq(ret.length, 0);
        assertEq(vm.load(p, bytes32(uint256(1))), bytes32(0), "the bytes after it never run");
    }

    function test_stageMany() public {
        bytes[] memory parts = new bytes[](3);
        parts[0] = _bytes(10, 4);
        parts[1] = _bytes(20, 5);
        parts[2] = parts[0]; // repeated bytes: the same address
        address[] memory got = stage.stageMany(parts);
        assertEq(got.length, 3);
        assertEq(got[0], stage.partAddress(parts[0]));
        assertEq(got[1], stage.partAddress(parts[1]));
        assertEq(got[2], got[0]);
    }

    // ───────────────────────────────────────────────────────────── joining

    function testFuzz_join_rebuildsTheCall(uint16 rawLen, uint16 rawAt, uint16 rawCut, uint8 rawParts) public {
        uint256 len = bound(rawLen, 1, 4000);
        uint256 at = bound(rawAt, 0, len - 1);
        uint256 cutLen = bound(rawCut, 1, len - at);
        uint256 nParts = bound(rawParts, 1, cutLen < 5 ? cutLen : 5);
        bytes memory call = _bytes(len, uint256(keccak256(abi.encode(rawLen, rawAt))));
        (bytes memory data, bytes memory gone) = _cut(call, at, cutLen);
        address[] memory parts = new address[](nParts);
        uint256 step = cutLen / nParts;
        for (uint256 i = 0; i < nParts; i++) {
            uint256 from = i * step;
            uint256 n = i == nParts - 1 ? cutLen - from : step;
            parts[i] = stage.stage(_slice(gone, from, n));
        }
        assertEq(stage.join(data, at, parts), call);
    }

    function test_join_noParts() public view {
        bytes memory d = hex"0102030405";
        address[] memory none = new address[](0);
        assertEq(stage.join(d, 2, none), d);
        assertEq(stage.join(d, 5, none), d, "the cut may be the very end");
    }

    function test_join_refusesBadInput() public {
        bytes memory d = hex"010203";
        address[] memory parts = new address[](1);
        parts[0] = makeAddr("nothing here");
        vm.expectRevert(abi.encodeWithSelector(GloamProofStage.NotStaged.selector, parts[0]));
        stage.join(d, 1, parts);

        parts[0] = stage.stage(hex"ff");
        vm.expectRevert(GloamProofStage.BadCut.selector);
        stage.join(d, 4, parts);
    }

    // ───────────────────────────────────────────────────────────── forwarding

    function test_forward_callsWithTheWholeCall() public {
        bytes memory call = bytes.concat(hex"a9059cbb", _bytes(300, 6));
        (bytes memory data, bytes memory gone) = _cut(call, 36, 200);
        address[] memory parts = new address[](2);
        parts[0] = stage.stage(_slice(gone, 0, 120));
        parts[1] = stage.stage(_slice(gone, 120, 80));

        address relayer = makeAddr("relayer");
        vm.deal(relayer, 1 ether);
        vm.prank(relayer);
        bytes memory ret = stage.forward{value: 0.25 ether}(address(echo), data, 36, parts);
        assertEq(abi.decode(ret, (uint256)), call.length, "the target's answer comes back");
        assertEq(echo.last(), call, "the target got the whole call");
        assertEq(echo.lastValue(), 0.25 ether, "and the value");
        assertEq(echo.lastSender(), address(stage), "from the stage, which holds nothing");
        assertEq(address(stage).balance, 0);
    }

    function test_forward_passesTheTargetsRefusal() public {
        bytes memory call = bytes.concat(hex"ee", _bytes(99, 7));
        (bytes memory data, bytes memory gone) = _cut(call, 10, 50);
        address[] memory parts = new address[](1);
        parts[0] = stage.stage(gone);
        vm.expectRevert(abi.encodeWithSelector(Echo.Refused.selector, uint256(100)));
        stage.forward(address(echo), data, 10, parts);
    }

    function test_forward_wrongOrderMakesAnotherCall() public {
        bytes memory call = _bytes(200, 8);
        (bytes memory data, bytes memory gone) = _cut(call, 4, 100);
        address[] memory parts = new address[](2);
        parts[1] = stage.stage(_slice(gone, 0, 50));
        parts[0] = stage.stage(_slice(gone, 50, 50));
        stage.forward(address(echo), data, 4, parts);
        assertTrue(keccak256(echo.last()) != keccak256(call), "swapped parts never rebuild the call");
    }

    function test_noReceive() public {
        (bool ok,) = address(stage).call{value: 1}("");
        assertFalse(ok, "it takes no money outside forward()");
    }
}
