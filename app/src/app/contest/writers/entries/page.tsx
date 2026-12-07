import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { contestDay } from "@/lib/contest";
import { WRITING_ENTRIES, badgeOf, excerpt, placed, writingHeading, writingSize, writingStanding, type WritingEntry } from "@/lib/contestGallery";
import { WRITING_CONTEST, WRITING_RESULTS } from "@/lib/writingContest";
import { WritingGallery, type WritingCard } from "../../EntryGallery";

/**
 * /contest/writers/entries: every thread and X Article sent to the Gloam
 * Writing Contest, each readable on its own page. Once the results are set
 * (lib/writingContest WRITING_RESULTS) the winners and honourable mentions
 * lead and carry a mark in the list; until then nobody is marked.
 */

const TITLE = `All ${WRITING_ENTRIES.length} entries · ${WRITING_CONTEST.name}`;
const DESCRIPTION = `Every thread and X Article sent to the ${WRITING_CONTEST.name}, ${contestDay(WRITING_CONTEST.opensAt, false)} to ${contestDay(WRITING_CONTEST.closesAt)}. Read them all.`;

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: "/contest/writers/entries" },
  openGraph: { title: TITLE, description: DESCRIPTION, url: "/contest/writers/entries", siteName: "Gloam", type: "website" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, site: "@gloamtrade" },
};

const BASE = "/contest/writers/entries";

const card = (e: WritingEntry): WritingCard => {
  const h = writingHeading(e);
  return {
  n: e.n,
  title: h.title,
  name: e.author?.name || e.name,
  handle: e.handle,
  kind: e.article ? "article" : "thread",
  lead: excerpt(h.rest, 220),
  size: e.found ? writingSize(e) : "No longer on X",
  badge: badgeOf(writingStanding(e)),
  };
};

export default function WritingEntriesPage() {
  const top = placed(WRITING_ENTRIES, WRITING_RESULTS);
  // counted from what X shows: an entry sent as an article but posted as a thread counts as a thread
  const articles = WRITING_ENTRIES.filter((e) => e.article).length;
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <Header />
      <main className="pb-24">
        <section className="mx-auto max-w-[1240px] px-5 pt-16 sm:px-7 sm:pt-24">
          <Link href={WRITING_CONTEST.path} className="gl-arrowlink text-[14px]">
            <span aria-hidden>←</span> {WRITING_CONTEST.name}
          </Link>
          <h1 className="t-display-xl mt-6 max-w-[16ch]">All {WRITING_ENTRIES.length} entries.</h1>
          <p className="mt-6 max-w-[54ch] text-[18px] leading-[1.55] text-soft">
            {WRITING_ENTRIES.length - articles} threads and {articles} X Articles, sent from {contestDay(WRITING_CONTEST.opensAt, false)} to{" "}
            {contestDay(WRITING_CONTEST.closesAt)}. Every one is here to read.
            {WRITING_RESULTS ? " The winners and honourable mentions are marked." : ""}
          </p>
        </section>

        {top.winners.length > 0 && (
          <section aria-labelledby="top-title" className="mx-auto max-w-[1240px] px-5 pt-16 sm:px-7 sm:pt-20">
            <h2 id="top-title" className="t-label">
              Winners
            </h2>
            <WritingGallery items={top.winners.map(card)} base={BASE} search={false} />
            {top.honourable.length > 0 && (
              <>
                <h2 className="t-label mt-16">Honourable mentions</h2>
                <WritingGallery items={top.honourable.map(card)} base={BASE} search={false} />
              </>
            )}
          </section>
        )}

        <section aria-labelledby="all-title" className="mx-auto max-w-[1240px] px-5 pt-16 sm:px-7 sm:pt-20">
          <h2 id="all-title" className="t-label mb-6">
            Every entry
          </h2>
          <WritingGallery items={WRITING_ENTRIES.map(card)} base={BASE} />
        </section>
      </main>
      <Footer />
    </div>
  );
}
