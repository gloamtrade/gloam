# Changelog

## 0.16.0 (11 December 2026)

**Private swaps on the post-quantum vaults.** `gloam_swap_quote`, `gloam_execute_private_swap` and `gloam_finish_swap` work on Robinhood Chain, Tempo, Base, Ethereum and Elysium mainnet (again on the first two), through the post-quantum swap routers (`GloamVaultSwapV4c` and `GloamVaultSwapTempo2`, bound to the post-quantum vaults; internal review only). A swap spends a note in the post-quantum vault and goes through the relay in parts (`GloamProofStage`). With `GLOAM_PQ_VAULTS=0` a swap there says it needs the new vault.

- On a moved network where no router takes new swaps, the swap tools say swaps are paused for the move (`gloam_move_to_new_vault`), not that swaps are not live there.

**Private swaps on BNB Chain.** `gloam_swap_quote`, `gloam_execute_private_swap` and `gloam_finish_swap` work on BNB Chain mainnet through its post-quantum swap router (`GloamVaultSwapV4c`, `0x1Fb7C01bbB88CCd0A6574fA8517B219eE6c081BC`, deployed 11 December 2026, owned by the Gloam Owner Safe; internal review only): USDT, USDC and BNB, any one for another, on Uniswap v4. BDX is not swappable. The network text lists BNB Chain among the swap networks. Built with `@gloamtrade/sdk` 0.15.0, which switches it on.

**On Elysium, only USDC counts as a stablecoin in the spending limits.** Every asset the SDK lists for Elysium mainnet was marked a stablecoin, which was right while that was USDC alone. Since HYPE and KNTQ were listed (0.14.1), one agent-wide `maxPerPayment` / `maxPerDay` could cover USDC and HYPE together, and `"50"` then meant 50 HYPE. Now only USDC is a stablecoin there: HYPE, KNTQ and anything listed later count as themselves, so a config that puts them under one number with a stablecoin is refused with the reason, as ETH beside USDC is. Caps set on each asset's own entry work as before.

**VEYA checks x402 `gloam-cashout` payments too.** `gloam_fetch_paid` paying a `gloam-cashout` price (a cash out to a public payee on Robinhood Chain) went through the spending limits but never asked VEYA, since it was added in 0.8.0. With `GLOAM_VEYA_KEY` set it now asks VEYA as a private payment does, after the spending limits and before any note is split or sent, with the cash out's chain, asset (USDG), amount and public payee. Only an allow pays; anything else answers `veya_refused` and leaves the note as it was. A cash out has no receipt, so with VEYA receipts on (`GLOAM_VEYA_ANCHOR_URL`) a `gloam-cashout` price is refused before VEYA is asked.

- A payment priced in a moved network's old vault builds its VEYA receipt from the old vault's tree read from that vault's own deploy block, as `gloam_retry_veya_receipts` already did. The kept tree hid this in a running server; a tree that is not kept would have read from the new vault's deploy block and missed the payment.
- New test `test-veya-pq.mts`: on Robinhood Chain mainnet's post-quantum vault, VEYA is asked once, with the agreed fields and the payee's `gloamr2` tag, before the proof, the `GloamProofStage` writes and `forward()`, or the relay, for x402 and MPP; a refusal or no clear answer proves, writes and sends nothing; the leaf VEYA gets is for the new vault and the `forward()` transaction, and `checkPaymentReceipt` takes it.
- Built with `@gloamtrade/sdk` 0.15.0.

## 0.15.0 (10 December 2026)

**Post-quantum private sends from the agent's wallet.** A post-quantum private send carries a proof too large for one transaction, so a private send from the agent's own wallet (not through the relay) now writes part of it through `GloamProofStage` first and then sends the rest with `forward()`, waiting for each step. Through the relay, the relay does the same. On a chain where the contract is not deployed the send is refused before anything is sent.

- Built with `@gloamtrade/sdk` 0.14.0.

## 0.14.1 (9 December 2026)

