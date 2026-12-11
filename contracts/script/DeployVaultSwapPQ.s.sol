// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/Script.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {DeployerBroadcast} from "./DeployerBroadcast.sol";
import {DeployVaultSwapV4c} from "./DeployVaultSwapV4c.s.sol";
import {PoolKey} from "../src/GloamVaultSwapV4.sol";
import {GloamVaultSwap2} from "../src/GloamVaultSwap2.sol";
import {GloamVaultSwapV4c} from "../src/GloamVaultSwapV4c.sol";
import {GloamVaultSwapTempo2} from "../src/GloamVaultSwapTempo2.sol";
import {SwapEscrow2} from "../src/SwapEscrow2.sol";

interface IPQVaultState {
    function setupMode() external view returns (bool);
    function verifier() external view returns (address);
    function shieldVerifier() external view returns (address);
    function withdrawFeeBps() external view returns (uint16);
    function feeRecipient() external view returns (address);
}

/// DualProofVerifier2: the vault's verifier(), routing cash outs and sends.
interface IDualVerifier {
    function unshieldVerifier() external view returns (address);
    function transferVerifier() external view returns (address);
}

/// PQInputCheck: stands in front of each post-quantum verifier.
interface IPQInputCheck {
    function inner() external view returns (address);
}

interface ISafeOwners {
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
}

/**
 * Private swaps on the post-quantum vaults. The routers are the next swap routers
 * (GloamVaultSwapV4c on Robinhood Chain, Base, Ethereum, Elysium and BNB Chain,
 * GloamVaultSwapTempo2 on Tempo), their source as the next router's (with the review of 10 December 2026: an
 * exit never pays GloamProofStage), bound to each chain's post-quantum vault
 * (deployments/pq-plan.json, pqVault) instead of the old one, and owned by the Gloam Owner
 * Safe where that Safe is deployed (pqOwnerOf). Before anything is sent, checkVault reads
 * the vault and refuses one whose proof checks are not in front of the plan's post-quantum
 * verifiers (pqVerifiers), or whose cash-out fee or fee recipient is not the plan's. Everything else is DeployVaultSwapV4c's,
 * which this script extends: the treasury, the PoolManager, WETH (WHYPE on Elysium, WBNB on BNB Chain), every
 * pool list and the checks on them. A swap's
 * call carries an unshield proof of about 150 KB, so it goes through GloamProofStage
 * (part of that proof written first, then forward()), which must already be on the chain.
 * The router itself checks nothing about who calls it.
 *
 * Each router goes out through the keyless CREATE2 factory with its own salt, so it
 * lands at an address known before the deploy. test/fixtures/router-pq.json pins those
 * addresses (test_pq_predicted_addresses_are_pinned), and this script refuses to send
 * when the compile in front of it would land anywhere else. Use a clean build
 * (`forge clean && forge build`): `--evm-version cancun`, which the fork tests need, builds
 * different bytecode, and so can a cached build that recompiled only some files.
 *
 * The USER runs this, from contracts/. Nothing here is run by CI or by any agent.
 *
 *   forge script script/DeployVaultSwapPQ.s.sol --rpc-url $RPC_URL                       # dry run
 *   forge script script/DeployVaultSwapPQ.s.sol --rpc-url $RPC_URL --broadcast --slow     # with DEPLOYER_PK set
 *
 * Tempo: add --network tempo to both. Base: a dry run also needs --sender with any address
 * that holds ETH there (forge charges Base's L1 data fee to the sender, and its default
 * sender has none); with DEPLOYER_PK set the deployer is the sender.
 *
 * BNB Chain, from a wallet that signs each transaction itself (no key in the environment):
 *
 *   DEPLOYER=0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8 forge script script/DeployVaultSwapPQ.s.sol \
 *     --rpc-url https://bsc-rpc.publicnode.com --interactives 1 \
 *     --sender 0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8 --broadcast --slow
 *
 * With neither DEPLOYER_PK nor DEPLOYER set it is a
 * dry run: every check runs and the deploy is simulated through the factory, nothing is
 * sent. On a chain where the router is already deployed it reads it back and sends
 * nothing. DEPLOY-ROUTER.md has the runbook. Do not deploy before an outside review.
 *
 * The owner. GloamVaultSwapV4c's owner can queue a pool (live 3 days later), remove one at
 * once, and hand the role on (transferOwnership, then acceptOwnership by the new owner);
 * nothing else, and none of it is needed to start: every pool is listed, live, in the
 * constructor. The owner is fixed in the constructor too, so the deployer key is never the
 * owner and sends nothing after the deploy. GloamVaultSwapTempo2 has no owner.
 *
 * The functions inherited from DeployVaultSwapV4c (vaultOf, initCode, predicted, dryRun)
 * are the old vaults' routers. This script's own are pqVaultOf, pqOwnerOf, pqInitCode and
 * pqPredicted.
 */
