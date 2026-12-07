// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20MigrateBalance {
    function balanceOf(address account) external view returns (uint256);
}

/**
 * @notice One move's drop-off point (GloamVaultMigrate). The old vault pays the
 *         note here (its unshield proof names this address as `to`), and the
 *         router deploys it with CREATE2, in the same transaction or later. The
 *         constructor hands its whole balance of the note's asset to the router
 *         and leaves one byte of code that refuses every call, so native coin sent
 *         after it opened bounces instead of sitting here for good.
 * @dev Its own file, so its creation code, and every escrow address the app works
 *      out from it, does not change when GloamVaultMigrate.sol is edited.
 */
contract MigrateEscrow {
    /// @param token The note's asset; address(0) for the native coin.
    constructor(address token) {
        if (token == address(0)) {
            uint256 amount = address(this).balance;
            if (amount != 0) {
                (bool ok,) = msg.sender.call{value: amount}("");
                require(ok, "escrow transfer");
            }
        } else {
            uint256 amount = IERC20MigrateBalance(token).balanceOf(address(this));
            if (amount != 0) {
                (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(0xa9059cbb, msg.sender, amount));
                require(ok && (ret.length == 0 || abi.decode(ret, (bool))), "escrow transfer");
            }
        }
        assembly {
            // 0xFE: INVALID. Any call to the opened escrow reverts.
            mstore8(0, 0xfe)
            return(0, 1)
        }
    }
}
