# Deploy the post-quantum vaults

Each network gets a new vault whose proofs are hash-based (post-quantum) instead of Groth16 on
BN254. The vault itself is the live `ShieldPoolPayments` source, unchanged: on every mainnet its
runtime code is the live old vault's byte for byte (`test/fork/PQMigrateFork.t.sol` checks it).
Only the verifier addresses differ. Around it:

| Contract | What it does |
| --- | --- |
| `PQShieldVerifier`, `PQUnshieldVerifier`, `PQTransferVerifier` | pq-core's hash-based verifiers (`src/verifiers/pq`), each pinned to its circuit's data by Keccak |
| `PQDataStore` + 13 data contracts | the three circuits' data (about 258 KB), read by the verifiers |
| `PQInputCheck` x3 | in front of each verifier: input count, every input below r, a proof size cap |
| `DualProofVerifier` | the vault's spend checker, as today: 5 inputs to unshield, 4 to transfer |
| `ShieldPoolPayments` | the vault: same source, same fee, same deposit limits as the old vault |
| `VaultOwnerGuard` | owns the vault, offered to the old guard's controller (the Safe, or the wallet) |
| `GloamVaultMigrate` | the move router: old-vault cash out and new-vault deposit in one transaction |

The old vaults are not touched. Users keep sending and cashing out there until they move.

Only you run the steps that send. No agent holds a key or broadcasts.

## Before you start

- **Gas.** Ethereum, Base and BNB Chain refuse any transaction over 16,777,216 gas (EIP-7825);
  Tempo's cap is 30M, Robinhood Chain's and Elysium's 32M. With pq-core's verifiers at
  0a0b981d (8 Dec) every vault call fits on every chain, measured on forks: the dearest under
  the 16.8M cap is a private send at 10.25M, 6.5M under it (table below). Run the fork test again
  after any change to pq-core's verifiers or circuits.
- **Circuit data.** The verifiers are deployed from `contracts/test/fixtures/pq/*.pqc` as merged
  from pq-core. If pq-core changes a circuit or its verifier, merge that first: the verifier
  pins the data's Keccak and refuses anything else.
- **Order.** Testnets first, in this order: Base Sepolia, Ethereum Sepolia, Robinhood Chain
  testnet (46630), Tempo Moderato (42431). Then mainnets: Robinhood Chain, Elysium, Tempo, and
  Base, Ethereum and BNB Chain once their gas fits.
- **Tools.** Foundry and Node from this repo, run from `contracts/`. Each step's env script
  reads the key hidden, so it lands in no file and no shell history.

## Steps, per network

Network names are the keys of `contracts/deployments/pq-plan.json`: `base-sepolia`,
`ethereum-sepolia`, `robinhood-testnet`, `tempo-moderato`, `robinhood-mainnet`,
`elysium-mainnet`, `tempo-mainnet`, `base-mainnet`, `ethereum-mainnet`, `bnb-mainnet`.

### 1. Check the plan still matches the chain

```bash
cd contracts
export RPC_URL=<the network's RPC>
```

The plan was read on chain on 7 Dec 2026: the old vault, its PoseidonT3, its guard's controller,
its fee, and every asset's deposit limits (the new vault mirrors them). Step 3's env script
reads them again and stops if anything moved.

### 2. pq-core's verifiers

```bash
source pq-env.sh <network> verifiers
forge script $PQ_SCRIPT --rpc-url $RPC_URL                       # dry run: must print "Gate passed"
forge script $PQ_SCRIPT --rpc-url $RPC_URL --broadcast --slow
```

17 transactions: a `PQDataStore`, 13 data contracts (5.4M gas each at most, 56.5M in all) and
the three verifiers (1.7M gas each at most), measured on forks. The run simulates everything first, then runs the deploy's gate on the simulated
verifiers: each takes pq-core's proof for its circuit (`test/fixtures/pq/<circuit>.proof` with
`<circuit>.pub`) and refuses it with a byte flipped, an input changed, and a stand-in proof. If a
broadcast stops part way, run the same command again with `--resume`.

It ends with three lines. Run them:

```bash
export PQ_SHIELD_VERIFIER=0x...
export PQ_UNSHIELD_VERIFIER=0x...
export PQ_TRANSFER_VERIFIER=0x...
```

On Tempo add `--gas-estimate-multiplier 110` to the broadcast. Tempo prices new code its own way:
its largest data contract costs 25.5M gas there (269M for all 13, each verifier up to 8.4M), and forge's default 30%
headroom would ask for more than Tempo's 30M per-transaction cap, so the node would refuse it.

### 3. The vault's settings

```bash
source pq-env.sh <network>
```

Stops on any of: the RPC answers another chain, a verifier has no code, two verifiers are the
same contract, pq-core's proofs are missing, the old vault's fee or guard controller moved, or
any asset's deposit limit on the old vault differs from the plan. Then it reads the deployer key
hidden and prints a summary: deployer, nonce, balance, gas price, old vault, PoseidonT3,
controller, fee, asset count, verifiers.

### 4. Dry run

```bash
forge script $PQ_SCRIPT --rpc-url $RPC_URL
```

It runs the gate on the real verifiers again (now on chain), simulates the whole deploy, reads
every setting back, and runs pq-core's proofs through the new vault's own checkers. It must end
with the report (network, chain id, addresses). Any `require` failing stops it here.

### 5. Broadcast

```bash
forge script $PQ_SCRIPT --rpc-url $RPC_URL --broadcast --slow
```

