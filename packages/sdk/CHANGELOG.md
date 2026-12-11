# Changelog

## Unreleased

**A thinner price buffer for ETH and USDG on Robinhood Chain.** `swapBufferBps` gives 20 (0.2%) for ETH or WETH to or from USDG there, which trade in one deep pool; GLOAM and the other Robinhood Chain tokens keep 50. Less of a swap's unused buffer goes to the treasury.

**Relay requests gzipped.** A relay body of 8 kB or more (`RELAY_GZIP_MIN_BYTES`) goes with `Content-Encoding: gzip` when the runtime has `CompressionStream` (Node 18 and later, Deno, Bun, current browsers): a post-quantum private swap's 420 kB of JSON goes as about 228 kB. This covers `relayIntent`, `relayVaultMove`, `relayMemo`, `relaySwapCall` and `GloamApiClient`'s `relay`, `relaySwap` and `relayMemo`. A relay that refuses the gzipped body without reading it (a 415, or the 400 a relay from before gzip gives a body it can't parse) is sent the same body once more as it is, so a self-hosted relay keeps working; nothing else is ever sent twice. `RelayOptions.gzip: false` sends every body as it is. New exports: `postRelayBody`, `relayRefusedGzip`, `RELAY_GZIP_MIN_BYTES`.

## 0.15.0 (11 December 2026)

**Private swaps on the post-quantum vaults.** The post-quantum swap routers are deployed and switched on in `VAULT_SWAP_PQ_LIVE`: `GloamVaultSwapV4c` on Robinhood Chain (`0x48d21225443146A7614978B24fbf29325c6d99A7`), Base (`0x5a247cA472021d3C1DB876795072C71F459053f0`) and Ethereum (`0x14508a97617Fd9b0ac8909F5d09cB98A12911935`), each owned by the Gloam Owner Safe, on Elysium (`0x1983Ae1eF9310C0E75E75f6cDcaEd68AC286189c`, owned by the owner wallet), and `GloamVaultSwapTempo2` on Tempo (`0x743396D7961c58a142cCC8454F2e00423338c1c3`, no owner), each bound to its chain's post-quantum vault. `quoteSwap`, `buildSwapIntent` and `sendSwap` swap there (again on Robinhood Chain and Tempo, for the first time on Base, Ethereum and Elysium), from a note in the post-quantum vault: the swap is sent in parts through `GloamProofStage` (the unshield proof is about 150 KB), and `intent.wallet.staged` carries the plan for a swap sent from your own wallet. Refunds and exits through them are one transaction each. The routers have had internal review only.

The Gloam relay sends new swaps through these routers once Gloam opens them; until then it refuses one before anything moves.

- Once a chain's vault moved (`PQ_VAULTS`), the old vault's routers take no new swaps, as the relay has it (`swap_router_old`). `vaultSwapRouter` and `swapRouterFor` with no address give the post-quantum router or nothing, and `vaultSwapAssets` is empty while it is off. `planVaultSwap` and `buildSwapIntent` refuse a quote through an old router (`router_old`). A refund or an exit names its router and still goes. New exports: `takesNewSwaps` and `SWAP_ROUTER_OLD_MESSAGE`.

**Private swaps on BNB Chain.** BNB Chain's post-quantum swap router is deployed (`GloamVaultSwapV4c` at `0x1Fb7C01bbB88CCd0A6574fA8517B219eE6c081BC`, block 138800078, 11 December 2026), owned by the Gloam Owner Safe and bound to BNB Chain's post-quantum vault, and switched on in `VAULT_SWAP_PQ_LIVE`. `quoteSwap`, `buildSwapIntent` and `sendSwap` swap there: USDT, USDC and BNB, any one for another, over five hookless Uniswap v4 pools (`BNB_SWAP_POOLS`), USDC through USDT. USDT and USDC have 18 decimals there; the peg check compares raw amounts, and both sides of a pair match. BNB Chain's quotes are held to the 2% impact and dollar-peg stops and a 10-minute deadline, as on Base and Ethereum. BDX is not swappable. BNB Chain had no swap router before (none on its old vault); this one has had internal review only.

**Elysium lists CLOAK.** The Elysium post-quantum vault takes CLOAK (`0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877`, 18 decimals) with 10,000,000 per deposit and 100,000,000 in total, read on chain on 11 December 2026, but the SDK's Elysium list stopped at KNTQ, so a CLOAK deposit built without a `client` was refused and an agent's limits could not name it by symbol. `elysiumMainnetAssets` now lists it after KNTQ, exported as `ELYSIUM_MAINNET_CLOAK`. It has no short-link id yet, so its claim links are written out in full, like HYPE's. Private swaps on Elysium stay HYPE, USDC and KNTQ.

**Wallet notes (off by default).** A private balance the wallet itself can rebuild. `setUpWalletNotes` signs a fixed Sign-In with Ethereum message twice and makes a root from the signature (refused for a wallet that signs differently each time, or whose signature is not its own key's); `passkeyWalletNotes` makes one from a passkey's PRF output. `walletNoteKeys` derives from the root each deposit's note secret (by index), each spend's outputs (by the spent note's nullifier), the receive key and its ML-KEM seed, and a check value that catches a later sign-in that makes a different root. `installWalletNotes` (or `setNoteSecretSource`) makes new notes from those keys; with nothing installed every secret is random as before. `scanWalletNotes` and `readWalletScanEvents` rebuild the balance from the vault's events and the payment-message board.

- `buildTransferWitness` and `buildPrivateSendIntent` take `toSelf` (a payment that stays with the sender) and `chainId` / `pool`; `sweepReceivedNote` sends with `toSelf`. `makeBoundNotePoseidon` takes an optional secret.
- `sealToReceiveTag` takes `opts.iv`; `sealedTicketIv` reads a ticket's IV. Wallet notes put the payer's change amount there, masked (`changeMemoIv`).
- New: `readAllPoolLogs`, `readPayMemos`.

## 0.14.1 (10 December 2026)

**Elysium lists HYPE and KNTQ.** The Elysium mainnet vault has taken native HYPE (12 per deposit, 600 in total) and KNTQ (1,400 / 70,000) since 12 November 2026, but the SDK's Elysium config still listed USDC alone with `nativeShield: false`, so a HYPE or KNTQ deposit built without a `client` was refused before it reached the chain. `elysiumMainnetAssets` now lists USDC, HYPE (`NATIVE_ASSET`) and KNTQ (`ELYSIUM_MAINNET_KNTQ`, 18 decimals), and Elysium mainnet has `nativeShield: true`. The same holds for `pqNetwork(mainnetNetwork("elysium"))`. Elysium testnet is unchanged.

The intent builders' `plan.asset` for a native deposit, cash out or send now names the chain's own coin (`HYPE` on Elysium, `BNB` on BNB Chain) instead of always `ETH`, and the execution text says "the native coin".

HYPE on Elysium has no short-link id yet, so its claim links are written out in full, like BNB Chain's.

## 0.14.0 (10 December 2026)

**Post-quantum cash outs and private sends in parts.** A post-quantum unshield or transfer carries a proof of about 152 KB, over the 131,072 bytes most nodes take in one transaction (95,000 on Robinhood Chain and Elysium). The new `proofStage` module sends it through `GloamProofStage` (`PROOF_STAGE_ADDRESS`, `0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2`, the same address on every chain): the start of the call is written as data contracts first, then `forward()` rebuilds the call and sends it to the vault.

- `stagePlan(chainId, target, call)` returns null when the call fits one transaction, else the parts to write, grouped per transaction for the chain (`PARTS_PER_TX`), and the `forward()` call. `txMaxBytes` and `fitsOneTx` give each chain's limit.
- `writtenParts` and `remainingWrites` skip parts already on chain, so a retry writes only what is missing. `writeStagedParts(send, client, plan)` sends them from any wallet and waits for each.
- `proofStageReady(client)` checks the contract is deployed; on a chain without it, `PROOF_STAGE_NOT_READY_MESSAGE`.
- `proofPartAddress(data)` follows the contract's CREATE2 rule.

## 0.13.2 (9 December 2026)

**Agent signing allowlists follow the new vaults.** `agentSigningAllowlist` now points the approvals and the vault's shieldBound, transfer and unshield at the post-quantum vault on a chain that moved. It adds two entries for money still in the old vault: `gloam.move.migrate` (the move router's `migrate`, one note across in one transaction) and `gloam.vault.legacy.unshield` (cash it out instead). The old vault gets no deposit and no private send. Before this, an allowlist built from 0.13.1 named only the old vault, so a signer enforcing it refused every deposit into the new one. Signatures with tuples are now written out in full (`migrate((bytes,bytes32,bytes32,address,uint256),(bytes,bytes32,uint256))`).

The README and the package header no longer say mainnet runs on the trusted setup's final keys: every mainnet vault checks post-quantum proofs, and the final keys cover the old vaults, the dev-key testnets and shareable proofs.

## 0.13.1 (9 December 2026)

**The new vaults on every EVM mainnet.** `PQ_VAULTS` names the post-quantum vault, its deploy block and its move router on Ethereum, Base, BNB Chain, Tempo and Elysium (all deployed 9 December 2026), next to Robinhood Chain's. Each of those networks moves to its new vault with this release: `networkVaults` and `pqNetwork` point it there and keep the old vault as `legacyPool`. Arc and the testnets other than Base Sepolia are unchanged.

## 0.13.0 (9 December 2026)

**Post-quantum vaults.** Each EVM chain gets a new vault whose proofs are hash-based instead of Groth16 on BN254. Same circuits, notes, tree and public inputs; only the proof system changes.

- `PQ_VAULTS` (empty until each new vault is deployed), `pqVaultFor(chainId)` and `proofSystemOf(chainId, pool)`: a vault's proof system follows its address.
- `networkVaults(net)` and `pqNetwork(net)` point a network at its new vault and keep the old one as `legacyPool`, with the move router.
- `pqProver({ backend, circuit, load })` binds a hash-based prover (`PqBackend`) to a `Prover`, and refuses a proof whose public inputs differ from the witness's or that is over `PQ_PROOF_MAX_BYTES`. `load` gives the circuit's `.pqc` blob (`blob`, never the `.r1cs`) and its circom witness generator. `PQ_ARTIFACTS` pins pq-core's files (pq/core 242c9133: `pq_prover.wasm` and each circuit's `.pqc` blob, from its `SHA256SUMS`). `stubPqBackend()` is for tests: no vault accepts its proofs.
- `pqWasmBackend(proverWasm)`: the real prover and verifier from pq-core's WebAssembly build, in the browser and in node. Each proof's 32-byte seed comes from `crypto.getRandomValues` inside the backend; no caller passes one, a source that repeats itself or gives zeros makes no proof, and the seed and witness are wiped from the module's memory after use. `pqCircomWitness` runs a circuit's witness generator. Proofs are about 61 KB (shield) and 152 KB (transfer, unshield).
- `planVaultMove` and `buildVaultMove`: move a note from the old vault to the new one in one call to the move router (`VAULT_MOVE_ROUTER_ABI`, `migrate`). The old note's unshield pays the move's own escrow (`router.escrowFor`, read before the proof), never the router, so a copied proof can't be sent with another new note, and the router deposits what arrived under a fresh secret in the same transaction. The old vault's cash-out fee comes off on the way; a note of 0 is skipped.
- `buildVaultMoveFinish`: when an old note's unshield landed on its own, its money waits at the escrow, and the same new note takes it with a fresh shield proof and no old-vault proof. Anyone can send the finish. `VAULT_MOVE_ROUTER_ABI` carries the router's errors, `EscrowNotOpened` included (the asset refused the escrow's transfer; nothing moved).
- `relayVaultMove(chainId, call)` sends a move through the relay. Relay sends and cash outs (`relayIntent`) now name their vault, so a note in the old vault is spent there.
- `cashOutTargetProblem` refuses a cash out to a new vault or its move router.
- x402 `gloam-cashout` on Robinhood Chain takes either vault: `gloamCashoutVaults()` lists the old vault (`GLOAM_CASHOUT_VAULT`, kept as it was) and the post-quantum one once `PQ_VAULTS` names it. `buildGloamCashoutIntent` and `payGloamCashout` take `vault`, the vault the note is in (default the old one), and refuse a vault that is not Gloam's or that differs from the one a quote names. `verifyGloamCashout` takes an `Unshielded` log from either vault, with the USDG `Transfer` to `payTo` from that same vault; a quote's `vault` must be one of them. `quoteGross` and `reserveCashoutGross` price at the higher of the two vaults' fees (`readGloamCashoutFeeBps`), so `payTo` gets at least the price from either.

- Starknet claim links can be version 3: the link's one-time account comes from `starknetClaimSeedV2(secret, network)` (HKDF-SHA256, salt `gloam/starknet-claim/v2`, info `account/<network>`), so a link's secret holds an account on its own network only. Before, one secret held the same account on mainnet, Sepolia and devnet. This release reads both: `readStarknetLink` and `claimStarknetLink` open version 1 and 3 links (`starknetClaimAccountSeed(claim)` picks the seed, `StarknetClaim.seed` is `2` on a version 3 link). `makeStarknetClaimLink` still makes version 1 links: `STARKNET_CLAIM_WRITES_V3` is off, and turns on in a later release once readers have this one (an SDK before it reads a version 3 link as cut short or mistyped). `starknetNewClaimSeed(secret, network, v3?)` gives a new link's seed under that switch.
- `ApiProofReport` (from `GloamApiClient.verifyProof`) types the fields `POST /api/v1/proofs/verify` returns: `unspent`, `checkedAt`, and now `final` (always false) and `finality`, a sentence on why a passing check is not settlement. All optional, so results from an older server still fit.

## 0.12.0 (3 December 2026)

**Post-quantum receive keys.** Payments to a Gloam address are sealed twice, with ML-KEM-768 (FIPS 203) and P-256, so opening one takes both. A payment recorded today stays closed to anyone who later breaks P-256 but not ML-KEM-768.

- `generateReceiveKey()` makes a post-quantum key by default. Its tag is `gloamr2.…` (the P-256 point and the ML-KEM-768 encapsulation key, 1,674 characters) and it carries `mlkemSeed`: 64 random bytes, as secret as `privateJwk`. Store the whole key. `generateReceiveKey({ postQuantum: false })` still makes a classic `gloamr1.…` key.
- `sealToReceiveTag` seals to a `gloamr2.…` tag with both: the AES-GCM key comes from HKDF-SHA256 over the ML-KEM and P-256 shared secrets, bound to both public keys and the ML-KEM ciphertext. Tickets stay `gloam2t.…`; a post-quantum one starts with a marker that an older SDK refuses as corrupt instead of misreading. Padding is as before; the largest ticket is 3,155 bytes (classic 1,739).
- `upgradeReceiveKey(key)` adds an ML-KEM half to a classic key. The P-256 key stays, so payments to its old `gloamr1.…` tag still open. `classicReceiveTag(tag)` gives that form. `isOwnReceiveTag(payTo, key)` accepts a key's tag or its old `gloamr1.…` form, never another `gloamr2.…` tag.
- `settleGloamPayment` settles a payment priced to the payee's old `gloamr1.…` tag with the upgraded key. Before, a key whose tag changed refused it.
- `openSealedTicket` needs the whole key, `mlkemSeed` included, for a post-quantum ticket. A bare `privateJwk` is refused with a message that says so.
- `isReceiveTag`, `assertReceiveTag` and the new `isPostQuantumReceiveTag` check that the P-256 point is on the curve and that the ML-KEM key passes the FIPS 203 modulus check.
- A short request link carries the P-256 point only, so a `gloamr2.…` request keeps its long link.
- **Payers need 0.12.0 or later to pay a `gloamr2.…` address.** Older SDKs refuse the tag before anything moves. `gloamr1.…` addresses work with every version.
- New dependency: `@noble/post-quantum` 0.7.1.

## 0.11.1 (30 November 2026)

Security fixes from Gloam's 30 November review.

- **gloam-cashout replay key:** `decodeGloamCashoutHeader` and `verifyGloamCashout` return the transaction hash in lowercase. A gateway that stored used hashes as presented, and compared them as strings, could be paid once and serve the same cash out again with the hash's letters in another case. Store the verdict's `txHash` (lowercase); `GLOAM_CASHOUT_REPLAY_NOTE` says so.
- **Notes and names:** payment notes and request text drop every invisible format character (Unicode Cf: soft hyphens, word joiners, the Arabic letter mark, tag characters) as well as direction overrides and zero-width marks.

## 0.11.0 (30 November 2026)

**Solana counts to your partner account.** Asked for by Oren, whose partner key had nowhere to go on Solana.

- `openSolanaAccount({ wallet, apiKey })`: a Gloam partner API key (`gloam_live_...`, or `gloam_test_...` on devnet). With it, payments and cash outs through Gloam's relay count to the key's partner account once they land, from what the chain shows, and an add is reported to `POST /api/v1/deposits` once it lands. A malformed key throws when the account opens; the relay refuses a bad key before sending anything.
- Every send result gains `attribution`: `"on_landing"` (the relay counts it once it lands), `"counted"` (an add, counted), `"not_counted"`, or null without a key.
- `GloamApiClient.attributeDeposit` takes a Solana signature as `txHash`, with `chainId: SOLANA_MAINNET_CHAIN_ID`. `SOLANA_DEVNET_PARTNER_CHAIN_ID` is Gloam's number for Solana devnet in partner records.

## 0.10.1 (30 November 2026)

**Solana sends land more often, and say what they cost.** Reported by Oren, who saw 4 of 14 sends dropped.

- **Rebroadcast while waiting.** The relay already sent each transaction again for a few seconds; the SDK now keeps sending the same signed transaction every 2 seconds until it is confirmed or its blockhash expires, as the Gloam app does. Same transaction, same signature: it lands once at most and pays its fee once. `waitForSolanaTx` takes `signedTx` to do the same for a send that came back `pending`, and every send returns its `signedTx`.
- **Priority fee follows Solana's load.** Registering, paying and cashing out used a flat 10,000 lamports; they now pay Helius's recommended price plus 20%, between 10,000 and the relay's cap of 50,000 lamports (`solanaPriorityFeeFor`, `SOLANA_RELAY_MAX_PRIORITY_FEE`, `solanaRelayStatus().priorityMicroLamports`). Gloam's relay pays it. An add offers the same price per compute unit (at least 20,000 micro-lamports) from the main wallet.
- **One resend on a drop.** A registration, payment or cash out that is dropped (never seen, blockhash expired, so nothing moved) is built and sent once more by itself. The result says `resent: true`; `resendOnDrop: false` turns it off. Dropped is now said only after three unseen reads past the blockhash's expiry, and the error says why it happens: Solana never picked it up before its blockhash expired, usually because the network was busy.
- **Fees in every result.** Each send returns `fee`: `{ baseLamports, priorityLamports, totalLamports, paidBy: "relay" | "wallet" }`. `solanaTxFee(wire)` reads the same from any serialized transaction. `registerSolanaAccount` also returns `state`, `blockhash`, `signedTx`, `fee` and `resent`.

## 0.10.0 (27 November 2026)

**Starknet**, through Starknet's own privacy pool (STRK20), at the new subpath `@gloamtrade/sdk/starknet`. **Not open yet:** Gloam's Starknet routes refuse until Starknet opens on Gloam, and the client says so with `StarknetOffError`. It needs `starknet` (10.5) and `@starkware-libs/starknet-privacy-sdk` (0.14.4-rc.2) installed next to the SDK (optional peer dependencies; EVM and Solana users need neither). StarkWare publishes the privacy SDK on GitHub Packages only; the Gloam repo vendors the build it runs (`app/vendor/starknet-privacy`).

- `openStarknetAccount({ wallet | seed, index })` opens the same private account the Gloam app opens: from a wallet's signature of a fixed text (`starknetAccountMessage`, signed twice to be sure the wallet signs the same way), or a 32-byte seed (`starknetSeedFromGloamRoot` for a Gloam wallet's passkey or backup code). `starknetViemWallet(account)` makes a wallet of a viem account.
- `registerStarknetAccount`, `starknetBalances`, `addToStarknetPrivate`, `payStarknetPrivately`, `payStarknetMany` (up to 28 people in one proof and one fee, checked on the pool before it is proven), `cashOutStarknet`, `makeStarknetClaimLink`, `claimStarknetLink`, `readStarknetLink`, `starknetPayeeState`, `starknetRelayStatus`, `starknetTxStatus`, `signStarknetOutsideCall`, `closeStarknetAccount`.
- Every call goes to Gloam's routes (`https://www.gloam.trade/api/starknet/*`, or `baseUrl`). Gloam's relay deploys accounts and sends every transaction, so an account never holds STRK. On mainnet each add, payment and cash out pays the relay's fee (0.25 USDC) inside its proof; opening an account is free and capped. Proofs come from Starkscan's prover, a few a day for now.
- Typed errors, thrown before a proof is made: `StarknetOffError`, `StarknetBusyError` (`quota` when the day's proofs are used, rate limits, the relay's day used, a pause), `StarknetFeeChangedError` (the fee changed since the account read it, or is above `maxFee`), `StarknetInsufficientError`, `StarknetTooManyError`. All extend `StarknetError`, whose `maybeSent` says whether to check before trying again.
- On mainnet the client proves only into Starknet's canonical pool (`STARKNET_MAINNET_POOL`), whatever a server names.
- The root export gains the facts with no dependencies: `starknetNetworkInfo()`, `STARKNET_ASSETS` (USDC), `STARKNET_PRIVACY_NOTE`, `STARKNET_PRIVACY`, `STARKNET_FEES`, the chain ids, the derivation, the claim link format (`starknetClaimBody`, `starknetClaimLinkUrl`, `readStarknetClaimBody`) and `networkName(STARKNET_MAINNET_LIST_ID)` = "Starknet" (`0x5354524b`, Gloam's own number for Starknet in lists keyed by one).
- What Starknet hides, said plainly in the docs and the facts: over a channel already open, who paid, who was paid and the amount. The first payment to someone shows their private account; adding money shows the account and the amount; a cash out shows the destination and the amount. The pool's auditor key can read an account's private activity (registering stores its viewing key encrypted to it; it cannot spend), and Starkscan's prover sees what it proves.
- Checked against the app byte for byte (`app/scripts/selftest-starknet-sdk.mts`) and end to end on a devnet through Gloam's routes (`app/scripts/e2e-starknet-sdk-devnet.mts`).

## 0.9.1 (23 November 2026)

- **ZEC on Solana.** `SOLANA_ASSETS.mainnet` lists ZEC, Zcash bridged to Solana by NEAR's Omni Bridge: mint `A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS` (`SOLANA_ZEC_MINT`), SPL Token, 8 decimals. Its Privacy Rings interface is set up on mainnet, so `addToSolanaPrivate`, `paySolanaPrivately`, `cashOutSolana` and `solanaBalances` (`zec`) take it as they take USDC. `SOLANA_ZEC_NOTE` says what stays public: the bridge itself and adding from a wallet.
- `SolanaAsset` gains `stable` (true for USDC and USDT) and `note`.

## 0.9.0 (23 November 2026)

**Solana**, through Helius Solana Privacy Rings (the permissionless Default Ring), at the new subpath `@gloamtrade/sdk/solana`. It runs in Node and browsers and needs `@heliuslabs/spr` (0.9.0-alpha) and `@solana/kit` installed next to the SDK (optional peer dependencies; EVM users need neither).

- `openSolanaAccount({ wallet, index })` opens the same private account the Gloam app opens for that wallet: an Ed25519 key derived by HKDF-SHA256 from the wallet's signature over a fixed text (`solanaAccountMessage`, `solanaAccountSeed`). The wallet is any signer that signs a message and a transaction; `solanaKeypairWallet(secret)` makes one from a keypair.
- `registerSolanaAccount`, `solanaBalances`, `addToSolanaPrivate`, `paySolanaPrivately`, `cashOutSolana`, `isSolanaAccountRegistered`, `buildSolanaRegistration`, `solanaRelayStatus`, `closeSolanaAccount`.
- `solanaTxStatus` and `waitForSolanaTx`: landed, failed, dropped (its blockhash expired unseen, safe to resend) or pending, and a wait never runs past its deadline. Sends return `pending` with their signature and blockhash instead of waiting forever. `SolanaRelayError.maybeSent` says whether a refused send may still land.
- Every call goes to Gloam's endpoints (`https://www.gloam.trade/api/solana/*`, or `baseUrl`). Gloam's relay pays the fees of registering, paying and cashing out; adding money is paid by the main wallet. Those endpoints answer servers and gloam.trade's own pages; a page on another site needs its own server in between.
- The root export gains the facts with no dependencies: `solanaNetworkInfo()`, `SOLANA_ASSETS` (SOL, USDC, USDT), `SOLANA_PRIVACY_NOTE`, `SOLANA_PRIVACY`, `SOLANA_MAINNET_CHAIN_ID`, `isSolanaAddress`, the account derivation, and `networkName(792703809)` = "Solana".
- What Solana hides, said plainly in the docs and the facts: the asset and the amount of a private payment. The two private accounts a payment moves between are visible, adding money shows the wallet it came from, a cash out shows its destination, asset and amount, and proofs are made by Helius's prover.

## 0.8.2 (21 November 2026)

- **Circuit hashes for `funds` and `payroll_total`.** `GloamCircuit` and `CIRCUIT_SHA256` now cover both (wasm, dev zkey and ceremony-final zkey), so a headless prover for proofs of holdings or a payroll run's total can fetch them with `circuitArtifactUrls` / `circuitArtifactFiles` and check them before proving.
- **`paySeed` on `buildPrivateSendIntent`.** Pass `randomNoteSeed().seed` and the payment note's secret is made from it, so the payment fits a short claim link (`encodeShortClaim`). Left out, the secret is random as before.
- **`buildShieldBoundIntent` takes `prove`**, the name every other builder uses. `prover` still works.

## 0.8.1 (20 November 2026)

- **BNB Chain: BDX is Beldex's BEP-20 `0x9d10a1ec41Fe7878429BB457e31F9b050D38c633`** (9 decimals), confirmed by Beldex on 20 November 2026. 0.8.0 listed the LayerZero OFT `0x6ad12E761b438beA3EA09F6C6266556Bb24C2181`, the LayerZero OFT named BDX, which is not Beldex's (Beldex's BDX exists only on BNB Chain); it was also closed (0, 0) in the Base and Ethereum vaults on 20 November 2026. `BNB_MAINNET.bdx`, `bnbMainnetAssets()` and every BNB Chain reader now name the Beldex contract.
- BDX on BNB Chain opens once its deposit limit (100,000 per deposit, 2,000,000 in total) is live on chain. It was queued through the vault's 3-day timelock on 20 November 2026. The OFT's BNB Chain limit is set to 0.
- Base and Ethereum are unchanged: BDX there is still the OFT.

## 0.8.0 (19 November 2026)

**BNB Chain mainnet**, live since 19 November 2026.

- `bnb-mainnet` (chain `56`, gas in BNB): `mainnetNetwork("bnb")`, `getGloamNetwork("bnb-mainnet")`, `BNB_MAINNET`, `bnbMainnetConfig()`, `BNB_MAINNET_CHAIN` and the other exports of `src/bnb.ts`. The vault is `0x89d3042390204f57b8b4F8949D3c2203E4002164` (deploy block `134431196`), the same address and code as Elysium's. It is owned by a `VaultOwnerGuard` (`0x633B24cf4C48CF68cB815BC87C110c47E218B4af`) whose controller is the Gloam Owner Safe (2 of 3). Its payment-message board is `0xb692c86B13f65a123f45cF9A21580b2dDC7B8a79` (block `134431743`, `payMemoBoardFor(56)`).
- Assets: USDT and USDC with **18 decimals** each (not 6), BNB, and BDX (9 decimals, 100,000 per deposit and 2,000,000 in total). USDT, USDC and BNB have no deposit limit.
- Deposit limits are now built in each token's own decimals (`stableLimitFor(decimals)`, `bdxCapFor(decimals)`), so an 18-decimal stablecoin is never capped as if it had 6.
- Private swaps are refused on BNB Chain by name, as on Elysium; there is no router there yet. BNB Chain has no Gloam testnet.

**Reads fail loudly on pruned logs**

- BNB Chain's public RPCs keep only about a day of logs and answer an empty list for anything older. A read through `gloamReadTransport(network)` now checks old ranges against a canary contract that logs in every block (`BNB_LOG_CANARY`). When an RPC has dropped that history it throws `PrunedLogsError` instead of returning "no events". So a balance or a tree is never built from a partial history.
- New `guardPrunedLogs(transport, canary, opts)` and `PrunedLogsError` for your own transports. Every old log answer is checked, not only empty ones, so a range that straddles the oldest block an RPC keeps fails instead of passing its newer half. `archiveOnError` sends a failed read to the archive RPC you pass. Each RPC's proven block is cached for 10 minutes, and BNB Chain trusts a log answer without the canary only for the last 1,000 blocks.
- For BNB Chain, set an RPC that keeps every log (for example `GLOAM_RPC_URL_56` in the MCP server, or your own `historyRpc`).

No change on the other chains.

## 0.7.1 (16 November 2026)

Security fixes. If you check payment receipts with `checkPaymentReceipt`, or run a gateway that takes x402 `gloam-cashout` payments, upgrade.

**Payment receipts**

- **Testnet receipts are refused by default.** Up to 0.7.0, `checkPaymentReceipt` returned `ok: true` for a receipt from any Gloam network, testnets included. Base Sepolia and Ethereum Sepolia share the mainnet vault address and production keys, and the Robinhood Chain and Tempo testnets run development keys, so a checker that built its chain client from `record.chainId` could credit free or made-up test value as a real payment. The `vault` check now fails on a testnet chain unless you pass `allowTestnet: true`.
- `ReceiptCheckResult` gains `network` (the record's Gloam network key, or null) and `testnet` (true, false, or null for an unknown chain).
- Build the chain client from the chains you accept, not from the record's chain id.
- Reported by 1nc0gn170 of Rektproof Security ([@1nc0gSec](https://x.com/1nc0gSec)).
- **Elysium mainnet's payment-message board:** `0xB99DB19CdEAF3779013a75F2Cb7a13d0eecd075a` from block `6033047` (`payMemoBoardFor(99901)`, `ELYSIUM_MAINNET.payMemo`). It was deployed by Cloak from `GloamPayMemo` unchanged (same runtime code as the boards on the other chains, no owner), so payments on Elysium can now post a memo the payee finds. The board is refused as a cash-out address there, as on the other chains.

**Gateways that take `gloam-cashout` payments**

- **G must be unique among a gateway's open quotes to a `payTo`, not just the tag.** The chain shows a cash out of G to `payTo` and nothing else, so a cash out matches every open quote with the same `payTo` and G. A tag unique per quote does not give that: at 50 bps, price 10000 with tag 7 and price 5000 with tag 5032 both give G = 10058, and a fee change can collide the same way. The docs said a unique tag was enough; they now say G.
- New `reserveCashoutGross({ payTo, price, reserve, bps?, client?, rpcUrl?, startTag? })`: picks a tag whose G no open quote to `payTo` holds, across prices and fee rates, by claiming `cashoutGrossKey(payTo, G)` through your store's atomic `reserve` (a Map set-if-absent, or Redis `SET NX`). Reads the fee live when `bps` is not given.
- New `cashoutGrossKey(payTo, gross)`: the store key, one open quote per key.
- `verifyGloamCashout` takes `openQuoteIds` (your store's ids at that key) and `quote.quoteId`. With them, `ok` is false unless the quote is the only one open at its `payTo` and G: `ambiguous_quote` when another quote holds the same G, `quote_not_open` when this one is not held there. Without them it behaves as before.

- Advisories: [SECURITY.md](https://github.com/gloamtrade/gloam/blob/main/SECURITY.md#advisories).

## 0.7.0 (10 November 2026)

Security release. If you sell anything over x402 with `@gloamtrade/sdk` 0.6.0 or older, upgrade.

- **x402 payments are now bound to their payee.** `buildGloamPayment` adds `payload.binding`, an HMAC keyed by the payment note's secret over the chain, the pool, the payee's receive tag and the note's commitment. `settleGloamPayment` checks it (`checkGloamPaymentBinding`) and refuses a payment with no binding or a wrong one. Up to 0.6.0 a sealed ticket copied from the public payment board was accepted as an x402 payment. Advisory: [SECURITY.md](https://github.com/gloamtrade/gloam/blob/main/SECURITY.md#advisories).
- **Unbound payments are refused by default.** A seller that must still serve payers on 0.6.0 or older can pass `allowUnbound: true` to `settleGloamPayment`, accepting that a copied ticket passes then too. A malformed or wrong binding is refused either way. Payers should upgrade as well: 0.6.0 and older send no binding.
- `verifyGloamPayment` returns `ok: false` ("payment binding is malformed") for a binding that is not 43 base64url characters. It is still a structural check only; serve on `settleGloamPayment`.
- New exports: `gloamPaymentBinding`, `checkGloamPaymentBinding`, `GLOAM_X402_BINDING_DOMAIN`.
- **Elysium mainnet** (`elysium-mainnet`, chain `99901`, USDC only, gas in HYPE), live since 9 November 2026: `mainnetNetwork("elysium")`, `ELYSIUM_MAINNET`, `elysiumMainnetConfig()` and the Elysium chain helpers. Private swaps are refused there by name. The Elysium testnet (`99801`) stays off until its pool is in.
- **Short claim and request links:** `encodeShortClaim`, `decodeShortClaim`, `encodeShortRequest`, `decodeShortRequest`, `buildShortPaymentRequestLink`, note seeds (`randomNoteSeed`, `seedToSecret`) and the fixed `SHORT_LINK_WHERE` table. Id 45 is Elysium mainnet USDC and id 47 is KNTQ on Elysium mainnet; no existing id changed.
- Tree sync: `createTreeSync` keeps a pool's tree and reads only new blocks, with an optional store and `gloamLeafSeed` for a cold start; `sweepChainFromClient` keeps one tree per chain.
- Tree sync reads each range in one `eth_getLogs` per chain-sized range (Robinhood Chain 10M blocks, Elysium 1M, Tempo 100k, Base 50k, Ethereum 10k), retries rate limits and timeouts, and checks the result against the pool's `currentRoot()` (or `isKnownRoot()` where the node has no state for that block). Any other RPC failure throws a `TreeSyncError` naming the chain and blocks; a partial tree is never returned as complete.
- The API client and the relay default to `https://www.gloam.trade`. The bare domain redirected, and the redirect dropped the API key header.