**Every EVM mainnet moves.** Ethereum, Base, BNB Chain, Tempo and Elysium now have their post-quantum vaults (deployed 9 December 2026), so on each of them deposits and new notes go to the new vault, `gloam_move_to_new_vault` moves notes across, and `gloam_info` names the old vault and the move router. `GLOAM_PQ_VAULTS=0` still keeps every network on its old vault.

- `gloam_info` gives a moved network's keys as none (hash-based proofs need no trusted setup), not the trusted setup's final keys.
- Built with `@gloamtrade/sdk` 0.13.1.

## 0.14.0 (9 December 2026)

**Post-quantum vaults.** Once the SDK names a network's new vault, that network moves to it: deposits and new notes go there, and its proofs are post-quantum (hash-based). Every network stays on its vault until then, and `GLOAM_PQ_VAULTS=0` keeps every network on its old vault.

- New tool `gloam_move_to_new_vault`: moves this server's notes from a network's old vault to fresh notes in its new vault, one whole note per transaction through the network's move router. The old note's proof is Groth16, the new note's post-quantum; the fresh note is kept before anything is sent. The old vault keeps its cash-out fee on the way out. Each note comes back moved, held (the new vault does not take it now), retired (empty or already spent) or failed (nothing moved). A move whose old note was spent without its deposit is finished into the same fresh note on the next call. Through the relay with `GLOAM_USE_RELAY=1` or `GLOAM_RELAY_URL`, else from the agent's wallet. A move is not a payment, so it does not pass the spending limits.
- `gloam_list_notes` lists notes still in an old vault apart (`vault: "old"`, and `oldVault` balances), and reads them there on refresh. A swap, held note or payment from the old vault finishes there, with Groth16.
- `gloam_info` gives each network's proofs, and on a moved network its old vault and move router.
- Private swaps pause on a moved network, since they run through the old vault's router.
- `gloam_fetch_paid` pays an x402 `gloam-cashout` price on a moved Robinhood Chain from the vault the note is in: an old-vault note splits and cashes out there with Groth16, a new-vault note with the post-quantum proof, each at its own vault's fee. A quote that names a vault is paid only from a note in it. Before, a build with Robinhood Chain's new vault refused every `gloam-cashout` price.
- Post-quantum proofs are made in node with pq-core's prover (its WebAssembly build). Its files (`pq/pq_prover.wasm` and each circuit's `.pqc` blob) download once into the artifacts cache next to the circuits and are checked against the SDK's pins before use. Each proof draws its own randomness; a build without the pins refuses before anything is kept or sent.
- Built with `@gloamtrade/sdk` 0.13.0.

## 0.13.0 (3 December 2026)

**Post-quantum receive tag.** Payments to this server are sealed with ML-KEM-768 and P-256.

- `gloam_receive_tag` gives a `gloamr2.…` tag. A server whose stored key is classic gains the ML-KEM half on its next use: the same P-256 key, so payments priced to its old `gloamr1.…` tag still settle. The seed is kept in the encrypted note store with the rest of the key.
- x402 and MPP payments to this server accept its tag or the old `gloamr1.…` form of the same key. Another `gloamr2.…` tag, even one on the same P-256 key, is refused before anything is swept.
- Pays `gloamr2.…` addresses as well as `gloamr1.…` ones.
- Built with `@gloamtrade/sdk` 0.12.0.

## 0.12.1 (30 November 2026)

- **`gloam_fetch_paid` reads at most 256 KB of an answer.** The body is streamed and cut there, after decoding, so an endpoint the agent is pointed at can't send a small compressed body that inflates into gigabytes and runs the server out of memory (it used to read the whole answer before cutting it to 20,000 characters for the agent). The agent still sees up to 20,000 characters, with a note when the rest was cut.
- Built with `@gloamtrade/sdk` 0.11.1.

## 0.12.0 (27 November 2026)

**Starknet**, through Starknet's own privacy pool (STRK20). **Not open yet:** until Starknet opens on Gloam, its routes refuse, and the Starknet tools answer `"status": "not_open"` without sending, reserving or logging anything.

