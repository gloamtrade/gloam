import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { CONTEST, contestDay } from "@/lib/contest";
import { VIDEO_ENTRIES, badgeOf, clock, excerpt, videoStanding } from "@/lib/contestGallery";
import { Linked, Player } from "../../EntryContent";

/** One film sent to the Gloam Video Contest: the video, its post and what the entrant said it shows. */

export const dynamicParams = false;

export function generateStaticParams() {
  return VIDEO_ENTRIES.map((e) => ({ n: String(e.n) }));
}

const find = (n: string) => VIDEO_ENTRIES.find((e) => String(e.n) === n) ?? null;

export async function generateMetadata({ params }: { params: Promise<{ n: string }> }): Promise<Metadata> {
  const e = find((await params).n);
  if (!e) return {};
  const who = e.author?.name || e.name;
  const title = `${who} · ${CONTEST.name}`;
  const description = excerpt(e.about || e.post?.text || `A film by @${e.handle} for the ${CONTEST.name}.`, 160);
  return {
    title: { absolute: title },
    description,
    // X's video host refuses a request that names another site as its referrer, so these pages name none
    referrer: "no-referrer",
    alternates: { canonical: `/contest/entries/${e.n}` },
    openGraph: {
      title,
      description,
      url: `/contest/entries/${e.n}`,
      siteName: "Gloam",
      type: "video.other",
      ...(e.post?.video?.poster ? { images: [{ url: e.post.video.poster }] } : {}),
    },
    twitter: { card: "summary_large_image", title, description, site: "@gloamtrade" },
  };
}

export default async function VideoEntryPage({ params }: { params: Promise<{ n: string }> }) {
  const e = find((await params).n);
  if (!e) notFound();
  const i = VIDEO_ENTRIES.indexOf(e);
  const prev = VIDEO_ENTRIES[i - 1] ?? null;
  const next = VIDEO_ENTRIES[i + 1] ?? null;
  const badge = badgeOf(videoStanding(e));
  const who = e.author?.name || e.name;
  const video = e.post?.video ?? null;
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <Header />
      <main className="mx-auto max-w-[1000px] px-5 pb-24 pt-14 sm:px-7 sm:pt-20">
        <Link href="/contest/entries" className="gl-arrowlink text-[14px]">
          <span aria-hidden>←</span> All {VIDEO_ENTRIES.length} films
        </Link>

        <div className="mt-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2.5 text-[14px] text-mute">
              <span className="tnum">Entry #{e.n}</span>
              {badge && (
                <span
                  className={`rounded-full px-2.5 py-1 text-[12px] font-medium ${badge.tone === "winner" ? "bg-sealed text-panel" : "bg-sealed-soft text-sealed"}`}
                >
                  {badge.label}
                </span>
              )}
            </p>
            <h1 className="mt-3 flex items-center gap-3 text-[34px] font-light leading-[1.1] tracking-[-0.02em] sm:text-[44px]">
              {e.author?.avatar && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={e.author.avatar} alt="" width={44} height={44} referrerPolicy="no-referrer" className="h-10 w-10 shrink-0 rounded-full sm:h-11 sm:w-11" />
              )}
              <span className="min-w-0 break-words">{who}</span>
            </h1>
            <p className="mt-2 text-[15px] text-mute">
              <a href={`https://x.com/${e.handle}`} target="_blank" rel="noopener noreferrer" className="hover:text-foreground">
                @{e.handle}
              </a>
              {" · "}
              {e.network}
              {e.postedAt ? ` · ${contestDay(e.postedAt)}` : ""}
            </p>
          </div>
          <a href={e.url} target="_blank" rel="noopener noreferrer" className="btn btn-ghost">
            Watch on X <span aria-hidden>↗</span>
          </a>
        </div>

        <div className="mt-8">
          {video ? (
            <Player v={video} title={`${who}'s film for the ${CONTEST.name}`} />
          ) : (
            <div className="grid aspect-video place-items-center rounded-[18px] border border-line bg-surface px-6 text-center text-[15px] text-mute">
              This post is no longer on X.
            </div>
          )}
          {video?.seconds != null && <p className="tnum mt-3 text-[13px] text-mute">{clock(video.seconds)}</p>}
        </div>

        <div className="mt-10 grid gap-10 md:grid-cols-2">
          {e.post?.text && (
            <div className="min-w-0">
              <p className="t-label">The post</p>
              <p className="mt-3 whitespace-pre-line break-words text-[16px] leading-[1.65]">
                <Linked text={e.post.text} />
              </p>
            </div>
          )}
          {e.about && (
            <div className="min-w-0">
              <p className="t-label">What it shows, in the entrant&apos;s words</p>
              <p className="mt-3 text-[16px] leading-[1.65] text-soft">{e.about}</p>
            </div>
          )}
        </div>

        <nav aria-label="More entries" className="mt-16 flex items-center justify-between gap-4 border-t border-line pt-6 text-[14px]">
          {prev ? (
            <Link href={`/contest/entries/${prev.n}`} className="gl-arrowlink min-w-0">
              <span aria-hidden>←</span> <span className="truncate">#{prev.n} {prev.author?.name || prev.name}</span>
            </Link>
          ) : (
            <span />
          )}
          {next ? (
            <Link href={`/contest/entries/${next.n}`} className="gl-arrowlink min-w-0 text-right">
              <span className="truncate">#{next.n} {next.author?.name || next.name}</span> <span aria-hidden>→</span>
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
