# Security notes (Gloam)

Gloam runs on Robinhood Chain mainnet (`4663`), Tempo mainnet (`4217`), Base mainnet (`8453`), Ethereum mainnet (`1`) and Elysium mainnet (`99901`), with deposit limits, and with the testnets (`46630`, `42431`, Base Sepolia `84532` and Ethereum Sepolia `11155111`) next to them. The code was reviewed internally before mainnet (20 October 2026, no Critical or High findings open). Kann Audits reviewed the vault contracts (report, 1 November 2026: [gloam.trade/security](https://gloam.trade/security)) and found no Critical, High or Medium issues. The swap routers, circuits, app and relay were not part of that review. The routers (GloamVaultSwap, GloamVaultSwap2, GloamVaultSwapV4, V4b, V4c, GloamVaultSwapTempo, GloamVaultSwapTempo2, SwapEscrow and SwapEscrow2) and VaultOwnerGuard have had internal review only, most recently on 7 November 2026; an outside review of them is being sourced.

## Secrets policy

| Do | Don't |
| --- | --- |
| Put `DEPLOYER_PK` only in shell env / CI secrets | Commit private keys, mnemonics, or `.env` |
| Use public contract addresses in app defaults | Put funded mainnet keys anywhere in the repo |
| Keep the testnet zkeys labeled **dev** and the mainnet ones in `circuits/final` | Use dev keys or dev verifiers on mainnet |

## Secret scanners / git guard false positives

These are **not** private keys:

- `app/public/circuits/*.zkey` / `*.wasm`: public proving artifacts (dev keys, testnet)
- `app/public/circuits/final/*`: public proving artifacts (the ceremony's final keys, mainnet)
- `contracts/script/KeyCheckProofs.sol`: public test proofs, no secrets
- `contracts/deployments/*.json`: public addresses + explorer URLs
- `contracts/test/fixtures/*`: Poseidon bytecode for unit tests
- Long `0x…` hex that is a **transaction hash** or **contract address**

Allowlist: [`.gitleaks.toml`](./.gitleaks.toml)

If a scanner still flags a **public** tx hash or zkey, mark as false positive. If it flags a 64-byte hex that is a real private key, **rotate immediately** and purge history.

## Vault notes

- Notes (secrets) and receive keys live in the browser, encrypted at rest under a non-extractable device key, or under a passkey if the user turns that on.
- Settings → backup: plain JSON or passphrase-locked (`gloambak1.…`). Recovery keeps an end-to-end encrypted copy that only the user's wallet signature or passkey can open.
- Anyone with an unlocked backup can spend those notes.
- Who can do what, and the assumptions behind it: [gloam.trade/docs/threat-model](https://gloam.trade/docs/threat-model).

## Reporting a vulnerability

Thank you for looking. Please report privately; don't open a public issue or post details until a fix ships.

- **Where:** email [hello@gloam.trade](mailto:hello@gloam.trade) with "Security" in the subject, or DM [@gloamtrade](https://x.com/gloamtrade). A machine-readable contact is at [gloam.trade/.well-known/security.txt](https://gloam.trade/.well-known/security.txt).
- **What helps:** the affected contract, route or page, exact steps or a proof of concept, and the impact you saw. Tests on a fork, a local chain or the testnet are ideal; please never test an exploit against the mainnet pools.
- **What's in scope:** the vault and verifier contracts on mainnet and testnet, the circuits and both key sets, the app and API at gloam.trade, the relay, the SDK and the MCP server.
- **Please don't:** run attacks that degrade the service for others, touch other people's data or notes, or use social engineering.
- **What to expect:** we aim to reply within 3 days, keep you updated, and credit you once it's fixed if you'd like that.
- **Rewards:** Gloam does not run a paid bug bounty yet. We'll say so here when that changes.

## Advisories

### Balance and payment checks read as if the money was still there (1 December 2026, Low)

- **Affected:** the proof checker at gloam.trade/verify, `POST /api/v1/proofs/verify` and the hosted MCP's `gloam_verify_proof`, for exact balance (`gloambal1`) and payment (`gloampay1`) proofs. No funds in Gloam's vaults were at risk, and no proof can move anyone's money.
- **What went wrong:** these two proofs show a note was made in the vault. By design they never reveal its nullifier, so they cannot show it is still unspent. The checks still read "Balance is in the vault" and "Payment is in the vault", and the API gave no sign that a check is a snapshot. A reader who lent or shipped against one of them could be paid with money already spent or moved back. The API also left out a proof of funds' nullifiers, so two readers could not see the same notes backing both their proofs.
- **Fixed:** the checks now read "Balance was in the vault" and "Payment landed in the vault" and say what they don't show. Results carry `unspent` (true or false for a proof of funds, null for the others) and `checkedAt`. A proof of funds returns `claims.nullifiers`. `expectVerifier` fails a proof made for another reader. The docs explain that every proof is a snapshot, never a hold: [gloam.trade/docs/proofs#snapshot](https://gloam.trade/docs/proofs#snapshot).
- **What to do:** never treat a passing check as settlement. To rely on money, take it into your own Gloam balance first or use an escrow. Check a proof of funds right before you act on it.
- **Credit:** Mylifechangefast.
- **Update (4 December 2026):** payroll total (`gloamroll1`) proofs have the same property. Each payment in a run stays open to its sender until the payee secures it, and the payroll check still passes after a payment is moved back. Every result from `POST /api/v1/proofs/verify` and `gloam_verify_proof` now carries `final: false` and a one-line `finality` that says so, and the payroll check's text says it too. In the app, a payee is told when a payment is moved back before it was secured, and the app no longer makes a payment proof for one that was spent before it was secured. The docs now say to accept a payment only once it shows as secured in your own balance. Credit: Mylifechangefast.

### A swap's refund could wait behind a lowered deposit limit (1 December 2026, Low)

- **Affected:** private swaps on Robinhood Chain and Tempo, through routers with no exit. Only a swap whose unshield was sent on its own, and only while its asset's deposit limit was too low for the refund. No funds could be taken, and nothing could be lost.
- **What went wrong:** a swap's refund note is a deposit, so it needs room under the vault's limit for the asset. The vault's owner (the team's 2-of-3 Safe, through the owner guard) can lower a limit at once, while raising it waits on a 3-day timelock. A refund that didn't fit waited at the swap's escrow until the limit had room again. The app and the SDK checked that a refund fits before making a swap, but the relay did not, so a caller going to the API directly could start a swap whose refund already didn't fit.
- **Fixed:** the relay now sends a new swap or name claim only while its refund note fits the vault's limit as it stands, counted after the note has left. A limit lowered after a swap is sent can still hold its refund. The app shows that refund as held and lands it once there is room. The next routers, not live yet, add an exit for that case.
- **What to do:** nothing. A held refund lands by itself once the vault has room.
- **Credit:** Mylifechangefast.

### A gloam-cashout payment could match another open quote (16 November 2026, Medium)

- **Affected:** `@gloamtrade/sdk` 0.6.0 to 0.7.0, for gateways that take x402 `gloam-cashout` payments with `verifyGloamCashout` and keep more than one quote open to the same `payTo`. No gateway run by Gloam uses the scheme, and no funds in Gloam's vaults were at risk.
- **What went wrong:** a cash out pays the quote's `payTo` exactly G, the price grossed up for the vault's fee plus a tag. The docs said a tag unique per quote made G point at one quote, but two open quotes with different prices or fee rates could share the same G. Whoever held the other quote could present the real payer's cash out first and be served, and the real payer was then refused as a replay.
- **Fixed in:** `@gloamtrade/sdk` **0.7.1**. `reserveCashoutGross` picks a tag whose G no other open quote to that `payTo` holds, through the gateway store's atomic reserve, and `verifyGloamCashout` refuses a cash out that matches more than one open quote when given the store's open quote ids.
- **What to do:** gateways, upgrade (`npm i @gloamtrade/sdk@^0.7.1`), allocate quotes with `reserveCashoutGross`, and pass `openQuoteIds` to `verifyGloamCashout`.
- **Credit:** Hey Research Lab ([@HeyResearch](https://x.com/HeyResearch)).

### Payment receipts from testnets accepted as real (14 November 2026, Low)

- **Affected:** `@gloamtrade/sdk <= 0.7.0`, for anyone who checks payment receipts with `checkPaymentReceipt` and accepts receipts from more than one chain. No funds in Gloam's vaults were at risk, and gloam.trade and the Gloam API do not use this check.
- **What went wrong:** `checkPaymentReceipt` returned `ok: true` for a receipt from any Gloam network, testnets included, and its result did not say which. Base Sepolia and Ethereum Sepolia run the mainnet vault address and the final keys, and the Robinhood Chain and Tempo testnets run development keys, so a checker that built its chain client from the receipt's own chain id could credit free or made-up test value as a real payment.
- **Fixed in:** `@gloamtrade/sdk` **0.7.1** (and `@gloamtrade/mcp` **0.9.1**, built with it). The `vault` check fails on a testnet chain unless the caller passes `allowTestnet: true`, and the result carries `network` and `testnet`.
- **What to do:** upgrade (`npm i @gloamtrade/sdk@^0.7.1`) and build your chain client from the chains you accept, not from `record.chainId`.
- **Credit:** 1nc0gn170 | Rektproof Security ([@1nc0gSec](https://x.com/1nc0gSec)).

### x402 payments not bound to their payee (10 November 2026, Medium)

- **Affected:** `@gloamtrade/sdk <= 0.6.0` and `@gloamtrade/mcp <= 0.8.0`, for anyone who sells over x402 with them (`settleGloamPayment`, `verifyGloamPayment`, or the MCP server's `gloam_verify_payment`).
- **What went wrong:** a payment made with the app or `buildPrivatePaymentWithReceipt` posts a sealed ticket on the public payment board so the payee can find it. That ticket has the same form as an x402 payment note, and these versions checked only the note, so anyone could copy a ticket into an `X-PAYMENT` header and be served without paying. A malformed binding was not refused either.
- **Fixed in:** `@gloamtrade/sdk` **0.7.0** and `@gloamtrade/mcp` **0.9.0**. A payment now carries a binding, an HMAC keyed by the payment note's secret over the chain, the pool, the payee's receive tag and the commitment, that only the payer and the payee can make. Sellers refuse a payment with no binding or a wrong one.
- **What to do:** sellers, upgrade (`npm i @gloamtrade/sdk@^0.7.0`, or run `@gloamtrade/mcp@0.9.0`) and serve only after `settleGloamPayment`. Payers, upgrade too (GAME agents: `@gloamtrade/game-plugin-gloam` 0.3.0): older payers send no binding, and their payments are refused by default. A seller that must still serve them can set `allowUnbound: true` (SDK) or `GLOAM_X402_ALLOW_UNBOUND=1` (MCP), accepting that a copied ticket passes then too.
- **Credit:** an independent researcher.

## Acknowledgments

With thanks to the researchers who have reported issues responsibly.

- **An independent researcher:** SSRF in the MCP server's `gloam_fetch_paid`. The private-address guard classified an IPv4-in-IPv6 address by its text, so an IPv4-mapped address written in hex (e.g. `::ffff:7f00:1`), long form, NAT64 (`64:ff9b::/96`) or 6to4 (`2002::/16`) slipped past it and could reach loopback or cloud-metadata services on a self-hosted server. Affected `@gloamtrade/mcp <= 0.3.0`; fixed in **0.3.1** (classify by the address bytes), with the resolved IP pinned in the connector against DNS rebinding in **0.3.2**, and credential and payment headers dropped on cross-origin redirects in **0.3.3**.
- **An independent researcher:** x402 payments not bound to their payee, so a sealed ticket copied from the public payment board passed as a payment. Affected `@gloamtrade/sdk <= 0.6.0` and `@gloamtrade/mcp <= 0.8.0`; fixed in **0.7.0** and **0.9.0** ([advisory](#advisories)).
- **1nc0gn170 | Rektproof Security ([@1nc0gSec](https://x.com/1nc0gSec)):** `checkPaymentReceipt` accepted receipts from Gloam testnets as real payments, with no testnet signal. Affected `@gloamtrade/sdk <= 0.7.0`; fixed in **0.7.1** ([advisory](#advisories)).
- **Hey Research Lab ([@HeyResearch](https://x.com/HeyResearch), GitHub [hey-research-lab](https://github.com/hey-research-lab)):** eight private reports since October, from ENS resolution per chain and proof-of-funds privacy to relay budgets, recovery and the `gloam-cashout` quote collision fixed in **0.7.1**. Their advisories are published on the repository's [Security](https://github.com/gloamtrade/gloam/security/advisories) tab.
- **ashev33** (GitHub [wiwi2204](https://github.com/wiwi2204)): a review of the swap routers, the relay, partner accounting and the API. Fixed from it in #223: a partner count is taken back when its transaction reverts, vote holder records are kept only for real holders or voters, admin routes check the request's origin, and rate limits read the client IP from Vercel's edge headers first.
- **mehmet484 ([GitHub](https://github.com/cezo484)):** a `ShieldPoolPoseidon` pool could end setup with deposit limits off and no way to switch them on later. No live vault was affected: every mainnet vault runs `ShieldPoolPayments` with limits on. Fixed in source on 16 November 2026: the pool now refuses to end setup without limits, and the deploy scripts turn them on first. The same report noted that posts made straight to the payment-message board skip the relay's caps, now covered in the threat model.
- **Wiru Wiranto** (GitHub [wiranto007](https://github.com/wiranto007)): the Solana relay paid rent for several token accounts in one sponsored transaction but counted it once, so its SOL could be drained in small steps. Low severity, no user funds at risk. Fixed in #447 on 24 November 2026: a sponsored transaction may create one token account only, the cash out's own destination under a listed mint and its token program, and the daily limits are charged only after the transaction simulates.

The Kann Audits report and its scope: [gloam.trade/security](https://gloam.trade/security). Past reviews and their findings: [`contracts/audit/REMEDIATION.md`](./contracts/audit/REMEDIATION.md).
