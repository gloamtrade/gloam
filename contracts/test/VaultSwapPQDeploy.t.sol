// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {stdJson} from "forge-std/StdJson.sol";
import {PoolKey} from "../src/GloamVaultSwapV4.sol";
import {GloamVaultSwapV4c} from "../src/GloamVaultSwapV4c.sol";
import {GloamVaultSwapTempo2} from "../src/GloamVaultSwapTempo2.sol";
import {DeployVaultSwapV4c} from "../script/DeployVaultSwapV4c.s.sol";
import {DeployVaultSwapPQ} from "../script/DeployVaultSwapPQ.s.sol";

/// The post-quantum swap routers (script/DeployVaultSwapPQ.s.sol): where they land, and that
/// each is the next router as reviewed with only its vault and owner changed.
contract VaultSwapPQDeployTest is Test {
    using stdJson for string;

    /// The keyless CREATE2 factory's runtime code (0x4e59b448...4956C on every chain).
    bytes constant FACTORY_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

    DeployVaultSwapPQ pq;
    DeployVaultSwapV4c v3;
    uint256[6] chains = [uint256(4663), 8453, 1, 4217, 99901, 56];

    function setUp() public {
        pq = new DeployVaultSwapPQ();
        v3 = new DeployVaultSwapV4c();
    }

    /// Where each router lands is fixed by its source, its vault and its pools: any edit moves these.
    function test_pq_predicted_addresses_are_pinned() public {
        string memory fx = vm.readFile("test/fixtures/router-pq.json");
        string memory next = vm.readFile("test/fixtures/router-next.json");
        for (uint256 c = 0; c < chains.length; c++) {
            string memory at = string.concat(".chains.", vm.toString(chains[c]));
            address want = vm.parseJsonAddress(fx, string.concat(at, ".address"));
            assertEq(pq.pqPredicted(chains[c]), want, "rerun launch/router-pq-fixture.mjs and update the fixture");
            assertEq(pq.pqVaultOf(chains[c]), vm.parseJsonAddress(fx, string.concat(at, ".vault")), "the plan's vault");
            // bound to another vault, so somewhere else than the router the old vaults would have had
            // (BNB Chain never had one: router-next.json has no entry for it)
            assertTrue(want != v3.predicted(chains[c]), "not the old vault's router");
            if (vm.keyExistsJson(next, at)) {
                assertTrue(want != vm.parseJsonAddress(next, string.concat(at, ".address")), "not the old vault's router");
            }
        }
        assertEq(
            vm.parseJsonBytes32(fx, ".escrowCodeHash"),
            vm.parseJsonBytes32(next, ".escrowCodeHash"),
            "the same escrow code"
        );
    }

    /// Each router's init code is DeployVaultSwapV4c's with the post-quantum vault in place of the old one and
    /// pqOwnerOf in place of the owner wallet, nothing else.
    function test_pq_router_is_the_next_router_with_the_new_vault() public {
        for (uint256 c = 0; c < chains.length; c++) {
            uint256 id = chains[c];
            bytes memory a = v3.initCode(id);
            bytes memory b = pq.pqInitCode(id);
            assertEq(a.length, b.length, "same length");
            uint256 codeLen = id == 4217
                ? type(GloamVaultSwapTempo2).creationCode.length
                : type(GloamVaultSwapV4c).creationCode.length;
            assertEq(keccak256(_slice(a, 0, codeLen)), keccak256(_slice(b, 0, codeLen)), "the same creation code");
            bytes memory argsA = _slice(a, codeLen, a.length - codeLen);
            bytes memory argsB = _slice(b, codeLen, b.length - codeLen);
            // the vault is the first constructor argument; with it swapped back every other byte matches
            address oldVault = abi.decode(argsA, (address));
            address newVault = abi.decode(argsB, (address));
            assertEq(newVault, pq.pqVaultOf(id), "the plan's post-quantum vault");
            assertTrue(oldVault != newVault, "another vault");
            assembly {
                mstore(add(argsA, 32), newVault)
            }
            if (id != 4217) {
                // (vault, treasury, poolManager, weth, owner, pools): the owner is the fifth word
                address newOwner;
                assembly {
                    newOwner := mload(add(argsB, 160))
                }
                assertEq(newOwner, pq.pqOwnerOf(id), "the owner pqOwnerOf names");
                assembly {
                    mstore(add(argsA, 160), newOwner)
                }
            }
            assertEq(keccak256(argsA), keccak256(argsB), "treasury, venue and pools unchanged");
        }
    }

    /// The deploy as the script sends it lands at the pinned address and reads back, on every chain.
    function test_pq_deploy_lands_where_pinned_and_reads_back() public {
        vm.etch(pq.factory(), FACTORY_CODE);
        string memory fx = vm.readFile("test/fixtures/router-pq.json");
        for (uint256 c = 0; c < chains.length; c++) {
            uint256 id = chains[c];
            vm.etch(pq.pqVaultOf(id), hex"00");
            if (id != 4217) {
                (address pm, address weth,) = v3.config(id);
                vm.etch(pm, hex"00");
                vm.etch(weth, hex"00");
            }
            address router = pq.deploy(id);
            assertEq(router, vm.parseJsonAddress(fx, string.concat(".chains.", vm.toString(id), ".address")));
            // the code it leaves is the code app/scripts/check-pq-routers-live.mts expects on chain
            assertEq(
                keccak256(router.code),
                vm.parseJsonBytes32(fx, string.concat(".chains.", vm.toString(id), ".runtimeCodeHash")),
                "rerun launch/router-pq-fixture.mjs and update the fixture"
            );
            pq.verify(id, router);
            // a second deploy of the same bytes refuses: the address holds the router already. A
            // CREATE2 collision burns all the gas it is given, so give it a block's worth, no more.
            vm.expectRevert(bytes("the factory refused the deploy"));
            pq.deploy{gas: 30_000_000}(id);
        }
    }

    /// The Gloam Owner Safe owns each v4 router where it is deployed (BNB Chain's too); on Elysium, where it is not,
    /// the owner wallet does. Tempo's router has no owner.
    function test_pq_owner_is_the_safe_where_it_is_deployed() public view {
        address safe = 0x8E74b2b85b40f36771f92392b42BBaeacDC75507;
        assertEq(pq.OWNER_SAFE(), safe);
        assertEq(pq.pqOwnerOf(4663), safe, "Robinhood Chain");
        assertEq(pq.pqOwnerOf(8453), safe, "Base");
        assertEq(pq.pqOwnerOf(1), safe, "Ethereum");
        assertEq(pq.pqOwnerOf(56), safe, "BNB Chain");
        assertEq(pq.pqOwnerOf(99901), 0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8, "Elysium: the owner wallet");
        assertEq(pq.pqOwnerOf(4217), address(0), "Tempo: no owner");
    }

    /// Stand-ins for a vault's proof checks: the dual verifier, and a PQInputCheck in front of each.
    address constant DUAL = address(0xD0A1);
    address constant SHIELD_CHECK = address(0x5C01);
    address constant UNSHIELD_CHECK = address(0x5C02);
    address constant TRANSFER_CHECK = address(0x5C03);

    /// A vault at the plan's address that reads as the plan says: out of setup, each proof check
    /// in front of the plan's post-quantum verifier, the plan's cash-out fee and recipient.
    function _planVault(uint256 id) internal returns (address vault) {
        string memory plan = vm.readFile("deployments/pq-plan.json");
        string memory n = string.concat(".networks.", pq.planKey(id));
        vault = plan.readAddress(string.concat(n, ".pqVault"));
        vm.etch(vault, hex"00");
        vm.mockCall(vault, abi.encodeWithSignature("setupMode()"), abi.encode(false));
        vm.mockCall(vault, abi.encodeWithSignature("verifier()"), abi.encode(DUAL));
        vm.mockCall(vault, abi.encodeWithSignature("shieldVerifier()"), abi.encode(SHIELD_CHECK));
        vm.mockCall(
            vault,
            abi.encodeWithSignature("withdrawFeeBps()"),
            abi.encode(plan.readUint(string.concat(n, ".withdrawFeeBps")))
        );
        vm.mockCall(
            vault,
            abi.encodeWithSignature("feeRecipient()"),
            abi.encode(plan.readAddress(string.concat(n, ".feeRecipient")))
        );
        vm.etch(DUAL, hex"00");
        vm.mockCall(DUAL, abi.encodeWithSignature("unshieldVerifier()"), abi.encode(UNSHIELD_CHECK));
        vm.mockCall(DUAL, abi.encodeWithSignature("transferVerifier()"), abi.encode(TRANSFER_CHECK));
        _check(SHIELD_CHECK, plan.readAddress(string.concat(n, ".pqVerifiers.shield")));
        _check(UNSHIELD_CHECK, plan.readAddress(string.concat(n, ".pqVerifiers.unshield")));
        _check(TRANSFER_CHECK, plan.readAddress(string.concat(n, ".pqVerifiers.transfer")));
    }

    function _check(address at, address inner) internal {
        vm.etch(at, hex"00");
        vm.mockCall(at, abi.encodeWithSignature("inner()"), abi.encode(inner));
    }

    /// The vault the router is bound to for good is the plan's post-quantum vault, read before
    /// anything is sent: a vault whose proof checks stand in front of other verifiers, or with
    /// another cash-out fee or recipient, is refused, on every chain.
    function test_pq_check_refuses_a_vault_that_is_not_the_plans() public {
        for (uint256 c = 0; c < chains.length; c++) {
            uint256 id = chains[c];
            address vault = _planVault(id);
            pq.checkVault(id, vault);

            _check(SHIELD_CHECK, address(0xBAD1));
            vm.expectRevert(bytes("the vault's deposit check is not the plan's post-quantum verifier"));
            pq.checkVault(id, vault);
            _planVault(id);
            _check(UNSHIELD_CHECK, address(0xBAD2));
            vm.expectRevert(bytes("the vault's cash-out check is not the plan's post-quantum verifier"));
            pq.checkVault(id, vault);
            _planVault(id);
            _check(TRANSFER_CHECK, address(0xBAD3));
            vm.expectRevert(bytes("the vault's send check is not the plan's post-quantum verifier"));
            pq.checkVault(id, vault);

            // an old vault's Groth16 check has no inner(): refused all the same
            _planVault(id);
            vm.mockCall(vault, abi.encodeWithSignature("shieldVerifier()"), abi.encode(address(new NoInner())));
            vm.expectRevert();
            pq.checkVault(id, vault);
            // a check with no code at all
            _planVault(id);
            vm.mockCall(vault, abi.encodeWithSignature("shieldVerifier()"), abi.encode(address(0x5C0DE)));
            vm.expectRevert(bytes("the vault has a proof check with no code"));
            pq.checkVault(id, vault);

            _planVault(id);
            vm.mockCall(vault, abi.encodeWithSignature("withdrawFeeBps()"), abi.encode(uint16(25)));
            vm.expectRevert(bytes("the vault's cash-out fee is not the plan's"));
            pq.checkVault(id, vault);
            _planVault(id);
            vm.mockCall(vault, abi.encodeWithSignature("feeRecipient()"), abi.encode(address(0xFEE)));
            vm.expectRevert(bytes("the vault's cash-out fee goes somewhere the plan does not say"));
            pq.checkVault(id, vault);
            _planVault(id);
            vm.etch(DUAL, "");
            vm.expectRevert(bytes("the vault has no verifier"));
            pq.checkVault(id, vault);
            vm.clearMockedCalls();
        }
    }

    /// The deploy refuses on a chain the Safe owns when the Safe is not there, or has one signer.
    function test_pq_check_refuses_without_the_safe() public {
        vm.chainId(8453);
        // the vault, GloamProofStage and the factory there; the Safe not
        _planVault(8453);
        vm.etch(pq.PROOF_STAGE(), hex"00");
        vm.etch(pq.factory(), FACTORY_CODE);
        vm.expectRevert(bytes("the Gloam Owner Safe is not deployed on this chain"));
        pq.checkChain(8453);
        address safe = pq.OWNER_SAFE();
        vm.etch(safe, hex"00");
        vm.mockCall(safe, abi.encodeWithSignature("getThreshold()"), abi.encode(uint256(1)));
        vm.expectRevert(bytes("the Gloam Owner Safe needs at least two signers"));
        pq.checkChain(8453);
    }

    function test_pq_no_router_off_the_swap_chains() public {
        vm.expectRevert(bytes("no post-quantum swap router on this chain"));
        pq.pqVaultOf(5042);
        vm.expectRevert(bytes("no post-quantum swap router on this chain"));
        pq.pqVaultOf(84532);
        vm.expectRevert(bytes("no post-quantum swap router on this chain"));
        pq.pqOwnerOf(5042);
        vm.expectRevert(bytes("no post-quantum swap router on this chain"));
        pq.pqOwnerOf(97);
    }

    /// BNB Chain: the post-quantum vault the plan names, Uniswap v4 with WBNB, the five hookless
    /// pools of bnbPools(), USDT and USDC at 18 decimals there (amounts in the router are raw, so
    /// nothing in it depends on that).
    function test_pq_bnb_chain_router() public {
        assertEq(pq.planKey(56), "bnb-mainnet");
        assertEq(pq.pqVaultOf(56), 0x0fC0F7748907300C7f518aE6d5DA4d501b5888A2, "the plan's post-quantum vault");
        assertEq(v3.wethSymbol(56), "WBNB");
        (address pm, address weth, PoolKey[] memory p) = v3.config(56);
        assertEq(pm, 0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF, "Uniswap's v4 PoolManager on BNB Chain");
        assertEq(weth, 0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c, "WBNB");
        assertEq(p.length, 5);
        for (uint256 i = 0; i < p.length; i++) {
            assertEq(p[i].hooks, address(0), "hookless");
            assertLt(uint160(p[i].currency0), uint160(p[i].currency1), "sorted");
        }
        // the fork tests start from two pools of the native coin against the same token
        assertEq(p[0].currency0, address(0));
        assertEq(p[1].currency0, address(0));
        assertEq(p[0].currency1, p[1].currency1);
    }

    function _slice(bytes memory b, uint256 from, uint256 len) internal pure returns (bytes memory out) {
        out = new bytes(len);
        for (uint256 i = 0; i < len; i++) {
            out[i] = b[from + i];
        }
    }
}

/// A proof check with no inner(), as the old vaults' Groth16 verifiers are.
contract NoInner {}