- New tools: `gloam_starknet_info`, `gloam_starknet_balance`, `gloam_starknet_register`, `gloam_starknet_add`, `gloam_starknet_pay`, `gloam_starknet_cash_out` and `gloam_starknet_tx_status`. The agent's private Starknet account comes from `GLOAM_AGENT_PRIVATE_KEY`: the same account the Gloam app opens for that wallet (`GLOAM_STARKNET_ACCOUNT_INDEX`, default 0). The key never leaves the server and is never printed.
- What Starknet hides, in every answer: over a channel that is already open, who paid, who was paid and the amount. The first payment to someone shows their private account, adding money shows the account and the amount, and a cash out shows the destination and the amount. The pool's auditor key can read an account's private activity (registering stores its viewing key encrypted to it; it cannot spend), and Starkscan's prover sees what it proves.
- Gloam's relay deploys the account and sends every transaction, so the agent never needs STRK. Each add, payment and cash out pays the relay's fee (0.25 USDC on mainnet) inside its proof; `maxFee` caps it. A fee that changed, a balance too low, the day's proofs used (`"status": "busy"`, `"code": "quota"`) and a refusal that may have been sent each say what to do, and nothing is proven for a move that would be refused.
- Spending limits cover Starknet: the network is `starknet-mainnet` (USDC named with that network, or by its address). Adding money counts as `shield`, paying and cashing out as `pay`, with Gloam's fee counted on top. A cash out to the agent's own account needs no recipient entry. No limits still means no spending.
- `gloam_info` and `gloam_privacy_status` list Starknet as not open yet, with the line above.
- StarkWare's Starknet privacy SDK is not on npm, so the build bundles the copy Gloam vendors (with the modules it imports; its license and notice are in `dist/THIRD-PARTY-NOTICES.txt`). New dependency: `starknet` 10.5.0.
- Built with `@gloamtrade/sdk` 0.10.0.

## 0.11.1 (23 November 2026)

- **ZEC on Solana.** The `gloam_solana_*` tools take `ZEC`, Zcash bridged to Solana by NEAR's Omni Bridge (mint `A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS`, 8 decimals). `gloam_solana_info` says what stays public around it: the bridge itself and adding from the agent's wallet. Spending limits name it like SOL: `ZEC`, Solana's only, counted in ZEC (not a stablecoin). Needs the SDK release that lists it.

## 0.11.0 (23 November 2026)

**Solana**, through Helius Solana Privacy Rings (the permissionless Default Ring).

