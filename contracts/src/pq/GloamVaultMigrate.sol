// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {MigrateEscrow} from "./MigrateEscrow.sol";

/// @notice The old vault's calls a move makes. unshield is proof-gated in the vault.
interface IMigrateFrom {
    function unshield(
        bytes calldata proof,
        bytes32 root,
        bytes32 nullifier,
        address asset,
        address to,
        uint256 amount
    ) external;

    function isSpent(bytes32 nullifier) external view returns (bool);

    function withdrawFeeBps() external view returns (uint16);

    function feeRecipient() external view returns (address);
}

/// @notice The new vault's call a move makes. shieldBound is proof-gated in the vault.
interface IMigrateTo {
    function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes calldata proof) external payable;
}

interface IERC20Migrate {
    function balanceOf(address account) external view returns (uint256);
}

/**
 * @title GloamVaultMigrate
 * @notice Moves one private note from a Groth16 vault to the post-quantum vault
 *         on the same chain, in one transaction: the old vault's unshield, then
 *         the new vault's shieldBound with the owner's fresh note. Who moved stays
 *         as private as a private send: the note spent and the note made are both
 *         unlinkable to a wallet, and the Gloam relay submits the call. The asset
 *         and the amount are public, as they are on any cash out.
 *
 * What binds what. The old vault's unshield proof has one free public input,
 * `to`. A move sets it to an escrow address that CREATE2 derives from the move:
 * the chain, the note spent (nullifier, asset, amount) and the note made
 * (commitment, amount). So:
 *  - only the note's owner can start a move (the unshield proof needs its secret);
 *  - a caller who copies the call and puts in another new note, another amount or
 *    another asset gets a different escrow, and the old vault rejects the proof;
 *  - no two moves ever share an escrow, and an escrow opens once;
 *  - the new note's shield proof binds it to exactly `d.amount` of the asset.
 *
 * If someone sends the unshield alone (the proof is public once broadcast), the
 * money waits at the escrow, which only this router can open, and only into the
 * owner's new note: the same move, sent again or still pending, by anyone, sees
 * the note spent, opens the escrow and makes the new note. Nothing else is
 * needed. The old vault's nullifier stops the escrow being paid twice, and an
 * escrow only ever opens in a move that also makes its new note (one call), so
 * EscrowUsed means that note exists. Coin or tokens anyone sends to an escrow
 * before it opens go out with it, as surplus to the treasury. If the old fee went
 * up while a sent-alone cash out waited, less sits there than the new note
 * holds: anyone can send the shortfall to the escrow address, then finish.
 *
 * The old vault keeps its cash-out fee on the way out, at its rate when the move
 * lands. The owner proves the new note for what will arrive (arrivalFor), and a
 * move reverts whole when less arrives. When more arrives (the fee was lowered
 * while the move waited), the difference goes to the immutable treasury, if it
 * can take it, and otherwise stays here; every amount a move uses is measured as
 * a change in balance, so nothing left here is ever spent on anyone's behalf.
 * Every approval is set back to zero. No owner, no admin, no upgrade.
 */