Same checks after the broadcast, read from the chain. If any fails, do not announce that vault:
deploy a fresh one (`GLOAM_ALLOW_REDEPLOY=1` once the plan names a vault).

On Tempo add `--gas-estimate-multiplier 115`.

### 6. The controller takes the new guard

The deploy offers the new guard to the old guard's controller. Until it accepts, the deployer
runs the guard.

- **Safe** (Robinhood Chain, Tempo, Base, Ethereum, BNB Chain mainnets:
  `0x8E74b2b85b40f36771f92392b42BBaeacDC75507`, 2 of 3): a new transaction to the new guard's
  address, value 0, data `0x9bc21c0c` (`acceptController()`), signed by two owners.
- **Wallet** (Elysium mainnet, Base Sepolia, Ethereum Sepolia:
  `0x76b7e410a227c888abd2bdc24ee32e094b0fd4d8`; Robinhood Chain testnet, Tempo Moderato:
  `0x7db545c4f0247888b832644ea7165eaac04635a9`):

  ```bash
  cast send <new guard> 'acceptController()' --rpc-url $RPC_URL --interactive
  ```

Check: `cast call <new guard> 'controller()(address)' --rpc-url $RPC_URL` prints the controller.

### 7. Record the addresses

- `contracts/deployments/pq-plan.json`: set the network's `pqVault` to the new vault. The vault
  deploy then refuses to run again on that network unless `GLOAM_ALLOW_REDEPLOY=1`.
- The app's post-quantum vault table (pq-app's `PQ_VAULTS` in the SDK): vault, router, guard,
  verifiers. The app reopens deposits on a network only once its row is filled.

### 8. Optional: the old vault's cash-out fee to 0 for moves

A move pays the old vault's 0.5% cash-out fee. To waive it, the old guard's controller sends
`lower.data` from `contracts/test/fixtures/pq-fee-calls.json` to the old guard
(`lowerWithdrawFee(0)`, instant). Put it back later with `restore.queue`, wait the 3-day notice,
then `restore.execute` (both in the same file; the change is public while it waits). The fork
test runs exactly these calls through the real Safe on every mainnet.

Do not raise an old vault's fee while moves are open: a move signed at the old fee arrives
short and reverts until someone tops up the escrow (see the router notes below).

## Gas, measured on forks

From `test/fork/PQMigrateFork.t.sol` (real verifiers, real proofs from pq-core's prover, the live
old vault and its state). Transaction gas includes 21k and calldata. Cap is the chain's
per-transaction limit.

Measured 8 Dec 2026 with pq-core's verifiers at 0a0b981d:

| Network | Cap | Move (`migrate`) | Deposit (`shieldBound`) | Cash out (`unshield`) | Private send (`transfer`) |
| --- | --- | --- | --- | --- | --- |
| Base | 16,777,216 | 6,106,849 | 5,653,421 | 8,892,032 | 10,231,080 |
| Ethereum | 16,777,216 | 6,150,479 | 5,663,429 | 8,875,433 | 10,147,964 |
| BNB Chain | 16,777,216 | 6,149,187 | 5,628,708 | 8,871,876 | 10,252,245 |
| Robinhood Chain | 32,000,000 | 6,040,600 | 5,600,129 | 8,902,952 | 10,211,071 |
| Elysium | 32,000,000 | 6,146,048 | 5,580,355 | 8,829,061 | 10,169,137 |
| Tempo | 30,000,000 | 8,458,860 | 6,313,288 | 9,254,827 | 11,856,572 |

The relay sends at most 25M on any chain. pq-core's verifier is the largest share (private send
and cash out about 6.0M each, deposit 3.7M); calldata is about 16 gas per proof byte (2.4M for a
152 KB proof). The EIP-7623 calldata floor (at most 6.1M here) never binds. A Groth16 cash out
from the old vault is about 0.33M for comparison.

Estimates, not measured: at the Ethereum base fee read on 8 Dec 2026 00:55 WAT (0.18 gwei), a
cash out costs about 8.9M x 0.18 gwei = 0.0016 ETH, a private send 0.0018 ETH, a move 0.0011
ETH; deploying the verifiers and their data (about 62M gas) about 0.011 ETH, the vault stack
(7.2M gas on an Elysium fork) about 0.0013 ETH.

## The move router, in short

The old-vault cash out in a move pays a fresh escrow address (CREATE2, salted with the old note's
nullifier and the new note), not the router, so a copied proof can only ever pay into that one
move. If the cash out is sent alone (copied from the mempool, or the relay's call), the money
waits at the escrow and anyone can finish the move with the same call: the old vault refuses a
second cash out of the note, the router opens the escrow into the bound new note, and dust sent
there first goes to the treasury.

Known edges:
- If the new vault refuses the deposit (its total limit is full, or deposits are closed), a
  cash out sent alone waits at the escrow until there is room. Keep new-vault limits roomy
  while moves run.
- If the old vault's fee rises after a move was signed, the escrow holds less than the new note
  needs: anyone can top up the escrow address, then finish.
- A coin sent to a token escrow (or the reverse) stays there.

## Rehearse first

```bash
cd contracts
# every mainnet, from a fork, nothing sent (build pq-cli first, see the test's header)
PQ_FORK=1 forge test --match-path test/fork/PQMigrateFork.t.sol --ffi --no-match-test tempo -vv
PQ_FORK=1 forge test --match-path test/fork/PQMigrateFork.t.sol --ffi --match-test tempo --network tempo --gas-limit 8000000000 -vv
```
