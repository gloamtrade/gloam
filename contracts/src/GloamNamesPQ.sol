// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice The one GloamNames call this contract makes (contracts/src/GloamNames.sol).
interface INamesResolve {
    function resolve(string calldata name)
        external
        view
        returns (address holder, bytes32 keyX, bytes32 keyY, uint64 expires);
}

/**
 * @title GloamNamesPQ
 * @notice Post-quantum keys for Gloam names. A GloamNames record points a name
 *         at a P-256 key, the classic (gloamr1) half of a Gloam address. Here
 *         the name's holder adds the other half of a post-quantum (gloamr2)
 *         address: the ML-KEM-768 encapsulation key that goes with that P-256
 *         key. A payer who reads both seals a payment to the name with ML-KEM-768
 *         and P-256, so opening it takes both private keys.
 *
 * Bound to the P-256 key. Each record keeps the hash of the P-256 key it was
 * set for. When the holder points the name at another key (GloamNames.setKey),
 * or the name lapses and someone registers it with another key, the hashes no
 * longer match and the name resolves to its gloamr1 address again until the
 * holder adds the new key's ML-KEM half. A name past its grace period resolves
 * to nothing here, as in GloamNames.
 *
 * Who can write. Only the name's current holder, while the name is paid up
 * (not in its grace period), exactly as GloamNames lets only the holder
 * re-point it. The holder can replace the key or clear it. No owner, no admin,
 * no upgrade: the registry's owner has no power here either.
 *
 * What is checked. The key is 1184 bytes and passes the FIPS 203 modulus check
 * (each of its 768 twelve-bit coefficients is below q = 3329), the check the
 * SDK makes when it reads a gloamr2 address, so a key stored here always makes
 * a whole address. Nothing on chain can check that the ML-KEM key belongs with
 * the P-256 key: that is the holder's word, as the P-256 key itself already is.
 * A holder who adds a key they cannot open only makes payments to their own
 * name unopenable, which a P-256 key nobody holds already could.
 *
 * Storage. Each key is written once as the code of a small data contract
 * (the SSTORE2 pattern: a STOP byte, then the key), at a CREATE2 address made
 * from the key itself. Reading it back is one eth_call (or eth_getCode) on any
 * RPC, with no log queries: Robinhood Chain's public RPCs limit log ranges hard,
 * so a key kept only in an event would be fragile to read. The 1184 bytes of
 * calldata cost the same L1 data share either way, and that share is most of a
 * Robinhood Chain transaction's cost and the part that swings (see the gas
 * notes in app/src/lib/payMemo.ts). Storing in slots would take 37 of them,
 * over 800k gas for those writes alone; the code store is about 270k (32k to
 * create, 200 a byte), and a first setPQKey measures about 440k in all with the
 * key check. Because the address comes from the key, the same key added again,
 * or added to a second name, reuses the stored copy and skips the write.
 */
