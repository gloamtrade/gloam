import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { contestDay } from "@/lib/contest";
import { WRITING_ENTRIES, badgeOf, excerpt, writingHeading, writingLead, writingSize, writingStanding } from "@/lib/contestGallery";
import { WRITING_CONTEST } from "@/lib/writingContest";
import { Article, Picture, Thread } from "../../../EntryContent";

/** One entry to the Gloam Writing Contest, to read in full: the thread post by post, or the X Article. */

export const dynamicParams = false;

export function generateStaticParams() {
  return WRITING_ENTRIES.map((e) => ({ n: String(e.n) }));
}

const find = (n: string) => WRITING_ENTRIES.find((e) => String(e.n) === n) ?? null;

export async function generateMetadata({ params }: { params: Promise<{ n: string }> }): Promise<Metadata> {
  const e = find((await params).n);
  if (!e) return {};
  const title = `${writingHeading(e).title} · ${WRITING_CONTEST.name}`;
  const description = excerpt(writingLead(e) || `By @${e.handle} for the ${WRITING_CONTEST.name}.`, 160);
  return {
    title: { absolute: title },
    description,
    // X's video host refuses a request that names another site as its referrer, so these pages name none
    referrer: "no-referrer",
    alternates: { canonical: `/contest/writers/entries/${e.n}` },
    openGraph: {
      title,
      description,
      url: `/contest/writers/entries/${e.n}`,
      siteName: "Gloam",
      type: "article",
      ...(e.article?.cover ? { images: [{ url: e.article.cover }] } : {}),
    },
    twitter: { card: "summary_large_image", title, description, site: "@gloamtrade" },
  };
}

export default async function WritingEntryPage({ params }: { params: Promise<{ n: string }> }) {
  const e = find((await params).n);
  if (!e) notFound();
  const i = WRITING_ENTRIES.indexOf(e);
  const prev = WRITING_ENTRIES[i - 1] ?? null;
  const next = WRITING_ENTRIES[i + 1] ?? null;
  const badge = badgeOf(writingStanding(e));
  const who = e.author?.name || e.name;
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <Header />
      <main className="mx-auto max-w-[760px] px-5 pb-24 pt-14 sm:px-7 sm:pt-20">
        <Link href="/contest/writers/entries" className="gl-arrowlink text-[14px]">
          <span aria-hidden>←</span> All {WRITING_ENTRIES.length} entries
        </Link>

        <header className="mt-8">
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[14px] text-mute">
            <span className="tnum">Entry #{e.n}</span>
            <span aria-hidden>·</span>
            <span>{e.article ? "X Article" : "Thread on X"}</span>
            {e.found && (
              <>
                <span aria-hidden>·</span>
                <span className="tnum">{writingSize(e)}</span>
              </>
            )}
            {badge && (
              <span
                className={`rounded-full px-2.5 py-1 text-[12px] font-medium ${badge.tone === "winner" ? "bg-sealed text-panel" : "bg-sealed-soft text-sealed"}`}
              >
                {badge.label}
              </span>
            )}
          </p>
          <h1 className="mt-4 text-balance text-[32px] font-light leading-[1.12] tracking-[-0.02em] sm:text-[44px]">{e.title.trim() || `Entry #${e.n}`}</h1>
          <div className="mt-6 flex flex-wrap items-center justify-between gap-4">
            <p className="flex min-w-0 items-center gap-3 text-[15px]">
              {e.author?.avatar && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={e.author.avatar} alt="" width={36} height={36} referrerPolicy="no-referrer" className="h-9 w-9 shrink-0 rounded-full" />
              )}
              <span className="min-w-0">
                <span className="block truncate text-foreground">{who}</span>
                <span className="block text-mute">
                  <a href={`https://x.com/${e.handle}`} target="_blank" rel="noopener noreferrer" className="hover:text-foreground">
                    @{e.handle}
                  </a>
                  {e.postedAt ? ` · ${contestDay(e.postedAt)}` : ""}
                </span>
              </span>
            </p>
            <a href={e.url} target="_blank" rel="noopener noreferrer" className="btn btn-ghost">
              Read on X <span aria-hidden>↗</span>
            </a>
          </div>
        </header>

        <div className="mt-10 border-t border-line pt-10">
          {!e.found ? (
            <p className="text-[16px] text-mute">This post is no longer on X.</p>
          ) : e.article ? (
            <>
              {e.article.cover && (
                <div className="mb-8">
                  <Picture m={{ src: e.article.cover }} />
                </div>
              )}
              <Article blocks={e.article.blocks} />
            </>
          ) : (
            <>
              <Thread posts={e.posts} title={e.title || `Entry #${e.n}`} />
              {e.posts.length < WRITING_CONTEST.minThreadPosts && (
                <p className="mt-10 text-[14px] text-mute">
                  X showed us {e.posts.length} {e.posts.length === 1 ? "post" : "posts"} of this one.{" "}
                  <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-foreground underline decoration-line-strong underline-offset-4">
                    Read it in full on X
                  </a>
                  .
                </p>
              )}
            </>
          )}
        </div>

        <nav aria-label="More entries" className="mt-16 flex items-center justify-between gap-4 border-t border-line pt-6 text-[14px]">
          {prev ? (
            <Link href={`/contest/writers/entries/${prev.n}`} className="gl-arrowlink min-w-0">
              <span aria-hidden>←</span> <span className="truncate">#{prev.n}</span>
            </Link>
          ) : (
            <span />
          )}
          {next ? (
            <Link href={`/contest/writers/entries/${next.n}`} className="gl-arrowlink min-w-0 text-right">
              <span className="truncate">#{next.n}</span> <span aria-hidden>→</span>
            </Link>
          ) : (
            <span />
          )}
        </nav>
      </main>
      <Footer />
    </div>
  );
}
