import type { Metadata } from "next";
import { MAINNET_CHAINS, joinNames, liveMainnetNames } from "@/lib/mainnet";
import { ELYSIUM_ENABLED, ELYSIUM_TESTNET } from "@/lib/elysium";
import { BNB_ENABLED } from "@/lib/bnb";
import { PQ_MAINNET } from "@/lib/proofSystemCopy";
import Link from "next/link";
import { DocsLayout } from "@/components/DocsLayout";
import { CASH_OUT_FEE_BPS, CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { gloamCashoutVaults } from "@gloamtrade/sdk";

/** The fee on the sample's 100 USDG cash out, from the live rate. */
const EXAMPLE_FEE = (100 * CASH_OUT_FEE_BPS) / 10_000;

export const metadata: Metadata = {
  title: "Add Gloam to your agent kit or marketplace",
  description:
    "Give the agents in your kit private balances, private payments, claim links, cash outs and proofs of funds with a drop-in tool pack that previews before it signs, or let the sellers on your x402 marketplace take private payments next to standard ones.",
  alternates: { canonical: "/docs/integrate" },
};

const REPO = "https://github.com/gloamtrade/gloam/tree/main";

/** Gloam's vaults on Robinhood Chain a gloam-cashout payment can come from: the first one, and its post-quantum vault once deployed. */
const CASHOUT_VAULTS = gloamCashoutVaults();
const PACK = `${REPO}/examples/agent-kit-tools`;
const SELLER_GUIDE = `${PACK}#sell-with-private-x402`;

const PATHS: { path: string; for: string; what: string }[] = [
  {
    path: "The tool pack",
    for: "Agent kits and MCP add-ons with their own wallet and approval step",
    what: "Tool definitions (name, description, JSON schema) and handlers. Every money action is a preview, then an execute of that preview.",
  },
  {
    path: "The Gloam MCP server",
    for: "Kits that compose MCP servers",
    what: "npx -y @gloamtrade/mcp next to your own server. No code; approval is your MCP client's tool approval.",
  },
  {
    path: "The seller helper",
    for: "x402 marketplaces and the APIs on them",
    what: "Adds a Gloam price next to the standard x402 price, settles and secures Gloam payments before the resource is served.",
  },
  {
    path: "The SDK",
    for: "Teams building their own flow",
    what: "@gloamtrade/sdk: the intents, proofs, x402 and receive helpers everything above is built on.",
  },
];

const TOOLS: { name: string; kind: string; does: string; chain: string }[] = [
  { name: "gloam_balance", kind: "read", does: "Private balance per asset, the agent's Gloam address, what the wallet holds, limits left today.", chain: "Nothing" },
  { name: "gloam_receive", kind: "read", does: "Pick up payments sent to the agent's Gloam address and secure each one into a note only it knows.", chain: "A shielded transfer" },
  { name: "gloam_preview_shield", kind: "preview", does: "Deposit from the wallet into the private balance (USDG on Robinhood Chain, or any asset the vault takes).", chain: "The deposit: wallet, asset, amount" },
  { name: "gloam_preview_pay", kind: "preview", does: "Pay a Gloam address or a payment request link privately.", chain: "A shielded transfer only" },
  { name: "gloam_preview_claim_link", kind: "preview", does: "Pay by claim link, for someone with no Gloam address. The link goes to your code, never to the model.", chain: "A shielded transfer only" },
  { name: "gloam_preview_cash_out", kind: "preview", does: "Private balance to a 0x address, with the vault's live fee and what arrives.", chain: "The cash out: asset, amount, recipient" },
  { name: "gloam_preview_prove_funds", kind: "preview", does: "A proof the agent holds at least an amount, for one named reader, with an expiry.", chain: "Nothing" },
  { name: "gloam_preview_pay_x402", kind: "preview", does: "Request a URL; if it answers 402 with a Gloam price, plan paying it privately. A gloam-cashout price is a cash out to the resource's public address.", chain: "A shielded transfer only, or for gloam-cashout the cash out to the payee" },
  { name: "gloam_execute", kind: "execute", does: "Run a preview by its previewId and digest, once.", chain: "What the preview said" },
  { name: "gloam_verify_proof", kind: "read", does: "Check a gloamfunds1: or gloampay1: proof against the chain.", chain: "Nothing" },
];

export default function DocsIntegratePage() {
  return (
    <DocsLayout
      title="Add Gloam to your agent kit or marketplace"
      lede="Your agents get a private balance, private payments, claim links, cash outs and proofs of funds, behind the same preview and approval step your kit already has. Your marketplace's sellers take private payments next to the standard x402 ones they take today."
      glance={[
        { label: "Tool pack", value: "examples/agent-kit-tools" },
        { label: "Engine", value: "GloamAgent, on @gloamtrade/sdk" },
        { label: "x402", value: "gloam-private and gloam-cashout, next to exact" },
        { label: "Networks", value: MAINNET_CHAINS.map((c) => c.name).join(", ") },
      ]}
      quickLinks={[
        { href: PACK, label: "Tool pack source" },
        { href: SELLER_GUIDE, label: "Seller guide" },
        { href: "/partners/dashboard", label: "Partner dashboard" },
        { href: "/docs/agents", label: "Agents" },
      ]}
    >
      <h2 id="paths">Pick a path</h2>
      <p>
        Most capabilities already exist in the SDK and the MCP server. These are
        the shortest ways to put them in front of your users.
      </p>
      <div className="overflow-x-auto">
        <table className="min-w-[680px]">
          <thead>
            <tr>
              <th>Path</th>
              <th>For</th>
              <th>What you get</th>
            </tr>
          </thead>
          <tbody>
            {PATHS.map((p) => (
              <tr key={p.path}>
                <td>{p.path}</td>
                <td>{p.for}</td>
                <td>{p.what}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 id="tool-pack">The tool pack</h2>
      <p>
        A small TypeScript pack, with no framework types. Tools are plain data
        plus one <code>call(name, input)</code>, so they map onto MCP, the
        Anthropic or OpenAI tool formats, or your own registry in a few lines.
        The handlers run <code>GloamAgent</code>, the engine behind the{" "}
        <Link href="/docs/virtuals">Virtuals plugin</Link>, so proving, notes,
        spending limits and recovery from a lost answer are the same code.
      </p>
      <pre>
        <code>{`import { createGloamToolPack } from "./agent-kit-tools/src/index.js";

const gloam = createGloamToolPack({
  network: "robinhood-mainnet",
  sender: myKitWallet,              // anything with an address and sendCalls(calls)
  limits: { recipients: "any", assets: { USDG: { maxPerPayment: "50", maxPerDay: "200" } } },
  onClaimLink: (c) => deliverToUser(c.link),        // bearer secrets go to your code
  onSign: async (calls, ctx) => showApproval(ctx.action, calls),
  apiKey: process.env.GLOAM_API_KEY,                // counts your volume to you
});

for (const t of gloam.definitions) {
  registerTool(t.name, t.description, t.inputSchema, (input) => gloam.call(t.name, input));
}`}</code>
      </pre>
      <div className="overflow-x-auto">
        <table className="min-w-[680px]">
          <thead>
            <tr>
              <th>Tool</th>
              <th>What it does</th>
              <th>Public on chain</th>
            </tr>
          </thead>
          <tbody>
            {TOOLS.map((t) => (
              <tr key={t.name}>
                <td>
                  <code>{t.name}</code>
                  <br />
                  <span className="text-[13px] text-mute">{t.kind}</span>
                </td>
                <td>{t.does}</td>
                <td>{t.chain}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        The pack lives in the repo today. Its engine entry (
        <code>@gloamtrade/game-plugin-gloam/engine</code>) is on npm from the
        plugin&apos;s 0.3.0. The{" "}
        <a href={PACK} target="_blank" rel="noreferrer">
          README
        </a>{" "}
        has a five-minute quickstart.
      </p>

      <h2 id="preview">Preview, then execute</h2>
      <p>
        Every action that moves money or shows something about it is two
        calls. A preview checks the request against the chain and the
        owner&apos;s limits and returns exactly what will happen, with a{" "}
        <code>previewId</code> and a <code>digest</code>. Nothing moves until{" "}
        <code>gloam_execute</code> runs it.
      </p>
      <pre>
        <code>{`{
  "status": "preview",
  "previewId": "pv_Xq3...",
  "digest": "sha256:9c1e...",
  "action": "cash_out",
  "summary": "Cash out 100 USDG to 0xAbc... on Robinhood Chain mainnet: ${100 - EXAMPLE_FEE} USDG arrives after the ${CASH_OUT_FEE_PERCENT} fee.",
  "details": {
    "amount": "100 USDG",
    "to": "0xAbc...",
    "fee": { "bps": ${CASH_OUT_FEE_BPS}, "percent": "${CASH_OUT_FEE_PERCENT}", "amount": "${EXAMPLE_FEE} USDG" },
    "receives": "${100 - EXAMPLE_FEE} USDG"
  },
  "walletSigns": [],
  "submittedBy": "the Gloam relay, which pays the gas (your wallet does not appear next to it)"
}`}</code>
      </pre>
      <ul>
        <li>
          <strong>Execute runs the preview, not new input.</strong> Amount,
          asset, recipient, network and fee are bound when the preview is made
          and hashed into the digest. Pass the digest you approved and a
          different preview is refused.
        </li>
        <li>
          <strong>Once.</strong> A second execute returns the first result. A
          preview expires after 10 minutes, and a cash out whose fee changed
          since is refused.
        </li>
        <li>
          <strong>The wallet signs only what the preview named.</strong> Your
          wallet sits behind a guard: outside a running preview it signs
          nothing, and a deposit may sign only an approve of the vault for
          exactly the amount and one deposit of exactly that asset and amount.{" "}
          <code>onSign</code> sees each batch decoded and can still say no.
        </li>
        <li>
          <strong>Proofs authorize the rest.</strong> Private payments and cash
          outs are proven on your machine and sent by the Gloam relay, so the
          wallet signs only deposits. The relay can send or refuse; it cannot
          move or redirect money.
        </li>
      </ul>

      <h2 id="secrets">Secrets stay with the kit</h2>
      <ul>
        <li>
          A note&apos;s secret is the money. Secrets stay in an encrypted note
          store (AES-256-GCM), a local file by default or your own storage
          through <code>noteBackend</code>, which only ever sees ciphertext.
        </li>
        <li>Tools hand out handles and public facts, and every result is checked for secrets before it leaves.</li>
        <li>
          Claim links go to <code>onClaimLink</code> or are sealed to a Gloam
          address. A tool result never carries one.
        </li>
        <li>
          Spending limits are the owner&apos;s: per asset, per payment, per 24
          hours, recipients and an expiry, checked before anything is signed.
          They are enforced by this code, not by the vault contract.
        </li>
      </ul>

      <h2 id="mcp">Or bundle the Gloam MCP server</h2>
      <p>A kit that composes MCP servers can run Gloam&apos;s next to its own, with no code:</p>
      <pre>
        <code>{`{
  "mcpServers": {
    "gloam": {
      "command": "npx",
      "args": ["-y", "@gloamtrade/mcp"],
      "env": { "GLOAM_ENV_FILE": "/home/agent/.gloam/agent.env" }
    }
  }
}`}</code>
      </pre>
      <p>
        Keys and limits go in that file, not in the client config. The server
        shields, pays privately, pays x402 and MPP resources, checks payments
        it is paid and runs private swaps. Its execute tools run directly, so
        the approval step is your MCP client&apos;s tool approval, and it has no
        claim link, cash out or proof of funds tool yet. See{" "}
        <Link href="/docs/agents">Agents</Link>.
      </p>

      <h2 id="marketplaces">For x402 marketplaces</h2>
      <p>
        A seller keeps its standard x402 <code>exact</code> price and adds a
        Gloam price next to it. Agents that can pay privately do; the rest keep
        paying the normal way.
      </p>
      <ul>
        <li>
          <strong>Standard clients are not affected.</strong> They never see or
          pay the Gloam price. x402 v1 clients parse the 402 body&apos;s{" "}
          <code>accepts</code> strictly, so the Gloam price rides in its own{" "}
          <code>X-Payment-Required</code> header and the body stays as it was.
          On x402 v2 it is also added to <code>PAYMENT-REQUIRED</code>, where
          clients skip schemes they do not know.
        </li>
        <li>
          <strong>Paying privately takes a client that supports{" "}
          <code>gloam-private</code></strong>: the tool pack, the Gloam MCP
          server, or the SDK. There is no plugin for the standard x402 SDKs
          today.
        </li>
        <li>
          <strong>The seller secures a payment before it serves.</strong> The
          buyer made the payment note, so it could spend it back until the
          seller moves it. The helper opens the payment with the seller&apos;s
          key, checks it against this route&apos;s price, sweeps it into a fresh
          note only the seller knows, and serves once that is in the vault. Each
          payment is served once.
        </li>
      </ul>
      <pre>
        <code>{`import { generateReceiveKey } from "@gloamtrade/sdk";
import { createGloamSeller, protectWithGloam } from "./agent-kit-tools/src/index.js";

const seller = createGloamSeller({
  receiveKey: await generateReceiveKey(),        // keep privateJwk on the server
  network: "robinhood-mainnet",
  saveNote: (fresh) => db.insert("gloam_notes", fresh),  // the swept money
});

export const GET = protectWithGloam({
  seller,
  price: () => ({ amount: "0.25", asset: "USDG" }),
  handler: quoteHandler,
  standard: withStandardX402(quoteHandler),      // your existing x402 middleware
});`}</code>
      </pre>
      <p>
        The{" "}
        <a href={SELLER_GUIDE} target="_blank" rel="noreferrer">
          seller guide
        </a>{" "}
        shows the 402 answer with the Gloam price added, an Express version,
        and each check the settle runs.
      </p>

      <h2 id="gloam-cashout">Private payer, public payee (gloam-cashout)</h2>
      <p>
        Some gateways pay out to a public address, such as a creator&apos;s
        splitter, and settle standard <code>exact</code> payments in USDG on
        Robinhood Chain. With <code>gloam-cashout</code> the agent pays from its
        private balance: it cashes out straight to that address. The chain
        shows USDG leaving the Gloam vault to the splitter. It does not show the
        agent&apos;s wallet, because the Gloam relay sends the cash out, or which
        deposit paid for it. The payee side stays public, as it is today.
      </p>
      <h3>The 402</h3>
      <p>Add one entry to <code>accepts</code>, next to <code>exact</code>:</p>
      <pre>
        <code>{`{
  "scheme": "gloam-cashout",
  "network": "eip155:4663",
  "asset": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",   // USDG
  "payTo": "0xYourSplitter",
  "amount": "1005063",          // G, base units (6 decimals)
  "quoteId": "q_9f8e7d6c",      // secret, one per 402
  "maxTimeoutSeconds": 120      // optional; expiresAt (unix seconds) works too
}`}</code>
      </pre>
      <ul>
        <li>
          <strong>G is gross.</strong>{" "}
          <code>G = ceil(price * 10000 / (10000 - bps)) + tag</code>, where{" "}
          <code>bps</code> is the vault&apos;s live <code>withdrawFeeBps()</code>{" "}
          (50 today; the higher of the two while there are two vaults) and{" "}
          <code>tag</code> is 1 to 9999.
        </li>
        <li>
          <strong>G is unique among your open quotes to a payTo.</strong> The
          chain shows a cash out of G to <code>payTo</code>, not the quote id,
          so a payment matches every open quote with the same G. A unique tag
          is not enough: at 50 bps, price 10000 with tag 7 and price 5000 with
          tag 5032 both give 10058. Pick the tag with{" "}
          <code>reserveCashoutGross</code>, which skips any G another open
          quote to that <code>payTo</code> holds.
        </li>
        <li>
          <strong>The vault takes its fee.</strong> The cash out comes from the
          Gloam vault the agent&apos;s note is in:{" "}
          {CASHOUT_VAULTS.length > 1 ? (
            <>
              <code>{CASHOUT_VAULTS[0]}</code>, or the post-quantum vault{" "}
              <code>{CASHOUT_VAULTS[1]}</code> that notes are moving to.
            </>
          ) : (
            <>
              <code>{CASHOUT_VAULTS[0]}</code>.
            </>
          )}{" "}
          It keeps <code>floor(G * bps / 10000)</code> and sends the rest to{" "}
          <code>payTo</code>. That is always at least the price.
        </li>
        <li>
          <code>reserveCashoutGross</code> in <code>@gloamtrade/sdk</code>{" "}
          reads the fee (the higher of the vaults&apos; fees), picks the tag
          and returns G. Read the fee per quote: it can change on a 3-day
          timelock.
        </li>
      </ul>
      <h3>The payment</h3>
      <p>
        The agent cashes out exactly G of USDG to <code>payTo</code>. The vault
        emits <code>Unshielded(nullifier, asset, to, amount)</code> with{" "}
        <code>amount = G</code>. The agent then retries with:
      </p>
      <pre>
        <code>{`X-PAYMENT: base64(JSON.stringify({ scheme: "gloam-cashout", txHash, quoteId }))`}</code>
      </pre>
      <p>
        The header holds a public tx hash and your own quote id. It never holds
        a note, a key or a balance. The tool pack, the Gloam MCP server&apos;s{" "}
        <code>gloam_fetch_paid</code> and <code>GloamAgent.payX402Cashout</code>{" "}
        pay it, and all three need a <code>maxAmount</code>. When a 402 offers
        both <code>gloam-private</code> and <code>gloam-cashout</code>, they pay{" "}
        <code>gloam-private</code> unless the caller prefers{" "}
        <code>gloam-cashout</code>.
      </p>
      <h3>The gateway check</h3>
      <p>Serve the resource only when all six pass:</p>
      <ul>
        <li>
          The quote, found by the header&apos;s <code>quoteId</code>, is the
          only open quote at its <code>payTo</code> and G.
        </li>
        <li>The receipt exists on chain 4663 and succeeded.</li>
        <li>
          It has an <code>Unshielded</code> log from one of Gloam&apos;s
          vaults above, for USDG, to <code>payTo</code>, with{" "}
          <code>amount == G</code>. The same event from any other contract
          does not count.
        </li>
        <li>
          It has a USDG <code>Transfer</code> from that vault to{" "}
          <code>payTo</code> of at least the price.
        </li>
        <li>The block time falls inside the quote window.</li>
        <li>
          You have not seen the txHash before. Keep that store yourself, and
          record the hash when you grant access.
        </li>
      </ul>
      <p>
        <code>verifyGloamCashout</code> in <code>@gloamtrade/sdk</code> runs the
        first five when you pass <code>openQuoteIds</code>, the ids your store
        holds at <code>cashoutGrossKey(payTo, G)</code>. This is the receipt
        check with viem, to copy:
      </p>
      <pre>
        <code>{`import { createPublicClient, http, parseAbiItem, toEventSelector, pad, type Address, type Hex } from "viem";

// Gloam's vaults on Robinhood Chain (gloamCashoutVaults() in @gloamtrade/sdk)
const VAULTS = [${CASHOUT_VAULTS.map((v) => `"${v}"`).join(", ")}];
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const UNSHIELDED = toEventSelector(parseAbiItem(
  "event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)"));
const TRANSFER = toEventSelector(parseAbiItem(
  "event Transfer(address indexed from, address indexed to, uint256 value)"));
const word = (a: string) => pad(a.toLowerCase() as Hex, { size: 32 });
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function verifyGloamCashout(args: {
  txHash: Hex;
  quote: { payTo: Address; gross: bigint; price: bigint; issuedAt: number; windowSec: number };
  rpcUrl?: string;
}): Promise<{ ok: boolean; reason: string | null }> {
  const { txHash, quote } = args;
  // 0. Before this: the quote is the only open quote at its payTo and G in your store.
  const client = createPublicClient({ transport: http(args.rpcUrl ?? "https://rpc.mainnet.chain.robinhood.com") });
  if ((await client.getChainId()) !== 4663) return { ok: false, reason: "wrong_chain" };
  const receipt = await client.getTransactionReceipt({ hash: txHash }).catch(() => null);
  if (!receipt) return { ok: false, reason: "not_found" };
  if (receipt.status !== "success") return { ok: false, reason: "reverted" };

  // 1. Unshielded(nullifier, USDG, payTo, G), emitted by one of Gloam's vaults.
  const usdgOut = receipt.logs.filter((l) => l.topics[0] === UNSHIELDED && same(l.topics[2] ?? "", word(USDG)));
  const fromVault = usdgOut.filter((l) => VAULTS.some((v) => same(l.address, v)));
  if (!fromVault.length) return { ok: false, reason: usdgOut.length ? "not_vault" : "no_unshield" };
  const toPayee = fromVault.filter((l) => same(l.topics[3] ?? "", word(quote.payTo)));
  if (!toPayee.length) return { ok: false, reason: "wrong_payee" };
  const exact = toPayee.filter((l) => BigInt(l.data) === quote.gross);
  if (!exact.length) return { ok: false, reason: "wrong_amount" };

  // 2. A USDG Transfer of at least the price to payTo, from the vault that emitted that log.
  const paid = exact.some((u) => receipt.logs.some((l) =>
    same(l.address, USDG) && l.topics[0] === TRANSFER &&
    same(l.topics[1] ?? "", word(u.address)) && same(l.topics[2] ?? "", word(quote.payTo)) &&
    BigInt(l.data) >= quote.price));
  if (!paid) return { ok: false, reason: "short_transfer" };

  // 3. Mined inside the quote window.
  const { timestamp } = await client.getBlock({ blockNumber: receipt.blockNumber });
  const t = Number(timestamp);
  if (t < quote.issuedAt || t > quote.issuedAt + quote.windowSec) return { ok: false, reason: "outside_window" };

  // 4. Not checked here: that txHash is unused. Check and record it in your own store.
  return { ok: true, reason: null };
}`}</code>
      </pre>
      <p>
        <code>buildGloamCashoutRequirement</code> makes the{" "}
        <code>accepts</code> entry, and <code>reserveCashoutGross</code> prices
        it with a G no other open quote holds. Both are in the{" "}
        <a href={`${REPO}/packages/sdk#private-payer-public-payee-gloam-cashout`} target="_blank" rel="noreferrer">
          SDK README
        </a>
        .
      </p>

      <h2 id="counted">Get your integration counted</h2>
      <p>
        Make a partner key at{" "}
        <Link href="/partners/dashboard">/partners/dashboard</Link> and pass it
        as <code>apiKey</code> to the tool pack or the seller helper. Private
        payments, cash outs and sweeps then go through the partner relay, and
        deposits are attributed once they land, so the dashboard counts what
        your kit or marketplace brings in. To charge your own fee, your app sends
        it as one private payment to your Gloam address before the payment and
        relays it with <code>partnerFee</code>; the user pays it on top, and the
        vault does not enforce it. See the{" "}
        <Link href="/docs/partners#interface-fee">Partner API</Link>.
      </p>

      <h2 id="public">What is public, fees and networks</h2>
      <ul>
        <li>
          A deposit and a cash out are public: the wallet or recipient, the
          asset and the amount. A private payment shows only that a shielded
          transfer happened.
        </li>
        <li>Deposits and private payments are free. A cash out costs {CASH_OUT_FEE_PERCENT}.</li>
        <li>
          Mainnets: {liveMainnetNames()}, with deposit limits set per asset by
          each vault (none on most stablecoins today{ELYSIUM_ENABLED ? "; 500 USDC on Elysium" : ""}
          {BNB_ENABLED ? "; on BNB Chain, USDT and USDC have 18 decimals" : ""}).{" "}
          {(() => {
            const none = [...(ELYSIUM_ENABLED && !ELYSIUM_TESTNET ? ["Elysium"] : []), ...(BNB_ENABLED ? ["BNB Chain"] : [])];
            return none.length ? `Every network but ${joinNames(none)} has a testnet` : "Every network has a testnet";
          })()}
          ; see{" "}
          <Link href="/docs/chain">Networks</Link>.
        </li>
        <li>
          Privacy grows with the number of notes in a vault, so a quick deposit
          and cash out of the same amount can be linked. See{" "}
          <Link href="/docs/privacy-model">what stays private</Link>.
        </li>
      </ul>

      <h2 id="faq">FAQ</h2>
      <h3>Does Gloam hold my users&apos; money?</h3>
      <p>
        No. The money sits in the vault contract, which has no admin withdraw
        and timelocks its rule changes, and only the agent holds the secrets to
        its notes.
      </p>
      <h3>Do my users need a Gloam account?</h3>
      <p>
        No. Each agent gets a Gloam address from the pack, kept in its own note
        store. Someone with no Gloam address can be paid by claim link.
      </p>
      <h3>Has it been reviewed?</h3>
      <p>
        Kann Audits reviewed the vault contracts (
        <Link href="/security">report, 1 November 2026</Link>) and Hey Research
        Lab reviewed the stack.
        {PQ_MAINNET ? " The post-quantum verifiers, the move routers and GloamProofStage came later and have had no outside review yet." : ""} The tool pack and the seller helper are new;
        read them before you trust them with money, and start on small limits.
      </p>
    </DocsLayout>
  );
}
