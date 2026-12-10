import type { Metadata } from "next";
import Link from "next/link";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { PoolPicture } from "@/components/docs/FlowDiagram";
import { joinNames, liveMainnetNames, mainnetPool } from "@/lib/mainnet";
import { ELYSIUM_ENABLED } from "@/lib/elysium";
import { BNB_ENABLED } from "@/lib/bnb";
import { ARC_ENABLED } from "@/lib/arc";
import { liveSwapMainnets, swapsPausedForMove } from "@/lib/vaultSwap";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { SHOW_TESTNETS } from "@/lib/showTestnets";
import { FINAL_KEY_TESTNET_NAMES, MAINNET_PROOFS_SENTENCE, agree, OLD_VAULTS_SENTENCE, PQ_MAINNET, PQ_TESTNET_NAMES } from "@/lib/proofSystemCopy";
import { RINGS_PRIVACY_NOTE, SOLANA_NAME, SOLANA_RINGS_ENABLED, ringsAssets } from "@/lib/solanaRings/config";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { STARKNET_DOCS_NAME, STARKNET_DOCS_NOTE } from "./starknet/starknetDocs";

/** The mainnets with a pool in, as words: "Robinhood Chain and Tempo" until Base and Ethereum are in. */
const MAINNETS = liveMainnetNames();
const BASE_LIVE = mainnetPool(8453) !== null;
const ETHEREUM_LIVE = mainnetPool(1) !== null;
/** The mainnets still to come: "Base and Ethereum" until their pools are in. */
const NEXT_MAINNETS = [BASE_LIVE ? null : "Base", ETHEREUM_LIVE ? null : "Ethereum"].filter(Boolean).join(" and ");

export const metadata: Metadata = {
  title: "Docs",
  description:
    `Gloam docs: private money on public chains, on ${MAINNETS}, explained simply. Private balances, payments, payroll, on mainnet and on testnet.`,
};

