/**
 * Every entry to Gloam's video contest, as the entry pages show them
 * (/contest/entries). The data is a snapshot of
 * the posts on X made by scripts/contest-snapshot.mts (app/src/data/contest);
 * entrants agreed Gloam may use their entries for marketing, with credit.
 *
 * Winners and honourable mentions come from the results in lib/contest
 * (CONTEST_RESULTS): an entry is marked only once the results are set.
 * The writing contest's pages follow on branch feat/contest-writing-entries,
 * once its results are announced.
 */
import videoData from "@/data/contest/videos.json";
import { CONTEST_RESULTS, placeLabel, type ContestPlace } from "./contest";

export type Media = { src: string; w?: number; h?: number };
export type Video = { src: string; poster: string | null; seconds: number | null; w?: number; h?: number };
export type Post = { text: string; images: Media[]; video: Video | null };
export type ArticleBlock =
  | { t: "p" | "h1" | "h2" | "quote" | "ul" | "ol"; s: string; links?: { o: number; l: number; href: string }[] }
  | { t: "img"; src: string; w?: number; h?: number; caption?: string };

type Author = { name: string; avatar: string | null } | null;

export type VideoEntry = {
  n: number;
  name: string;
  handle: string;
  url: string;
  network: string;
  about: string;
  submittedAt: string;
  author: Author;
  postedAt: string | null;
  post: Post | null;
};


/** Where an entry finished, once its contest's results are out. */
export type Standing = { kind: "winner"; place: string; usd: number } | { kind: "honourable"; usd: number } | null;

/** How a card marks a standing. */
export type Badge = { label: string; tone: "winner" | "honourable" } | null;

export function badgeOf(s: Standing): Badge {
  if (!s) return null;
  return s.kind === "winner" ? { label: s.place, tone: "winner" } : { label: "Honourable mention", tone: "honourable" };
}

export const VIDEO_ENTRIES = (videoData as { entries: VideoEntry[] }).entries.slice().sort((a, b) => a.n - b.n);
/** When the posts were read from X. */
export const VIDEO_SNAPSHOT_AT = (videoData as { at: string }).at;

const statusId = (url: string) => /\/status\/(\d+)/.exec(url)?.[1] ?? null;

/** An entry's standing in a set of results, matched by the post (or, failing that, the handle). */
function standingIn(
  results: { winners: ContestPlace[]; honourable: ContestPlace[] } | null,
  entry: { url: string; handle: string }
): Standing {
  if (!results) return null;
  const id = statusId(entry.url);
  const same = (p: ContestPlace) => (id && statusId(p.postUrl) === id) || p.handle.toLowerCase() === entry.handle.toLowerCase();
  const w = results.winners.findIndex(same);
  if (w >= 0) return { kind: "winner", place: placeLabel(w), usd: results.winners[w]!.usd };
  const h = results.honourable.find(same);
  return h ? { kind: "honourable", usd: h.usd } : null;
}

export const videoStanding = (e: VideoEntry) => standingIn(CONTEST_RESULTS, e);

/** The winners first, in place order, then the honourable mentions: the entries a results section leads with. */
export function placed<E extends { url: string; handle: string }>(entries: E[], results: { winners: ContestPlace[]; honourable: ContestPlace[] } | null) {
  if (!results) return { winners: [] as E[], honourable: [] as E[] };
  const pick = (list: ContestPlace[]) =>
    list.map((p) => entries.find((e) => standingIn({ winners: [p], honourable: [] }, e)?.kind === "winner")).filter((e): e is E => Boolean(e));
  return { winners: pick(results.winners), honourable: pick(results.honourable) };
}

/** "1:23" */
export function clock(seconds: number | null): string | null {
  if (seconds == null) return null;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The first words of a text, cut at a word, for a card. */
export function excerpt(text: string, max = 180): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20)).trim()}…`;
}
