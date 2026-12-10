# Deploy Gloam to Arc

Arc is Circle's stablecoin chain: mainnet, chain id 5042 (`0x13b2`), blocks about every
0.51 s, no public mempool seen, gas paid in USDC. Arc is born post-quantum: it launches on the
same post-quantum vault every other EVM mainnet moved to on 8 and 9 December 2026
(`ShieldPoolPayments`, its runtime code byte for byte the other chains', with pq-core's
hash-based verifiers behind `PQInputCheck` and a `DualProofVerifier`), owned from its deploy by
`VaultOwnerGuardArc`, with `GloamProofStage` for cash outs and private sends too large for one
transaction and the memo board. There is no old vault on Arc, so there is no move router and
nothing to move. Then Arc is switched on in the app behind `NEXT_PUBLIC_ARC_ENABLED` (off by
default).

Only you run the steps that send. No agent holds a key or broadcasts.

## What is different on Arc

- **USDC is the gas coin.** An account's USDC is one balance read two ways: natively with 18
  decimals, and through the ERC-20 at `0x3600000000000000000000000000000000000000` with 6
  (symbol USDC, Circle's FiatToken proxy). The vault lists USDC once, through the ERC-20, and
  never the native coin (`address(0)`): `script/DeployArcMainnet.s.sol` refuses any other
  plan, and the app never offers the native coin to Add. A Max deposit keeps back the approve's
  and the post-quantum deposit's gas limits at twice the gas price (about 0.85 USDC at 25 gwei),
  since the ERC-20 balance is the gas balance.
- **The guard has no sweep.** The vault's `sweepStrayNative` counts only native deposits as
  backed, so on Arc it would count every USDC note as stray and send it all out.
  `test/DeployArc.t.sol` proves the stock `VaultOwnerGuard` would drain 1,000,000 USDC that
  way, and that the deploy's read-back refuses it. Arc's owner is `VaultOwnerGuardArc`
  (`contracts/src/VaultOwnerGuardArc.sol`): the same guard without `sweepStrayNative`.
- **Size and gas.** Arc's nodes take a transaction of at most 131,072 bytes (reth's default,
  which arc-node does not change) and at most 16,777,216 gas (EIP-7825, active from Arc's
  genesis); a block holds 30M gas. A post-quantum cash out or private send carries a proof of
  about 152 KB, so the app, the relay and the SDK send it through `GloamProofStage`: as little
  of the proof as needed is written first, in parts of up to 24,575 bytes, at most two a write
  (two are about 10.6M gas; three would be about 15.9M, too close to the cap), then the call.
  Measured on a fork of Arc with real proofs (`test/fork/PQStageFork.t.sol`, two runs): a
  cash out writes one part (about 22 KB, 4.8M to 4.9M gas), then a call of 130,532 bytes and
  about 9.1M gas; a private send writes one part (about 4.9M gas), then a call of 130,532
  bytes and about 10.5M gas. Both fit under 131,072 bytes and 16,777,216 gas. The relay may
  spend 25 USDC of gas an hour on Arc by default.
- **Logs.** `https://rpc.mainnet.arc.io` keeps every log and takes `eth_getLogs` over at most
  9,999 blocks (10,000 is refused with -32012). The app and the SDK read 9,999 at a time.
- **Fees.** The base fee sits at its floor, 20 gwei; `eth_gasPrice` answers 25 gwei.
- **No Gloam testnet on Arc.**

## The plan

From the deployer `0xec9993765e249e8e9DC677B7BCB61F78b31c6b60` at nonce 0 (read on
`https://rpc.mainnet.arc.io`, 10 December 2026). Each transaction, a create or a call, takes
one nonce, so the addresses hold only if the deployer sends nothing else first. Every one is
in `contracts/deployments/pq-plan.json` under `arc-mainnet.plan`, and `test/DeployArc.t.sol`
checks the table against the nonces.

