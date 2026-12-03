// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IEscrowPayee, SwapEscrow2} from "./SwapEscrow2.sol";

/// @notice The vault calls a private launch or buy makes. unshield and shieldBound are proof-gated in the vault.
interface ILauncherVault {
    function unshield(
        bytes calldata proof,
        bytes32 root,
        bytes32 nullifier,
        address asset,
        address to,
        uint256 amount
    ) external;

    function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes calldata proof) external payable;

    function isSpent(bytes32 nullifier) external view returns (bool);
}

interface ILauncherERC20 {
    function balanceOf(address account) external view returns (uint256);
}

/// @notice Montra's address book on Elysium (LaunchpadRegistry).
interface IMontraRegistry {
    function get(bytes32 key) external view returns (address);

    function isKnownHook(address hook) external view returns (bool);
}

/// @notice Uniswap v4's pool key, as Montra's router takes it.
struct MontraPoolKey {
    address currency0;
    address currency1;
    uint24 fee;
    int24 tickSpacing;
    address hooks;
}

/// @notice Montra's LaunchFactory, field for field as its published ABI has it.
interface IMontraFactory {
    struct Socials {
        string telegram;
        string twitter;
        string discord;
        string website;
        string extra;
    }

    struct Profile {
        string logo;
        string description;
        Socials socials;
    }

    struct Permit {
        uint256 deadline;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    struct LaunchParams {
        string name;
        string symbol;
        string metadataURI;
        Profile profile;
        uint256 configId;
        uint256 supply;
        bytes32 salt;
        address[] feeRecipients;
        uint16[] feeShares;
        uint256 firstBuyAmount;
        uint256 firstBuyMinOut;
        Permit permit;
    }

    struct LaunchConfig {
        uint256 moduleSetId;
        address quote;
        uint256 baseSupply;
        int24 tickSpacing;
        int24 startTick;
        uint24 graduationTicks;
        uint24 lpLineTicks;
        uint24 totalFeePips;
        uint24 totalFeeMinPips;
        uint24 protocolFeePips;
        uint24 lpFeePips;
        uint24 earlyBuyFeeStartPips;
        uint32 earlyBuyFeeWindow;
        address liquidityPolicy;
        bool liquiditySealed;
        uint32 streamDuration;
        uint16 pushBountyBps;
        uint128 pushFloor;
        bool enabled;
        bool exists;
    }

    function launch(LaunchParams calldata p) external payable returns (address token, bytes32 poolId);

    function getConfig(uint256 id) external view returns (LaunchConfig memory cfg);

    function launchFee() external view returns (uint256);
}

/// @notice Montra's LaunchRouter: an exact-input swap on one pool.
interface IMontraRouter {
    struct ExactIn {
        MontraPoolKey key;
        bool zeroForOne;
        uint128 amountIn;
        uint128 minAmountOut;
        address recipient;
        uint256 deadline;
    }

