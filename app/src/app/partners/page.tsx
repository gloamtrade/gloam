import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { FlowField } from "@/components/ui/FlowField";
import { SealDots } from "@/components/ui/SealDots";
import { CodeTabs, type CodeTab } from "@/app/sdk/SdkClient";
import { EMBEDDED_WALLETS } from "@/lib/embeddedWallet";
import { LivePartnersSection } from "@/components/LivePartners";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";

export const metadata: Metadata = {
  title: "Partners",
  description:
    "Add private payments to your app with one API key. Set your own fee and see every payment your app brings in. Partner fees are not charged yet, on mainnet or testnet.",
  alternates: { canonical: "/partners" },
};

/* ---------- the statement: what a partner sees in the portal ---------- */

type Row = { kind: "private" | "public"; title: string; sub: string; amount: string | null; fee: string };

const ROWS: Row[] = [
  { kind: "private", title: "Private payment", sub: "Robinhood Chain, 2 min ago", amount: null, fee: "$0.05" },
  { kind: "public", title: "Cash out", sub: "Tempo, 9 min ago", amount: "400 OUSD", fee: "1.00 OUSD" },
  { kind: "private", title: "Private payment", sub: "Tempo, 14 min ago", amount: null, fee: "$0.05" },
  { kind: "public", title: "Deposit", sub: "Robinhood Chain, 1 hr ago", amount: "1,000 USDG", fee: "1.00 USDG" },
];