| Step | Contract | Address | Deployer nonce |
| --- | --- | --- | --- |
| 5 | PoseidonT3 | `0x62c435CE6886fa91e3b0e91500c6dC9219723457` | 0 |
| 6 | PQDataStore | `0x2B28b693EA3A880085fe582E55B7f0EEC86d3EDB` | 1 |
| 6 | PQShieldVerifier | `0xA0c65bcb9417e07DCd1b1F97F0761B73A73823f6` | 5 |
| 6 | PQUnshieldVerifier | `0x4190336D6018f26354166773A26c05d56864d440` | 11 |
| 6 | PQTransferVerifier | `0xF3681f77570dA1497908c9dfc337f77f74Fae862` | 17 |
| 7 | PQInputCheck (shield) | `0x6f9fB06e7aF1e15193CC0C1E5fd2Aa923967B9DB` | 18 |
| 7 | PQInputCheck (unshield) | `0x474C66c65878ff4A43070ab0EDa7A6650b3B1871` | 19 |
| 7 | PQInputCheck (transfer) | `0x2dCF76cB1cD70d3f735958779e2e8266EE7038e6` | 20 |
| 7 | DualProofVerifier | `0xb692c86B13f65a123f45cF9A21580b2dDC7B8a79` | 21 |
| 7 | ShieldPoolPayments (the vault) | `0xe4AC8ed1B6B0B6a7e74D2182A9B658A771C81210` | 22 |
| 7 | VaultOwnerGuardArc | `0xEA326913e4CC1ff1C1d61e766Cc28853d4ecaC14` | 27 |
| 8 | GloamPayMemo | `0x828990FcCe34EF8F813aA4D10641C880E12D1e1a` | 32 |
| 9 | GloamProofStage | `0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2` | 33, through the CREATE2 deployer: the same address on every chain |
| 1 | Gloam Owner Safe (guard controller) | `0x8E74b2b85b40f36771f92392b42BBaeacDC75507` | replayed |

