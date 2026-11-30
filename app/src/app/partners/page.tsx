import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { FlowField } from "@/components/ui/FlowField";
import { SealDots } from "@/components/ui/SealDots";
import { EMBEDDED_WALLETS } from "@/lib/embeddedWallet";
import { LivePartnersSection } from "@/components/LivePartners";
import { KeyText } from "@/components/partners/KeyText";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";

export const metadata: Metadata = {
  title: "Partners",
  description:
    "Add private payments to your app with one API key. Set your own fee and see every payment your app brings in. Partner fees are not charged yet, on mainnet or testnet.",
  alternates: { canonical: "/partners" },
};

/* ---------- the hero's one object: a key, and what it counts ---------- */

type Entry = { kind: "private" | "public"; title: string; detail: string | null; where: string; fee: string; live?: boolean };

/** An example: what arrives under a live key. */
const ENTRIES: Entry[] = [
  { kind: "private", title: "Private payment", detail: null, where: "Base, just now", fee: "$0.05", live: true },
  { kind: "public", title: "Cash out", detail: "400 OUSD", where: "Tempo, 9 min ago", fee: "1.00 OUSD" },
  { kind: "private", title: "Private payment", detail: null, where: "Tempo, 14 min ago", fee: "$0.05" },
];

function LockGlyph({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" stroke="currentColor" strokeWidth="2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function OutGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M12 15V4m0 0L7.5 8.5M12 4l4.5 4.5M5 19.5h14" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The key, set large, with the payments it counted hanging from it like receipts. */
function KeyAndLedger() {
  return (
    <figure aria-label="Example: a live API key and the payments counted to it" className="relative w-full min-w-0">
      <div className="gl-key px-5 py-4 sm:px-7 sm:py-5">
        <div className="flex items-center justify-between gap-3 text-[13px]">
          <span className="flex items-center gap-2.5">
            <span className="text-mute">API key</span>
            <span className="rounded-full bg-sealed-soft px-2 py-0.5 text-[11.5px] text-sealed">Live</span>
          </span>
          <span className="truncate text-mute">Production server</span>
        </div>
        <p className="mt-3 overflow-hidden text-[17px] font-light leading-none tracking-[-0.01em] sm:text-[26px] xl:text-[32px] 2xl:text-[36px]">
          <span className="sm:hidden">
            <KeyText display="gloam_live_7f3a…c21e" dots={8} />
          </span>
          <span className="max-sm:hidden">
            <KeyText display="gloam_live_7f3a…c21e" dots={12} />
          </span>
        </p>
      </div>

      {/* what the key brought in: each one hangs from the key on a short thread */}
      <ul aria-label="Payments counted to this key, newest first" className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-3 sm:gap-3">
        {ENTRIES.map((e, i) => (
          <li key={i} className="relative rounded-[14px] border border-line bg-panel/85 px-3.5 py-3 backdrop-blur-sm">
            <span aria-hidden className="absolute -top-3 left-6 h-3 w-px bg-line-strong max-sm:hidden" />
            <span className="flex items-center gap-2.5">
              <span
                aria-hidden
                className={`grid h-6 w-6 shrink-0 place-items-center rounded-full ${
                  e.kind === "private" ? "bg-sealed-soft text-sealed" : "bg-surface text-soft"
                }`}
              >
                {e.kind === "private" ? <LockGlyph size={10} /> : <OutGlyph />}
              </span>
              <span className="min-w-0 flex-1 truncate text-[13.5px] text-foreground">{e.title}</span>
              <span className="tnum shrink-0 text-[13.5px] text-foreground">{e.fee}</span>
            </span>
            <span className="mt-1.5 flex items-center gap-2 pl-[34px] text-[12px] text-mute">
              {e.detail ? <span className="tnum text-soft">{e.detail}</span> : <SealDots n={4} className="text-sealed" label="Amount hidden" />}
              <span className="min-w-0 truncate">{e.where}</span>
              {e.live && <span className="livedot ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-sealed" aria-hidden />}
            </span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

/* ---------- one section: how it works, the fee, what we keep ---------- */

const HOW = [
  { k: "Sign in", v: EMBEDDED_WALLETS ? "With a wallet or your email. A signature, no money moves." : "With your wallet. A signature, no money moves." },
  { k: "Make a key", v: "Shown once, kept on your server. Gloam keeps only a fingerprint." },
  { k: "Relay payments", v: "Your users prove each payment. Your server sends it with your key." },
  { k: "Watch it count", v: "Each one shows in your portal once it lands." },
];

const FEES = [
  { k: "Private payment", v: "A flat fee, up to $1.00", why: "The amount is hidden from everyone, Gloam included." },
  { k: "Cash out", v: "A share, up to 1%", why: "The amount is public on chain, so a share is checkable." },
  { k: "Deposit", v: "A share, up to 1%", why: "Public too. Many partners leave it at zero." },
];

const KEPT = [
  { k: "Per payment", v: "The network, the kind, the transaction and the time." },
  { k: "When public", v: "The token and amount of deposits and cash outs, as the chain shows them." },
  { k: "Never", v: "Notes, secrets, balances, who received a private payment, or your key." },
];

function Column({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <h3 className="border-b border-foreground pb-3 text-[15px] text-foreground">{title}</h3>
      {children}
    </div>
  );
}

function Pairs({ rows }: { rows: { k: string; v: string; why?: string }[] }) {
  return (
    <dl className="divide-y divide-line">
      {rows.map((r) => (
        <div key={r.k} className="py-4">
          <dt className="text-[14px] text-foreground">{r.k}</dt>
          <dd className="mt-1 text-[14px] leading-relaxed text-soft">{r.v}</dd>
          {r.why && <dd className="mt-0.5 text-[13px] leading-relaxed text-mute">{r.why}</dd>}
        </div>
      ))}
    </dl>
  );
}

export default function PartnersPage() {
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <Header />

      <main>
        {/* hero: the promise across the full width, then the key it runs on */}
        <section className="mx-auto max-w-[1400px] px-4 pt-3 sm:px-7 sm:pt-6">
          <div className="gl-panel px-5 pb-6 pt-10 sm:px-12 sm:pb-9 sm:pt-11">
            <FlowField />
            <div className="relative">
              <p className="text-[15px] text-mute">Partner program</p>
              <h1 className="t-display-hero mt-3">
                <span className="block">Add privacy to your app.</span>
                <span className="block text-mute">Earn on every payment.</span>
              </h1>
            </div>
            <div className="relative mt-7 grid grid-cols-1 gap-8 sm:mt-9 lg:grid-cols-[minmax(0,1fr)_300px] lg:items-start lg:gap-14">
              <div className="order-2 min-w-0 max-w-[840px] lg:order-1">
                <KeyAndLedger />
              </div>
              <div className="order-1 lg:order-2 lg:pt-2">
                <p className="max-w-[34ch] text-[16px] leading-relaxed text-soft">
                  Give your users private payments with one API key. Every payment your app brings in counts to you.
                </p>
                <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
                  <Link href="/partners/dashboard" className="btn btn-ink btn-lg">
                    Get an API key
                  </Link>
                  <Link href="/docs/partners" className="gl-arrowlink">
                    Read the docs <span aria-hidden>→</span>
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </section>

        <LivePartnersSection />

        {/* everything else, in one place */}
        <section aria-labelledby="how" className="mx-auto max-w-[1180px] px-6 pt-24 sm:pt-28">
          <h2 id="how" className="t-display-l max-w-[18ch]">
            One key. <span className="text-mute">Every payment counted.</span>
          </h2>
          <div className="mt-10 grid grid-cols-1 gap-10 md:grid-cols-3 md:gap-8 lg:gap-12">
            <Column title="How it works">
              <Pairs rows={HOW} />
            </Column>
            <Column title="Your fee">
              <Pairs rows={FEES} />
              <p className="mt-2 text-[12.5px] leading-relaxed text-mute">
                Not charged yet: your portal shows what your setting would earn. The only fee on mainnet today is
                Gloam&apos;s own {CASH_OUT_FEE_PERCENT} on cash outs.
              </p>
            </Column>
            <Column title="What we keep">
              <Pairs rows={KEPT} />
            </Column>
          </div>
        </section>

        {/* the close */}
        <section aria-labelledby="start" className="mx-auto max-w-[1180px] px-6 pb-24 pt-24 sm:pb-32 sm:pt-28">
          <div className="flex flex-col items-start gap-8 border-t border-foreground pt-10 sm:flex-row sm:items-end sm:justify-between">
            <h2 id="start" className="t-display-l max-w-[18ch]">
              Start with a test key. <span className="text-mute">Go live when you are ready.</span>
            </h2>
            <div className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-3">
              <Link href="/partners/dashboard" className="btn btn-ink btn-lg">
                Get an API key
              </Link>
              <Link href="/docs/partners" className="gl-arrowlink">
                API reference <span aria-hidden>→</span>
              </Link>
            </div>
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
}
