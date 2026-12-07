# Changelog

## 0.7.0 (3 December 2026)

- **Post-quantum recipients.** A charge's recipient may be a `gloamr2.…` tag (ML-KEM-768 and P-256). The server settles a charge to its own tag or to the old `gloamr1.…` form of the same key, and refuses any other tag.
- Depends on `@gloamtrade/sdk` 0.12.0.

## 0.6.1 (30 November 2026)

Fixes from Gloam's 30 November review. In each case before, a payer could pay and not be served, or a route could be paid on another route's terms; none let anyone be served without paying.

- **A sweep that confirms after its challenge expired is served.** The expiry check now runs after this payment's own sweep record is looked up, as the MCP's MPP check already did: a payment whose sweep was sent under this challenge is served when it lands, even if the challenge ran out meanwhile.
- **One lagging node no longer cancels a sweep that landed.** A note read as spent with the payee's fresh note not seen yet is treated as still landing for `SWEEP_LAND_GRACE_MS` (10 minutes) unless the sweep's own receipt shows it reverted; only after that is it taken as someone else's spend. A sweep's successful receipt alone still never settles it (GHSA-p2wm).
- **Route binding:** the terms a credential must match include the route's `supportedModes` and `externalId`, so a credential issued for another route at the same price is refused before anything is sent.
- **Per-route decimals (mppx adapter):** a route that names another currency is priced in that asset's own decimals when the SDK knows it, never in the default asset's.

## 0.6.0 (19 November 2026)

- **BNB Chain mainnet:** `"bnb-mainnet"` (chain `56`, gas in BNB), live since 19 November 2026, with USDT and USDC (18 decimals each), BNB and BDX. It is refused by name with an SDK that has no pool for it.
- Decimals come from each network's own asset list. A `decimals` that disagrees with a listed asset is refused rather than used, and an unknown chain no longer falls back silently to PathUSD.
- Pin a client's spending cap to its token and chain (`currencies` and `chainIds`): on BNB Chain the base units of 0.05 USDT would otherwise also read as 0.05 BNB. With both set, `assertPayable` refuses a charge in BNB or BDX (now tested), and Gloam's pay snippet sets both.
- Depends on `@gloamtrade/sdk` `^0.8.0`.

## 0.5.0 (10 November 2026)

- Depends on `@gloamtrade/sdk` `^0.7.0`. 0.4.1 was published pinned to SDK 0.5.1 exactly, so it never picked up SDK fixes; this release takes every 0.7.x patch.
- SDK 0.7.0 binds x402 payments to their payee. An MPP credential already carries its own binding to the challenge, keyed by the same note secret and checked in validate, so settle passes `allowUnbound` for the x402 check.
- **Elysium mainnet:** `"elysium-mainnet"` (USDC only, gas in HYPE). `"elysium"` (Elysium testnet) is refused until its pool is in.
- `gloamChargeChainFromClient` takes the SDK's tree sync options and `warm()`, so a server keeps the pool tree instead of rebuilding it for every charge. Validate runs its pull-mode reads in parallel.
