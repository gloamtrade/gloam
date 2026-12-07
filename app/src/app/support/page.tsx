import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";

const description = "How to reach the Gloam team, where to check if a network is down, and answers to the questions people ask most.";

export const metadata: Metadata = {
  title: "Support",
  description,
  alternates: { canonical: "/support" },
  openGraph: { title: "Gloam support", description, url: "/support", siteName: "Gloam", type: "website" },
};

const EMAIL = "hello@gloam.trade";

const inlineLink =
  "text-foreground underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-foreground";

const PLACES: { label: string; sub: string; href: string; external?: boolean }[] = [
  { label: "Docs", sub: "Guides for the app, the SDK and agents", href: "/docs" },
  { label: "Status", sub: "Whether each network is working right now", href: "https://status.gloam.trade", external: true },
  { label: "X", sub: "@gloamtrade, for news and replies", href: "https://x.com/gloamtrade", external: true },
  { label: "Telegram", sub: "The Gloam group", href: "https://t.me/gloamhq", external: true },
];

const ANSWERS: { q: string; a: ReactNode }[] = [
  {
    q: "I can't see my balance after signing in",
    a: "Sign in the same way you signed up: the same email, Google or Apple account, or the same passkey. Another way in can open a different account.",
  },
  {
    q: "A payment hasn't arrived",
    a: (
      <>
        Most land within a few minutes. Check the{" "}
        <a href="https://status.gloam.trade" target="_blank" rel="noreferrer" className={inlineLink}>
          status page
        </a>{" "}
        for the network it was sent on. If it still hasn&apos;t arrived after an hour, write to us with the network and roughly when it was sent.
      </>
    ),
  },
  {
    q: "Can you reverse a payment or recover my keys?",
    a: "No. Gloam never holds your money or your keys, so nobody can undo a confirmed payment or bring back a lost key. A backup is what lets you sign in again on a new phone or browser.",
  },
  {
    q: "Someone messaged me saying they're from Gloam",
    a: "We never ask for your recovery phrase, backup, keys or a payment to fix anything. The team isn't responsible for deals made in direct messages.",
  },
  {
    q: "How do I delete my account?",
    a: (
      <>
        In the Gloam app, open Settings and tap Delete account. Move any money out first: the app won&rsquo;t delete an
        account that still holds a balance. You can also write to{" "}
        <a href={`mailto:${EMAIL}`} className={inlineLink}>
          {EMAIL}
        </a>{" "}
        from the email you signed in with, and we will delete it for you. Deleting removes your account and wallet at
        Turnkey, your recovery backup on our servers and the app&rsquo;s data on that phone. Payments already made stay on
        the blockchain, which nobody can erase, and our hosting provider&rsquo;s request logs are gone within 30 days. The
        details are in section 13 of the{" "}
        <Link href="/privacy" className={inlineLink}>
          privacy policy
        </Link>
        .
      </>
    ),
  },
  {
    q: "I found a security issue",
    a: (
      <>
        Please report it privately. How to report and what we cover is on the{" "}
        <Link href="/security" className={inlineLink}>
          security page
        </Link>
        .
      </>
    ),
  },
];

export default function SupportPage() {
  return (
    <div className="min-h-screen bg-panel text-foreground">
      <Header />

      <main className="mx-auto max-w-[1240px] px-6 pb-8 pt-12 sm:pt-20">
        <article className="mx-auto min-w-0 max-w-[68ch]">
          <p className="t-label">Support</p>
          <h1 className="t-display-l mt-4">Get help</h1>
          <p className="mt-5 text-[15.5px] leading-[1.75] text-soft">
            Write to{" "}
            <a href={`mailto:${EMAIL}`} className={inlineLink}>
              {EMAIL}
            </a>
            . Say which network you used and whether it was the app or the website. Never send your recovery phrase, backup or keys.
          </p>

          <ul className="mt-10 border-t border-line">
            {PLACES.map((p) => (
              <li key={p.label} className="border-b border-line">
                <a
                  href={p.href}
                  {...(p.external ? { target: "_blank", rel: "noreferrer" } : {})}
                  className="flex min-h-14 items-center justify-between gap-6 py-3 transition-colors hover:text-foreground"
                >
                  <span className="min-w-0">
                    <span className="block text-[15.5px] font-medium text-foreground">{p.label}</span>
                    <span className="block text-[14px] text-mute">{p.sub}</span>
                  </span>
                  <span aria-hidden className="shrink-0 text-mute">
                    {p.external ? "↗" : "→"}
                  </span>
                </a>
              </li>
            ))}
          </ul>

          <h2 className="mt-16 text-[24px] leading-snug tracking-[-0.015em]">Answers</h2>
          <div className="mt-6 space-y-8 text-[15.5px] leading-[1.75] text-soft">
            {ANSWERS.map((x) => (
              <section key={x.q}>
                <h3 className="font-medium text-foreground">{x.q}</h3>
                <p className="mt-2">{x.a}</p>
              </section>
            ))}
          </div>

          <div className="mt-16 border-t border-line pt-6">
            <Link href="/" className="gl-arrowlink">
              <span aria-hidden>←</span> Back to home
            </Link>
          </div>
        </article>
      </main>

      <Footer />
    </div>
  );
}