contract GloamNamesPQ {
    /// @notice An ML-KEM-768 encapsulation key, in bytes (FIPS 203).
    uint256 public constant MLKEM_KEY_LENGTH = 1184;
    /// @dev The key's polynomial part: 768 coefficients, 12 bits each. The last 32 bytes are the seed rho.
    uint256 private constant MLKEM_POLY_BYTES = 1152;
    /// @dev ML-KEM's modulus q: every coefficient must be below it.
    uint256 private constant MLKEM_Q = 3329;

    /// @notice The GloamNames registry this adds keys to.
    INamesResolve public immutable names;

    struct PQRecord {
        /// @dev keccak256(abi.encode(keyX, keyY)) of the P-256 key the ML-KEM key was set for.
        bytes32 keyHash;
        /// @dev The data contract holding the key (a STOP byte, then the 1184 bytes).
        address pointer;
    }

    /// @dev keccak256(bytes(name)) => record, as in GloamNames.
    mapping(bytes32 => PQRecord) private records;

    event PQKeySet(bytes32 indexed node, address indexed holder, bytes32 keyX, bytes32 keyY, address pointer);
    event PQKeyCleared(bytes32 indexed node, address indexed holder);

    error ZeroAddress();
    error NotAContract();
    error NotHolder();
    error Expired();
    error BadKey();
    error StoreFailed();

    constructor(address names_) {
        if (names_ == address(0)) revert ZeroAddress();
        if (names_.code.length == 0) revert NotAContract();
        names = INamesResolve(names_);
    }

    // ---------------------------------------------------------------- reads

    /**
     * @notice The name's GloamNames record and, when its holder added one for
     *         the P-256 key it points at now, the ML-KEM-768 key (else empty).
     *         All zero and empty for a name nobody holds, as GloamNames.resolve.
     *         One call gives a payer everything a gloamr2 address needs.
     */
    function resolve(string calldata name)
        external
        view
        returns (address holder, bytes32 keyX, bytes32 keyY, uint64 expires, bytes memory mlkemKey)
    {
        (holder, keyX, keyY, expires) = names.resolve(name);
        mlkemKey = _current(name, holder, keyX, keyY);
    }

    /// @notice The ML-KEM-768 key for the P-256 key `name` points at now; empty when there is none.
    function pqKey(string calldata name) external view returns (bytes memory) {
        (address holder, bytes32 keyX, bytes32 keyY, ) = names.resolve(name);
        return _current(name, holder, keyX, keyY);
    }

    /// @notice What is stored for `name`, current or not: the P-256 key hash it was set for, and its data contract.
    function recordOf(string calldata name) external view returns (bytes32 keyHash, address pointer) {
        PQRecord storage r = records[keccak256(bytes(name))];
        return (r.keyHash, r.pointer);
    }

    /// @notice Where the data contract for `mlkemKey` is (or will be), whether or not it exists yet.
    function pointerFor(bytes calldata mlkemKey) public view returns (address) {
        bytes32 codeHash = keccak256(_creationCode(mlkemKey));
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), keccak256(mlkemKey), codeHash)))));
    }

    /// @notice 1184 bytes, and every 12-bit coefficient below 3329 (the FIPS 203 encapsulation key check).
    function validMlkemKey(bytes calldata mlkemKey) public pure returns (bool ok) {
        if (mlkemKey.length != MLKEM_KEY_LENGTH) return false;
        assembly {
            ok := 1
            let end := add(mlkemKey.offset, MLKEM_POLY_BYTES)
            for { let p := mlkemKey.offset } lt(p, end) { p := add(p, 3) } {
                let w := calldataload(p)
                let b0 := byte(0, w)
                let b1 := byte(1, w)
                let b2 := byte(2, w)
                // a = b0 | (b1 & 0x0f) << 8, b = b1 >> 4 | b2 << 4
                if or(
                    iszero(lt(or(b0, shl(8, and(b1, 0x0f))), MLKEM_Q)),
                    iszero(lt(or(shr(4, b1), shl(4, b2)), MLKEM_Q))
                ) {
                    ok := 0
                    break
                }
            }
        }
    }

    // ---------------------------------------------------------------- writes

    /**
     * @notice Add the ML-KEM-768 half of a post-quantum Gloam address to `name`,
     *         for the P-256 key the name points at now. Holder only, while the
     *         name is paid up. Replaces any key set before.
     * @return pointer The data contract the key is kept in.
     */
    function setPQKey(string calldata name, bytes calldata mlkemKey) external returns (address pointer) {
        (bytes32 keyX, bytes32 keyY) = _held(name);
        if (!validMlkemKey(mlkemKey)) revert BadKey();
        pointer = _store(mlkemKey);
        bytes32 node = keccak256(bytes(name));
        records[node] = PQRecord({keyHash: _keyHash(keyX, keyY), pointer: pointer});
        emit PQKeySet(node, msg.sender, keyX, keyY, pointer);
    }

    /// @notice Take the ML-KEM key off `name`: it resolves to its gloamr1 address again. Holder only, while paid up.
    function clearPQKey(string calldata name) external {
        _held(name);
        bytes32 node = keccak256(bytes(name));
        delete records[node];
        emit PQKeyCleared(node, msg.sender);
    }

    // ---------------------------------------------------------------- internal

    /// @dev The caller's paid-up name's P-256 key; reverts unless the caller holds it and it has not expired.
    function _held(string calldata name) private view returns (bytes32 keyX, bytes32 keyY) {
        address holder;
        uint64 expires;
        (holder, keyX, keyY, expires) = names.resolve(name);
        if (holder == address(0) || holder != msg.sender) revert NotHolder();
        if (block.timestamp > expires) revert Expired();
    }

    /// @dev The stored key when the name is held and the key was set for the P-256 key it points at now.
    function _current(string calldata name, address holder, bytes32 keyX, bytes32 keyY)
        private
        view
        returns (bytes memory mlkemKey)
    {
        if (holder == address(0)) return mlkemKey;
        PQRecord storage r = records[keccak256(bytes(name))];
        if (r.pointer == address(0) || r.keyHash != _keyHash(keyX, keyY)) return mlkemKey;
        mlkemKey = new bytes(MLKEM_KEY_LENGTH);
        address pointer = r.pointer;
        assembly {
            // skip the STOP byte the data starts with
            extcodecopy(pointer, add(mlkemKey, 0x20), 1, MLKEM_KEY_LENGTH)
        }
    }

    function _keyHash(bytes32 keyX, bytes32 keyY) private pure returns (bytes32) {
        return keccak256(abi.encode(keyX, keyY));
    }

    /// @dev Writes the key as a data contract at pointerFor(key), or reuses the copy already there.
    function _store(bytes calldata mlkemKey) private returns (address pointer) {
        pointer = pointerFor(mlkemKey);
        if (pointer.code.length != 0) return pointer;
        bytes memory init = _creationCode(mlkemKey);
        bytes32 salt = keccak256(mlkemKey);
        address made;
        assembly {
            made := create2(0, add(init, 0x20), mload(init), salt)
        }
        if (made == address(0) || made != pointer) revert StoreFailed();
    }

    /**
     * @dev Creation code that deploys (STOP | key) as the contract's code:
     *      PUSH2 size, DUP1, PUSH1 10, RETURNDATASIZE, CODECOPY, RETURNDATASIZE, RETURN,
     *      then the code itself. The STOP byte makes any call to it do nothing.
     */
    function _creationCode(bytes calldata mlkemKey) private pure returns (bytes memory) {
        uint16 size = uint16(mlkemKey.length + 1);
        return abi.encodePacked(hex"61", size, hex"80600a3d393df3", hex"00", mlkemKey);
    }
}