Nonces 2 to 4, 6 to 10 and 12 to 16 write the circuit data (13 data contracts, at addresses the
PQDataStore's own nonces give); 23 to 26 are the vault's settings (limits on, the shield
checker, the USDC limit, the fee); 28 to 31 hand the vault to the guard, end setup, have the
guard take it, and offer the guard to the Safe.

Fee 0.5% to the treasury `0xB3900ac9350903218e4c7597bAb0f008F01B30B8`. Relayer
`0xb1E994586E62994648a0b866BF33F2EDd942512e`. The vault's code hash is `0x6c08d853…629d`, the
same as every other chain's vault.

**Deposit limit.** USDC with no limit (`type(uint128).max`), as on Base and BNB Chain, set in
`contracts/deployments/pq-plan.json` (`arc-mainnet.assets`). For a cap instead, edit that
entry's `perDeposit` and `total` in USDC's 6 decimals before step 7 (50,000 per deposit is
`50000000000`); the deploy refuses a per-deposit limit under one whole USDC. Lowering later is
instant through the guard; raising waits the 3-day timelock.

## Cost (measured)

`./arc-mainnet-rehearsal.sh` on a fork of block 35,692,222 (10 Dec 2026), at 25 gwei:

| Step | Gas | USDC |
| --- | --- | --- |
| 1. Safe replay | 306,200 | 0.0077 |
| 5. PoseidonT3 | 2,157,126 | 0.0539 |
| 6. Verifiers, 17 transactions (largest 5,381,578) | 62,414,399 | 1.5604 |
| 7. Vault, 14 transactions (largest 3,686,378) | 5,860,205 | 0.1465 |
| 8. Memo board | 152,323 | 0.0038 |
| 9. GloamProofStage | 618,634 | 0.0155 |
| 10. Safe accepts the guard | 28,250 | 0.0007 |
| Total | 71,537,137 | 1.7884 |

No transaction's gas limit came near Arc's 16,777,216 cap (the largest, a circuit data contract,
was sent with 7,870,557).

## Check first (stop if any fails)

All held on 10 Dec 2026. Run them again on the day.

```bash
export RPC_URL=https://rpc.mainnet.arc.io
cast chain-id --rpc-url $RPC_URL                                                            # 5042
cast nonce 0xec9993765e249e8e9DC677B7BCB61F78b31c6b60 --rpc-url $RPC_URL                     # 0
cast code 0x8E74b2b85b40f36771f92392b42BBaeacDC75507 --rpc-url $RPC_URL                      # 0x until step 1
cast code 0x4e59b44847b379578588920cA78FbF26c0B4956C --rpc-url $RPC_URL | wc -c               # the CREATE2 deployer is there
cast code 0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2 --rpc-url $RPC_URL                      # 0x until step 9
cast call 0x3600000000000000000000000000000000000000 'symbol()(string)' --rpc-url $RPC_URL    # "USDC"
cast call 0x3600000000000000000000000000000000000000 'decimals()(uint8)' --rpc-url $RPC_URL   # 6
cast block latest gasLimit --rpc-url $RPC_URL                                                # 30000000
cast gas-price --rpc-url $RPC_URL                                                            # about 25000000000 (25 gwei)
```

## Steps

From `contracts/` in a fresh worktree of `main` (with `pnpm install` done, and
`cd circuits && npm install` for step 5).

0. **Rehearse on a fork.** No key, nothing leaves your machine (step 3's file first):
   ```bash
   ./arc-mainnet-rehearsal.sh
   ```
   It starts anvil on a fork of Arc, replays the Safe, deploys everything from the planned
   deployer with the real scripts, checks each contract lands at the plan's address and no gas
   limit is over Arc's cap, checks the read-back refuses to run before the Safe accepts the
   guard, has the Safe accept it, and runs the read-back into a temp folder. It must end with
   "Rehearsal passed".

   To see real post-quantum proofs work on Arc (a deposit, then a cash out and a private send,
   each through `GloamProofStage`), on a fork of Arc with the same deploy:
   ```bash
   PQ_FORK=1 PQ_CLI=../packages/pq-prover/target/release/pq-cli forge test \
     --match-path test/fork/PQStageFork.t.sol --match-test arc --ffi --isolate -vv
   ```
   (`cargo build --release --bin pq-cli` in `packages/pq-prover` first.)

1. **Replay the Gloam Owner Safe on Arc.** Safe 1.5.0's factory is at its usual address on
   Arc, so sending the Safe's exact creation calldata to it creates the same Safe (same
   address, same three signers, threshold 2). Anyone can send it; use the owner wallet
   `0x76b7…D4D8` with about 1 USDC on Arc.
   ```bash
   FACTORY=$(jq -r .factory test/fixtures/arc-safe-replay.json)
   DATA=$(jq -r .calldata test/fixtures/arc-safe-replay.json)
   cast call $FACTORY $DATA --rpc-url $RPC_URL                 # must print ...8e74b2b85b40f36771f92392b42bbaeacdc75507
   cast send $FACTORY $DATA --rpc-url $RPC_URL --interactive   # or send the same data from the wallet you use
   cast call 0x8E74b2b85b40f36771f92392b42BBaeacDC75507 'getOwners()(address[])' --rpc-url $RPC_URL
   cast call 0x8E74b2b85b40f36771f92392b42BBaeacDC75507 'getThreshold()(uint256)' --rpc-url $RPC_URL   # 2
   ```

2. **Fund, in USDC on Arc.** The deployer `0xec99…6b60`: **5 USDC** (the deploy uses about
   1.8 at 25 gwei; forge wants headroom for its gas limits). The relayer `0xb1E9…512e`:
   **25 USDC**, an hour of relayed post-quantum sends at the default cap (a staged send costs
   about 0.5 USDC at 25 gwei). A signer who will execute the Safe transaction in step 10: a
   little USDC for its gas. Bring USDC over with Relay or Circle's CCTP. Send nothing from the
   deployer itself before step 9 is done.

3. **The circuit check.** From the repo root (circom 2.1.9 on your PATH, circomlib 2.0.5 in
   `contracts/circuits/node_modules`, or `CIRCOMLIB_DIR=<the folder holding circomlib>`):
   ```bash
   packages/pq-prover/scripts/check-circuits.sh --recompile | tee contracts/pq-circuits-check.txt
   ```
   It must end with `ALL OK`, as in DEPLOY-PQ.md step 1 (the same digests). Steps 6 and 7 refuse
   to broadcast without it.

4. **Settings, per step.** Before each of steps 5, 6 and 7:
   ```bash
   export RPC_URL=https://rpc.mainnet.arc.io   # or a keyed Arc RPC; it stays in this shell
   source arc-mainnet-env.sh <poseidon | verifiers | vault>
   ```
   Every step refuses unless the RPC is chain 5042, `0x3600…0000` is USDC with 6 decimals, and
   the Safe is on Arc with the three Gloam Owner signers at 2 of 3. `verifiers` and `vault` then
   run `pq-env.sh arc-mainnet` (the circuit check, the verifiers' code, the plan). Each reads
   the deployer key hidden and prints the deployer and its nonce next to what the plan needs
   (0, 1 and 18), with a NOTE if they differ.

5. **PoseidonT3.**
   ```bash
   source arc-mainnet-env.sh poseidon
   node circuits/scripts/deploy-poseidon.mjs
   cast code 0x62c435CE6886fa91e3b0e91500c6dC9219723457 --rpc-url $RPC_URL | cast keccak   # 0x354b2699…e7da
   ```
   The env script exported `EXPECT_CHAIN_ID=5042` and `EXPECT_DEPLOYER_NONCE=0`: it sends
   nothing unless the RPC is Arc and the deployer's next nonce is 0.

6. **pq-core's verifiers.** 17 transactions: the PQDataStore, the 13 circuit data contracts and
   the three verifiers.
   ```bash
   source arc-mainnet-env.sh verifiers
   forge script $PQ_SCRIPT --rpc-url $RPC_URL                       # dry run: the gate and the circuit check pass
   forge script $PQ_SCRIPT --rpc-url $RPC_URL --broadcast --slow
   ```
   Before anything is sent, each verifier must take pq-core's proof for its circuit and refuse
   it changed, and pin the digests step 3 printed. If it stops partway, use `--resume`; never
   start fresh once a transaction landed.

7. **The vault, born guarded.** 14 transactions.
   ```bash
   source arc-mainnet-env.sh vault   # the verifiers from step 6's broadcast record
   forge script $PQ_SCRIPT --rpc-url $RPC_URL                       # dry run, ends "All checks passed"
   forge script $PQ_SCRIPT --rpc-url $RPC_URL --broadcast --slow
   ```
   The three input checks, the DualProofVerifier, the vault, limits on, the shield checker,
   the USDC listing, the fee, `VaultOwnerGuardArc`, ownership to the guard, setup ended, the
   guard takes the vault, the guard offered to the Safe. Before sending it refuses a plan with
   an old vault, the native coin, any token but USDC, or a per-deposit limit under one USDC. It
   reads it all back and fails on any mismatch, on the native coin listed, or on a guard whose
   code has `sweepStrayNative`. The log says "no old vault: born post-quantum, no move router".
   A rerun after the read-back in step 11 stops before reading a key (the plan names the vault).

8. **Memo board.**
   ```bash
   forge script script/DeployGloamPayMemo.s.sol:DeployGloamPayMemo --rpc-url $RPC_URL --broadcast --slow
   ```

9. **GloamProofStage.** The same contract and address as on every chain, through the CREATE2
   deployer:
   ```bash
   forge script script/DeployProofStage.s.sol:DeployProofStage --rpc-url $RPC_URL               # prints 0x2c00…77d2
   forge script script/DeployProofStage.s.sol:DeployProofStage --rpc-url $RPC_URL --broadcast --slow
   ```

10. **The Safe accepts the guard.** A Safe transaction to the guard
    `0xEA326913e4CC1ff1C1d61e766Cc28853d4ecaC14` (or the address step 7 printed), value 0,
    data `0x9bc21c0c` (`cast sig 'acceptController()'`), two of the three signatures. Note its
    hash. Until then the deployer can only do what the guard forwards (limits and the fee),
    never touch a proof checker, and the read-back in step 11 refuses to write anything.

    If the Safe app does not list Arc, sign it outside the app: read the Safe transaction hash
    with `getTransactionHash(guard, 0, 0x9bc21c0c, 0, 0, 0, 0, 0x0…0, 0x0…0, nonce)` on the
    Safe, have two signers sign that hash, and send `execTransaction` with the two signatures
    sorted by signer address. Check it on the rehearsal fork first if in doubt.

11. **Read back and record.**
    ```bash
    DEPLOYER=0xec9993765e249e8e9DC677B7BCB61F78b31c6b60 ACCEPT_CONTROLLER_TX=0x... ./arc-mainnet-after-deploy.sh
    ```
    Reads only. It stops at the first thing off: every transaction of steps 6 to 8 from the
    deployer and successful, no move router, the vault's code the other chains', setup ended,
    limits on, fee and treasury, the guard owns the vault and refuses to replace a proof
    checker, the guard's code has no `sweepStrayNative`, the Safe is the controller with its
    three signers at 2 of 3, the input checks in front of step 6's verifiers, each verifier
    pinning pq-core's circuit data and `.r1cs` and taking its proofs, through the vault too
    (`script/CheckPQVault.s.sol`), USDC's limit as the plan says, the native coin not listed,
    and PoseidonT3, the memo board and GloamProofStage byte for byte the other chains'. If all
    is right it writes `deployments/arc-mainnet.json`, adds `pqVault`, `pqDeployBlock`,
    `pqGuard` and `pqVerifiers` to `arc-mainnet` in `deployments/pq-plan.json`, and the pool,
    block and memo board into `packages/sdk/src/arc.ts`. It warns if the relayer holds under
    25 USDC.

12. **Verify the source.** On Sourcify (no key) if it lists chain 5042, otherwise on the
    explorer's own verify page (`https://explorer.arc.io`), with the same loop as
    DEPLOY-ETHEREUM.md step 8 over `broadcast/DeployPQVerifiers.s.sol/5042/run-latest.json`
    and `broadcast/DeployArcMainnet.s.sol/5042/run-latest.json` (`CHAIN=5042`). The guard is
    `src/VaultOwnerGuardArc.sol:VaultOwnerGuardArc`, constructor `(vault, deployer)`; the memo
    board is `src/GloamPayMemo.sol:GloamPayMemo`; GloamProofStage is
    `src/pq/GloamProofStage.sol:GloamProofStage`. PoseidonT3 is raw circomlibjs bytecode; the
    code hash check in step 5 stands in for verification.

13. **Logos.** Done: `app/public/brand/networks/arc.png`, `app/public/brand/chains/5042.png` and
    `5042-dark.png` are in. Nothing to do here.

14. **The switch-on PR and Vercel.** From the repo root, on a branch:
    ```bash
    (cd packages/sdk && npm test) && (cd mcp && npm test)
    (cd app && node_modules/.bin/tsc --noEmit && ../mcp/node_modules/.bin/tsx scripts/selftest-arc-everywhere.mts)
    (cd app && XCHAIN_LIVE=1 GLOAM_SELFTEST_ARC_EVERYWHERE=on ../mcp/node_modules/.bin/tsx scripts/selftest-arc-everywhere.mts)
    ```
    Commit `packages/sdk/src/arc.ts`, `contracts/deployments/arc-mainnet.json` and
    `contracts/deployments/pq-plan.json`, PR, merge. Then on Vercel:

    | Variable | Where | Value |
    | --- | --- | --- |
    | `NEXT_PUBLIC_ARC_ENABLED` | build | `1` |
    | `NEXT_PUBLIC_ARC_LIVE_SINCE` | build, **required with the flag** | the day, as the copy writes dates: `12 December 2026`. The build fails without it |
    | `GLOAM_RPC_URL_5042` | server only, recommended | a keyed Arc RPC for the relay, the leaf list, stats and proofs. Without it the server runs on the public RPC |
    | `GLOAM_RELAY_HOURLY_SPEND_5042` | server, optional | USDC the relay may spend on gas an hour, default `25` |
    | `GLOAM_RELAY_MAX_GAS_GWEI_5042` | server, optional | the relay's gas price ceiling, default `100`; `off` for none |
    | `NEXT_PUBLIC_ARC_LOG_RANGE` | build, optional | largest `eth_getLogs` range, default `9999` |
    | `NEXT_PUBLIC_ARC_POOL`, `NEXT_PUBLIC_ARC_DEPLOY_BLOCK` | build, optional | only to switch on before the SDK file is merged; they override `packages/sdk/src/arc.ts` |

    The vault is post-quantum whatever `NEXT_PUBLIC_PQ_VAULTS` says: Arc has no old vault, so
    the app, the SDK and the MCP always prove for it with the post-quantum prover, never offer a
    move, and send cash outs and private sends through `GloamProofStage`.

    Redeploy. Arc then shows everywhere the app lists its chains, last among the mainnets:
    the network picker, Add (USDC), private send, cash out (also to Base, Ethereum, Arbitrum
    or Solana, and from other chains to Arc), Bring money over (lands as USDC on Arc), /verify
    (with `VaultOwnerGuardArc` and the `PQInputCheck` contracts), /status, the docs, Glim and the
    remote MCP. `scripts/selftest-arc-everywhere.mts` checks the lists both ways and fails on
    any ungated Arc copy.

    The flag alone, with no pool, lists Arc on /verify as next and nothing else. With the flag
    off nothing anywhere names Arc as a Gloam network.

### Static copy (it can't read the flag)

READMEs, `AGENTS.md`, npm and plugin manifests, SKILL.md files and `server.json` list the
mainnets by name. Once Arc is live, find them with

```bash
git grep -n "BNB Chain" -- ':!app/src' ':!videos' ':!DEPLOY-*' | grep -i "mainnet"
```

and add Arc last (no partnership wording). Then release `@gloamtrade/sdk` and
`@gloamtrade/mcp` with the pool in (pnpm publish), so what npm installs can reach the vault.

### Not on Arc yet (on purpose)

- **Private swaps:** no router there. The SDK, MCP and app refuse a swap on Arc by name.
- **Short links:** no table ids for Arc yet, so its claim and request links are written out
  in full (id 0). Give ids in `packages/sdk/src/shortLink.ts` in a later release.
- **Partner links:** Arc is in `PUBLIC_MEMPOOL_CHAINS` (`app/src/lib/partnerCode.ts`), the
  careful setting: only relay-sent link payments count there.
- **Turnkey gas sponsorship:** not checked for Arc. A Gloam wallet there pays its own gas in
  USDC.

## Before you announce

- [ ] One small deposit, a private send and a cash out in the app, gas in USDC; the send and
      the cash out go through GloamProofStage (a part written, then the call).
- [ ] A Max deposit leaves a little USDC for gas, and the next transaction goes through.
- [ ] A cash out from Arc to Base, and one from Base to Arc, both arrive.
- [ ] Bring money over with Land in private balance on: a small private landing in the Arc
      vault arrives (Relay's call into the vault is the same code path as the other chains,
      not yet run on Arc).
- [ ] The relayer paid for a relayed send; check its USDC after.
- [ ] `/stats`, `/transparency` and `/status` show Arc.
- [ ] No partnership wording anywhere: Gloam supports Arc, nothing more. Say post-quantum,
      never anything stronger, and do not say the post-quantum verifiers or GloamProofStage
      were reviewed by Kann Audits (it reviewed the original vault contracts only).

## Do not

- Do not list the native coin (`address(0)`): the script refuses it, and it would count the
  same USDC twice.
- Do not use the stock `VaultOwnerGuard` on Arc: its sweep would drain the vault.
- Do not use the deployer for anything before step 9 is done.
- Do not deploy a move router on Arc: there is no old vault.
- Do not turn the flag on before `NEXT_PUBLIC_ARC_LIVE_SINCE` is set.
- Do not put a keyed RPC in `packages/sdk/src/arc.ts`: it ships on npm, and the SDK refuses to
  load with one.