function LockGlyph({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" stroke="currentColor" strokeWidth="1.9" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

function EdgeGlyph({ up }: { up: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d={up ? "M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5M5 19.5h14" : "M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19.5h14"}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The one artifact the page is built around: a week of a partner's portal, private amounts sealed. */
function Statement() {
  return (
    <figure className="rounded-[14px] bg-panel p-4 sm:p-5" aria-label="Example: a partner's week in the portal">
      <figcaption className="flex items-baseline justify-between gap-3">
        <span className="min-w-0">
          <span className="block text-[12.5px] text-mute">Example</span>
          <span className="mt-0.5 block truncate text-[15px] text-foreground">Acme Pay, this week</span>
        </span>
        <span className="shrink-0 text-[12.5px] text-mute">Your fee</span>
      </figcaption>
      <ul className="mt-3 divide-y divide-line border-t border-line">
        {ROWS.map((r, i) => (
          <li key={i} className="flex min-h-[58px] items-center gap-3 py-2">
            <span
              aria-hidden
              className={`grid h-8 w-8 shrink-0 place-items-center rounded-full ${
                r.kind === "private" ? "bg-sealed-soft text-sealed" : "bg-surface text-soft"
              }`}
            >
              {r.kind === "private" ? <LockGlyph /> : <EdgeGlyph up={r.title === "Cash out"} />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] text-foreground">{r.title}</span>
              <span className="block truncate text-[12px] text-mute">
                {r.amount ?? (
                  <span className="inline-flex items-center gap-1.5">
                    <SealDots n={4} className="text-sealed" label="Amount hidden" /> Amount hidden
                  </span>
                )}
                <span className="max-sm:hidden">{`, ${r.sub}`}</span>
              </span>
            </span>
            <span className="tnum shrink-0 text-right text-[14px] text-foreground">{r.fee}</span>
          </li>
        ))}
      </ul>
      <div className="mt-1 flex items-center justify-between gap-3 border-t border-line pt-3 text-[13px]">
        <span className="text-mute">Would have earned, not charged yet</span>
        <span className="tnum text-foreground">$2.10</span>
      </div>
    </figure>
  );
}

/* ---------- the flow, the fees, what we keep: label and value rows ---------- */

/** A ruled list of label and value rows: the page's one table shape. */
function Rows({ rows, wide = false }: { rows: { label: string; value: React.ReactNode; note?: React.ReactNode }[]; wide?: boolean }) {
  return (
    <dl className="divide-y divide-line border-y border-line">
      {rows.map((r) => (
        <div
          key={r.label}
          className={`grid grid-cols-1 gap-1.5 py-5 sm:items-baseline sm:gap-8 ${
            wide ? "sm:grid-cols-[200px_minmax(0,1fr)_minmax(0,1.3fr)]" : "sm:grid-cols-[200px_minmax(0,1fr)]"
          }`}
        >
          <dt className="text-[15px] text-foreground">{r.label}</dt>
          <dd className="text-[15px] leading-relaxed text-soft">{r.value}</dd>
          {r.note && <dd className="text-[14px] leading-relaxed text-mute">{r.note}</dd>}
        </div>
      ))}
    </dl>
  );
}

const FLOW = [
  {
    label: "Sign in",
    value: EMBEDDED_WALLETS
      ? "With your wallet or your email. You sign a short message; it moves no money."
      : "With your wallet. You sign a short message; it moves no money.",
  },
  { label: "Make a key", value: "It is shown once and stays on your server. Gloam keeps a fingerprint of it, never the key." },
  { label: "Relay payments", value: "Your users prove each payment on their side. Your server sends it through Gloam with your key." },
  { label: "Watch it count", value: "Each payment shows up in your portal once it lands, with the fee your setting would carry." },
];

const FEES = [
  {
    label: "Private payment",
    value: "A flat fee, up to $1.00",
    note: "The amount is hidden from everyone, Gloam included, so only a flat fee can be worked out.",
  },
  {
    label: "Cash out",
    value: "A share, up to 1%",
    note: "Money leaving for a public wallet shows its amount on chain, so a share is fair and checkable.",
  },
  {
    label: "Deposit",
    value: "A share, up to 1%",
    note: "Money coming in is public too. Many partners leave this at zero so adding money stays free.",
  },
];

const KEPT = [
  { label: "Per payment", value: "The network, the kind (private payment, cash out or deposit), the transaction and the time." },
  { label: "When public", value: "The token and amount of deposits and cash outs, which the chain already shows. Never a private payment's amount." },
  { label: "Never", value: "Notes, secrets, balances, who received a private payment, or your API key itself." },
  { label: "Your account", value: "Your wallet address, app name, website, fee setting and payout addresses." },
];

/* ---------- the API ---------- */

const CURL = `curl https://gloam.trade/api/v1/relay \\
  -H "Authorization: Bearer $GLOAM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "chainId": 46630,
    "action": "transfer",
    "proof": "0x…", "root": "0x…", "nullifier": "0x…",
    "commitments": ["0x…", "0x…"]
  }'`;

const SDK = `import { GloamApiClient, buildPrivateSendIntent } from "@gloamtrade/sdk";

const gloam = new GloamApiClient({ apiKey: process.env.GLOAM_API_KEY! });

// Build the private payment as usual, then relay it with your key.
const send = await buildPrivateSendIntent({ /* note, amounts, path, prover */ });
const { hash, attribution } = await gloam.relay(send);

// attribution.activity.feeUsd is the fee this payment carries for you.`;

const RESPONSE = `{
  "v": 1,
  "ok": true,
  "data": {
    "hash": "0x9c1e…",
    "network": "robinhood",
    "action": "transfer",
    "attribution": {
      "recorded": true,
      "kind": "private_payment",
      "activity": { "feeUsd": 0.05, "feeBasis": "$0.05 per private payment" }
    },
    "charged": false
  },
  "requestId": "req_5e0c2a91d4b7f310"
}`;

const TABS: CodeTab[] = [
  { id: "sdk", label: "SDK", file: "pay.ts", code: SDK },
  { id: "curl", label: "curl", file: "relay.sh", code: CURL, lang: "bash" },
  { id: "res", label: "Response", file: "200 OK", code: RESPONSE, lang: "json" },
];

const ENDPOINTS: [string, string][] = [
  ["Relay a payment or cash out", "POST /api/v1/relay"],
  ["Count a deposit your app made", "POST /api/v1/deposits"],
  ["Check a proof", "POST /api/v1/proofs/verify"],
  ["Your volume and fees", "GET /api/v1/activity"],
];

/** A section's heading: a short line in ink, the second half quieter. */
function Heading({ id, lead, rest }: { id: string; lead: string; rest?: string }) {
  return (
    <h2 id={id} className="t-display-l max-w-[16ch]">
      {lead}
      {rest && <span className="text-mute"> {rest}</span>}
    </h2>
  );
}

export default function PartnersPage() {
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <Header />

      <main>
        {/* hero: the promise, one action, and the statement it earns */}
        <section className="mx-auto max-w-[1400px] px-4 pt-3 sm:px-7 sm:pt-6">
          {/* The promise runs the full width in two lines; the action and the statement it earns sit under it. */}
          <div className="gl-panel px-5 pb-6 pt-20 sm:px-12 sm:pb-12 sm:pt-24">
            <FlowField />
            <div className="relative">
              <p className="text-[15px] text-mute">Partner program</p>
              <h1 className="t-display-xl mt-4">
                <span className="sm:block">Add privacy to your app.</span>{" "}
                <span className="text-soft sm:block">Earn on every payment.</span>
              </h1>
            </div>
            <div className="relative mt-8 grid grid-cols-1 items-start gap-12 lg:mt-10 lg:grid-cols-[minmax(0,1fr)_420px] lg:gap-16">
              <div className="min-w-0">
                <p className="max-w-[46ch] text-[16px] leading-relaxed text-soft sm:text-[17px]">
                  Give your users private payments with one API key. Every payment your app brings in is counted to you
                  as it lands.
                </p>
                <div className="mt-8 flex flex-wrap items-center gap-x-7 gap-y-4">
                  <Link href="/partners/dashboard" className="btn btn-ink btn-lg">
                    Get an API key
                  </Link>
                  <Link href="/docs/partners" className="gl-arrowlink">
                    Read the API docs <span aria-hidden>→</span>
                  </Link>
                </div>
                <p className="mt-5 text-[13px] text-mute">Free to join. Fees are counted, not charged yet.</p>
              </div>
              <div className="gl-glass w-full p-2">
                <Statement />
              </div>
            </div>
          </div>
        </section>

        <LivePartnersSection />

        {/* the flow */}
        <section aria-labelledby="flow" className="mx-auto max-w-[1180px] px-6 pt-24 sm:pt-32">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] lg:gap-16">
            <div>
              <Heading id="flow" lead="One key." rest="Every payment counted." />
              <p className="mt-5 max-w-[36ch] text-[15px] leading-relaxed text-mute">
                Your users keep their own keys and their own money. Your key is how a payment becomes yours.
              </p>
            </div>
            <Rows rows={FLOW} />
          </div>
        </section>

        {/* the fees */}
        <section id="fees" aria-labelledby="fees-h" className="mx-auto max-w-[1180px] scroll-mt-20 px-6 pt-24 sm:pt-32">
          <div className="flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
            <Heading id="fees-h" lead="Your fee." rest="Set by what the chain can see." />
            <p className="max-w-[44ch] text-[15px] leading-relaxed text-mute">
              Paid in the token your user moved, to the payout address you choose. Change it any time; new payments use the
              new setting.
            </p>
          </div>
          <div className="mt-10">
            <Rows rows={FEES} wide />
          </div>
          <p className="mt-6 max-w-[80ch] text-[13.5px] leading-relaxed text-mute">
            Partner fees are not charged yet, on mainnet or testnet. Your portal counts every payment your key brings in and
            shows what your setting would earn. Taking a fee for real needs a fee output in the circuits and the vault, so the
            proof itself pays it; the mainnet pools do not have one yet. The only fee on mainnet today is Gloam&apos;s own{" "}
            {CASH_OUT_FEE_PERCENT} on cash outs.
          </p>
        </section>

        {/* the API */}
        <section aria-labelledby="api" className="mx-auto max-w-[1400px] px-4 pt-24 sm:px-7 sm:pt-32">
          <div className="theme-dark gl-panel grid grid-cols-1 gap-12 border border-line bg-background px-5 py-14 text-foreground sm:px-12 sm:py-20 lg:grid-cols-[0.8fr_1.2fr] lg:gap-16">
            <div className="relative">
              <Heading id="api" lead="One call" rest="per payment." />
              <p className="mt-5 max-w-[42ch] text-[15px] leading-relaxed text-mute">
                The relay checks each proof before it sends, and it can only submit or refuse a payment, never redirect it.
              </p>
              <ul className="mt-10 divide-y divide-line border-y border-line text-[15px]">
                {ENDPOINTS.map(([k, v]) => (
                  <li key={k} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-4">
                    <span>{k}</span>
                    <span className="tnum text-[13.5px] text-mute">{v}</span>
                  </li>
                ))}
              </ul>
              <Link href="/docs/partners" className="gl-arrowlink mt-8">
                Full API reference <span aria-hidden>→</span>
              </Link>
            </div>
            <div className="relative min-w-0">
              <CodeTabs tabs={TABS} />
            </div>
          </div>
        </section>

        {/* what we keep */}
        <section aria-labelledby="kept" className="mx-auto max-w-[1180px] px-6 pt-24 sm:pt-32">
          <div className="grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] lg:gap-16">
            <Heading id="kept" lead="What we keep" rest="about your users." />
            <Rows rows={KEPT} />
          </div>
        </section>

        {/* the close */}
        <section aria-labelledby="start" className="mx-auto max-w-[1180px] px-6 pb-24 pt-24 sm:pb-32 sm:pt-32">
          <div className="flex flex-col items-start gap-8 border-t border-foreground pt-10 sm:flex-row sm:items-end sm:justify-between">
            <h2 id="start" className="t-display-l max-w-[18ch]">
              Start with a test key<span className="text-mute">, go live when you are ready.</span>
            </h2>
            <Link href="/partners/dashboard" className="btn btn-ink btn-lg shrink-0">
              Open the portal
            </Link>
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
}
