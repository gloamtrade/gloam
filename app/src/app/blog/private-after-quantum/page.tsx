import type { Metadata } from "next";
import { AppLink } from "@/components/AppLink";
import { ArticleLayout } from "@/components/blog/ArticleLayout";
import { ArrowUpRight } from "@/components/ui/ArrowUpRight";

const title = "Private money that stays private after quantum computers";
const description =
  "What a quantum computer could and could not open on Gloam, and our move to post-quantum encryption for every private payment.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/blog/private-after-quantum" },
  authors: [{ name: "Duke", url: "https://x.com/dukedotsol" }],
  openGraph: {
    title,
    description,
    url: "/blog/private-after-quantum",
    siteName: "Gloam",
    type: "article",
    publishedTime: "2026-12-03",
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
  { k: "Standard", v: "ML-KEM-768" },
  { k: "Sealed with", v: "ML-KEM and P-256" },
  { k: "Covers", v: "Payment notes" },
  { k: "Status", v: "Rolling out" },
];

export default function PrivateAfterQuantumPost() {
  return (
    <ArticleLayout
      slug="private-after-quantum"
      lede={
        <p>
          Quantum computers will break the encryption most of crypto runs on, and anything
          encrypted on a public chain today can be saved and opened once they arrive. Private money
          has to stay private for decades, not just until the next breakthrough. Today we&apos;re
          starting Gloam&apos;s move to post-quantum cryptography.
        </p>
      }
      facts={GLANCE}
      sources={{
        title: "Sources",
        items: [
          { label: "NIST FIPS 203: the ML-KEM standard", href: "https://csrc.nist.gov/pubs/fips/203/final" },
          {
            label: "Ethereum Foundation: BN254 security warning",
            href: "https://blog.ethereum.org/2026/12/06/bn254-security-warning",
          },
          {
            label: "The Hacker News: NSA urges immediate post-quantum migration",
            href: "https://thehackernews.com/2026/12/nsa-urges-immediate-post-quantum.html",
          },
        ],
      }}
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
      <p>
        <strong>Update, 9 December 2026.</strong> The move is done. Every Gloam vault on an EVM
        mainnet now checks hash-based proofs, with no trusted setup. Money added before the move
        stays in the old vault until you move it: open the app and the Vault home shows Move to
        the new vault.
      </p>
      <p>
        <strong>Update, 7 December 2026.</strong> The Ethereum Foundation now says BN254, the
        curve our vaults on EVM chains check proofs on, should be treated as insecure against
        ordinary computers too, not only quantum ones. That moves the proof upgrade from later to
        now. The details are under What comes next.
      </p>

      <h2>The problem with public chains</h2>
      <p>
        Every wallet that has ever sent a transaction has its public key on the record. A large
        enough quantum computer can work the private key out from it. Encrypted data is exposed
        the same way: anyone can store it now and decrypt it later. That&apos;s called harvest
        now, decrypt later, and it&apos;s why the NSA is urging everyone to move to post-quantum
        cryptography now, not when the machines arrive.
      </p>
      <p>
        For private money this matters more than for anyone. A public payment is already public.
        A private one is only private for as long as its encryption holds.
      </p>

      <h2>What already holds</h2>
      <p>
        Your private balance on Gloam isn&apos;t guarded by a public key. It&apos;s a commitment:
        a hash of a secret only you hold, together with the amount and the token. Spending it means
        proving you know that secret, and a quantum computer gets no shortcut through a hash.
      </p>
      <p>
        The proofs that move your money reveal nothing about you. They hold no information about
        the secret or the amount for anyone to pull out, however much computing power they bring.
        The payments you&apos;ve already made keep that, today and after quantum computers arrive.
      </p>
      <p>
        On Starknet, every move is checked by a STARK proof, which rests on hashes too.
      </p>

      <h2>What we&apos;re upgrading</h2>
      <p>
        A payment to a Gloam address carries a sealed note: what the person you paid needs to open
        their money. Today that note is sealed with P-256, an elliptic curve, and your Gloam address
        is its public key. A future quantum computer could work out the key behind an address and
        open notes saved along the way.
      </p>
      <p>
        We&apos;re moving those notes to ML-KEM-768, the post-quantum standard NIST published as
        FIPS 203. Every note will be sealed twice, with ML-KEM and with the curve we use today. It&apos;s
        the same hybrid approach Chrome and Cloudflare already use to protect web traffic: breaking
        one isn&apos;t enough to open it.
      </p>
      <p>
        Your Gloam address upgrades on its own when you update the app, and older addresses keep
        working. @names follow once their records carry the new key. The SDK and MCP get it in the
        same release, so agents that pay privately get it too.
      </p>
      <p>
        Notes sent before the upgrade keep the encryption they were sent with, which is why
        we&apos;re shipping this now rather than later.
      </p>

      <h2>What comes next</h2>
      <p>
        Proofs were the last piece, and the timeline changed. Our vaults on EVM chains checked
        Groth16 proofs on BN254. On 6 December the Ethereum Foundation said BN254 should be
        treated as insecure even against ordinary computers. Someone who breaks it could forge new
        proofs. They still couldn&apos;t read old ones: the proofs hold nothing about you to pull
        out.
      </p>
      <p>
        So we moved the vaults to hash-based proofs now, not when quantum computers arrive. Since
        9 December every Gloam vault on an EVM mainnet checks post-quantum proofs, and new
        deposits go to the new vaults. Money added before stays in the old vault until its owner
        moves it, in one transaction, and only the owner can start a move. Private swaps are
        paused while balances move.
      </p>
      <p>
        We won&apos;t call Gloam quantum-proof, and nobody honest can yet. We&apos;d rather tell
        you exactly what holds, what we&apos;re upgrading and what comes after.
      </p>

      <h2>Why it matters</h2>
      <p>
        Money anyone can read fails the people who use it: your salary, your savings and who you
        pay, all on display. Gloam exists to fix that, and a fix with an expiry date isn&apos;t a
        fix. Private money has to be built for the day quantum computers arrive, so we&apos;re
        starting now.
      </p>
    </ArticleLayout>
  );
}
