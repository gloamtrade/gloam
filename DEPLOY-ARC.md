# Deploy Gloam to Arc

Arc is Circle's stablecoin chain: mainnet, chain id 5042 (`0x13b2`), blocks about every
0.51 s, no public mempool seen, gas paid in USDC. This runbook deploys the same
`ShieldPoolPayments` vault as on the other mainnets, born guarded like Elysium and BNB Chain,
then switches Arc on in the app behind `NEXT_PUBLIC_ARC_ENABLED` (off by default).

Only you run the steps that send. No agent holds a key or broadcasts.

## What is different on Arc

- **USDC is the gas coin.** An account's USDC is one balance read two ways: natively with 18
  decimals, and through the ERC-20 at `0x3600000000000000000000000000000000000000` with 6
  (symbol USDC, Circle's FiatToken proxy). The vault lists USDC once, through the ERC-20, and
  never the native coin (`address(0)`): `script/DeployArcMainnet.s.sol` refuses any other
  listing, and the app never offers the native coin to Add. A Max deposit keeps back about
  three shields' worth of gas, since the ERC-20 balance is the gas balance.
- **The guard has no sweep.** The vault's `sweepStrayNative` counts only native deposits as
  backed, so on Arc it would count every USDC note as stray and send it all out.
  `test/DeployArc.t.sol` proves the stock `VaultOwnerGuard` would drain 1,000,000 USDC that
  way. Arc's owner is `VaultOwnerGuardArc` (`contracts/src/VaultOwnerGuardArc.sol`): the same
  guard without `sweepStrayNative`, so it can never be called.
- **Logs.** `https://rpc.mainnet.arc.io` keeps every log and takes `eth_getLogs` over at most
  9,999 blocks (10,000 is refused with -32012). The app and the SDK read 9,999 at a time.
  `arc.drpc.org` answers state but only 100-block log ranges, so it is not used.
- **No Gloam testnet on Arc.**

## The plan

From the deployer `0xec9993765e249e8e9DC677B7BCB61F78b31c6b60` at nonce 0 (checked
2 Dec 2026), the same addresses as on Elysium and BNB Chain:

| Contract | Address | Deployer nonce |
| --- | --- | --- |
| PoseidonT3 | `0x62c435CE6886fa91e3b0e91500c6dC9219723457` | 0 |
| ShieldPoolPayments (vault) | `0x89d3042390204f57b8b4F8949D3c2203E4002164` | 8 |
| DualProofVerifier | `0x29053A713E3a7D37053374446869a6f55858FcEf` | |
| ShieldIVerifierFinal | `0xAEB8cb99B3BB43eB230F9fEB7293fB5E39080016` | |
| VaultOwnerGuardArc | `0x268D7CAd645282D1e77461b5B2dd997bd54eFAf5` | 13 |
| GloamPayMemo | `0x6f9fB06e7aF1e15193CC0C1E5fd2Aa923967B9DB` | 18 |
| Gloam Owner Safe (guard controller) | `0x8E74b2b85b40f36771f92392b42BBaeacDC75507` | replayed, step 1 |

Fee 0.5% to the treasury `0xB3900ac9350903218e4c7597bAb0f008F01B30B8`. Relayer
`0xb1E994586E62994648a0b866BF33F2EDd942512e`. The vault's code hash is
`0x6c08d853…629d`, byte for byte Elysium's and BNB Chain's.

**Deposit limit.** USDC with no limit (`type(uint128).max`), the stablecoin policy live on
Base and BNB Chain. For a cap instead, set `ARC_USDC_LIMITS="<per deposit>/<total>"` in whole
USDC before step 3, for example `ARC_USDC_LIMITS=50000/2500000`; the env script converts it
with the ERC-20's own decimals (6), never the native coin's 18, and the deploy refuses a
per-deposit limit under one whole USDC.
Lowering later is instant through the guard; raising waits the 3-day timelock.

## Cost (measured)

`./arc-mainnet-rehearsal.sh` on a fork of block 34,304,631 (2 Dec 2026), 25 gwei:

| Step | Gas | USDC |
| --- | --- | --- |
| 1. Safe replay | 306,200 | 0.0077 |
| 4. PoseidonT3 | 2,157,126 | 0.0539 |
| 5. Vault, 17 transactions | 7,200,420 | 0.1800 |
| 6. Memo board | 152,323 | 0.0038 |
| 7. Safe accepts the guard | 28,250 | 0.0007 |
| Total | 9,844,319 | 0.2461 |

The deployer, funded with 3 USDC, had 2.86 left.

## Check first (stop if any fails)

All held on 2 Dec 2026. Run them again on the day.

```bash
export RPC_URL=https://rpc.mainnet.arc.io
cast chain-id --rpc-url $RPC_URL                                                            # 5042
cast nonce 0xec9993765e249e8e9DC677B7BCB61F78b31c6b60 --rpc-url $RPC_URL                     # 0
cast code 0x8E74b2b85b40f36771f92392b42BBaeacDC75507 --rpc-url $RPC_URL                      # 0x until step 1
cast call 0x3600000000000000000000000000000000000000 'symbol()(string)' --rpc-url $RPC_URL    # "USDC"
cast call 0x3600000000000000000000000000000000000000 'decimals()(uint8)' --rpc-url $RPC_URL   # 6
cast code 0xcA11bde05977b3631167028862bE2a173976CA11 --rpc-url $RPC_URL | wc -c               # Multicall3 is there
cast gas-price --rpc-url $RPC_URL                                                            # about 25000000000 (25 gwei)
```

## Steps

From `contracts/` in a fresh worktree of `main` (with `pnpm install` done, and
`cd circuits && npm install` for step 4).

0. **Rehearse on a fork.** No key, nothing leaves your machine:
   ```bash
   ./arc-mainnet-rehearsal.sh
   ```
   It starts anvil on a fork of Arc, replays the Safe, deploys from the planned deployer,
   adds the memo board, checks that the read-back refuses to run before the Safe accepts the
   guard, has the Safe accept it, and runs the read-back into a temp folder. It must end with
   "Rehearsal passed" and print each planned address.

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

2. **Fund, in USDC on Arc.** The deployer `0xec99…6b60`: **3 USDC** (the deploy uses about
   0.25 at 25 gwei; forge wants headroom for its gas limits). The relayer `0xb1E9…512e`:
   **5 USDC** to start, an hour of relayed sends at the default cap. A signer who will execute
   the Safe transaction in step 7: a little USDC for its gas. Bring USDC over with Relay or
   Circle's CCTP. Send nothing from the deployer itself before step 6.

3. **Settings.**
   ```bash
   export RPC_URL=https://rpc.mainnet.arc.io   # or a keyed Arc RPC; it stays in this shell
   source arc-mainnet-env.sh
   ```
   It refuses unless the RPC is chain 5042 and `0x3600…0000` is USDC with 6 decimals, sets
   the limit (default: none), the 0.5% fee to the treasury, names the Safe as
   `GUARD_CONTROLLER`, reads the deployer key hidden, and prints each value next to what it
   must be (nonce 0, the Safe's owners and threshold once step 1 is done, the gas to create a
   verifier). It says STOP if creating a verifier costs far more than the 389,744 gas it costs
   on the other chains.

4. **PoseidonT3.**
   ```bash
   node circuits/scripts/deploy-poseidon.mjs
   export POSEIDON2=0x62c435CE6886fa91e3b0e91500c6dC9219723457   # or what it printed
   cast code $POSEIDON2 --rpc-url $RPC_URL | cast keccak            # 0x354b2699…e7da
   ```
   Step 3 exported `EXPECT_CHAIN_ID=5042` and `EXPECT_DEPLOYER_NONCE=0`: it sends nothing
   unless the RPC is Arc and the deployer's next nonce is 0. On Arc it refuses to run without
   `EXPECT_DEPLOYER_NONCE` at all.

5. **The vault, born guarded.**
   ```bash
   forge script $SCRIPT --rpc-url $RPC_URL                       # dry run, must end "Guard checks passed"
   forge script $SCRIPT --rpc-url $RPC_URL --broadcast --slow
   ```
   One run, 17 transactions: verifiers (refused unless they hold the final keys), vault,
   limits on, shield verifier, the USDC listing, fee, `VaultOwnerGuardArc`, ownership to the
   guard, setup ended, guard accepts, controller seat offered to the Safe. It reads it all
   back and fails on any mismatch. If it stops partway, use `--resume`; never start fresh once
   a transaction landed. A rerun after a full deploy stops before reading a key
   (`script/RedeployGuard.sol`).

6. **Memo board.**
   ```bash
   forge script script/DeployGloamPayMemo.s.sol:DeployGloamPayMemo --rpc-url $RPC_URL --broadcast --slow
   ```

7. **The Safe accepts the guard.** A Safe transaction to the guard
   `0x268D7CAd645282D1e77461b5B2dd997bd54eFAf5` (or the address step 5 printed), value 0,
   data `0x9bc21c0c` (`cast sig 'acceptController()'`), two of the three signatures. Note
   its hash. Until then the deployer can only do what the guard forwards (limits and the fee),
   never touch a verifier, and the read-back in step 8 refuses to write anything.

   If the Safe app does not list Arc, sign it outside the app: read the Safe transaction hash
   with `getTransactionHash(guard, 0, 0x9bc21c0c, 0, 0, 0, 0, 0x0…0, 0x0…0, nonce)` on the
   Safe, have two signers sign that hash, and send `execTransaction` with the two signatures
   sorted by signer address. Check it on the rehearsal fork first if in doubt.

8. **Read back and record.**
   ```bash
   ACCEPT_CONTROLLER_TX=0x... ./arc-mainnet-after-deploy.sh
   ```
   Reads only. It stops at the first thing off: every deploy transaction from the deployer and
   successful, setup ended, limits on, fee and treasury, the guard owns the vault and refuses
   `setVerifier`, the guard's code has no `sweepStrayNative`, the Safe is the controller with
   its three signers and threshold 2, the verifiers hold the final keys, USDC's limit in 6
   decimals, the native coin not listed, and the vault, verifiers and adapters byte for byte
   Elysium's. If all is right it writes `deployments/arc-mainnet.json` and the pool, block and
   memo board into `packages/sdk/src/arc.ts`. It warns if the relayer holds under 5 USDC.

9. **Verify the source.** On Sourcify (no key) if it lists chain 5042, otherwise on the
   explorer's own verify page (`https://explorer.arc.io`), with the same loop as
   DEPLOY-ETHEREUM.md step 8 over `broadcast/DeployArcMainnet.s.sol/5042/run-latest.json`
   (`CHAIN=5042`). The guard is `src/VaultOwnerGuardArc.sol:VaultOwnerGuardArc`, constructor
   `(vault, deployer)`; the memo board is `src/GloamPayMemo.sol:GloamPayMemo`. PoseidonT3 is
   raw circomlibjs bytecode; the code hash check in step 4 stands in for verification.

10. **Logos.** Add Arc's mark before the flip, or the picker and /verify show a broken image:
    `app/public/brand/networks/arc.png` (the square network tile),
    `app/public/brand/chains/5042.png` and `app/public/brand/chains/5042-dark.png`. Take them
    from Arc's or Circle's own brand kit. The selftest prints the missing ones.

11. **The switch-on PR and Vercel.** From the repo root, on a branch:
    ```bash
    (cd packages/sdk && npm test) && (cd mcp && npm test)
    (cd app && npx tsc --noEmit && ../mcp/node_modules/.bin/tsx scripts/selftest-arc-everywhere.mts)
    (cd app && XCHAIN_LIVE=1 GLOAM_SELFTEST_ARC_EVERYWHERE=on ../mcp/node_modules/.bin/tsx scripts/selftest-arc-everywhere.mts)
    ```
    Commit `packages/sdk/src/arc.ts`, `contracts/deployments/arc-mainnet.json` and the logos,
    PR, merge. Then on Vercel:

    | Variable | Where | Value |
    | --- | --- | --- |
    | `NEXT_PUBLIC_ARC_ENABLED` | build | `1` |
    | `NEXT_PUBLIC_ARC_LIVE_SINCE` | build, **required with the flag** | the day, as the copy writes dates: `9 December 2026`. The build fails without it |
    | `GLOAM_RPC_URL_5042` | server only, recommended | a keyed Arc RPC for the relay, the leaf list, stats and proofs. Without it the server runs on the public RPC |
    | `GLOAM_RELAY_HOURLY_SPEND_5042` | server, optional | USDC the relay may spend on gas an hour, default `5` |
    | `GLOAM_RELAY_MAX_GAS_GWEI_5042` | server, optional | the relay's gas price ceiling, default `100`; `off` for none |
    | `NEXT_PUBLIC_ARC_LOG_RANGE` | build, optional | largest `eth_getLogs` range, default `9999` |
    | `NEXT_PUBLIC_ARC_POOL`, `NEXT_PUBLIC_ARC_DEPLOY_BLOCK` | build, optional | only to switch on before the SDK file is merged; they override `packages/sdk/src/arc.ts` |

    Redeploy. Arc then shows everywhere the app lists its chains, last among the mainnets:
    the network picker, Add (USDC), private send, cash out (also to Base, Ethereum, Arbitrum
    or Solana, and from other chains to Arc), Bring money over (lands as USDC on Arc), /verify
    (with `VaultOwnerGuardArc`), /status, the docs, Glim and the remote MCP.
    `scripts/selftest-arc-everywhere.mts` checks the lists both ways and fails on any ungated
    Arc copy.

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

- [ ] One small deposit, a private send and a cash out in the app, gas in USDC.
- [ ] A Max deposit leaves a little USDC for gas, and the next transaction goes through.
- [ ] A cash out from Arc to Base, and one from Base to Arc, both arrive.
- [ ] Bring money over with Land in private balance on: a small private landing in the Arc
      vault arrives (Relay's call into the vault is the same code path as the other chains,
      not yet run on Arc).
- [ ] The relayer paid for a relayed send; check its USDC after.
- [ ] `/stats`, `/transparency` and `/status` show Arc.
- [ ] No partnership wording anywhere: Gloam supports Arc, nothing more.

## Do not

- Do not list the native coin (`address(0)`): the script refuses it, and it would count the
  same USDC twice.
- Do not set `NEW_OWNER`: the script refuses it, the guard is the owner.
- Do not use the stock `VaultOwnerGuard` on Arc: its sweep would drain the vault.
- Do not use the deployer for anything before step 6 is done.
- Do not turn the flag on before the logos are in and `NEXT_PUBLIC_ARC_LIVE_SINCE` is set.
- Do not put a keyed RPC in `packages/sdk/src/arc.ts`: it ships on npm, and the SDK refuses to
  load with one.
