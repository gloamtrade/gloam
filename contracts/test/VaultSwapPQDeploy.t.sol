// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PoolKey} from "../src/GloamVaultSwapV4.sol";
import {GloamVaultSwapV4c} from "../src/GloamVaultSwapV4c.sol";
import {GloamVaultSwapTempo2} from "../src/GloamVaultSwapTempo2.sol";
import {DeployVaultSwapV4c} from "../script/DeployVaultSwapV4c.s.sol";
import {DeployVaultSwapPQ} from "../script/DeployVaultSwapPQ.s.sol";

/// The post-quantum swap routers (script/DeployVaultSwapPQ.s.sol): where they land, and that
/// each is the next router as reviewed with only its vault and owner changed.
contract VaultSwapPQDeployTest is Test {
    /// The keyless CREATE2 factory's runtime code (0x4e59b448...4956C on every chain).
    bytes constant FACTORY_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

    DeployVaultSwapPQ pq;
    DeployVaultSwapV4c v3;
    uint256[5] chains = [uint256(4663), 8453, 1, 4217, 99901];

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
            assertTrue(want != vm.parseJsonAddress(next, string.concat(at, ".address")), "not the old vault's router");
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
            pq.verify(id, router);
            // a second deploy of the same bytes refuses: the address holds the router already. A
            // CREATE2 collision burns all the gas it is given, so give it a block's worth, no more.
            vm.expectRevert(bytes("the factory refused the deploy"));
            pq.deploy{gas: 30_000_000}(id);
        }
    }

    /// The Gloam Owner Safe owns each v4 router where it is deployed; on Elysium, where it is not,
    /// the owner wallet does. Tempo's router has no owner.
    function test_pq_owner_is_the_safe_where_it_is_deployed() public view {
        address safe = 0x8E74b2b85b40f36771f92392b42BBaeacDC75507;
        assertEq(pq.OWNER_SAFE(), safe);
        assertEq(pq.pqOwnerOf(4663), safe, "Robinhood Chain");
        assertEq(pq.pqOwnerOf(8453), safe, "Base");
        assertEq(pq.pqOwnerOf(1), safe, "Ethereum");
        assertEq(pq.pqOwnerOf(99901), 0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8, "Elysium: the owner wallet");
        assertEq(pq.pqOwnerOf(4217), address(0), "Tempo: no owner");
    }

    /// The deploy refuses on a chain the Safe owns when the Safe is not there, or has one signer.
    function test_pq_check_refuses_without_the_safe() public {
        string memory fx = vm.readFile("test/fixtures/router-pq.json");
        address vault = vm.parseJsonAddress(fx, ".chains.8453.vault");
        vm.chainId(8453);
        // the vault, GloamProofStage and the factory there; the Safe not
        vm.mockCall(vault, abi.encodeWithSignature("setupMode()"), abi.encode(false));
        vm.etch(vault, hex"00");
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
        pq.pqVaultOf(56);
        vm.expectRevert(bytes("no post-quantum swap router on this chain"));
        pq.pqVaultOf(84532);
        vm.expectRevert(bytes("no post-quantum swap router on this chain"));
        pq.pqOwnerOf(56);
    }

    function _slice(bytes memory b, uint256 from, uint256 len) internal pure returns (bytes memory out) {
        out = new bytes(len);
        for (uint256 i = 0; i < len; i++) {
            out[i] = b[from + i];
        }
    }
}
