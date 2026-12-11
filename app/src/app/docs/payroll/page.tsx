import type { Metadata } from "next";
import Link from "next/link";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { FlowDiagram } from "@/components/docs/FlowDiagram";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { NAMES_PQ_ADDRESS } from "@/lib/gloamNames";
import { SHOW_TESTNETS } from "@/lib/showTestnets";
import { liveMainnetNames } from "@/lib/mainnet";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { PAYROLL_PROOF_MAX } from "@/lib/starknetPrivacy/payroll";
import { STARKNET_DOCS_NAME } from "../starknet/starknetDocs";

export const metadata: Metadata = {
  title: "Private payroll",
  description:
    `Pay a whole team privately on ${liveMainnetNames()}: upload a list, pay everyone at once, and nobody sees who got what. Includes the Gloam relay, which keeps your wallet off the record.`,
};

export default function DocsPayrollPage() {
  return (
    <DocsLayout
      title="Private payroll"
      lede="Upload a list, pay everyone at once, and nobody sees who got what. Not even your wallet shows up, because Gloam sends each payment for you."
      glance={[
        { label: "Networks", value: liveMainnetNames() },
        { label: "Pay in", value: "USDG, USDC.e and other stablecoins" },
        { label: "People per run", value: "Up to 200" },
        { label: "Status", value: "Live on mainnet and testnet" },
      ]}
      quickLinks={[
        { href: "/app/payroll", label: "Open payroll" },
        { href: "#csv", label: "List format" },
        { href: "#import", label: "Import a pay run" },
        { href: "#books", label: "For your books" },
        { href: "#relay", label: "The Gloam relay" },
        { href: "#headless", label: "Run from a script" },
      ]}
    >
      <h2>Why payroll needs privacy</h2>
      <p>
        On a public chain, payday is public. Anyone with an explorer can see
        what each person on your team earns, who your contractors are, and how
        much you spend each month. Your team can see each other&apos;s pay too.
        Gloam payroll pays everyone from your private balance, so the chain
        shows private transfers with no names and no amounts.
      </p>

      <FlowDiagram
        title="A payroll run"
        steps={[
          {
            n: "1",
            title: "Add your team",
            body: "Upload a CSV: name, Gloam address or @name, amount. No address means that person gets a claim link.",
          },
          {
            n: "2",
            title: "Check who sees what",
            body: "Flip the list to The public sees: every row becomes a private transfer with no name and no amount.",
          },
          {
            n: "3",
            title: "Pay everyone",
            body: "Gloam pays each person in turn from your private balance and shows each one as it lands.",
          },
          {
            n: "4",
            title: "Share and keep records",
            body: "Download your results. Send claim links to the people who need them.",
          },
        ]}
      />

      <h2>Run your first payroll</h2>
      <ol>
        <li>
          <strong>Fund your wallet.</strong> On mainnet, hold USDG on Robinhood
          Chain, or USDC.e, pathUSD, USDT0 or OUSD on Tempo.
          {/* the testnets only while people see them (lib/showTestnets) */}
          {SHOW_TESTNETS && (
            <>
              {" "}To practice first on testnet, claim test USDG from the{" "}
              <a href="https://faucet.paxos.com/" target="_blank" rel="noreferrer">
                Paxos faucet
              </a>{" "}
              on Robinhood Chain, or use the faucet button in the app for PathUSD on
              Tempo. See <Link href="/docs/testnet">practice on testnet</Link>.
            </>
          )}
        </li>
        <li>
          <strong>Add it privately.</strong> In{" "}
          <AppLink href="/app/vault?tab=shield">Vault, Shield</AppLink>, move the
          total you want to pay into your private balance. On testnet, one
          deposit that covers the whole run is simplest. On mainnet, the app
          shows each asset&apos;s deposit limit before you sign; where a limit
          is lower than the run, fund it with several deposits. Payments
          themselves are never limited.
        </li>
        <li>
          <strong>Upload your list.</strong> In{" "}
          <AppLink href="/app/payroll">Payroll</AppLink>, pick the currency and drop
          in your CSV. Lines with problems are flagged and skipped until you
          fix them.
        </li>
        <li>
          <strong>Keep Hide my wallet on</strong> and press Pay. Keep the tab
          open while it runs, about 8 seconds per person.
        </li>
        <li>
          <strong>Download the results.</strong> They include each claim link
          and a record of every payment for your books.
        </li>
      </ol>

      <h2 id="csv">List format</h2>
      <p>One person per line. A header row is optional.</p>
      <pre>
        <code>{`name,gloam_address,amount
Duke,gloamr2.BMAW...x9Wd,6000
Yomi,,4800
Robin,gloamr2.3mPz...c4Ta,4200`}</code>
      </pre>
      <ul>
        <li>
          <strong>Gloam address</strong> (starts with <code>gloamr2.</code> or <code>gloamr1.</code>):
          they are paid directly, and the payment lands in their private
          balance on its own the next time their app is open.
        </li>
        <li>
          <strong>Gloam name</strong> (like <code>@ada</code>): looked up when
          you load the list, then paid like their Gloam address. Each row shows
          the address the name points to, and a name nobody holds is flagged
          before anything is sent.
          {NAMES_PQ_ADDRESS ? (
            <>
              {" "}Once its holder adds their post-quantum key to the name,
              it pays their <code>gloamr2.</code> address, so the payment is
              sealed twice.
            </>
          ) : null}
        </li>
        <li>
          <strong>Blank</strong>: they get a claim link after the run. Anyone
          with the link can claim it, so send each link only to its person.
          Claiming secures it straight away: the money moves into a balance only
          they hold, so the link is worth nothing after that, to anyone.
        </li>
        <li>
          <strong>A public 0x address</strong> is rejected on purpose: paying
          it would show the amount on the explorer.
        </li>
        <li>Amounts are in the currency you pick, up to 6 decimals for stablecoins.</li>
      </ul>

      <h2 id="import">Import a pay run</h2>
      <p>
        Already run payroll in Deel, Gusto, Rippling, Remote or Request Finance?
        In <AppLink href="/app/payroll">Payroll</AppLink>, press Import from…,
        pick the provider, then the CSV it exports.
      </p>
      <ul>
        <li>
          <strong>Net pay is the amount</strong>, never gross. The name comes
          from the name columns.
        </li>
        <li>
          <strong>Addresses</strong> come from your saved contacts and past runs,
          by exact name. Anyone without one gets a claim link. You can add or
          change an address, or leave someone out, before the list is used.
        </li>
        <li>
          <strong>Currency is never converted.</strong> Rows in US dollars are
          paid in the dollar stablecoin you pick, rows in euros in EURC. Rows in
          any other currency are left out, and the import says so.
        </li>
        <li>
          <strong>Totals rows</strong>, rows with no net pay and, from Request
          Finance, invoices already paid are left out, each with the reason.
        </li>
        <li>
          <strong>The file stays in your browser.</strong> It is read there and
          never uploaded.
        </li>
      </ul>

      <h2 id="books">For your books</h2>
      <p>
        Once a run is paid, press For your books on it. You get a journal entry
        for QuickBooks Online or Xero: debit your payroll expense account,
        credit the account that holds the stablecoin. Download it, then import
        it there (QuickBooks: import journal entries; Xero: import a manual
        journal).
      </p>
      <ul>
        <li>
          <strong>One total by default.</strong> One line per person is a
          choice, and puts each name and net pay in your books.
        </li>
        <li>
          <strong>Your record.</strong> The entry is your own record of what you
          paid. QuickBooks or Xero, and anyone with access to your books, sees
          what is in it. Gloam addresses, claim links and transactions never go
          in.
        </li>
        <li>
          <strong>Never converted.</strong> A run paid in a dollar stablecoin
          goes in as USD, one paid in EURC as EUR. Add an account for the
          stablecoin once: in QuickBooks as an other current asset, in Xero as a
          current asset (Xero takes no manual journal to a bank account).
        </li>
        <li>
          <strong>Made in your browser.</strong> The file is built from the run
          your browser already holds.
        </li>
      </ul>

      <h2>Who sees what</h2>
      <ul>
        <li>
          <strong>The public</strong> sees private transfers, sent by Gloam.
          No names, no amounts, and no link to your wallet.
        </li>
        <li>
          <strong>Each person</strong> sees only their own pay.
        </li>
        <li>
          <strong>You</strong> keep the full record in your results file.
        </li>
      </ul>
      <p>
        What is still public: the amount you add to your private balance at the
        start, and any amount a person later cashes out to a public wallet.
        Paying out of a balance you built up over time hides your payroll total
        too. More detail in <Link href="/docs/privacy-model">What stays private</Link>.
      </p>
      {STARKNET_ENABLED && (
        <p>
          <strong>On {STARKNET_DOCS_NAME}</strong> payroll pays up to{" "}
          {PAYROLL_PROOF_MAX} people in one proof, with Gloam&apos;s fee once per
          proof. A person with no private account on Starknet gets a claim link.
          The first payment to someone shows their private account, and a proof
          with several first payments shows those accounts together. Payments
          over channels already open show nobody and no amount. See{" "}
          <Link href="/docs/starknet#payroll">{STARKNET_DOCS_NAME}</Link>.
        </p>
      )}

      <h2 id="schedules">Scheduled payroll</h2>
      <p>
        Pay the same team every month without rebuilding the list. Save a pay
        list as a schedule, from New schedule, Save as a schedule under the Pay
        button, or Repeat this run on a finished run.
      </p>
      <ul>
        <li>
          <strong>When:</strong> monthly on a day you pick, every two weeks,
          weekly on a weekday, or one time on a date. Add an end date if the
          schedule should stop.
        </li>
        <li>
          <strong>Cap per run:</strong> the most one run may pay out. If the list
          grows past it, Pay stays off and says why, so a typo cannot send ten
          times the payroll.
        </li>
        <li>
          <strong>Payroll due:</strong> when payday comes, the Payroll page shows
          a reminder with Run now. It loads the list into the normal run, with
          the same progress, resume and receipt.
        </li>
        <li>
          <strong>Pause, edit or delete</strong> a schedule at any time. Each
          payday is run once, oldest first, so a missed month stays visible.
        </li>
      </ul>
      <p>
        <strong>Why it does not pay on its own.</strong> Gloam never holds your
        keys, so no server can pay for you. The schedule reminds you and runs in
        one click, from your browser. Schedules are stored encrypted in this
        browser, like your runs.
      </p>

      <h2>If something goes wrong</h2>
      <ul>
        <li>
          <strong>Closed the tab mid-run?</strong> Open Payroll again and press
          Resume. Before continuing, Gloam checks the chain for the payment that
          was in flight, so nobody is paid twice and no money is lost.
        </li>
        <li>
          <strong>Not enough private balance?</strong> The run pauses with an
          Add money privately button. Top up, then resume.
        </li>
        <li>
          <strong>Your runs and claim links</strong> are stored encrypted in
          this browser, like your private balance. Back up from Settings before
          clearing browser data.
        </li>
      </ul>

      <h2 id="relay">The Gloam relay</h2>
      <p>
        Normally the wallet that sends a transaction is public. With Hide my
        wallet on, Gloam submits your private sends, cash outs and payment
        notices from its own account, so your wallet never appears next to
        them. It is on by default in Payroll and in Vault. Private payments are
        free; on mainnet a cash out costs {CASH_OUT_FEE_PERCENT}, kept by the vault.
      </p>
      <p>
        <strong>The relay cannot take or redirect money.</strong> Each payment
        is authorized by a proof made in your browser, and for a cash out the
        destination address is locked inside that proof. The relay checks the
        payment against the vault before sending it, then either submits it
        exactly as you made it or refuses. If the relay is ever offline, the app
        falls back to sending from your wallet and tells you first.
      </p>

      <h3>For developers</h3>
      <p>
        Apps and agents can use the same relay through the SDK (from{" "}
        <code>@gloamtrade/sdk</code> 0.0.5):
      </p>
      <pre>
        <code>{`import { relayIntent } from "@gloamtrade/sdk";

// payment = await buildGloamPayment({ ... })
const hash = await relayIntent(payment.intent); // your wallet stays off the record`}</code>
      </pre>
      <p>
        The MCP server settles agent payments through the relay with{" "}
        <code>GLOAM_USE_RELAY=1</code>. See <Link href="/docs/agents">Agents</Link>.
      </p>

      <h3 id="headless">Run payroll from a script</h3>
      <p>
        <a href="https://github.com/Olalolo22/gloam-payroll-cli">gloam-payroll-cli</a>,
        a community tool by Olu, runs the same payroll without a browser, from a
        server or a CI job. It reads the same list format, pays each row through
        the Gloam relay, picks a run back up if it stopped halfway without paying
        anyone twice, and makes a payroll total proof you can check at{" "}
        <Link href="/verify">/verify</Link>. It is built on{" "}
        <code>@gloamtrade/sdk</code> and maintained by its author, not by Gloam,
        so read it before you run it with real money.
      </p>

      <h2>No middlemen</h2>
      <p>
        The vaults on every network are built so that nobody, including
        the Gloam team, can move your money or quietly change the rules. There is
        no admin withdraw, and the proof checkers can never be replaced. Raising a
        limit, listing an asset or raising the fee has to be announced on-chain
        three days before it takes effect. Who can change what is on{" "}
        <Link href="/compliance">Compliance</Link>, and pool addresses are on{" "}
        <Link href="/docs/chain">Networks</Link>.
      </p>
    </DocsLayout>
  );
}
