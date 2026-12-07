import type { Metadata } from "next";
import Link from "next/link";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { CONTEST, CONTEST_RESULTS, contestDay } from "@/lib/contest";
import { VIDEO_ENTRIES, badgeOf, clock, placed, videoStanding, type VideoEntry } from "@/lib/contestGallery";
import { VideoGallery, type VideoCard } from "../EntryGallery";
import { SECTION } from "../parts";

/**
 * /contest/entries: every film sent to the Gloam Video Contest, each with its
 * own page. Once the results are set (lib/contest CONTEST_RESULTS) the winners
 * and honourable mentions lead and carry a mark in the list.
 */

const TITLE = `All ${VIDEO_ENTRIES.length} entries · ${CONTEST.name}`;
const DESCRIPTION = `Every film sent to the ${CONTEST.name}, ${contestDay(CONTEST.opensAt, false)} to ${contestDay(CONTEST.closesAt)}. Watch them all.`;

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: "/contest/entries" },
  openGraph: { title: TITLE, description: DESCRIPTION, url: "/contest/entries", siteName: "Gloam", type: "website" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, site: "@gloamtrade" },
};

const BASE = "/contest/entries";

const card = (e: VideoEntry): VideoCard => ({
  n: e.n,
  name: e.author?.name || e.name,
  handle: e.handle,
  network: e.network,
  poster: e.post?.video?.poster ?? null,
  length: clock(e.post?.video?.seconds ?? null),
  badge: badgeOf(videoStanding(e)),
});

export default function VideoEntriesPage() {
  const top = placed(VIDEO_ENTRIES, CONTEST_RESULTS);
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <Header />
      <main className="pb-24">
        <section className="mx-auto max-w-[1240px] px-5 pt-16 sm:px-7 sm:pt-24">
          <Link href="/contest" className="gl-arrowlink text-[14px]">
            <span aria-hidden>←</span> {CONTEST.name}
          </Link>
          <h1 className="t-display-xl mt-6 max-w-[14ch]">All {VIDEO_ENTRIES.length} films.</h1>
          <p className="mt-6 max-w-[52ch] text-[18px] leading-[1.55] text-soft">
            Every entry to the {CONTEST.name}, sent from {contestDay(CONTEST.opensAt, false)} to {contestDay(CONTEST.closesAt)}.
            {CONTEST_RESULTS ? " The winners and honourable mentions are marked." : ""}
          </p>
        </section>

        {top.winners.length > 0 && (
          <section aria-labelledby="top-title" className={SECTION.replace("pt-24 sm:pt-36", "pt-16 sm:pt-20")}>
            <h2 id="top-title" className="t-label">
              Winners
            </h2>
            <div className="mt-6">
              <VideoGallery items={top.winners.map(card)} base={BASE} search={false} four />
            </div>
            {top.honourable.length > 0 && (
              <>
                <h2 className="t-label mt-16">Honourable mentions</h2>
                <div className="mt-6">
                  <VideoGallery items={top.honourable.map(card)} base={BASE} search={false} four />
                </div>
              </>
            )}
          </section>
        )}

        <section aria-labelledby="all-title" className={SECTION.replace("pt-24 sm:pt-36", "pt-16 sm:pt-20")}>
          <h2 id="all-title" className="t-label mb-6">
            Every entry
          </h2>
          <VideoGallery items={VIDEO_ENTRIES.map(card)} base={BASE} />
        </section>
      </main>
      <Footer />
    </div>
  );
}