export default function DocsOverviewPage() {
  return (
    <DocsLayout
      title="Docs"
      lede="Private money on public chains, explained without the jargon wall. Start here."
    >
      <h2 id="what">What is Gloam?</h2>
      <p>
        Stablecoins are becoming how businesses and AI agents pay each other,
        and every one of those payments is public. Gloam makes them private,
        and lets the payer prove exactly what someone needs to see. Private by
        default, provable on demand.
      </p>
      <p>
        It runs on <strong>{MAINNETS}</strong> mainnet, and on four testnets:
        Robinhood Chain testnet, Tempo Moderato, Base Sepolia and Ethereum
        Sepolia. You
        add money to a shared vault, pay privately inside it, and cash out
        with a real proof. Proofs are made on your device, and nobody
        else holds a key. See{" "}
        <Link href="/docs/compare">how Gloam compares</Link>.
      </p>
      {SOLANA_RINGS_ENABLED && (
        <p>
          Gloam is on <strong>{SOLANA_NAME}</strong> too, through Helius Privacy
          Rings. {RINGS_PRIVACY_NOTE} See <Link href="/docs/chain#solana">{SOLANA_NAME}</Link>.
        </p>
      )}
      {STARKNET_ENABLED && (
        <p>
          Gloam is on <strong>{STARKNET_DOCS_NAME}</strong> too, through
          Starknet&apos;s own privacy pool. {STARKNET_DOCS_NOTE} See{" "}
          <Link href="/docs/starknet">{STARKNET_DOCS_NAME}</Link>.
        </p>
      )}
      <p>
        Mainnet is <strong>live</strong>.{" "}
        {PQ_MAINNET ? (
          <>
            {MAINNET_PROOFS_SENTENCE} {OLD_VAULTS_SENTENCE} Deposit limits cap what goes in.
          </>
        ) : (
          <>
            It uses the final keys from a 13-contributor trusted setup, and deposit
            limits cap what goes in.
          </>
        )}{" "}
        The code was reviewed internally before
        launch, and Kann Audits has since reviewed the vault contracts (
        <Link href="/security">report, 1 November 2026</Link>) and found no Critical, High or Medium issues
        {PQ_MAINNET ? "; the post-quantum verifiers came later and were not part of it" : ""}. Deposits and private payments are
        free, and cashing out costs {CASH_OUT_FEE_PERCENT}. The Robinhood Chain and Tempo
        testnets keep <strong>development proving keys</strong>
        {PQ_TESTNET_NAMES ? <>; {PQ_TESTNET_NAMES} {agree(PQ_TESTNET_NAMES, "checks", "check")} post-quantum proofs like mainnet</> : null}
        {FINAL_KEY_TESTNET_NAMES ? <>; {FINAL_KEY_TESTNET_NAMES} {agree(FINAL_KEY_TESTNET_NAMES, "runs", "run")} the final keys</> : null}. Details: <Link href="/docs/chain">Networks</Link>.
      </p>

      <PoolPicture title="One picture" />

      <h2 id="try">Try it (2 minutes)</h2>
      {/* the testnet guide only while people see the testnets (lib/showTestnets) */}
      {SHOW_TESTNETS && (
        <p>
          Want to test it on testnet first? Follow the{" "}
          <Link href="/docs/testnet">
            <strong>testnet guide</strong>
          </Link>
          .
        </p>
      )}
      <ol>
        <li>
          Open <AppLink href="/app">/app</AppLink>, connect a wallet, and pick a
          network: {SHOW_TESTNETS ? <>a mainnet ({MAINNETS}), or a testnet to try it first.</> : <>{MAINNETS}.</>}
        </li>
        <li>
          <AppLink href="/app/vault?tab=shield">Add privately</AppLink>: move a
          small amount from your wallet into your private balance.
        </li>
        <li>
          <AppLink href="/app/vault?tab=move">Pay privately</AppLink> to a Gloam
          address, or <AppLink href="/app/vault?tab=move&mode=cashout">cash out</AppLink>{" "}
          to any wallet. A proof made in your browser settles it, and a private
          payment&apos;s amount never shows.
        </li>
      </ol>

      <h2 id="works">What works today</h2>
      <ul>
        <li>Connect wallet, portfolio, markets</li>
        <li>
          Mainnet on {MAINNETS}, with {PQ_MAINNET ? "post-quantum proofs" : "the final ceremony keys"} and deposit
          limits
        </li>
        <li>
          Send public balances: ETH{ELYSIUM_ENABLED ? " (HYPE on Elysium)" : ""}
          {BNB_ENABLED ? " (BNB on BNB Chain)" : ""}
          {ARC_ENABLED ? " (USDC on Arc)" : ""} and every token listed on the network
        </li>
        <li>
          Add privately:{" "}
          {[
            "USDG, $GLOAM, PONS, CASHCAT, ETH, AI and ORBIO on Robinhood Chain mainnet",
            "USDC.e, pathUSD, USDT0 and OUSD on Tempo mainnet",
            BASE_LIVE && "USDC, EURC, USDT and ETH on Base mainnet",
            ETHEREUM_LIVE && "USDC, USDT, USDG, PYUSD, EURC and ETH on Ethereum mainnet",
            ELYSIUM_ENABLED && "USDC, HYPE, KNTQ and CLOAK on Elysium mainnet",
            BNB_ENABLED && "USDT, USDC, BNB and BDX on BNB Chain mainnet",
            ARC_ENABLED && "USDC on Arc mainnet",
            SHOW_TESTNETS && "test ETH, stock tokens and stablecoins on the testnets",
          ]
            .filter(Boolean)
            .join("; ")}
        </li>
        <li>
          Pay privately to a Gloam address, or by claim link with an optional
          passphrase
        </li>
        {SOLANA_RINGS_ENABLED && (
          <li>
            <AppLink href="/app/solana">{SOLANA_NAME}</AppLink>: add, pay, run payroll
            and cash out {joinNames(ringsAssets().map((a) => a.symbol))}, with the
            token and the amount of each private payment hidden
          </li>
        )}
        {STARKNET_ENABLED && (
          <li>
            <Link href="/docs/starknet">{STARKNET_DOCS_NAME}</Link>: add, pay, run payroll,
            send claim links and payment requests, and cash out USDC. Over a channel already open a payment
            hides both sides and the amount; the first payment to someone shows their
            private account
          </li>
        )}
        <li>Cash out to any wallet, with a real proof made in your browser</li>
        {!swapsPausedForMove() && (
          <li>
            <Link href="/docs/private-swaps">Private swaps</Link> on {liveSwapMainnets()}{" "}
            mainnet: swap from your private balance, with who swapped kept
            private and the amounts public
          </li>
        )}
        <li>
          Proofs anyone can check at <Link href="/verify">/verify</Link>, in
          their own browser
        </li>
        <li>
          <Link href="/docs/proofs">Proof of funds and proof of payment</Link>:
          show you hold at least an amount, or that you were paid, without
          showing your balance
        </li>
        <li>
          <Link href="/docs/payroll">Private payroll</Link>: upload a list and
          pay everyone from your private balance, once or on a{" "}
          <Link href="/docs/payroll#schedules">schedule</Link> with a cap per run
        </li>
        <li>Payment requests: a link or QR that fills in what to pay you</li>
        <li>
          <Link href="/transparency">Transparency</Link>: what anyone can see
          about the vault, live from the chain
        </li>
        <li>
          <Link href="/docs/agents">Agent spending limits</Link> in the MCP
          server: caps per payment and per day, allowed payees, expiry
        </li>
        <li>The Gloam relay, which keeps your wallet off the record</li>
        <li>A backup of your private balance (with an optional passphrase) in Settings</li>
      </ul>

      <h2 id="not-yet">What does not work yet</h2>
      <ul>
        {swapsPausedForMove() ? (
          <li>
            <Link href="/docs/private-swaps">Private swaps</Link>: paused while
            balances move to the post-quantum vaults. The swap routers run
            through the original vaults, and new ones come later
          </li>
        ) : (
          <li>Private swaps on the testnets (they are on mainnet only)</li>
        )}
        <li>
          <Link href="/docs/data">On-chain price oracles</Link> (no Chainlink /
          Pyth / RedStone wired)
        </li>
        {NEXT_MAINNETS ? <li>{NEXT_MAINNETS} mainnet, next (their testnets are live)</li> : null}
      </ul>

      <h2 id="read-next">Read next</h2>
      <ul>
        <li>
          <Link href="/docs/chain">Networks: mainnet and testnet</Link>
        </li>
        {SHOW_TESTNETS && (
          <li>
            <Link href="/docs/testnet">Practice on testnet</Link>
          </li>
        )}
        <li>
          <Link href="/docs/encryption">How shield works</Link>
        </li>
        <li>
          <Link href="/docs/product">What ships when</Link>
        </li>
        <li>
          <Link href="/docs/privacy-model">What stays private vs public</Link>
        </li>
        <li>
          <Link href="/docs/compare">How Gloam compares</Link>
        </li>
        <li>
          <Link href="/docs/production">Production gate</Link>
        </li>
        <li>
          <Link href="/docs/private-swaps">Private swaps</Link>
        </li>
        <li>
          <Link href="/docs/data">Prices, data &amp; oracles</Link>
        </li>
        <li>
          <Link href="/whitepaper">Whitepaper</Link>
        </li>
      </ul>
    </DocsLayout>
  );
}
