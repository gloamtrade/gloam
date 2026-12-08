// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console2} from "forge-std/Test.sol";
import {IVerifier} from "../src/interfaces/IVerifier.sol";
import {PQVerifierTest} from "./PQVerifier.t.sol";

/// gas spent up to each stage, read off by making the proof fail right after that stage
contract PQGasProfileTest is PQVerifierTest {
    function _gasTo(IVerifier v, bytes memory proof, uint256[] memory pubs, uint256 word, uint256 wantCode)
        internal
        view
        returns (uint256 used)
    {
        bytes memory bad = bytes.concat(proof);
        if (word != type(uint256).max) bad[word * 32 + 31] ^= 0x01;
        (bool ok, uint256 code) = _call(v, bad, pubs);
        used = vm.lastFrameGas().gasTotalUsed;
        if (word != type(uint256).max) {
            assertFalse(ok);
            assertEq(code, wantCode);
        }
    }

    function test_profile_unshield() public {
        IVerifier v = _deploy("unshield");
        bytes memory proof = _file("unshield.proof");
        uint256[] memory pubs = _pubs("unshield");
        // fixed part of an unshield proof (mu = nu = 13, k = 256, t = 85): cp at word 104, Q at 445
        uint256 fixedW = 1043;
        console2.log("to outer final  ", _gasTo(v, proof, pubs, 55, 11));
        console2.log("to matrix check ", _gasTo(v, proof, pubs, 102, 20));
        console2.log("to opening      ", _gasTo(v, proof, pubs, 104 + 341 + 255, 30));
        console2.log("to grinding     ", _gasTo(v, proof, pubs, fixedW - 1, 40));
        console2.log("to first query  ", _gasTo(v, proof, pubs, fixedW + 1, 50));
        console2.log("to merkle       ", _gasTo(v, proof, pubs, proof.length / 32 - 1, 61));
        console2.log("full            ", _gasTo(v, proof, pubs, type(uint256).max, 0));
    }
}
