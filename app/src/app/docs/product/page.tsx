import type { Metadata } from "next";
import Link from "next/link";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { FlowDiagram } from "@/components/docs/FlowDiagram";
import { mainnetPool } from "@/lib/mainnet";
import { ELYSIUM, ELYSIUM_FLAG, ELYSIUM_LIVE_SINCE } from "@/lib/elysium";
import { BNB, BNB_LIVE_SINCE } from "@/lib/bnb";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { SHOW_TESTNETS } from "@/lib/showTestnets";
import { PQ_BORN_NAMES, PQ_EVERY_MOVED, PQ_MAINNET, PQ_MOVED_NAMES } from "@/lib/proofSystemCopy";
import { pqSwapsLiveAnywhere, swapNewestLive, swapPqLive, swapsPausedForMove } from "@/lib/vaultSwap";

/** Base and Ethereum mainnet show as live once their pools are in (lib/mainnet.ts). */
const BASE_LIVE = mainnetPool(8453) !== null;
const ETHEREUM_LIVE = mainnetPool(1) !== null;
const LATER = [BASE_LIVE ? "Base" : null, ETHEREUM_LIVE ? "Ethereum" : null].filter(Boolean).join(" and ");
/** " and final keys" until the mainnet vaults moved to post-quantum proofs (lib/proofSystemCopy). */
const KEYS = PQ_MAINNET ? "" : " and final keys";

export const metadata: Metadata = {
  title: "What ships when",
  description:
    "Gloam product status: what is live on mainnet and testnet, what is next, what we will not fake.",
};

