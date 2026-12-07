import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { AppLink } from "@/components/AppLink";
import { ArticleLayout } from "@/components/blog/ArticleLayout";
import { ArrowUpRight } from "@/components/ui/ArrowUpRight";

const title = "Gloam is live on Starknet";
const description =
  "Private payments, payroll and claim links on Starknet, built on STRK20. A Gloam payment hides who paid, who got paid and how much.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/blog/live-on-starknet" },
  authors: [{ name: "Duke", url: "https://x.com/dukedotsol" }],
  openGraph: {
    title,
    description,
    url: "/blog/live-on-starknet",
    siteName: "Gloam",
    type: "article",
    publishedTime: "2026-12-01",
    authors: ["https://x.com/dukedotsol"],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    site: "@gloamtrade",
    creator: "@dukedotsol",
  },
};

const GLANCE = [
  { k: "Network", v: "Starknet mainnet" },
  { k: "Asset", v: "USDC" },
  { k: "Built on", v: "STRK20" },
  { k: "For", v: "People and teams" },
];

/** Shown once Starknet is on (NEXT_PUBLIC_STARKNET_ENABLED), like the rest of Starknet's copy. */
export default function LiveOnStarknetPost() {
  if (!STARKNET_ENABLED) notFound();
  return (
    <ArticleLayout
      slug="live-on-starknet"
      lede={
        <p>
          Your salary, what you pay your suppliers and how much you keep should not be public
          just because the money is on chain. Today Gloam is live on Starknet: private payments,
          payroll and claim links for people and teams, built on STRK20, Starknet&apos;s privacy
          standard.
        </p>
      }
      facts={GLANCE}
      actions={
        <>
          <AppLink href="/app" className="btn btn-ink">
            Open the app
          </AppLink>
          <a href="https://x.com/gloamtrade" target="_blank" rel="noreferrer" className="btn btn-quiet">
            Follow @gloamtrade <ArrowUpRight />
          </a>
        </>
      }
    >
      <h2>What you can do today</h2>
      <p>
        Pick Starknet in the network menu and Gloam works the way it does on every other network.
        Open your private account with the wallet you already use, then bring USDC in from 18
        chains, or add it from your Starknet account. Pay another Gloam account privately, run
        payroll for your whole team, send a claim link to someone who is not on Gloam yet, ask
        for a payment with a request link, and cash out to any Starknet address or to 13 other
        chains when you want the money public again.
      </p>
      <p>
        You never need STRK. Gloam&apos;s relay sends every transaction and pays the network fee,
        and Gloam takes a small fee in USDC on each private move.
      </p>

      <h2>What stays private</h2>
      <p>
        On Starknet, a Gloam payment hides who paid, who got paid and how much. Payroll works the
        same way, so nobody can work out what your team earns from the chain.
      </p>
      <p>
        We say plainly what is visible too. The first payment to someone opens a private channel
        to them, which shows their private account, never who paid or how much. Adding money
        shows your account and the amount, and a cash out shows where it went and how much.
      </p>

      <h2>Built on STRK20</h2>
      <p>
        STRK20 is Starknet&apos;s privacy standard: private balances in a shared pool, where every
        move is checked by a STARK proof. Proofs are made by Starkscan&apos;s proving service
        rather than on your device, and deposits are screened by Starknet. When an account opens,
        its viewing key is stored encrypted to the pool&apos;s auditor key, so an authorized
        auditor can look at it on a lawful request. That key can never spend.
      </p>
      <p>
        Gloam adds the parts that make it usable every day: a private account derived from your
        own wallet, so there is nothing new to back up; a relay that pays every network fee;
        payroll, claim links, requests and cash out; and bringing money in from other chains.
        Starknet support in the Gloam SDK and MCP is built and ships with their next release, so
        agents can do the same.
      </p>

      <h2>Self-custodial</h2>
      <p>
        Your private account comes from your own wallet&apos;s signature. Gloam never holds your
        keys or your money, and you can cash out at any time.
      </p>

      <p>
        Try it in <AppLink href="/app">the app</AppLink>, read{" "}
        <Link href="/docs/starknet">how Gloam works on Starknet</Link>, or see{" "}
        <Link href="/docs/chain">how each network works</Link>.
      </p>
    </ArticleLayout>
  );
}