- New tools: `gloam_solana_info`, `gloam_solana_balance`, `gloam_solana_register`, `gloam_solana_add`, `gloam_solana_pay`, `gloam_solana_cash_out` and `gloam_solana_tx_status`. Set `GLOAM_AGENT_SOLANA_KEY` (a Solana keypair file's JSON array, or its base58 text) in the environment or `~/.gloam/agent.env`; it opens the same private account the Gloam app opens for that wallet (`GLOAM_SOLANA_ACCOUNT_INDEX`, default 0). The key never leaves the server and is never printed; a malformed one stops the server at start.
- What Solana hides, in every answer: the asset and the amount of a private payment. The two private accounts a payment moves between are visible, adding money shows the wallet it came from, a cash out shows its destination, asset and amount, and proofs are made by Helius's prover.
- Gloam's relay pays the fees of registering, paying and cashing out, so the private account never needs SOL. Adding money is paid by the agent's wallet.
- Spending limits cover Solana: the network is `solana-mainnet` (SOL, and USDC and USDT named with that network, or `GLOAM_LIMIT_NETWORK=solana-mainnet`). Adding money counts as `shield`, paying and cashing out as `pay`. A cash out to the agent's own wallet needs no recipient entry. No limits still means no spending.
- Sends never wait forever: each returns `landed`, or `pending` with its signature and blockhash after `timeoutMs` (default 120 s). A relay refusal says whether anything may have been sent; `gloam_solana_tx_status` tells landed, failed, dropped (safe to resend) and pending apart.
- `gloam_info` and `gloam_privacy_status` list Solana with the line above.
- Built with `@gloamtrade/sdk` 0.9.0. New dependencies: `@heliuslabs/spr` 0.9.0-alpha and `@solana/kit`.

## 0.10.1 (20 November 2026)

- Built with `@gloamtrade/sdk` 0.8.1: on BNB Chain, BDX is Beldex's BEP-20 `0x9d10a1ec41Fe7878429BB457e31F9b050D38c633`, not the LayerZero OFT named BDX, which is not Beldex's (closed in every vault on 20 November 2026). A limit or payment naming BDX on `bnb-mainnet` now counts in that contract. No other change.

## 0.10.0 (19 November 2026)

- **BNB Chain mainnet:** `GLOAM_NETWORK=bnb-mainnet` (chain `56`, gas in BNB), live since 19 November 2026. It takes USDT and USDC (18 decimals each), BNB and BDX. Its public RPCs keep about a day of logs, so set `GLOAM_RPC_URL_56` to an RPC that keeps them all. A read that hits pruned history fails loudly instead of reporting no payments. No private swaps there yet.
- **A listed asset always counts in its own decimals.** A `decimals` argument that disagrees with a listed asset is refused with the asset's real decimals (for example 6 for USDT on BNB Chain). It is only used for an asset Gloam does not list. Spending limits naming `bnb-mainnet` count USDT and USDC in 18 decimals.
- `--help` lists every live mainnet.
- Built with `@gloamtrade/sdk` 0.8.0 and `@gloamtrade/mppx-gloam` 0.6.0.

## 0.9.1 (16 November 2026)

- Built with `@gloamtrade/sdk` 0.7.1: Elysium mainnet's payment-message board is in the network data, and the SDK's `checkPaymentReceipt` refuses testnet receipts unless `allowTestnet` is passed ([advisory](https://github.com/gloamtrade/gloam/blob/main/SECURITY.md#advisories)). No tool's behavior changes.
- The SDK's `gloam-cashout` gateway fix in 0.7.1 does not change this server: it pays cash-out quotes and runs no gateway.

## 0.9.0 (10 November 2026)

Security release. If your agent sells anything over x402 and checks payments with `gloam_verify_payment` on `@gloamtrade/mcp` 0.8.0 or older, upgrade.

- **x402 payments are now bound to their payee.** `gloam_verify_payment` checks the payment's binding (an HMAC keyed by the payment note's secret over the chain, pool, receive tag and commitment) and refuses a payment with none or a wrong one. Up to 0.8.0 a sealed ticket copied from the public payment board was accepted as a payment. Payments this server makes with `gloam_fetch_paid` carry the binding. Advisory: [SECURITY.md](https://github.com/gloamtrade/gloam/blob/main/SECURITY.md#advisories).
- **Unbound payments are refused by default.** `GLOAM_X402_ALLOW_UNBOUND=1` takes them from payers older than the binding, accepting that a copied ticket passes then too; a wrong binding is refused either way. Payers should upgrade as well: MCP 0.8.0 and SDK 0.6.0 and older send no binding.
- **Elysium mainnet:** `elysium-mainnet` (chain `99901`, USDC only, gas in HYPE), live since 9 November 2026. No private swaps there yet.
- **Spends no longer re-read the whole vault history.** The server keeps one tree per chain and pool, loads Gloam's public leaf list on a cold start (checked against the chain's root), and reads only new blocks after that. On Robinhood Chain a spend went from about 1,250 RPC calls and 2 minutes to 3 calls and under a second.
- The spend log is written owner-only (mode 0600), and circuit files are cached in `~/.gloam/circuits` instead of a shared temp directory (`GLOAM_ARTIFACTS_DIR` still overrides it).
- Built with `@gloamtrade/sdk` 0.7.0 and `@gloamtrade/mppx-gloam` 0.5.0.
