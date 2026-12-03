import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { CoverMorph, PostMeta, PostRow } from "@/components/blog/PostCard";
import { PostCover } from "@/components/blog/PostCover";
import { PostFilter } from "@/components/blog/PostFilter";
import { POSTS, postHref } from "@/lib/posts";
import { liveMainnetNames } from "@/lib/mainnet";

const title = "Research";
const description =
  "Writing by Duke, founder of Gloam, on private money: why payments on public chains need privacy, the models for it, and what we ship.";

export const metadata: Metadata = {
  title,
  description,
  authors: [{ name: "Duke", url: "https://x.com/dukedotsol" }],
  alternates: { canonical: "/research" },
  openGraph: { title: "Gloam research", description, url: "/research", siteName: "Gloam", type: "website" },
};

/** The long reads on the site that explain Gloam itself. */
const EXPLAINED: { href: string; label: string; line: string }[] = [
  { href: "/mainnet", label: "Mainnet launch", line: `Gloam live on ${liveMainnetNames()} mainnet` },
  { href: "/token", label: "The $GLOAM token", line: "What it does, how buybacks work, and what comes next" },
  { href: "/docs/compare", label: "How Gloam compares", line: "Against Zama, Arcium, Tempo Zones, Helius Privacy and Railgun" },
  { href: "/whitepaper", label: "Whitepaper", line: "Thesis, architecture, cryptography and roadmap" },
  { href: "/docs/privacy-model", label: "What stays private", line: "What an explorer still shows, and what stays hidden" },
  { href: "/docs/threat-model", label: "Threat model", line: "Who can do what, including us, and the gaps we know about" },
];

/**
 * /research: one reading column. The newest post large at the top, then every
 * other post as a row, with a filter by kind, then the site's long reads.
 */
export default function ResearchPage() {
  const [latest, ...rest] = POSTS;

  return (
    <div className="post-ground flex min-h-screen flex-col">
      <Header />
      <main className="mx-auto w-full max-w-[848px] flex-1 px-6">
        <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3 pt-12 sm:pt-20">
          <h1 className="text-[36px] leading-[1.15] tracking-[-0.025em] text-foreground sm:text-[44px]">Research</h1>
          <p className="max-w-[40ch] pb-1.5 text-[14.5px] leading-relaxed text-mute sm:text-right">
            Private money, and what we ship. Written by{" "}
            <a
              href="https://x.com/dukedotsol"
              target="_blank"
              rel="noreferrer"
              className="text-soft underline decoration-line-strong underline-offset-4 transition-colors hover:text-foreground hover:decoration-foreground"
            >
              Duke
            </a>
            , founder of Gloam.
          </p>
        </header>

        {latest && (
          <section aria-label="Latest post" className="mt-10 sm:mt-14">
            <Link href={postHref(latest)} className="post-row group block rounded-[26px] outline-offset-4">
              <CoverMorph slug={latest.slug}>
                <PostCover id={latest.cover} size="feature" />
                <PostCover id={latest.cover} size="thumb" className="post-feature-small" />
              </CoverMorph>
              <h2 className="mt-7 text-balance text-[28px] leading-[1.2] tracking-[-0.02em] text-foreground decoration-line-strong decoration-1 underline-offset-[6px] group-hover:underline sm:text-[34px]">
                {latest.title}
              </h2>
              <p className="mt-3 max-w-[62ch] text-[16.5px] leading-relaxed text-soft">{latest.summary}</p>
              <PostMeta post={latest} kind className="mt-4" />
            </Link>
          </section>
        )}

        {rest.length > 0 && (
          <section aria-labelledby="recent-posts" className="mt-14 border-t border-line pt-12 sm:mt-16 sm:pt-14">
            <PostFilter title="Recent posts">
              {rest.map((p) => (
                <li key={p.slug} data-kind={p.kind}>
                  <PostRow post={p} />
                </li>
              ))}
            </PostFilter>
          </section>
        )}

        <section aria-labelledby="explained" className="mt-20 border-t border-line pt-12 sm:mt-24 sm:pt-14">
          <h2 id="explained" className="text-[24px] tracking-[-0.015em] text-foreground">
            Gloam, explained
          </h2>
          <p className="mt-2 max-w-[60ch] text-pretty text-[15px] leading-relaxed text-mute">
            The longer pages that say what Gloam is, what it hides and what it does not.
          </p>
          <ul className="mt-6 grid grid-cols-1 gap-x-10 sm:grid-cols-2">
            {EXPLAINED.map((d) => (
              <li key={d.href} className="border-t border-line">
                <Link href={d.href} className="group flex items-start justify-between gap-4 py-5">
                  <span>
                    <span className="block text-[16px] text-foreground">{d.label}</span>
                    <span className="mt-1 block text-[14px] leading-relaxed text-mute">{d.line}</span>
                  </span>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden
                    className="mt-1 shrink-0 text-faint transition-[color,transform] duration-200 group-hover:translate-x-0.5 group-hover:text-foreground"
                  >
                    <path d="M6 3.5L10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </main>
      <div className="mt-24">
        <Footer />
      </div>
    </div>
  );
}
