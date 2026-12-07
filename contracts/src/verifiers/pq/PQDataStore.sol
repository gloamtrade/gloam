// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title PQDataStore
 * @notice Writes SSTORE2-style data contracts (code = 0x00 || data) for the post-quantum
 * verifiers' circuit blobs. Stateless; anyone can use it. The verifier pins the blob by Keccak,
 * so who wrote a chunk does not matter.
 */
contract PQDataStore {
    event Written(address indexed pointer, uint256 length, bytes32 dataHash);

    error WriteFailed();
    error TooLong();

    /// @return pointer a contract whose code is 0x00 followed by `data`
    function write(bytes calldata data) external returns (address pointer) {
        if (data.length == 0 || data.length > 24575) revert TooLong();
        // PUSH2 len DUP1 PUSH1 0x0c PUSH1 0 CODECOPY PUSH1 0 RETURN, then the runtime code
        bytes memory init = abi.encodePacked(hex"61", uint16(data.length + 1), hex"80600c6000396000f3", hex"00", data);
        assembly ("memory-safe") {
            pointer := create(0, add(init, 32), mload(init))
        }
        if (pointer == address(0)) revert WriteFailed();
        emit Written(pointer, data.length, keccak256(data));
    }
}
