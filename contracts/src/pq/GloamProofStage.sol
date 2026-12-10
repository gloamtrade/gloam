// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title GloamProofStage
 * @notice Sends a call that is too large for one transaction. A post-quantum cash-out or
 * private send proof is about 150 KB, and most nodes refuse a transaction over 128 KB
 * (Arbitrum-based chains 95,000 bytes by default). So part of the call is written on chain
 * first, in data contracts (code = 0x00 || bytes, as the verifiers keep their circuit data),
 * and the transaction that spends the note carries the call with that part cut out: forward()
 * reads the written parts back, puts them in at the cut and makes the call whole.
 * @dev Stateless and permissionless, and it never holds funds. The vault checks the proof in
 * the joined call exactly as if it had come in one piece; the proof binds who gets paid
 * (unshield), the new notes (transfer) or the swap's escrow, and none of those calls looks at
 * msg.sender. Wrong, missing or reordered parts only make a call the vault refuses. A part's
 * address follows from its bytes alone (CREATE2 from here, salt 0, its init code), so anyone
 * can work it out before writing it, and writing the same bytes twice is a no-op.
 */
contract GloamProofStage {
    /// EIP-170 code limit, less the leading 0x00 that keeps a part from being called.
    uint256 public constant MAX_PART = 24_575;

    event Staged(address indexed part, bytes32 indexed dataHash, uint256 length);

    error EmptyOrTooLong();
    error WriteFailed();
    error NotStaged(address part);
    error BadCut();

    // ───────────────────────────────────────────────────────────── writing parts

    /// @notice Write one part. Returns its address; one already written is returned as is.
    function stage(bytes calldata data) public returns (address part) {
        bytes memory init = _init(data);
        part = _address(init);
        if (part.code.length != 0) return part;
        assembly ("memory-safe") {
            part := create2(0, add(init, 32), mload(init), 0)
        }
        if (part == address(0)) revert WriteFailed();
        emit Staged(part, keccak256(data), data.length);
    }

    /// @notice Write several parts in one transaction.
    function stageMany(bytes[] calldata parts) external returns (address[] memory out) {
        out = new address[](parts.length);
        for (uint256 i = 0; i < parts.length; i++) {
            out[i] = stage(parts[i]);
        }
    }

    /// @notice Where `data` is written (or will be).
    function partAddress(bytes calldata data) external view returns (address) {
        return _address(_init(data));
    }

    /// @notice Whether `part` holds a written part.
    function isStaged(address part) public view returns (bool) {
        return part.code.length > 1;
    }

    // ───────────────────────────────────────────────────────────── the call

    /**
     * @notice Call `target` with `data`, after putting the written `parts` (in order) back in
     * at byte `at` of it. Sends on msg.value and returns the call's answer; a refused call
     * reverts here with the target's own error.
     */
    function forward(address target, bytes calldata data, uint256 at, address[] calldata parts)
        external
        payable
        returns (bytes memory)
    {
        (bool ok, bytes memory ret) = target.call{value: msg.value}(_join(data, at, parts));
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
        return ret;
    }

    /// @notice The call forward() makes, for checking before sending.
    function join(bytes calldata data, uint256 at, address[] calldata parts) external view returns (bytes memory) {
        return _join(data, at, parts);
    }

    // ───────────────────────────────────────────────────────────── internals

    /// Init code that returns 0x00 || data as the runtime code.
    function _init(bytes calldata data) private pure returns (bytes memory) {
        if (data.length == 0 || data.length > MAX_PART) revert EmptyOrTooLong();
        // PUSH2 len DUP1 PUSH1 0x0c PUSH1 0 CODECOPY PUSH1 0 RETURN, then the runtime code
        return abi.encodePacked(hex"61", uint16(data.length + 1), hex"80600c6000396000f3", hex"00", data);
    }

    function _address(bytes memory init) private view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), bytes32(0), keccak256(init))))));
    }

    function _join(bytes calldata data, uint256 at, address[] calldata parts) private view returns (bytes memory out) {
        if (at > data.length) revert BadCut();
        uint256 total = data.length;
        for (uint256 i = 0; i < parts.length; i++) {
            uint256 size = parts[i].code.length;
            if (size < 2) revert NotStaged(parts[i]);
            total += size - 1;
        }
        out = new bytes(total);
        uint256 dst;
        assembly ("memory-safe") {
            dst := add(out, 32)
            calldatacopy(dst, data.offset, at)
            dst := add(dst, at)
        }
        for (uint256 i = 0; i < parts.length; i++) {
            address part = parts[i];
            uint256 n = part.code.length - 1;
            assembly ("memory-safe") {
                extcodecopy(part, dst, 1, n)
                dst := add(dst, n)
            }
        }
        assembly ("memory-safe") {
            calldatacopy(dst, add(data.offset, at), sub(data.length, at))
        }
    }
}
