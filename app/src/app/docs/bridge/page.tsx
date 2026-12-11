import type { Metadata } from "next";
import { ELYSIUM_ENABLED } from "@/lib/elysium";
import { BNB_ENABLED } from "@/lib/bnb";
import { ARC_ENABLED } from "@/lib/arc";
import Link from "next/link";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { BRIDGE_MAX_USD, BRIDGE_MIN_USD, ETHEREUM_PRIVATE_MIN_USD, EXPENSIVE_ROUTE_MIN_USD, EXPENSIVE_ROUTE_SHARE } from "@/lib/bridge";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";

export const metadata: Metadata = {
  title: "Deposit from another chain",
  description:
    "Pay into Gloam from Bitcoin, Solana, Tron or 22 EVM chains through Relay. From a Solana or EVM wallet it lands straight in your private balance; from Bitcoin or an exchange it lands in your wallet first. Cash outs can land on another chain too.",
};

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;

/** "a, b and c" */
const listed = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
/** "a, b or c" */
const listedOr = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`);

/** What the bridge lands as on each chain that has one. */
const LANDS = listed([
  "USDG on Robinhood Chain",
  `USDC on Tempo, Base${ELYSIUM_ENABLED ? ", Ethereum and Elysium" : " and Ethereum"}`,
  ...(BNB_ENABLED ? ["USDT on BNB Chain"] : []),
  ...(ARC_ENABLED ? ["USDC on Arc"] : []),
]);

/** Where a cash out can leave for another chain (lib/cashOutCrossChain CROSS_CHAIN_SOURCES). */
const XCHAIN_FROM = listedOr(["Robinhood Chain", "Base", "Ethereum", ...(BNB_ENABLED ? ["BNB Chain"] : []), ...(ELYSIUM_ENABLED ? ["Elysium (USDC)"] : []), ...(ARC_ENABLED ? ["Arc"] : [])]);

export default function DocsBridgePage() {
  return (
    <DocsLayout
      title="Deposit from another chain"
      lede={`Pay in from the chain your money is already on. Gloam's bridge runs on Relay and lands your money as the vault's stablecoin: ${LANDS}.`}
      glance={[
        { label: "From", value: "Bitcoin, Solana, Tron, 22 EVM" },
        { label: "Lands as", value: BNB_ENABLED ? "USDG, USDC or USDT" : "USDG or USDC" },
        { label: "Per bridge", value: `${usd(BRIDGE_MIN_USD)} to ${usd(BRIDGE_MAX_USD)}` },
        { label: "Run by", value: "Relay" },
      ]}
    >
      <h2 id="one-step">Straight into your private balance</h2>
      <p>
        From a Solana wallet, or an EVM wallet on Ethereum, Base, Arbitrum, BNB
        Chain and 18 more, it takes one step. Leave{" "}
        <strong>Land in private balance</strong> on, confirm in your wallet, and
        Relay makes the private deposit for you when the money arrives. If that
        can&apos;t happen, Relay sends it to your wallet on the destination chain
        instead, and you add it privately from there.
      </p>
      <p>
        Landing straight in your private balance on Ethereum starts at{" "}
        {ETHEREUM_PRIVATE_MIN_USD} of the stablecoin: the deposit costs about $2
        in Ethereum gas. On the other networks it costs cents.
      </p>

      <h2 id="deposit-address">Bitcoin, Tron and exchanges</h2>
      <p>
        A deposit address can&apos;t make the private deposit itself, so these
        take two steps. You get a one-time address, send to it from any wallet
        or exchange, and the money arrives in your wallet on Robinhood Chain,
        {BNB_ENABLED ? " Tempo, Base, Ethereum or BNB Chain." : " Tempo, Base or Ethereum."} Bitcoin waits for its own confirmations first, usually 10 to 30
        minutes. Then you add it privately with one more tap.
      </p>
      <p>
        Paying to a deposit address from Bitcoin, Solana or Tron, you give a
        refund address up front. If the transfer fails, the money goes back
        there.
      </p>

      <h2 id="costs">What it costs</h2>
      <p>
        A deposit made directly from a wallet on the vault&apos;s own chain is
        free. Bringing money over from another chain isn&apos;t: Relay charges
        for the route, and Gloam can add a fee of its own, up to 1%, which shows
        on its own line when it does.
      </p>
      <p>
        Gloam doesn&apos;t route anything itself. Relay&apos;s solvers compete
        for each order, and before you send anything you see what you pay, what
        arrives, the least that will arrive, and every fee. If a fill would land
        under that minimum, it doesn&apos;t go through and you get refunded.
      </p>
      <p>
        Some routes cost more than others, often because of a small amount or a
        thin market on the chain you pay from. When a route would cost over{" "}
        {Math.round(EXPENSIVE_ROUTE_SHARE * 100)}% of what you pay (and at least{" "}
        {usd(EXPENSIVE_ROUTE_MIN_USD)}), the app says so before you send. A
        larger amount spreads the fixed fees, and another chain or token, or the
        stablecoin sent straight to your wallet, may cost less.
      </p>

      <h2 id="privacy">What is public</h2>
      <p>
        A bridge is public, like any deposit. The chain you pay from shows your
        wallet and the amount, and the vault shows the deposit. What you do with
        the money after it lands stays private. See{" "}
        <Link href="/docs/privacy-model">what stays private</Link>.
      </p>

      <h2 id="cash-out">Cash out to another chain</h2>
      <p>
        It works the other way too. On {XCHAIN_FROM}, a cash out can land as
        USDC on Base, Ethereum, Arbitrum or Solana, as USDT or USDC on BNB
        Chain{ARC_ENABLED ? ", as USDC on Arc" : ""}, or as USDC or USDG on X Layer, in one step, on any chain but
        the one it leaves. Under <strong>Lands on</strong>,
        pick the chain, then the address there. The vault pays a one-time Relay
        address for exactly the amount after the {CASH_OUT_FEE_PERCENT} cash-out
        fee, and Relay sends the stablecoin on.
      </p>
      <p>
        Before you confirm you see what arrives, the least that will arrive,
        Relay&apos;s fee and roughly how long it takes. Right before your proof
        is made, the app asks Relay once more and stops if the price got worse.
        If Relay can&apos;t deliver it, it sends the money back to your wallet
        on the chain you cashed out from. That refund is public.
      </p>
      <p>
        A cash out to another chain goes now and all at once. Cashing out later
        or in pieces stays on the same chain, and Tempo isn&apos;t a starting
        point yet. Like any cash out, the amount and where it goes are public,
        on both chains.
      </p>

      <h2 id="try">Try it</h2>
      <p>
        In the app, open <AppLink href="/app/vault?tab=shield">Add</AppLink> on a
        mainnet and pick the chain you&apos;re paying from. See also{" "}
        <Link href="/docs/private-swaps">private swaps</Link> and{" "}
        <Link href="/docs/chain#mainnet">networks</Link>.
      </p>
    </DocsLayout>
  );
}