    function swapExactIn(ExactIn calldata s) external payable returns (uint256 amountOut);
}

/**
 * @title GloamMontraLauncher
 * @notice Launch a token on Montra, or buy one, from a private Gloam balance on
 *         Elysium, in one transaction the Gloam relay sends. One note leaves the
 *         vault and pays Montra; nothing on chain ties the launch or the buy to
 *         the wallet behind the note.
 *
 * A private launch. Montra's factory takes whoever calls `launch` as the
 * token's creator and sends it the creator's first buy. Called through this
 * contract, the creator on every private launch is this contract, shared by
 * everyone who launches through Gloam, so a launch names no wallet of the
 * person behind it. The first buy is passed on in the same transaction to `to`,
 * a fresh address the launcher chose, along with whatever the note held beyond
 * the launch (gas for that address). The creator's fee share goes to the
 * `feeRecipients` the launch names, never to this contract. The first buy, its
 * size and where it went stay public, as on any launch: who made it does not.
 *
 * A private buy. The note buys a launch token through Montra's router, and the
 * tokens go straight to `to`. A native note can leave some HYPE at `to` too, so
 * that address can pay gas to sell or move what it bought.
 *
 * What binds what (the pattern of GloamVaultSwap2). The vault's unshield proof
 * has one free public input, `to`. A launch or a buy sets it to an escrow
 * address that CREATE2 derives from everything it must do: the note spent
 * (nullifier, amount), the action (every launch field and its `to`, or the
 * pool, side, minimum, `to`, HYPE kept and router), a refund note (commitment,
 * amount), a one-time exit key and a deadline. So:
 *  - only the note's owner can start one (the proof needs its secret);
 *  - a caller who copies the call and changes anything in it gets a different
 *    escrow, and the vault rejects the proof;
 *  - no two notes ever share an escrow.
 *
 * If someone sends the unshield alone (the proof is public once broadcast), the
 * money waits at the escrow, which only this contract can open. The same call
 * then sees the note already spent and puts the money back into the vault as
 * the owner's refund note, made beforehand for what is sure to have arrived
 * (the note's amount less the vault's highest possible fee). When that refund
 * can't land (the vault's deposit limit for the asset is full), exit() sends the
 * escrow's money to an address the swap's one-time exit key signs for.
 *
 * Montra moves: its governor can repoint its registry. A launch runs only while
 * the registry still names the factory this contract was deployed with, and a
 * buy only on a pool whose hook the registry knows, through the router the
 * registry names now and the buy was made for. Otherwise the call reverts and
 * the note stays in the vault.
 *
 * No owner, no admin, no upgrade. Every approval is set back to zero. This
 * contract holds nothing between calls: what a launch or a buy does not use goes
 * to its `to`, and what a refund leaves (rounding) goes to the treasury.
 */
contract GloamMontraLauncher is IEscrowPayee {
    struct Spend {
        bytes proof;
        bytes32 root;
        bytes32 nullifier;
        address asset;
        uint256 amount;
    }

    /// @notice A note made in advance, in the spent note's asset, put into the vault only if the unshield was sent alone.
    struct Refund {
        bytes proof;
        bytes32 commitment;
        uint256 amount;
    }

    /// @notice A private buy: one pool, one side, at least `minAmountOut`, to `to`.
    struct Buy {
        MontraPoolKey key;
        bool zeroForOne;
        uint128 minAmountOut;
        address to;
        /// @notice HYPE left at `to` for gas, out of a native note. Zero for an ERC-20 note.
        uint256 keep;
        /// @notice Montra's router when the buy was made; the registry must still name it.
        address router;
    }

    /// @notice What an escrow address is derived from (with the note's asset).
    struct EscrowKey {
        bytes32 nullifier;
        uint256 amount;
        /// @notice launchHash(...) or buyHash(...).
        bytes32 actionHash;
        bytes32 refundCommitment;
        uint256 refundAmount;
        address exitKey;
        uint256 deadline;
    }

    /// @notice Native HYPE, as the vault and Montra name it.
    address internal constant NATIVE = address(0);
    /// @notice Montra's fee slot that pays a token's holders: allowed, nothing is ever sent to it.
    address internal constant HOLDERS = address(1);

    bytes32 private constant LAUNCH = keccak256("gloam.montra.launch.v1");
    bytes32 private constant BUY = keccak256("gloam.montra.buy.v1");
    /// @dev Keeps an exit signature from meaning anything else.
    bytes32 private constant EXIT_DOMAIN = keccak256("gloam.montra.exit.v1");

    bytes32 private constant FACTORY_KEY = bytes32("factory");
    bytes32 private constant ROUTER_KEY = bytes32("router");
    bytes32 private constant POOL_MANAGER_KEY = bytes32("poolManager");

    uint96 private constant IDLE = 0;
    uint96 private constant RUNNING = 1;
    /// @dev An escrow is being deployed and pays this contract.
    uint96 private constant OPENING = 2;
    /// @dev An exit's escrow is being deployed and pays its recipient: nothing comes in here.
    uint96 private constant EXITING = 3;

    ILauncherVault public immutable vault;
    IMontraRegistry public immutable registry;
    /// @notice Montra's factory proxy, read from the registry at deploy. Its address never moves.
    IMontraFactory public immutable factory;
    /// @notice Where what a refund leaves goes.
    address public immutable treasury;

    uint96 private _entered;
    /// @dev While an exit opens its escrow, where the escrow pays. This contract otherwise.
    address private _payee;

    event PrivateLaunch(
        bytes32 indexed nullifier,
        address indexed token,
        address indexed to,
        bytes32 poolId,
        uint256 firstBuyAmount,
        uint256 tokensOut,
        uint256 leftover
    );
    event PrivateBuy(
        bytes32 indexed nullifier,
        address indexed tokenOut,
        address indexed to,
        address assetIn,
        uint256 amountIn,
        uint256 amountOut,
        uint256 kept
    );
    event LauncherRefund(bytes32 indexed nullifier, bytes32 indexed commitment, address indexed asset, uint256 amount);
    event LauncherExit(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount);

    error ZeroAddress();
    error NotAContract();
    error BadRecipient();
    error BadFeeRoute();
    error PermitNotAllowed();
    error WrongAsset();
    error LaunchFeeNeedsHype();
    error MontraMoved();
    error UnknownPool();
    error BadKeep();
    error AmountTooLarge();
    error ShortInput(uint256 needed, uint256 available);
    error BadRefund();
    error BadExit();
    error EscrowUsed();
    /// @notice The escrow's constructor stopped with no reason: out of gas, most likely.
    error EscrowFailed();
    error Expired();
    error Reentrancy();
    error TokenCallFailed();
    error NativeRefused();
    error NativeSendFailed();

    modifier nonReentrant() {
        if (_entered != IDLE) revert Reentrancy();
        _entered = RUNNING;
        _;
        _entered = IDLE;
    }

    constructor(address vault_, address registry_, address treasury_) {
        if (vault_ == address(0) || registry_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        if (vault_.code.length == 0 || registry_.code.length == 0) revert NotAContract();
        vault = ILauncherVault(vault_);
        registry = IMontraRegistry(registry_);
        address f = IMontraRegistry(registry_).get(FACTORY_KEY);
        if (f == address(0) || f.code.length == 0) revert NotAContract();
        factory = IMontraFactory(f);
        treasury = treasury_;
    }

    /// @notice HYPE comes in only from an escrow as it opens, or from Montra during a launch or a buy.
    receive() external payable {
        if (_entered != OPENING && _entered != RUNNING) revert NativeRefused();
    }

    // ------------------------------------------------------------------ views

    /// @notice The address a launch's or a buy's unshield proof must name as `to`.
    /// @param asset The note's asset (the escrow hands this on); address(0) for HYPE.
    function escrowFor(address asset, EscrowKey calldata k) external view returns (address) {
        return _escrowAt(keccak256(abi.encode(k)), asset);
    }

    /// @notice The actionHash of a launch: every field Montra gets, and where its first buy goes.
    function launchHash(IMontraFactory.LaunchParams calldata p, address to) public pure returns (bytes32) {
        return keccak256(abi.encode(LAUNCH, p, to));
    }

    /// @notice The actionHash of a buy.
    function buyHash(Buy calldata b) public pure returns (bytes32) {
        return keccak256(abi.encode(BUY, b));
    }

    /// @notice What an exit key signs: this escrow's money, on this chain and contract, to `to`.
    function exitDigest(address escrow, address to) public view returns (bytes32) {
        return keccak256(abi.encode(EXIT_DOMAIN, block.chainid, address(this), escrow, to));
    }

    /// @notice Where an escrow opening now pays (SwapEscrow2 asks): an exit's recipient, or this contract.
    function escrowPayee() external view returns (address) {
        return _payee == address(0) ? address(this) : _payee;
    }

    // --------------------------------------------------------------- actions

    /**
     * @notice Launch `p` on Montra with one private note, its first buy going to `to`.
     *         When the note was already taken out to this launch's escrow by
     *         someone else, puts it back into the vault as the refund note `r`.
     * @param s The note to spend, in the launch's quote asset (HYPE for a HYPE pair).
     *        Its unshield proof names escrowFor(s.asset, key) as `to`.
     * @param p The launch, as Montra's factory takes it. feeRecipients must name the
     *        creator's share (one to four addresses, or HOLDERS); the permit must be empty.
     * @param to Receives the first buy and everything the note held beyond the launch.
     * @param r The refund note, in s.asset, made in advance; used only in that case.
     * @param exitKey The launch's one-time exit key (exit()).
     * @param deadline The last time the launch can land. It does not limit a forced refund.
     * @return token The new token (address(0) on a refund).
     */
    function launch(
        Spend calldata s,
        IMontraFactory.LaunchParams calldata p,
        address to,
        Refund calldata r,
        address exitKey,
        uint256 deadline
    ) external nonReentrant returns (address token) {
        _checkRefund(s, r);
        bytes32 salt = _salt(s, launchHash(p, to), r, exitKey, deadline);
        if (vault.isSpent(s.nullifier)) {
            _refund(s, r, salt);
            return address(0);
        }
        if (block.timestamp > deadline) revert Expired();
        token = _runLaunch(s, p, to, salt);
    }

    function _runLaunch(Spend calldata s, IMontraFactory.LaunchParams calldata p, address to, bytes32 salt)
        private
        returns (address token)
    {
        _checkTo(to);
        _checkLaunch(p);
        uint256 fee = _launchFeeFor(s.asset, p.configId);
        uint256 before = _balance(s.asset);
        uint256 available = _collect(s, salt);
        bytes32 poolId;
        (token, poolId) = _launch(s.asset, p, fee, available);
        _handOver(s, token, poolId, to, before, p.firstBuyAmount);
    }

    /// @dev Montra's launch fee, once the registry still names our factory and the row is paid in `asset`.
    function _launchFeeFor(address asset, uint256 configId) private view returns (uint256 fee) {
        if (registry.get(FACTORY_KEY) != address(factory)) revert MontraMoved();
        if (factory.getConfig(configId).quote != asset) revert WrongAsset();
        fee = factory.launchFee();
        if (asset != NATIVE && fee != 0) revert LaunchFeeNeedsHype();
    }

    /// @dev Passes the first buy and what the note held beyond the launch on to `to`.
    function _handOver(Spend calldata s, address token, bytes32 poolId, address to, uint256 before, uint256 firstBuy)
        private
    {
        uint256 tokensOut = _balance(token);
        if (tokensOut != 0) _transfer(token, to, tokensOut);
        uint256 leftover = _balance(s.asset) - before;
        _pay(s.asset, to, leftover);
        emit PrivateLaunch(s.nullifier, token, to, poolId, firstBuy, tokensOut, leftover);
    }

    /**
     * @notice Buy a Montra launch token with one private note; the tokens go to `b.to`.
     *         When the note was already taken out to this buy's escrow by someone
     *         else, puts it back into the vault as the refund note `r`.
     * @param s The note to spend, in the pool's input asset. Its unshield proof names
     *        escrowFor(s.asset, key) as `to`.
     * @param b The buy. Everything the note held, less `b.keep` HYPE for `b.to`, is spent.
     * @param r The refund note, in s.asset, made in advance; used only in that case.
     * @param exitKey The buy's one-time exit key (exit()).
     * @param deadline The last time the buy can land, and the router's deadline.
     * @return amountOut The tokens `b.to` received (0 on a refund).
     */
    function buy(Spend calldata s, Buy calldata b, Refund calldata r, address exitKey, uint256 deadline)
        external
        nonReentrant
        returns (uint256 amountOut)
    {
        _checkRefund(s, r);
        bytes32 salt = _salt(s, buyHash(b), r, exitKey, deadline);
        if (vault.isSpent(s.nullifier)) {
            _refund(s, r, salt);
            return 0;
        }
        if (block.timestamp > deadline) revert Expired();
        _checkTo(b.to);
        if (b.router == address(0) || registry.get(ROUTER_KEY) != b.router) revert MontraMoved();
        if (!registry.isKnownHook(b.key.hooks)) revert UnknownPool();
        address assetOut = b.zeroForOne ? b.key.currency1 : b.key.currency0;
        if ((b.zeroForOne ? b.key.currency0 : b.key.currency1) != s.asset || assetOut == s.asset) revert WrongAsset();
        if (s.asset != NATIVE && b.keep != 0) revert BadKeep();

        uint256 before = _balance(s.asset);
        uint256 available = _collect(s, salt);
        if (b.keep >= available) revert BadKeep();
        amountOut = _swap(s.asset, b, available - b.keep, deadline);

        uint256 left = _balance(s.asset) - before;
        _pay(s.asset, b.to, left);
        emit PrivateBuy(s.nullifier, assetOut, b.to, s.asset, available - b.keep, amountOut, left);
    }

    /**
     * @notice Take a launch's or a buy's waiting money out of its escrow to `to`,
     *         in the clear, when its refund can't land. Anyone may send this; only
     *         the exit key can have signed it, and the signature names `to`. The
     *         escrow pays `to` itself: the money never passes through here.
     * @param asset The note's asset.
     * @param k The escrow key, as it was proved.
     * @param to Where the money goes. Public on chain.
     * @param signature k.exitKey's signature of exitDigest(escrow, to).
     * @return amount All that waited at the escrow.
     */
    function exit(address asset, EscrowKey calldata k, address to, bytes calldata signature)
        external
        nonReentrant
        returns (uint256 amount)
    {
        bytes32 salt = keccak256(abi.encode(k));
        address escrow = _escrowAt(salt, asset);
        if (
            to == address(0) || to == HOLDERS || to == escrow || to == address(this) || to == address(vault)
                || to == asset || _isMontra(to)
        ) revert BadExit();
        // address(0) is what ecrecover answers a bad signature, never a key
        address signer = _recover(exitDigest(escrow, to), signature);
        if (signer == address(0) || signer != k.exitKey) revert BadExit();
        // a note still in the vault hasn't paid this escrow: there is nothing to take out yet
        if (!vault.isSpent(k.nullifier)) revert BadExit();
        amount = _holding(asset, escrow);
        if (amount == 0) revert BadExit();

        _payee = to;
        _open(salt, asset, EXITING);
        _payee = address(0);
        emit LauncherExit(k.nullifier, asset, to, amount);
    }

    // ------------------------------------------------------------- internals

    function _launch(address asset, IMontraFactory.LaunchParams calldata p, uint256 fee, uint256 available)
        private
        returns (address token, bytes32 poolId)
    {
        if (asset == NATIVE) {
            uint256 value = fee + p.firstBuyAmount;
            if (value > available) revert ShortInput(value, available);
            (token, poolId) = factory.launch{value: value}(p);
        } else {
            if (p.firstBuyAmount > available) revert ShortInput(p.firstBuyAmount, available);
            _approve(asset, address(factory), p.firstBuyAmount);
            (token, poolId) = factory.launch(p);
            _approve(asset, address(factory), 0);
        }
        if (token == address(0)) revert TokenCallFailed();
    }

    function _swap(address asset, Buy calldata b, uint256 amountIn, uint256 deadline) private returns (uint256 amountOut) {
        if (amountIn > type(uint128).max) revert AmountTooLarge();
        IMontraRouter.ExactIn memory x = IMontraRouter.ExactIn({
            key: b.key,
            zeroForOne: b.zeroForOne,
            amountIn: uint128(amountIn),
            minAmountOut: b.minAmountOut,
            recipient: b.to,
            deadline: deadline
        });
        if (asset == NATIVE) {
            amountOut = IMontraRouter(b.router).swapExactIn{value: amountIn}(x);
        } else {
            _approve(asset, b.router, amountIn);
            amountOut = IMontraRouter(b.router).swapExactIn(x);
            _approve(asset, b.router, 0);
        }
    }

    function _checkRefund(Spend calldata s, Refund calldata r) private pure {
        if (r.amount == 0 || r.amount > s.amount) revert BadRefund();
    }

    function _checkTo(address to) private view {
        if (to == address(0) || to == HOLDERS || to == address(this) || to == address(vault) || _isMontra(to)) {
            revert BadRecipient();
        }
    }

    /// @dev The creator's share must be named, and never to this contract (shared by everyone).
    function _checkLaunch(IMontraFactory.LaunchParams calldata p) private view {
        uint256 n = p.feeRecipients.length;
        if (n == 0 || n > 4 || p.feeShares.length != n) revert BadFeeRoute();
        for (uint256 i = 0; i < n; i++) {
            address a = p.feeRecipients[i];
            if (a == address(0) || a == address(this) || a == address(vault)) revert BadFeeRoute();
        }
        if (p.permit.deadline != 0 || p.permit.v != 0 || p.permit.r != bytes32(0) || p.permit.s != bytes32(0)) {
            revert PermitNotAllowed();
        }
    }

    /// @dev Montra's own contracts, where a payment would stop for good.
    function _isMontra(address a) private view returns (bool) {
        return a == address(factory) || a == address(registry) || a == registry.get(ROUTER_KEY)
            || a == registry.get(POOL_MANAGER_KEY);
    }

    /// @dev The note was taken out to this escrow by someone else: put it back as the refund note.
    function _refund(Spend calldata s, Refund calldata r, bytes32 salt) private {
        if (_holding(s.asset, _escrowAt(salt, s.asset)) < r.amount) {
            // spent some other way, or this call already ran: nothing waits at the escrow
            revert BadRefund();
        }
        uint256 available = _open(salt, s.asset, OPENING);
        if (available < r.amount) revert BadRefund();
        if (s.asset == NATIVE) {
            vault.shieldBound{value: r.amount}(NATIVE, r.amount, r.commitment, r.proof);
        } else {
            _approve(s.asset, address(vault), r.amount);
            vault.shieldBound(s.asset, r.amount, r.commitment, r.proof);
            _approve(s.asset, address(vault), 0);
        }
        _trySweep(s.asset);
        emit LauncherRefund(s.nullifier, r.commitment, s.asset, r.amount);
    }

    /// @dev Takes the note out to its escrow, opens it, and returns what arrived here.
    function _collect(Spend calldata s, bytes32 salt) private returns (uint256) {
        vault.unshield(s.proof, s.root, s.nullifier, s.asset, _escrowAt(salt, s.asset), s.amount);
        // the vault keeps its cash-out fee: what arrived is what the call may spend
        return _open(salt, s.asset, OPENING);
    }

    /// @dev keccak256(abi.encode(EscrowKey)), field by field.
    function _salt(Spend calldata s, bytes32 actionHash, Refund calldata r, address exitKey, uint256 deadline)
        private
        pure
        returns (bytes32)
    {
        EscrowKey memory k;
        k.nullifier = s.nullifier;
        k.amount = s.amount;
        k.actionHash = actionHash;
        k.refundCommitment = r.commitment;
        k.refundAmount = r.amount;
        k.exitKey = exitKey;
        k.deadline = deadline;
        return keccak256(abi.encode(k));
    }

    function _escrowAt(bytes32 salt, address token) private view returns (address) {
        bytes32 codeHash = keccak256(abi.encodePacked(type(SwapEscrow2).creationCode, abi.encode(token)));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, codeHash)))));
    }

    /// @dev Deploys the escrow, which sends all it holds to escrowPayee(), and returns
    ///      what came in here. Once per escrow: an opened one keeps one byte of code.
    function _open(bytes32 salt, address token, uint96 state) private returns (uint256 arrived) {
        if (_escrowAt(salt, token).code.length != 0) revert EscrowUsed();
        uint256 before = _balance(token);
        bytes memory code = abi.encodePacked(type(SwapEscrow2).creationCode, abi.encode(token));
        address e;
        uint256 said;
        _entered = state;
        assembly {
            e := create2(0, add(code, 0x20), mload(code), salt)
            said := returndatasize()
        }
        _entered = RUNNING;
        if (e == address(0)) {
            if (said != 0) revert TokenCallFailed();
            revert EscrowFailed();
        }
        arrived = _balance(token) - before;
    }

    function _pay(address asset, address to, uint256 amount) private {
        if (amount == 0) return;
        if (asset == NATIVE) {
            (bool ok, ) = to.call{value: amount}("");
            if (!ok) revert NativeSendFailed();
        } else {
            _transfer(asset, to, amount);
        }
    }

    function _balance(address token) private view returns (uint256) {
        return _holding(token, address(this));
    }

    function _holding(address token, address who) private view returns (uint256) {
        return token == NATIVE ? who.balance : ILauncherERC20(token).balanceOf(who);
    }

    /// @dev Everything held of `token` to the treasury, if it can take it. A refusal is ignored.
    function _trySweep(address token) private {
        uint256 amount = _balance(token);
        if (amount == 0) return;
        bool ok;
        if (token == NATIVE) {
            (ok, ) = treasury.call{value: amount}("");
        } else {
            (ok, ) = token.call(abi.encodeWithSelector(0xa9059cbb, treasury, amount));
        }
        ok; // best effort, on purpose
    }

    function _recover(bytes32 digest, bytes calldata signature) private pure returns (address) {
        if (signature.length != 65) return address(0);
        return ecrecover(digest, uint8(signature[64]), bytes32(signature[0:32]), bytes32(signature[32:64]));
    }

    function _transfer(address token, address to, uint256 amount) private {
        _call(token, abi.encodeWithSelector(0xa9059cbb, to, amount));
    }

    function _approve(address token, address spender, uint256 amount) private {
        _call(token, abi.encodeWithSelector(0x095ea7b3, spender, amount));
    }

    /// @dev A token call that must succeed, for tokens that return true or nothing.
    function _call(address token, bytes memory data) private {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenCallFailed();
    }
}