contract DeployVaultSwapPQ is DeployerBroadcast, DeployVaultSwapV4c {
    using stdJson for string;

    bytes32 public constant PQ_SALT = keccak256("gloam.vault-swap.pq.v1");
    /// GloamProofStage, the same address on every chain (script/DeployProofStage.s.sol).
    address public constant PROOF_STAGE = 0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2;
    /// The Gloam Owner Safe (Safe 1.5.0, 2 of 3), at this address on Robinhood Chain, Tempo,
    /// Base, Ethereum and BNB Chain. Not deployed on Elysium.
    address public constant OWNER_SAFE = 0x8E74b2b85b40f36771f92392b42BBaeacDC75507;
    /// pathUSD on Tempo: the asset the read-back's escrow check uses there.
    address internal constant PATH_USD = 0x20C0000000000000000000000000000000000000;

    string internal constant PLAN = "deployments/pq-plan.json";
    string internal constant PINNED = "test/fixtures/router-pq.json";
    string internal constant NEXT = "test/fixtures/router-next.json";

    // ───────────────────────────────────────────────────────────── what each chain is fixed to

    /// The plan's key for a chain with private swaps.
    function planKey(uint256 chainId) public pure returns (string memory) {
        if (chainId == 4663) return "robinhood-mainnet";
        if (chainId == 4217) return "tempo-mainnet";
        if (chainId == 8453) return "base-mainnet";
        if (chainId == 1) return "ethereum-mainnet";
        if (chainId == 99901) return "elysium-mainnet";
        if (chainId == 56) return "bnb-mainnet";
        revert("no post-quantum swap router on this chain");
    }

    /// The post-quantum vault the chain's router is fixed to, from the plan.
    function pqVaultOf(uint256 chainId) public view returns (address vault) {
        string memory json = vm.readFile(PLAN);
        string memory n = string.concat(".networks.", planKey(chainId));
        require(json.readUint(string.concat(n, ".chainId")) == chainId, "the plan names another chain");
        vault = json.readAddress(string.concat(n, ".pqVault"));
        require(vault != address(0), "the plan has no post-quantum vault for this chain");
    }

    /// Who owns the chain's router: the Gloam Owner Safe, or on Elysium, where that Safe is not
    /// deployed, the owner wallet (DeployVaultSwapV4c's OWNER), which runs Elysium's vault
    /// guard too. Zero on Tempo: GloamVaultSwapTempo2 has no owner.
    function pqOwnerOf(uint256 chainId) public pure returns (address) {
        if (chainId == 4663 || chainId == 8453 || chainId == 1 || chainId == 56) return OWNER_SAFE;
        if (chainId == 99901) return OWNER;
        if (chainId == 4217) return address(0);
        revert("no post-quantum swap router on this chain");
    }

    /// The bytes the factory gets after the salt: the router's creation code and constructor arguments.
    function pqInitCode(uint256 chainId) public returns (bytes memory) {
        address vault = pqVaultOf(chainId);
        if (chainId == 4217) {
            return abi.encodePacked(type(GloamVaultSwapTempo2).creationCode, abi.encode(vault, TREASURY, TEMPO_DEX));
        }
        (address pm, address weth, PoolKey[] memory pools) = config(chainId);
        return abi.encodePacked(
            type(GloamVaultSwapV4c).creationCode, abi.encode(vault, TREASURY, pm, weth, pqOwnerOf(chainId), pools)
        );
    }

    /// Where the factory puts this chain's router.
    function pqPredicted(uint256 chainId) public returns (address) {
        bytes32 hash = keccak256(abi.encodePacked(bytes1(0xff), FACTORY, PQ_SALT, keccak256(pqInitCode(chainId))));
        return address(uint160(uint256(hash)));
    }

    /// The CREATE2 factory every router goes out through.
    function factory() external pure returns (address) {
        return FACTORY;
    }

    // ───────────────────────────────────────────────────────────── the run

    function run() external returns (address router) {
        uint256 id = block.chainid;
        console2.log("chain", id, planKey(id));
        console2.log("post-quantum vault", pqVaultOf(id));
        if (id != 4217) console2.log("owner", pqOwnerOf(id));
        checkChain(id);
        console2.log("vault: its proof checks, cash-out fee and fee recipient are the plan's");

        router = pqPredicted(id);
        address pinned =
            vm.parseJsonAddress(vm.readFile(PINNED), string.concat(".chains.", vm.toString(id), ".address"));
        require(
            router == pinned,
            "this compile would land somewhere other than test/fixtures/router-pq.json says: forge clean && forge build, on the reviewed commit"
        );
        require(
            keccak256(type(SwapEscrow2).creationCode) == vm.parseJsonBytes32(vm.readFile(NEXT), ".escrowCodeHash"),
            "SwapEscrow2 is not the pinned escrow: every escrow address would differ from the app's"
        );
        console2.log("router lands at", router);

        if (router.code.length != 0) {
            console2.log("already deployed here: reading it back, nothing to send");
            verify(id, router);
            return router;
        }

        // Built before the broadcast: between start and stop, the factory call is the only call.
        bytes memory code = pqInitCode(id);
        bool live = _deployerOrZero() != address(0);
        if (live) _startDeployerBroadcast();
        uint256 g = gasleft();
        address got = _deploy(code);
        g -= gasleft();
        if (live) vm.stopBroadcast();
        require(got == router, "the factory put the router somewhere else");

        verify(id, router);
        console2.log("deploy gas, about", g);
        if (!live) {
            console2.log("dry run: nothing was sent (set DEPLOYER_PK and add --broadcast to send)");
            return router;
        }
        console2.log("sent. Next (DEPLOY-ROUTER.md, post-quantum routers):");
        console2.log("  1. run this script again without a key: it reads the router back and sends nothing");
        console2.log("  2. compare the runtime code hash with the reviewed build: cast keccak $(cast code <router>)");
        console2.log("  3. switch the chain on in the app and the SDK with this address, then one small swap each way");
        console2.log("  the deployer key has nothing more to do: the owner is set, every pool is live");
    }

    /// Everything the router needs on the chain, checked before anything is sent.
    function checkChain(uint256 id) public {
        address vault = pqVaultOf(id);
        require(vault.code.length > 0, "the plan's post-quantum vault has no code on this chain");
        require(!IPQVaultState(vault).setupMode(), "the post-quantum vault is still in setup");
        checkVault(id, vault);
        require(
            PROOF_STAGE.code.length > 0,
            "GloamProofStage is not on this chain: deploy it first (script/DeployProofStage.s.sol)"
        );
        require(FACTORY.code.length > 0, "no CREATE2 factory on this chain");
        if (id == 4217) {
            require(TEMPO_DEX.code.length > 0, "the Stablecoin DEX is missing");
            return;
        }
        // the owner: on a chain the Safe owns, a Safe of at least two signers, there now
        address owner = pqOwnerOf(id);
        if (owner == OWNER_SAFE) {
            require(owner.code.length > 0, "the Gloam Owner Safe is not deployed on this chain");
            require(ISafeOwners(owner).getThreshold() >= 2, "the Gloam Owner Safe needs at least two signers");
            require(
                ISafeOwners(owner).getOwners().length >= ISafeOwners(owner).getThreshold(),
                "the Gloam Owner Safe reads wrong"
            );
        }
        // the pool manager, WETH and every pool, as the next router's deploy checks them
        _checkV4(id);
    }

    /// The vault at the plan's address is the plan's post-quantum vault: each of its proof checks
    /// stands in front of the plan's post-quantum verifier (pqVerifiers), and its cash-out fee and
    /// fee recipient are the plan's. A router is fixed to its vault for good, so this is read
    /// before anything is sent.
    function checkVault(uint256 id, address vault) public view {
        string memory json = vm.readFile(PLAN);
        string memory n = string.concat(".networks.", planKey(id));
        IPQVaultState v = IPQVaultState(vault);
        address dual = _contract(v.verifier(), "the vault has no verifier");
        require(
            _behind(v.shieldVerifier()) == json.readAddress(string.concat(n, ".pqVerifiers.shield")),
            "the vault's deposit check is not the plan's post-quantum verifier"
        );
        require(
            _behind(IDualVerifier(dual).unshieldVerifier())
                == json.readAddress(string.concat(n, ".pqVerifiers.unshield")),
            "the vault's cash-out check is not the plan's post-quantum verifier"
        );
        require(
            _behind(IDualVerifier(dual).transferVerifier())
                == json.readAddress(string.concat(n, ".pqVerifiers.transfer")),
            "the vault's send check is not the plan's post-quantum verifier"
        );
        require(
            v.withdrawFeeBps() == json.readUint(string.concat(n, ".withdrawFeeBps")),
            "the vault's cash-out fee is not the plan's"
        );
        require(
            v.feeRecipient() == json.readAddress(string.concat(n, ".feeRecipient")),
            "the vault's cash-out fee goes somewhere the plan does not say"
        );
    }

    /// The post-quantum verifier a PQInputCheck stands in front of.
    function _behind(address check) internal view returns (address) {
        return IPQInputCheck(_contract(check, "the vault has a proof check with no code")).inner();
    }

    function _contract(address a, string memory why) internal view returns (address) {
        require(a.code.length > 0, why);
        return a;
    }

    /// The deploy as run() sends it, for a fork rehearsal: the factory, this salt, the chain's init code.
    function deploy(uint256 id) public returns (address) {
        return _deploy(pqInitCode(id));
    }

    /// The one call that deploys.
    function _deploy(bytes memory code) internal returns (address router) {
        (bool ok, bytes memory ret) = FACTORY.call(abi.encodePacked(PQ_SALT, code));
        require(ok && ret.length == 20, "the factory refused the deploy");
        router = address(bytes20(ret));
    }

    /// Reads a deployed router back: its wiring, every pool, and that its escrows are SwapEscrow2's.
    function verify(uint256 id, address router) public {
        require(router.code.length > 0, "no code at the router");
        GloamVaultSwap2 r = GloamVaultSwap2(payable(router));
        require(address(r.vault()) == pqVaultOf(id), "wiring: vault");
        require(r.treasury() == TREASURY, "wiring: treasury");
        address asset;
        if (id == 4217) {
            require(address(GloamVaultSwapTempo2(payable(router)).dex()) == TEMPO_DEX, "wiring: dex");
            asset = PATH_USD;
        } else {
            GloamVaultSwapV4c v = GloamVaultSwapV4c(payable(router));
            (address pm, address weth, PoolKey[] memory p) = config(id);
            require(address(v.poolManager()) == pm, "wiring: pool manager");
            require(v.weth() == weth, "wiring: weth");
            require(v.owner() == pqOwnerOf(id), "owner");
            require(v.pendingOwner() == address(0), "an ownership handover is pending");
            for (uint256 i = 0; i < p.length; i++) {
                require(v.allowedPool(keccak256(abi.encode(p[i]))), "a pool is not allowed");
            }
            console2.log("pools allowed", p.length);
        }
        GloamVaultSwap2.EscrowKey memory k = GloamVaultSwap2.EscrowKey(
            keccak256("check nullifier"),
            1,
            keccak256("check out"),
            address(1),
            1,
            keccak256("check refund"),
            1,
            keccak256(""),
            address(2),
            3
        );
        bytes32 codeHash = keccak256(abi.encodePacked(type(SwapEscrow2).creationCode, abi.encode(asset)));
        address want = address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), router, keccak256(abi.encode(k)), codeHash))))
        );
        require(r.escrowFor(asset, k) == want, "escrowFor is not SwapEscrow2 under this router");
        console2.log("read back: vault, treasury, venue, owner, pools and escrows match");
    }
}
