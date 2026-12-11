# Deploy the next swap router

The runbook for private swaps v3: `GloamVaultSwapV4c` on Robinhood Chain, Base,
Ethereum and Elysium, and `GloamVaultSwapTempo2` on Tempo. The owner wallet deploys from a local
page in the browser. No agent, no CI and no script holds a key or sends anything.

**Don't deploy before an outside review.** This router moves user money and has not
had one. See [What to review first](#what-to-review-first).

**The networks have moved to their post-quantum vaults.** New swaps there go through the
same two contracts bound to the post-quantum vault instead, deployed from your own terminal
with a forge script, not the page. See [On the post-quantum vaults](#on-the-post-quantum-vaults).
Everything else below still holds for them. All six are deployed (11 December 2026, BNB
Chain's last) and in `VAULT_SWAP_PQ_LIVE`; new swaps through them follow `NEXT_PUBLIC_PQ_SWAPS`.

## What this adds

- **Native ETH notes.** A swap can spend a native ETH note or make one, on Robinhood
  Chain, Base and Ethereum. WETH notes keep working. Either note can use a pool that
  holds ETH or one that holds WETH: the router converts at the ends of a route.
- **Base and Ethereum.** Uniswap v4, hookless pools only. See
  [stablecoin swaps](#stablecoin-swaps-on-base-and-ethereum).
- **Elysium.** Uniswap v4, hookless pools only: HYPE notes to USDC and KNTQ and back,
  WHYPE only inside the router. Its own vault. See [Elysium](#elysium-hype-usdc-and-kntq).
- **An exit.** Money waiting at a swap's escrow can leave to an address the swap's
  one-time exit key signs for, when its refund can't land.
- **A deadline.** Each swap carries one in its escrow key, 30 minutes after it is made
  (`SWAP_DEADLINE_SECONDS`), or 10 on Base and Ethereum (`swapDeadlineSeconds`). The swap
  can't land after that. The deadline does not limit a forced refund: once someone has sent
  the swap's unshield alone, the money waits at the escrow and the same call puts it back as
  the refund note at any time, long after the deadline too. An exit has no deadline either.

## What it can't change

The deployed vault stays as it is. The routers before this one stay as they are too,
and a refund through them works the way it always has: it waits for room under the
vault's limit, with no exit. Only swaps made through the new router have one.

## The exit, and what it costs

A refund note is a deposit, so it needs room under the vault's limit for that asset.
The vault can't exempt it. While the limit is full, the money waits at the escrow.

Each swap names a throwaway exit key in its escrow key. The key comes from the refund
note's own secret, so whoever can spend the refund note can exit, and nobody else. The
escrow key fixes the exit key, so a caller who names another one gets another escrow,
and the vault rejects the proof. Nothing in a swap's proofs or calldata can sign for it.

The holder signs for an address. Anyone can send that signature, the relay included,
and it can only pay the address it names. The escrow pays that address itself, so the
money never passes through the router, and a token that blocks the router still pays an
exit. An exit can't go anywhere the money would stop for good: the escrow itself, the
router, the vault, the token's own contract, WETH or the PoolManager, or Tempo's DEX. Nor
can it go to `GloamProofStage` (`0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2`, one address
on every chain): it passes on any call for anyone, so money there is the next caller's
(review of 10 December 2026, I1). The app and the SDK refuse it as an exit or cash-out
address too.
On Tempo, where a recipient's receive policy can hold a payment instead of refusing it,
`GloamVaultSwapTempo2` asks the TIP-403 registry first and reverts an exit the
recipient's policy would hold, and after the escrow pays it checks the recipient holds
the whole amount more, and reverts if not. The escrow opens once, so a refund and an exit can
never both happen.

**The trade-off: an exit is public.** It pays a public address the whole amount, next to
the swap. A refund stays private and costs up to 1%. An exit keeps everything that
arrived and gives up privacy for that one note. So the refund stays the normal way back.
The exit is for someone who would rather have the money now than wait for room.
A fresh address keeps the damage to that note, and the relay can pay the gas.

## Before you start

From `contracts/`, on the commit that was reviewed:

```sh
forge build
forge test
node launch/router-fixture.mjs   # rewrites nothing if the contracts are unchanged
git status                       # must show no change to test/fixtures/router-next.json
```

Dry run each chain. Nothing is sent, and no key is involved:

```sh
forge script script/DeployVaultSwapV4c.s.sol:DeployVaultSwapV4c --sig "dryRun()" --rpc-url https://rpc.mainnet.chain.robinhood.com
forge script script/DeployVaultSwapV4c.s.sol:DeployVaultSwapV4c --sig "dryRun()" --rpc-url https://mainnet.base.org
forge script script/DeployVaultSwapV4c.s.sol:DeployVaultSwapV4c --sig "dryRun()" --rpc-url https://ethereum-rpc.publicnode.com
forge script script/DeployVaultSwapV4c.s.sol:DeployVaultSwapV4c --sig "dryRun()" --rpc-url https://rpc.elysium.kinetiq.xyz
```

Use a plain `forge build`. `--evm-version cancun`, which the fork tests need, builds
different bytecode, and the page refuses it.

**Any edit to the contracts moves the addresses,** a comment included, because the
bytecode carries a hash of its source. After one, run `router-fixture.mjs`, commit the
fixture, and update the addresses wherever they are pinned.

## Deploy

```sh
node launch/serve-router.mjs     # http://127.0.0.1:4732/router
```

Each chain has its own card, and they don't depend on each other. A card's Deploy stays
shut until the factory call has been simulated and lands at the pinned address, and
after it lands the card reads everything back: the code byte for byte, the vault, the
treasury, the PoolManager, WETH, the owner, every pool, and `escrowFor` against the
pinned escrow code.

| Chain | Router | Pools | Deploy gas |
| --- | --- | --- | --- |
| Robinhood Chain | `0xfB347F6Fc7f9069E8B1463E5543beCF0c61A7f3a` | 45 | 4.8M |
| Base | `0xFb899A696cc4B82D6fDCE2387e0C8B98A864BA42` | 7 | 3.7M |
| Ethereum | `0xe2d8A6f4A64B8Bd204DBDeD1887671686a63D634` | 13 | 3.9M |
| Tempo | `0x7D5F25A78757F15E86CEF14D7b244c8d9C4d87f7` | no pools, its DEX | see the card |
| Elysium | `0x48a5bc3A0B8195Fc5495642A636cb410999AeBD1` | 3 | 3.66M |

These hold for the contracts in `test/fixtures/router-next.json`, which
`test_v3_predicted_addresses_are_pinned` checks.

## Switch a chain on

Deploying changes nothing. A chain goes live with one line in the app, and each chain's
switch stands alone.

1. Wait for the chain's card to read `Deployed and checked`.
2. If this is the first chain, publish the SDK. Its `VAULT_SWAP_ROUTERS` already lists
   these addresses, and the app and relay build against it, but an agent on an older npm
   version isn't refused a cash out to a router until it updates.
3. In `app/src/lib/vaultSwap.ts` and `packages/sdk/src/swap.ts`, set `VAULT_SWAP_V3_LIVE[<chainId>]` to the router's address:
   `4663` Robinhood Chain, `8453` Base, `1` Ethereum, `4217` Tempo, `99901` Elysium. It is `null` until then, and
   only the address pinned in `VAULT_SWAP_V3_ADDRESS` turns a chain on, so a typo stays off.
4. In the same PR, update `app/scripts/selftest-vault-swap.mts` and
   `app/scripts/selftest-swap-stable.mts`, which pin what ships: the `no chain is on` lines and
   the router expected first. The others follow the flags. Update the plain files listed below too.
5. Merge it. The swap tab, the docs, `/verify`, the vote exclusions and Glim all follow
   the flag. The cash-out guard needs no flag: it refuses these routers already.
6. Make one small real swap each way, one of them from an ETH note where the chain has
   one, and read both on the explorer.

This was rehearsed locally with all four chains on: `tsc` and the build passed, the docs
rendered each chain, and the swap tab quoted live pools on Base and Ethereum. Only the two
selftests that pin what ships failed, as step 4 expects.

**Which docs follow the flag.** `/docs/private-swaps`, `/docs/threat-model`, `/docs/chain`,
`/verify`, every page that names the swap chains (through `swapMainnets()`), the hosted MCP
server's text and Glim do, so they are true either side of a switch. `README.md`, `AGENTS.md`,
`mcp/README.md` and `packages/sdk/README.md` are plain files and can't: update their swap
lines in step 4.

**The switch only goes one way.** Once a chain has had a swap through the new router, do
not set its address back to `null`. The relay would stop knowing that router, and a refund or
an exit of a swap made through it would be refused. To stop swaps on a v4 chain, the owner
calls `removePool` for its pools: swaps through them revert with the note safe, and
refunds and exits never touch a pool. `GloamVaultSwapTempo2` has no owner and no pools.

## There is no fixed order

Deploying changes nothing for anyone, because no app or relay uses a router until it is
switched on. Each chain's deploy and switch stand alone. What matters is what each
step needs:

| Step | Needs | If it runs early |
| --- | --- | --- |
| Deploy on a chain | Outside review | Nothing breaks. The router sits unused. |
| New pool after deploy | The owner queues it, live 3 days later | Pools queued on the old router do not carry over. The list is in the constructor. |
| ETH swaps on Robinhood Chain | The vault's native ETH limit, ready 3 November at 17:08 UTC, executed | A swap into ETH reverts whole with `OverDepositLimit`, and the note stays in the vault. |
| AI and ORBIO on the new router | Their vault limits executed | The pools are live from deploy, but a swap into either reverts whole until the vault takes it. |
| The 0.50% cash-out fee (3 November, 15:30 UTC) | Nothing here | The router reads no fee. A quote made before it and landing after can come up short and revert whole, and the note stays. Through an older router a refund's 1% margin covers any fee the vault allows. Through a router with an exit a refund is sized from the fee when the swap is made, so if the fee rises past that with a proof still out, that refund can't land and the app offers the exit. The Ethereum floor halves by itself. |

## What happens to swaps in flight

A swap belongs to its router. Its escrow address comes from that router, and its
unshield proof names that escrow, so it can never land anywhere else.

- **Sent and landing:** finishes on the old router. Nothing about a switch touches it.
- **Reverted, proof still public:** it stays valid until the note is spent, as it does
  today. The app moves the note to a fresh one, which ends it.
- **Unshield sent alone:** the money waits at the old router's escrow. Only the old
  router can open it. The relay must keep every old router for this, for good: never
  remove one from the app's router list.

## Retiring the old router

1. Switch the chain on, as above. New quotes go to the new router, and the relay refuses
   a new swap on an older one with `swap_router_old`: a tab still holding an old quote gets
   a clear message and the note stays put. A refund through an older router still goes,
   because its note is already spent.
2. Wait at least an hour, the time the app gives a swap it never heard back from.
3. Optional, on Robinhood Chain: the owner calls `removePool` on `GloamVaultSwapV4b`
   for each pool. That stops swaps through it from any client. A swap still in flight
   reverts and its note stays safe, and refunds keep working, because they never touch a
   pool. It is a transaction per pool, and can't be undone except through the 3-day queue.

`GloamVaultSwapV4` and `GloamVaultSwapTempo` have no owner and can't be closed. They
stay callable for good by anyone holding a valid proof. That is harmless: they can only
do what they do now.

## Stablecoin swaps on Base and Ethereum

Holders voted for this. The router and the app carry it; each chain still waits for its
deploy and its switch.

**Pairs.** Base: USDC, USDT, EURC and ETH. Ethereum: USDC, USDT, USDG, EURC and ETH. Limits
are the vault's: 50,000 of a stablecoin per deposit, 2,500,000 in all. Every one of these
stablecoins has 6 decimals on these chains, and `selftest-swap-stable` pins that.

**Pools and depth, read on chain 2026-11-02 through Uniswap's quoter:**

| Pair | Best rate at $100 | At $10,000 | At $50,000 |
| --- | --- | --- | --- |
| Ethereum USDC to USDT | 1.0009 | 1.0009 | 1.0009 |
| Ethereum USDT to USDC | 0.9991 | 0.9991 | 0.9991 |
| Ethereum USDT to USDG, through USDC | 0.9990 | 0.9989 | 0.9989 |
| Ethereum USDC to EURC | 0.8956 | 0.8955 | 0.8954 |
| Base USDC to USDT | 1.0010 | 1.0008 | 0.8282, refused |
| Base USDT to USDC | 0.9990 | 0.9989 | 0.9987 |
| Base USDC to EURC | 0.8946 | 0.5563, refused | 0.1123, refused |
| Base EURC to USDC | 1.1141 | 0.1294, refused | 0.0263, refused |

**A pool that runs out at the market price keeps filling at a worse one.** It doesn't
revert: Base's EURC pool pays 13 cents on the dollar at $10,000. The router holds a swap to
the amount the person agreed to, so the app has to refuse a bad quote before anyone agrees:

- `IMPACT_STOP_BPS`: above 2% price impact the quote is refused, and the error names a size
  that fits. From 1% the tab warns.
- `PEG_STOP_BPS`: between two dollar stablecoins, under 98 cents on the dollar before fees
  is refused. Under 99.5 cents the tab says so.
- `VALUE_STOP_BPS`: at the marks the tab shows, a swap giving 4% less than it costs won't
  go, which is what covers EURC, as a euro pair has no peg. From 2% it warns.

All three are on Base, Ethereum and Elysium. Robinhood Chain and Tempo keep their rules.

**PYUSD stays out.** The vault lists it, but its hookless v4 pools on Ethereum return about
$10 for $100 at best. Its pools that fill at par run on per-LP hooks (for example
`0x1bBB87997C729706891Eb5C48A1767853c822888`), and the lists are hookless on these two
chains. A PYUSD note can be held, sent and cashed out, not swapped. To add one, the owner
queues the pool, 3 days of notice, after someone reads that hook.

## Elysium: HYPE, USDC and KNTQ

So a HYPE note can become a USDC note privately, and that USDC can cash out to another chain.

**Its own vault.** Elysium's vault is `0x89d3042390204f57b8b4F8949D3c2203E4002164` (a new
deployer), not the address the other chains share. The script, the fixture and the deploy page
use it for Elysium alone. Uniswap v4 there: PoolManager `0xE2e105d3F7209A9DA11f83cCf3E7398a753823F1`,
V4Quoter `0x379f556c5a748bd7cc9baf0f7a344094ac1814f5`, WHYPE `0xbA876237B0F021A6c6D852d6c26E107997cC5E81`
(the PositionManager's `WETH9()`).

**Pools, read through the quoter on 2026-12-02, HYPE at $66.39.** Every hookless pool of HYPE,
USDC, KNTQ and CLOAK was quoted at $100 and $500 both ways. Kept:

| Pool | $500 of HYPE gives | $500 of USDC gives |
| --- | --- | --- |
| HYPE / USDC 0.3% | $499.70 | $496.74 of HYPE |
| HYPE / USDC 0.15% | $497.61 | $494.06 of HYPE |
| HYPE / KNTQ 0.3% | 2,026 KNTQ | 2,035 KNTQ sell for $499.01 |

KNTQ reaches USDC through HYPE: its own USDC pools are thin. Left out: the other HYPE / USDC
pools (the next best gives $484 for $500 of USDC, the rest are empty or charge 25% to 98%),
CLOAK (its hookless pools charge 50% to 85%), and the WHYPE pools, as every deep one has a hook.

**Limits are the vault's.** USDC 500 per deposit, 25,000 in all; HYPE 12 and 600; KNTQ 1,400
and 70,000. A swap into USDC over 500 reverts whole and the note stays: the fork test
`test_fork_elysium_hype_note_to_usdc_at_the_vaults_limit` lands exactly 500 and refuses 500 and
a unit more. The swap tab quotes the same stops as Base and Ethereum.

**Gas.** On a fork, a swap is 1.13M to 1.25M gas and an exit 133k (HYPE) to 164k (KNTQ). At
0.5 gwei the deploy is about 0.0018 HYPE: top up the owner wallet first.

```sh
ROUTER_FORK=elysium forge test --evm-version cancun --match-path test/fork/VaultSwapV4cFork.t.sol -vv   # from contracts/
```

## Ethereum: what a swap costs

Real proofs against the live vault, on a fork (`app/scripts/fork-router-v3.mts`):

| | Gas |
| --- | --- |
| A swap, one hop | 1.58M to 1.68M |
| A swap, two hops | 1.61M to 1.70M |
| A swap, three hops | 1.70M |
| A refund | 1.17M to 1.20M |
| An exit | 121k to 140k |

The relay pays. At $2,290 ETH a one-hop swap costs about **$3.89 per gwei**.

**So a swap on Ethereum has a floor.** Its vault fee has to cover the swap's own gas, or the
relay refuses it as `swap_small` before anything is sent (`lib/relay/swapFloor`). The floor moves
with gas and with the vault's fee, read live, and the swap tab shows it. Swapping part of a note
sets that part aside first, a private send of about 1.8M gas more. The relay can't tell that
send from any other, so its floor leaves it out. The swap tab counts it and shows the higher floor.

| Gas price | One swap | Smallest swap at 0.25% | At 0.50% |
| --- | --- | --- | --- |
| 0.04 gwei | $0.16 | $62 | $31 |
| 0.15 gwei | $0.58 | $234 | $117 |
| 1 gwei | $3.89 | $1,557 | $779 |
| 3 gwei, the relay's ceiling | $11.68 | $4,671 | $2,336 |

Why this shape:

- **Nothing extra is charged.** A swap under the floor isn't sent, and a person is told the
  size that would go.
- **Only the vault fee counts.** The price buffer can go to a trader who moves the price first,
  as the threat model says, so the floor leaves it out.
- **The floor is on the relay, not only the app.** Each hop past the first adds to it. The
  app asks 10% over it, so a small move in gas while a swap is proved doesn't turn it away.
- **A refund and an exit under the floor aren't refused for that.** They spend from an hourly
  budget instead, below. Each one must show the vault paid its escrow.

The vault's fee went from 0.25% to 0.50% on 3 November 2026, and the relay reads it each time.

**Refunds and exits show the vault's payment.** Everywhere, the app finds the transaction that
paid a swap's escrow and sends its hash. The relay reads that receipt and needs
`Unshielded(nullifier, asset, escrow, amount)` from the vault. A tab from before this sends no hash:
it is refused, nothing moves, and the next load finishes the refund. Money already waiting at an
escrow needs nothing else, as the app finds the transaction by its nullifier.

**Gas budgets on Ethereum, per hour.** A send holds its gas limit when it goes and gives back what
its receipt shows it didn't burn, so one nobody saw land stays counted. Receipts are watched for
50 s there, 30 s elsewhere.

| Budget | Size | What stays counted | Past it |
| --- | --- | --- | --- |
| Swaps | 20M gas | Gas of swaps that reverted | New swaps wait (`swaps_paused`) |
| Refunds and exits | 30M gas | Gas of those that reverted, and of all under the floor | Those under the floor wait. At or over it they go. |
| One note or escrow | 2 reverts | | That one waits (`note_wait`), and nobody else does |

A swap whose deadline is under a minute away is refused, as it could land late.

**The hourly spend cap, every chain.** The relay spends at most this much gas money in an hour,
across every kind of send (`lib/relay/spendCap`). New sends stop at 80% of it (`spend_cap`), cash
outs at 92%, and the last 8% is kept for refunds and exits alone. Past all of it, those wait too,
and an exit can still be sent from any wallet. A scheduled cash out that meets it tries again, like any refusal.

| Chain | Cap an hour | Peak hour so far, to 2 November |
| --- | --- | --- |
| Ethereum | 0.05 ETH | no sends yet |
| Base | 0.01 ETH | 15 sends, about 0.00016 ETH |
| Robinhood Chain | 0.02 ETH | 34 sends, about 0.0012 ETH |
| Tempo | 1, in its gas units | 1 send, about 0.0005 |

One sender (an IP, or a partner account) may hold a share of the cap in an hour, refunds and
exits apart: the larger of 40% of the cap and 200 sends like the one it is sending (their dry-run
gas at the network's gas price, unpadded), but never more than 60%. So one sender always leaves
part of the hour to everyone else, and a 200-person payroll from one browser fits its share up to
about 0.084 gwei on Ethereum, 0.034 on Robinhood Chain and 0.016 on Base (about 0.04, 0.02 and
0.006 on 2 November). A partner account no admin approved also counts as the IP it calls from, so
a second free account from one IP adds nothing. Where there's no swap floor (Base, Robinhood Chain,
Tempo), the refunds and exits an IP asks for hold against a budget of their own, 2% of the cap or
five of them at today's gas, whichever is more, so that IP's own sends never stand in their way.
`GLOAM_RELAY_HOURLY_SPEND_<chainId>` sets a chain's cap in its gas coin, or `off`, and
`GLOAM_RELAY_SENDER_SHARE_<chainId>` a sender's share in percent, or `off`. One IP may ask for
120 sends in 10 minutes on Ethereum, against 400 elsewhere: `GLOAM_RELAY_IP_SENDS_<chainId>`, or
`off`. Through the partner API the account is the sender, and for an account no admin approved
the calling IP too. On Base a send holds half again its
gas for the fee to post it to Ethereum, and settles at the fee its receipt shows.

**Gas limits by kind.** The relay checks each dry run against `SEND_GAS_MOST`: 1.2M for a cash
out, 2.6M for a swap or refund, 400k for an exit, four times that on Robinhood Chain, whose
estimates carry a parent-chain cost. Tempo has none.

**A refund through a router with an exit** is the note less the vault's fee and 0.1%, sized from
the fee when the swap is made. Through an older router it is 1%. A swap's deadline on Base and
Ethereum is 10 minutes.

**How Ethereum sends go out.** The relay sends to `GLOAM_RPC_URL_1` when it is set, and DEPLOY.md
asks for it before Ethereum is on. With none it sends to the first RPC in the chain's list that is
up, `rpc.mevblocker.io`, not a public mempool, though searchers there see transactions for
backruns. Its `/noreverts` endpoint isn't used. A send that went that way and got dropped would
leave a gap in that relay account's nonce.

**Before switching Ethereum on,** top up the relay. It held 0.04 ETH on 26 October. A swap at
0.04 gwei uses about 0.00007 ETH.

## On the post-quantum vaults

New swaps are paused on every network that moved to its post-quantum vault, because each
router is bound to one vault and the ones above are bound to the old one. The post-quantum
routers are `GloamVaultSwapV4c` and `GloamVaultSwapTempo2`, source unchanged, built with the
post-quantum vault (`contracts/deployments/pq-plan.json`, `pqVault`), owned as below, and
everything else from `DeployVaultSwapV4c`: the treasury, the PoolManager, WETH (WHYPE on
Elysium) and every pool list. So every fix and check above carries over: the exit, the
deadline, `SwapEscrow2`, the escrow key, the pools. The same outside review covers them.
The first five went out on 11 December 2026 before it, after two internal reviews on 10
December 2026, and BNB Chain's (the same source, with its own pool list) that evening.
`check-pq-routers-live.mts` read each back as the reviewed build, wired as pinned:

| Chain | Router |
| --- | --- |
| Robinhood Chain | `0x48d21225443146A7614978B24fbf29325c6d99A7` |
| Tempo | `0x743396D7961c58a142cCC8454F2e00423338c1c3` |
| Base | `0x5a247cA472021d3C1DB876795072C71F459053f0` |
| Ethereum | `0x14508a97617Fd9b0ac8909F5d09cB98A12911935` |
| Elysium | `0x1983Ae1eF9310C0E75E75f6cDcaEd68AC286189c` |
| BNB Chain | `0x1Fb7C01bbB88CCd0A6574fA8517B219eE6c081BC` (block 138800078; below, "BNB Chain") |

### Who owns them

| Chain | Owner |
| --- | --- |
| Robinhood Chain, Base, Ethereum, BNB Chain | The Gloam Owner Safe, `0x8E74b2b85b40f36771f92392b42BBaeacDC75507` (Safe 1.5.0, 2 of 3) |
| Elysium | The owner wallet, `0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8`: the Safe is not deployed there (read 10 December 2026), and the owner wallet runs Elysium's vault guard too |
| Tempo | Nobody: `GloamVaultSwapTempo2` has no owner and no pools |

The constructor sets the owner (`pqOwnerOf` in the script), so the key that sends the deploy
never owns anything, and nothing after the deploy needs the owner: every pool is listed and
live from the constructor. The script checks before it sends that the Safe has code on the
chain and at least two signers, and after it lands that the router's owner is the one named
and no handover is pending.

What the owner can do, and nothing else (`GloamVaultSwapV4c`):

| Call | What it does |
| --- | --- |
| `queuePool((address,address,uint24,int24,address))` | Adds a pool, usable 3 days later, in public (`PoolQueued`) |
| `removePool(bytes32)` | Takes a pool off at once: swaps through it revert with the note safe; refunds and exits never touch a pool |
| `transferOwnership(address)` | Names a new owner, who must then call `acceptOwnership()` |

On a Safe chain each is a Safe transaction: in the Safe app, a new transaction to the router
with value 0 and the calldata from `cast calldata`, for example
`cast calldata "removePool(bytes32)" <poolId>`, signed by two of the three owners. Read the
call back after it executes (`cast call <router> "poolLiveAt(bytes32)(uint256)" <poolId>`).
If the Safe is deployed on Elysium later, the owner wallet hands that router over with
`transferOwnership(<Safe>)`, and the Safe sends `acceptOwnership()`.

### How a swap is sent

A swap's call carries its note's unshield proof (about 150 KB) and the new note's deposit
proof (about 60 KB). No node on these chains takes a transaction that size, so the relay
sends it in parts through `GloamProofStage` (`0x2c00…77d2`, on every mainnet): a piece of
the unshield proof is written on chain first (`stageMany`), then `forward(router, the rest)`
puts the call back together and makes it. The cut lies wholly inside the unshield proof, so
the written parts are proof bytes, as a cash out's are. The router checks nothing about who
calls it, so it needs no change for this.

- **Not front-run, redirected or replayed.** The written parts are public, and anyone can
  forward them. The escrow key, the route and the new note are in the call that is checked
  against the unshield proof, so a copy that changes any of them, or forwards to another
  router, is refused. A copy that is the same call does exactly the swap. The nullifier stops
  a second one.
- **Never half done.** The swap lands whole in `forward()` or reverts whole. Parts written
  for a swap that never lands cost gas and nothing else; the note stays in the vault.
- **The refund proof is a 64-byte placeholder in the swap call.** The router reads it only on
  the refund path. A refund goes on its own, in one transaction (about 61 KB): placeholders
  for the spend and deposit, and the refund note's shield proof, made then.
- **A forced unshield is possible, as with the routers above.** Anyone with the swap's call
  and its parts can send the note's unshield alone, at any time. The money waits at the
  escrow; the refund puts it back as the refund note, or the exit pays the exit key's address.
  The app and the SDK keep the refund note's secret, which both need.

### What it costs

From the fork tests (`contracts/test/fork/PQSwapStageFork.t.sol`) on each chain's live
post-quantum vault and live `GloamProofStage`, with real proofs, one hop:

| Chain | Router | Parts | Writes | `forward()` size / limit | `forward()` gas / cap | Refund | Forced unshield | Exit | Deploy |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Robinhood Chain | `0x48d21225443146A7614978B24fbf29325c6d99A7` | 5 | 2 | 94,468 / 95,000 B | 13.7M / 32M | 61 KB, 5.7M | 7.5M to 8.5M | 125k | 5.0M |
| Base | `0x5a247cA472021d3C1DB876795072C71F459053f0` | 4 | 2 | 130,532 / 131,072 B | 14.3M / 16.8M | 62 KB, 5.7M | 8.1M to 9.1M | 125k | 3.9M |
| Ethereum | `0x14508a97617Fd9b0ac8909F5d09cB98A12911935` | 4 | 2 | 130,532 / 131,072 B | 14.4M / 16.8M | 61 KB, 5.7M | 8.1M to 9.1M | 125k | 4.1M |
| Elysium | `0x1983Ae1eF9310C0E75E75f6cDcaEd68AC286189c` | 5 | 2 | 94,468 / 95,000 B | 13.8M / 32M | 61 KB, 5.7M | 7.6M to 8.5M | 125k | 3.8M |
| Tempo | `0x743396D7961c58a142cCC8454F2e00423338c1c3` | 4 | 4 | 130,532 / 131,072 B | 16.0M / 30M | 61 KB, 6.9M to 7.1M | 8.3M to 9.2M | 610k | 10.3M |
| BNB Chain | `0x1Fb7C01bbB88CCd0A6574fA8517B219eE6c081BC` | 4 | 2 | 130,532 / 131,072 B | 14.2M / 16.8M | 61 KB, 5.7M | 8.1M to 9.1M | 125k | 3.8M |

A write of two parts is about 10.8M gas, of three about 16.2M; on Tempo each write is one
part, about 25.5M. A swap on Base or Ethereum is about 36M gas in all, against about 1.6M
through the routers above.

- **Base, Ethereum and BNB Chain: `forward()` uses 85% to 86% of the 16.8M cap.** That leaves about 2.4M
  for the route. One hookless hop was tested; a longer route may not fit, and the relay's
  dry run refuses it before anything is sent.
- **Robinhood Chain and Elysium: 532 bytes of room** under the 95,000-byte limit. The plan is
  worked out from the call each time, so a longer route takes another part rather than
  failing, but it is worth knowing.
- **The Ethereum floor goes up about 23 times.** At $2,290 ETH, with the 0.50% fee:

  | Gas price | One swap | Smallest swap |
  | --- | --- | --- |
  | 0.04 gwei | $3.34 | $669 |
  | 0.15 gwei | $12.54 | $2,508 |
  | 1 gwei | $83.59 | $16,717 |
  | 3 gwei, the relay's ceiling | $250.75 | $50,151 |

  The relay's hourly spend on Ethereum (0.05 ETH by default) covers about one swap an hour at
  1 gwei. `GLOAM_RELAY_HOURLY_SPEND_1` changes it without a deploy.

### Before you start

From `contracts/`, on the reviewed commit:

```sh
forge clean && forge build
forge test --match-path test/VaultSwapPQDeploy.t.sol
node launch/router-pq-fixture.mjs   # rewrites nothing if the contracts are unchanged
git status                          # must show no change to test/fixtures/router-pq.json
```

Build clean, with the default settings. `--evm-version cancun` builds other bytecode, and so
can a cached build that recompiled only some files (seen on 10 December 2026: a script edit
followed by a cached build moved every post-quantum address, a clean build did not). The
script refuses to send a compile that lands anywhere but the pinned address.

The fork tests, if you want them again (they read mainnets and run `pq-cli`; build it with
`cargo build --release --bin pq-cli` in `packages/pq-prover`):

```sh
PQ_FORK=1 PQ_CLI=<pq-cli> forge test --match-path test/fork/PQSwapStageFork.t.sol --ffi --isolate \
  --evm-version cancun --gas-limit 8000000000 --match-test 'robinhood|base|ethereum|elysium|bnb' -vv
PQ_FORK=1 PQ_CLI=<pq-cli> forge test --match-path test/fork/PQSwapStageFork.t.sol --ffi --isolate \
  --match-test tempo --network tempo --gas-limit 8000000000 -vv
```

### Deploy

Dry run each chain first. With no key set nothing is sent: every check runs and the deploy
is simulated through the factory.

```sh
forge script script/DeployVaultSwapPQ.s.sol:DeployVaultSwapPQ --rpc-url https://rpc.mainnet.chain.robinhood.com
forge script script/DeployVaultSwapPQ.s.sol:DeployVaultSwapPQ --rpc-url https://mainnet.base.org --sender <any address with ETH on Base>
forge script script/DeployVaultSwapPQ.s.sol:DeployVaultSwapPQ --rpc-url https://ethereum-rpc.publicnode.com
forge script script/DeployVaultSwapPQ.s.sol:DeployVaultSwapPQ --rpc-url https://rpc.elysium.kinetiq.xyz
forge script script/DeployVaultSwapPQ.s.sol:DeployVaultSwapPQ --rpc-url https://rpc.tempo.xyz --network tempo
forge script script/DeployVaultSwapPQ.s.sol:DeployVaultSwapPQ --rpc-url https://bsc-rpc.publicnode.com
```

**Don't add `--sig "dryRun()"`.** That function is inherited from `DeployVaultSwapV4c` and
simulates the router for the old vault. The default `run()` is the post-quantum one.

It refuses when the post-quantum vault has no code or is still in setup, when the vault is
not the plan's post-quantum vault (`checkVault`: its deposit, cash-out and send checks must
each stand in front of the verifier `deployments/pq-plan.json` names in `pqVerifiers`, and its
cash-out fee and fee recipient must be the plan's), when `GloamProofStage` is missing, when
the Gloam Owner Safe is missing or has fewer than two signers on a chain it owns, or when the
compile would land away from the pinned address. A router is bound to its vault for good, so
the vault is read before anything is sent.
Base needs `--sender` because forge charges Base's L1 data fee to the sender.

Then send, chain by chain, with `DEPLOYER_PK` set in your own shell. Any funded account can
send: the factory and the salt fix the address, and the constructor fixes the owner. The
deployer has nothing to do after the deploy.

```sh
forge script script/DeployVaultSwapPQ.s.sol:DeployVaultSwapPQ --rpc-url <rpc> --broadcast --slow
```

Add `--network tempo` on Tempo. Afterwards:

1. Run the dry run again, without the key. On a chain where the router is deployed it reads
   it back and sends nothing: the vault, treasury, venue, owner (the Safe, or the owner wallet
   on Elysium) with no handover pending, every pool and `escrowFor` against `SwapEscrow2`.
2. Compare the runtime code with the reviewed build: `cast keccak $(cast code <router> --rpc-url <rpc>)`
   against `runtimeCodeHash` in `test/fixtures/router-pq.json` (written by
   `launch/router-pq-fixture.mjs` through `script/PQRouterCodeHash.s.sol`, a simulated
   deploy; `VaultSwapPQDeploy.t.sol` checks it). `app/scripts/check-pq-routers-live.mts`
   does this and the read-backs below in one go.

### Switch a chain on

Deploying changes nothing. Two switches, both off:

1. **The address.** In `app/src/lib/vaultSwap.ts` and `packages/sdk/src/swap.ts`, set
   `VAULT_SWAP_PQ_LIVE[<chainId>]` to the router's address. Only the address pinned in
   `VAULT_SWAP_PQ_ADDRESS` counts, so a typo stays off. With the address alone the relay
   knows the router, so a refund or exit through it goes, and `/verify` lists it; new swaps
   still wait.
2. **New swaps.** Set `NEXT_PUBLIC_PQ_SWAPS=1` on Vercel and redeploy. The swap tab, swap
   links, the docs, the hosted MCP and Glim follow. In the SDK and the local MCP the address
   alone turns new swaps on, so publish the SDK and MCP when you want agents to swap.

In the same PR as the address, update the lines that pin what ships:
`app/scripts/selftest-pq-swap.mts` (`what ships`) and `packages/sdk/test/swap.selftest.mjs`
(`what ships`). The parity test (`app/scripts/selftest-sdk-swap-parity.mts`) fails if the
app and the SDK disagree.

Before that PR merges, read every router in it back, from `app/`:

```sh
../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/check-pq-routers-live.mts           # every chain in VAULT_SWAP_PQ_LIVE
../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/check-pq-routers-live.mts 8453      # or name chains, live or not
```

It reads only (`eth_getCode`, `eth_call`, public RPCs; `GLOAM_RPC_URL_<chainId>` for
another) and exits 1 unless each router has code, that code hashes to the fixture's
`runtimeCodeHash`, `vault()` is the chain's post-quantum vault (the SDK's `PQ_VAULTS`, the
fixture and `pq-plan.json` agree), `treasury()` is the treasury, and the owner is as above:
the Safe with no handover pending and at least 2 signatures on Robinhood Chain, Base,
Ethereum and BNB Chain, the owner wallet on Elysium, none on Tempo (where `dex()` is the stablecoin
exchange). CI runs only its offline self-test (`scripts/selftest-check-pq-routers.mts`).

Publish the SDK and MCP versions the PR bumps once `NEXT_PUBLIC_PQ_SWAPS` is on: until then
the relay refuses a new swap through a post-quantum router, so an agent on the new versions
would get a refusal (nothing moves).

Then make one small swap each way and read it on the explorer: the writes to
`GloamProofStage`, then `forward()`, and the new note in the vault.

**The address only goes one way,** as above. Once a swap went through a router, keep its
address in: the relay must know it for that swap's refund and exit. To stop new swaps, turn
`NEXT_PUBLIC_PQ_SWAPS` off; refunds and exits keep working. To stop swaps through the router
from any client, the owner removes its pools (a Safe transaction per pool, above).

### BNB Chain

BNB Chain never had a swap router on its old vault, so its post-quantum router is the first
there. It is `GloamVaultSwapV4c`, source unchanged, built by the same script with BNB Chain's
entry (`config(56)`, `bnbPools()` in `DeployVaultSwapV4c.s.sol`), bound to the post-quantum
vault `0x0fC0F7748907300C7f518aE6d5DA4d501b5888A2`, owned by the Gloam Owner Safe, at the
pinned `0x1Fb7C01bbB88CCd0A6574fA8517B219eE6c081BC` (`test/fixtures/router-pq.json`). It has
had internal review only, like the others.

**Deployed 11 December 2026.** Transaction
`0x6af6037987f32979033f4590502c3b336d99e64ef5c4f3991e6ec64e9a251efd`, block 138800078
(22:11:50 UTC), 3,671,828 gas at 0.05 gwei (about 0.00018 BNB), sent by the owner wallet
`0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8` through the CREATE2 factory. Its owner is the
Safe from the constructor, with no handover pending; its runtime code hashes to
`0x314b0f6c53d62e9fe61182117c7e7141813ec9e34afc728989182ff79c5eae00`, the pinned build. The
read-backs below passed the same day. Recorded in `deployments/bnb-mainnet.json`
(`swapRouterPq`), and in `VAULT_SWAP_PQ_LIVE[56]` in the app and the SDK.

**Venue: Uniswap v4.** The router already speaks it, so nothing new is written for the venue.
PoolManager `0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF`, V4Quoter
`0x9F75dD27D6664c475B90e105573E550ff69437B0` (both checked on chain: the quoter's and the
PositionManager's `poolManager()` name it), WBNB `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c`
(the PositionManager's `WETH9()`, symbol WBNB, 18 decimals, its BNB balance above its supply).
USDT and USDC have 18 decimals on BNB Chain. The router works in raw amounts and the two
dollars share decimals, so the peg check (`pegGapBps`, raw amounts) holds as on the other
chains; `selftest-pq-swap.mts` and `selftest-swap-stable.mts` pin it.

**Pools, quoted through the V4Quoter on 11 December 2026, BNB at $444.60 (Chainlink).** Every
hookless pool of BNB, USDT and USDC was found (by pool id, then matched to its key) and quoted
both ways. Kept, in this order:

| Pool | $100 of BNB gives / of USDT gives | $500 | $1,000 |
| --- | --- | --- | --- |
| BNB / USDT 0.05%, the hub | $99.49 / $99.37 | $97.48 / $97.42 | $95.05 / $95.15 |
| BNB / USDT 0.3% | $98.94 / $99.29 | $96.84 / $97.18 | $94.35 / $94.65 |

| Pool | USDT to USDC and back |
| --- | --- |
| USDT / USDC 0.0006% | within 0.06% from $50 to $50,000, both ways |
| USDT / USDC 0.0002% | within 0.08% to $10,000 |
| USDT / USDC 0.0001% | within 0.09% to $10,000 |

USDC reaches BNB through USDT. Left out: BNB / USDC (0.05%: $100 of BNB gives $89.51; 0.3%:
$500 gives $67.18), BNB / USDT 0.01% ($100 of BNB gives $72), USDT / USDC at 0.0017% to
0.01% (they fail or slip past $1,000 to $10,000), every pool with a hook, and BDX (one v4 pool, about $290). BDX can be held and sent on BNB
Chain, not swapped.

**Thin past a few hundred dollars.** BNB Chain is a checked chain (`CHECKED_CHAINS`): a swap
between BNB and a dollar that would move the price more than 2% is refused before anything
is sent, and the app suggests a smaller amount (a halving that moves it 1% or less). On the
day above that bites between $100 and $500. Dollar to dollar is fine to $50,000. PancakeSwap
v3 is far deeper for BNB (its USDT / WBNB 0.01% pool sold $10,000 of BNB for $9,985 the same
day), but a router for it is a new adapter to write and review, so it is not here.

**Fork rehearsal, 11 December 2026.** `test_fork_bnb` in `PQSwapStageFork.t.sol` deployed the
router through the factory on a fork of the live chain (a `cancun` build, so at another
address than the pinned one) and ran, with real proofs against the
live post-quantum vault and `GloamProofStage`: a staged swap of a BNB note into exactly 2 USDT
(copies with another note, exit key, deadline or route, and a lookalike router, all refused;
a replay refused), a forced unshield then a refund, an exit, and a swap sent after its
deadline. Numbers are in the cost table above. The deploy itself was rehearsed on an anvil
fork with the command below (`--unlocked` in place of `--interactives 1`): it landed at the
pinned address, the read-back passed, the runtime code hash matched, and
`check-pq-routers-live.mts 56` passed every line.

**What it costs.** About 32M gas a swap (two writes, then `forward()`); at 0.05 gwei, BNB
Chain's price on the day, about 0.0016 BNB, roughly $0.71. There is no swap floor on BNB
Chain, as on Base. The relay's hourly spend there (0.05 BNB by default,
`GLOAM_RELAY_HOURLY_SPEND_56`) covers about 30 swaps an hour at that price. The deploy is
about 3.8M gas, about 0.0002 BNB.

**How it was deployed, from `contracts/`, on the reviewed commit.** Any funded account can
send it; this used the owner wallet, which signs in forge's prompt (`--interactives 1`), so no
key sits in the environment.

```sh
forge clean && forge build
forge test --match-path test/VaultSwapPQDeploy.t.sol

# 1. dry run: every check, the deploy simulated, nothing sent
forge script script/DeployVaultSwapPQ.s.sol:DeployVaultSwapPQ --rpc-url https://bsc-rpc.publicnode.com

# 2. send (forge asks for the owner wallet's key once)
DEPLOYER=0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8 forge script script/DeployVaultSwapPQ.s.sol:DeployVaultSwapPQ \
  --rpc-url https://bsc-rpc.publicnode.com --interactives 1 \
  --sender 0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8 --broadcast --slow
```

**Read back (passed on 11 December 2026; run again any time):**

```sh
# 3. the script again, no DEPLOYER: reads the router back and sends nothing
forge script script/DeployVaultSwapPQ.s.sol:DeployVaultSwapPQ --rpc-url https://bsc-rpc.publicnode.com

# 4. runtime code against the pinned build: both must print
#    0x314b0f6c53d62e9fe61182117c7e7141813ec9e34afc728989182ff79c5eae00
cast keccak $(cast code 0x1Fb7C01bbB88CCd0A6574fA8517B219eE6c081BC --rpc-url https://bsc-rpc.publicnode.com)
node -e 'console.log(require("./test/fixtures/router-pq.json").chains["56"].runtimeCodeHash)'

# 5. from app/: code hash, vault, treasury, owner (the Safe, 2 of 3), no handover, PoolManager, WBNB
../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/check-pq-routers-live.mts 56
```

**Switched on** as in "Switch a chain on": `VAULT_SWAP_PQ_LIVE[56]` holds the address in
`app/src/lib/vaultSwap.ts` and `packages/sdk/src/swap.ts`, and the `what ships` lines
(`app/scripts/selftest-pq-swap.mts`, `packages/sdk/test/swap.selftest.mjs`,
`app/scripts/selftest-sdk-swap-parity.mts`, `app/scripts/selftest-check-pq-routers.mts`
`liveChains`) pin it. The pages, `/verify`, the hosted MCP and Glim follow the switch and
`NEXT_PUBLIC_PQ_SWAPS` (they name BNB Chain only in a build that shows it,
`NEXT_PUBLIC_BNB_ENABLED`). The SDK and the local MCP swap there from `@gloamtrade/sdk` 0.15.0 and `@gloamtrade/mcp`
0.16.0, as on the other five.

**First swaps.** One small swap each way, in Vault > Swap on BNB Chain, from a note in the
post-quantum vault (add about 0.045 BNB there first, in Vault > Add). Read on chain on 11
December 2026, BNB at $442.80: 0.045 BNB fetched 19.89 USDT in the 0.05% pool, about 0.1%
price impact, and 10 USDT fetched 9.993 USDC.

1. BNB to USDT, the whole 0.045 BNB note. Less the 0.5% vault fee and the 0.5% buffer, the
   least you get is about 19.70 USDT, routed through BNB / USDT 0.05%, with no thin-pool
   warning.
2. USDT to USDC, the whole USDT note from step 1. Less the fee and the 0.1% buffer of a dollar
   pair, about 19.57 USDC, through USDT / USDC 0.0006%.

On the explorer, each swap is a few writes to `GloamProofStage` from the relay, then
`forward()` to it, which calls the router: the old note's nullifier is spent and a new note
is deposited in the post-quantum vault (`0x0fC0…88A2`), and the router and the escrow hold
nothing after. The new balance shows in Vault once it syncs. Who swapped stays private; the
tokens and the amounts are public. A swap past a few hundred dollars of BNB is refused
before anything is sent: that is the 2% impact stop, not a fault.

## What to review first

1. `GloamVaultSwap2.exit` and `exitDigest`: who can take the money, and whether anything
   public can stand in for the exit key.
2. `_open` and the `OPENING` state: `receive()` takes ETH from any sender in that state.
3. `GloamVaultSwapV4c._walk` and `unlockCallback`: conversion between ETH and WETH at
   the ends of a route, and that a pool can still take no more than the leftover.
4. `SwapEscrow2`: a new init code. Every escrow address depends on it. It asks the router
   that deploys it where to pay (`escrowPayee`): the router, or an exit's recipient. It
   leaves one byte of code (0xFE), so `_open` refuses an escrow opened before at once
   (`EscrowUsed`), and one whose constructor stops with no reason says so (`EscrowFailed`).
5. The escrow key, now ten fields: what it fixes, and that the app and the router hash
   it the same way. The deadline: that it stops a swap, and only a swap, never a forced
   refund or an exit.
   `GloamVaultSwapTempo2._beforeExit` and `_afterExit`: the receive policy read before an
   exit on Tempo, and the check that the money arrived.
6. The Base, Ethereum, Elysium and BNB Chain pool lists against live state on the day, and the depth tables above.
7. The deploy page: that what it signs is what was reviewed.
8. The quote stops in `planVaultSwap`: thin pools, the dollar peg, and what a stablecoin swap
   does past them. They are in the app, not the router.
9. `lib/relay/swapFloor` and `assertSwapWorthSending`: the floor, the budgets and the feed.
10. For the post-quantum routers: `GloamProofStage.forward` (that it rebuilds only the call
    the parts and the rest make, and calls only the target named), `stagedSpend` and
    `swapStagePlan` (the cut inside the unshield proof), and `script/DeployVaultSwapPQ.s.sol`
    (that it binds each router to the right vault).
