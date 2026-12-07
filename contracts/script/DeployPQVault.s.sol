// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PQVaultDeploy} from "./PQVaultDeploy.sol";

/**
 * The post-quantum vault on each network: the live vault's source with the
 * hash-based proof checkers, its owner guard and the move router
 * (script/PQVaultDeploy.sol). Settings: deployments/pq-plan.json.
 *
 * The USER runs these. Nothing here is run by CI or by any agent. Runbook: DEPLOY-PQ.md.
 *
 *   source pq-env.sh <network>      # RPC_URL check, verifier addresses, the key read hidden
 *   forge script script/DeployPQVault.s.sol:$PQ_SCRIPT --rpc-url $RPC_URL               # dry run
 *   forge script script/DeployPQVault.s.sol:$PQ_SCRIPT --rpc-url $RPC_URL --broadcast --slow
 */

// ───────────────────────────────────────────────────────────── testnets first

contract DeployPQVaultBaseSepolia is PQVaultDeploy {
    function run() external {
        _run("base-sepolia");
    }
}

contract DeployPQVaultEthereumSepolia is PQVaultDeploy {
    function run() external {
        _run("ethereum-sepolia");
    }
}

contract DeployPQVaultRobinhoodTestnet is PQVaultDeploy {
    function run() external {
        _run("robinhood-testnet");
    }
}

contract DeployPQVaultTempoModerato is PQVaultDeploy {
    function run() external {
        _run("tempo-moderato");
    }
}

// ───────────────────────────────────────────────────────────── mainnets

contract DeployPQVaultRobinhood is PQVaultDeploy {
    function run() external {
        _run("robinhood-mainnet");
    }
}

contract DeployPQVaultTempo is PQVaultDeploy {
    function run() external {
        _run("tempo-mainnet");
    }
}

contract DeployPQVaultBase is PQVaultDeploy {
    function run() external {
        _run("base-mainnet");
    }
}

contract DeployPQVaultEthereum is PQVaultDeploy {
    function run() external {
        _run("ethereum-mainnet");
    }
}

contract DeployPQVaultBnb is PQVaultDeploy {
    function run() external {
        _run("bnb-mainnet");
    }
}

contract DeployPQVaultElysium is PQVaultDeploy {
    function run() external {
        _run("elysium-mainnet");
    }
}