contract GloamVaultMigrate {
    /// @notice The note to take out of the old vault. Its unshield proof names escrowFor(...) as `to`.
    struct Spend {
        bytes proof;
        bytes32 root;
        bytes32 nullifier;
        address asset;
        uint256 amount;
    }

    /// @notice The note to make in the new vault, in the same asset. Its shield
    ///         proof binds `commitment` to exactly `amount` of that asset.
    struct Deposit {
        bytes proof;
        bytes32 commitment;
        uint256 amount;
    }

    /// @notice The Groth16 vault notes move out of.
    IMigrateFrom public immutable from;
    /// @notice The post-quantum vault notes move into.
    IMigrateTo public immutable to;
    /// @notice Where a move's surplus goes (what arrived above the new note).
    address public immutable treasury;

    uint256 private constant BPS = 10_000;

    uint256 private _entered;
    /// @dev The escrow being opened, the only sender receive() takes native coin from.
    address private _opening;

    event Migrated(
        bytes32 indexed nullifier,
        bytes32 indexed commitment,
        address indexed asset,
        uint256 amountIn,
        uint256 amountOut,
        uint256 surplus
    );

    error ZeroAddress();
    error NotAContract();
    error SameVault();
    error InvalidAmount();
    error EscrowUsed();
    /// @notice The escrow's constructor failed (the asset refused its transfer, e.g. paused); nothing moved.
    error EscrowNotOpened();
    error ShortArrival(uint256 arrived, uint256 wanted);
    error Reentrancy();
    error TokenCallFailed();
    error NativeRefused();

    modifier nonReentrant() {
        if (_entered == 1) revert Reentrancy();
        _entered = 1;
        _;
        _entered = 0;
    }

    constructor(address from_, address to_, address treasury_) {
        if (from_ == address(0) || to_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        if (from_.code.length == 0 || to_.code.length == 0) revert NotAContract();
        if (from_ == to_) revert SameVault();
        from = IMigrateFrom(from_);
        to = IMigrateTo(to_);
        treasury = treasury_;
    }

    /// @notice Native coin comes in only from the escrow being opened, during a move.
    receive() external payable {
        if (msg.sender != _opening || _opening == address(0)) revert NativeRefused();
    }

    /**
     * @notice The address a move's unshield proof must name as `to`.
     * @param nullifier The old note's nullifier
     * @param asset     The note's asset, address(0) for the native coin
     * @param amountIn  The old note's amount (what the unshield proof proves)
     * @param commitment The new note's commitment
     * @param amountOut  The new note's amount (what its shield proof proves)
     */
    function escrowFor(bytes32 nullifier, address asset, uint256 amountIn, bytes32 commitment, uint256 amountOut)
        external
        view
        returns (address)
    {
        return _escrowAt(_salt(nullifier, asset, amountIn, commitment, amountOut), asset);
    }

    /**
     * @notice What reaches the new vault from a note of `amountIn` at the old
     *         vault's fee right now: the amount to prove the new note for.
     * @dev The old vault's own formula (ShieldPoolCore._withdrawFee), read live.
     *      The older testnet vaults (ShieldPoolPoseidon of 29 Sep 2026) have no fee
     *      and no fee getters: a getter that is not there reads as fee off.
     */
    function arrivalFor(uint256 amountIn) external view returns (uint256) {
        uint256 bps = _readWord(abi.encodeCall(IMigrateFrom.withdrawFeeBps, ()));
        if (bps == 0 || _readWord(abi.encodeCall(IMigrateFrom.feeRecipient, ())) == 0) return amountIn;
        return amountIn - ((amountIn / BPS) * bps + ((amountIn % BPS) * bps) / BPS);
    }

    /**
     * @notice Move one note: out of the old vault to this move's escrow (unless
     *         someone already sent that unshield), then into the new vault as `d`.
     * @param s The note to spend; its unshield proof names escrowFor(...) as `to`.
     * @param d The note to make, in `s.asset`; its shield proof binds it to `d.amount`.
     * @return surplus What arrived above `d.amount` (0 unless the fee fell meanwhile, or
     *         someone sent the escrow address coin or tokens before it opened).
     */
    function migrate(Spend calldata s, Deposit calldata d) external nonReentrant returns (uint256 surplus) {
        if (d.amount == 0 || d.amount > s.amount) revert InvalidAmount();
        bytes32 salt = _salt(s.nullifier, s.asset, s.amount, d.commitment, d.amount);
        address escrow = _escrowAt(salt, s.asset);
        // Opened already: say so before CREATE2, which would burn the call's gas on the collision.
        if (escrow.code.length != 0) revert EscrowUsed();

        // Spent already: someone sent this unshield alone, so the money waits at
        // the escrow. (Spent any other way, the escrow is empty and the arrival
        // check below stops the move; opened already, the check above stops it.)
        if (!from.isSpent(s.nullifier)) {
            from.unshield(s.proof, s.root, s.nullifier, s.asset, escrow, s.amount);
        }

        uint256 before = _balance(s.asset);
        _open(salt, s.asset, escrow);
        uint256 arrived = _balance(s.asset) - before;
        if (arrived < d.amount) revert ShortArrival(arrived, d.amount);

        _deposit(s.asset, d);
        surplus = arrived - d.amount;
        if (surplus != 0) _trySend(s.asset, treasury, surplus);
        emit Migrated(s.nullifier, d.commitment, s.asset, s.amount, d.amount, surplus);
    }

    // ───────────────────────────────────────────────────────────── internals

    /// @dev keccak256 of the move: the chain, the note spent and the note made.
    function _salt(bytes32 nullifier, address asset, uint256 amountIn, bytes32 commitment, uint256 amountOut)
        private
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(block.chainid, nullifier, asset, amountIn, commitment, amountOut));
    }

    function _escrowAt(bytes32 salt, address token) private view returns (address) {
        bytes32 codeHash = keccak256(abi.encodePacked(type(MigrateEscrow).creationCode, abi.encode(token)));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, codeHash)))));
    }

    /// @dev Deploys the move's escrow, which sends this contract what the old vault paid it. Once per move.
    function _open(bytes32 salt, address token, address escrow) private {
        bytes memory code = abi.encodePacked(type(MigrateEscrow).creationCode, abi.encode(token));
        _opening = escrow;
        address e;
        assembly {
            e := create2(0, add(code, 0x20), mload(code), salt)
        }
        _opening = address(0);
        if (e == address(0)) revert EscrowNotOpened();
    }

    function _deposit(address asset, Deposit calldata d) private {
        if (asset == address(0)) {
            to.shieldBound{value: d.amount}(asset, d.amount, d.commitment, d.proof);
        } else {
            _call(asset, abi.encodeWithSelector(0x095ea7b3, address(to), d.amount)); // approve
            to.shieldBound(asset, d.amount, d.commitment, d.proof);
            _call(asset, abi.encodeWithSelector(0x095ea7b3, address(to), 0));
        }
    }

    /// @dev One word from a view on the old vault; 0 when the call fails or answers short.
    function _readWord(bytes memory data) private view returns (uint256 v) {
        (bool ok, bytes memory ret) = address(from).staticcall(data);
        if (ok && ret.length >= 32) v = abi.decode(ret, (uint256));
    }

    function _balance(address token) private view returns (uint256) {
        if (token == address(0)) return address(this).balance;
        return IERC20Migrate(token).balanceOf(address(this));
    }

    /// @dev Best effort: a refusal (an issuer block, a pause) leaves the amount here.
    function _trySend(address token, address dest, uint256 amount) private {
        bool ok;
        if (token == address(0)) {
            (ok,) = dest.call{value: amount}("");
        } else {
            (ok,) = token.call(abi.encodeWithSelector(0xa9059cbb, dest, amount));
        }
        ok; // best effort, on purpose
    }

    /// @dev A token call that must succeed, for tokens that return true or nothing.
    function _call(address token, bytes memory data) private {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenCallFailed();
    }
}