export default function DocsProductPage() {
  return (
    <DocsLayout
      title="What ships when"
      lede="Status board for the product. Updated as features actually land."
      glance={[
        { label: "App", value: "gloam.trade/app" },
        { label: "Docs", value: "/docs" },
        { label: "Paper", value: "/whitepaper" },
        { label: "X", value: "@gloamtrade" },
      ]}
      quickLinks={[
        { href: "/app", label: "Open the app" },
        { href: "/whitepaper", label: "Whitepaper" },
        { href: "https://x.com/gloamtrade", label: "@gloamtrade" },
      ]}
    >
      <h2>Where things live</h2>
      <ul>
        <li>
          <strong>Marketing</strong>, gloam.trade
        </li>
        <li>
          <strong>App</strong>, gloam.trade/app
        </li>
        <li>
          <strong>Docs</strong>, gloam.trade/docs
        </li>
        <li>
          <strong>Networks</strong>, {" "}
          <Link href="/docs/chain">gloam.trade/docs/chain</Link>
        </li>
        {SHOW_TESTNETS && (
          <li>
            <strong>Practice on testnet</strong>, {" "}
            <Link href="/docs/testnet">gloam.trade/docs/testnet</Link>
          </li>
        )}
        <li>
          <strong>Whitepaper</strong>, gloam.trade/whitepaper
        </li>
      </ul>

      <h2>Status (honest)</h2>
      <FlowDiagram
        title="Ship board"
        steps={[
          {
            n: "●",
            title: "Mainnet",
            body: `Live on Robinhood Chain and Tempo since 21 October 2026, 13:00 UTC${LATER ? `, and on ${LATER} since 26 October 2026` : ""}${ELYSIUM ? `, and on Elysium since ${ELYSIUM_LIVE_SINCE}` : ""}${BNB ? `, and on BNB Chain since ${BNB_LIVE_SINCE}` : ""}, ${PQ_MAINNET ? "on the same vault design, with post-quantum proofs since 9 December 2026," : "on the same vault, the final ceremony keys"} and deposit limits. Direct deposits and private payments are free; a cash out costs ${CASH_OUT_FEE_PERCENT}.`,
          },
          {
            n: "●",
            title: "Public path",
            body: "Connect, portfolio, send ETH and every listed token from your wallet. Faucet stocks and markets on testnet.",
          },
          {
            n: "●",
            title: "Shield",
            body: `Mainnet: USDG, $GLOAM, PONS, CASHCAT, ETH, AI and ORBIO on Robinhood Chain; USDC.e, pathUSD, USDT0 and OUSD on Tempo${BASE_LIVE ? "; USDC, EURC, USDT and ETH on Base" : ""}${ETHEREUM_LIVE ? "; USDC, USDT, USDG, PYUSD, EURC and ETH on Ethereum" : ""}${ELYSIUM ? "; USDC, HYPE, KNTQ and CLOAK on Elysium" : ""}${BNB ? "; USDT, USDC, BNB and BDX on BNB Chain" : ""}, under deposit limits.${SHOW_TESTNETS ? " Testnet: also test ETH and Robinhood Chain stock tokens." : ""}`,
          },
          {
            n: "●",
            title: "Private send",
            body: "Pay someone inside the vault. Share a receive tag or payment ticket (optional passphrase lock).",
          },
          {
            n: "●",
            title: "Cash out",
            body: "Withdraw to your open wallet with a real browser proof.",
          },
          {
            n: "●",
            title: "Stock tokens, privately",
            body: "Hold and send Robinhood Chain stock tokens (TSLA, AMZN, PLTR, NFLX, AMD on testnet) from your private balance today.",
          },
          swapsPausedForMove()
            ? {
                n: "!",
                title: "Private swaps (paused)",
                body: "Paused while balances move to the post-quantum vaults: the earlier swap routers are bound to the original vaults, and the new ones, bound to the post-quantum vaults, are deployed and not open for new swaps yet. A swap goes from your private balance in one relayed transaction. Who swapped stays private; the amounts are public.",
              }
            : {
                n: "●",
                title: "Private swaps",
                body: `Mainnet on Robinhood Chain (USDG, $GLOAM, PONS, CASHCAT, ${pqSwapsLiveAnywhere() ? "ETH, " : ""}WETH, stock tokens and more) and Tempo (its stablecoins). Swap from your private balance ${pqSwapsLiveAnywhere() ? "through the Gloam relay, on the post-quantum vaults" : "in one relayed transaction"}. Who swapped stays private; the amounts are public.`,
              },
          {
            n: "●",
            title: "Vault trade adapter (testnet)",
            body: "From vault: cash out → public DEX swap → re-shield. Hold private; swap edge still public.",
          },
          {
            n: "●",
            title: "Private payroll + relay",
            body: "Upload a list and pay everyone from your private balance. The Gloam relay keeps your wallet off the record.",
          },
          {
            n: "●",
            title: "Scheduled payroll + payment requests",
            body: "Save a pay list as a schedule with a cap per run; Gloam reminds you on payday and runs it in one click. Request links fill in what to pay you.",
          },
          {
            n: "●",
            title: "Proof of funds + proof of payment",
            body: "Two new circuits: prove you hold at least an amount, or that you were paid, for one named verifier, checked in the browser against the live vault.",
          },
          {
            n: "●",
            title: "Agent limits + transparency",
            body: "Agents spend only inside the owner's caps, payees and expiry. A public page shows what anyone can see about the vault.",
          },
          {
            n: "!",
            title: "Sealed trade (retired)",
            body: "The first private trade design stays off on every network. The mainnet vaults have no sealed swap code. Private swaps replaced it.",
          },
          {
            n: "●",
            title: "Vault review",
            body: `Reviewed internally before launch, with no Critical or High findings open on 20 October. Kann Audits then reviewed the vault contracts (report, 1 November 2026) and found no Critical, High or Medium issues. The swap routers, circuits, app and relay were not part of it${PQ_MAINNET ? ", nor were the post-quantum verifiers and move routers" : ""}.`,
          },
          {
            n: "●",
            title: "Owner guards",
            body: `A VaultOwnerGuard holds each mainnet vault${PQ_MAINNET ? ", original and post-quantum alike" : ""}, so its proof checkers and its owner can never change. The Gloam Owner Safe, 2 of 3, runs the guards${ELYSIUM ? "; on Elysium the owner wallet does" : ""}.`,
          },
          {
            n: BASE_LIVE && ETHEREUM_LIVE ? "●" : "○",
            title: "Base and Ethereum",
            body: `The mainnet vault${KEYS}, on Base and Ethereum. Their testnets, Base Sepolia (since 24 October) and Ethereum Sepolia (since 25 October), are live.${BASE_LIVE && ETHEREUM_LIVE ? " Base and Ethereum mainnet are live too." : LATER ? ` ${LATER} mainnet is live too; the other is next.` : " Base and Ethereum mainnet are next."}`,
          },
          // Elysium, only while NEXT_PUBLIC_ELYSIUM_ENABLED is on: coming until its values are in, then live.
          ...(ELYSIUM_FLAG
            ? [
                {
                  n: ELYSIUM ? "●" : "○",
                  title: "Elysium",
                  body: ELYSIUM
                    ? `The mainnet vault${KEYS} on Elysium, live since ${ELYSIUM_LIVE_SINCE}: USDC, HYPE, KNTQ and CLOAK, gas in HYPE, and money brought over from other chains. ${swapNewestLive(99901) ? "Private swaps between HYPE, USDC and KNTQ, on Uniswap v4." : "Private swaps are not on Elysium yet."}`
                    : `Coming: the mainnet vault${KEYS} on Elysium, USDC first, gas in HYPE.`,
                },
              ]
            : []),
          // BNB Chain, only while it is on (lib/bnb): never "coming" before that.
          ...(BNB
            ? [
                {
                  n: "●",
                  title: "BNB Chain",
                  body: `The mainnet vault${KEYS} on BNB Chain, live since ${BNB_LIVE_SINCE}: USDT, USDC, BNB and BDX, gas in BNB. ${swapPqLive(56) ? "Private swaps between USDT, USDC and BNB, on Uniswap v4." : "Private swaps are not on BNB Chain yet."}`,
                },
              ]
            : []),
          // The post-quantum vaults, once a mainnet moved (lib/pqVaults).
          ...(PQ_MAINNET
            ? [
                {
                  n: "●",
                  title: "Post-quantum vaults",
                  body: `Since 9 December 2026, a new vault on ${PQ_EVERY_MOVED ? (PQ_BORN_NAMES ? "every EVM mainnet live then" : "every EVM mainnet") : PQ_MOVED_NAMES} checks hash-based proofs, with no trusted setup. New deposits go there. Money added before stays in the old vault, on the ceremony's final keys, until its owner moves it in one transaction.${PQ_BORN_NAMES ? ` ${PQ_BORN_NAMES} launched on a post-quantum vault from the start, with no old vault.` : ""}`,
                },
              ]
            : []),
        ]}
      />

      <h2>Rules we will not break</h2>
      <ul>
        <li>No fake “private success” screens</li>
        <li>No claims past what the contracts actually do</li>
        <li>
          Mainnet never on development keys, always under deposit limits, and
          with what is still ahead said plainly
        </li>
      </ul>

      <p>
        Open the app: <AppLink href="/app">/app</AppLink> ·{" "}
        <Link href="/docs/production">Production gate</Link> ·{" "}
        <Link href="/docs/private-swaps">Private swaps</Link> ·{" "}
        <Link href="/docs/compare">How Gloam compares</Link>. Follow{" "}
        <a href="https://x.com/gloamtrade" target="_blank" rel="noreferrer">
          @gloamtrade
        </a>{" "}
        for release notes.
      </p>
    </DocsLayout>
  );
}
