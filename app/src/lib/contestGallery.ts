/**
 * Every entry to Gloam's contests, as the entry pages show them
 * (/contest/entries and /contest/writers/entries). The data is a snapshot of
 * the posts on X made by scripts/contest-snapshot.mts (app/src/data/contest);
 * entrants agreed Gloam may use their entries for marketing, with credit.
 *
 * Winners and honourable mentions come from the results in lib/contest
 * (CONTEST_RESULTS) and lib/writingContest (WRITING_RESULTS): an entry is
 * marked only once its contest's results are set, so nothing is shown early.
 */
import videoData from "@/data/contest/videos.json";
import writingData from "@/data/contest/writing.json";
import { CONTEST_RESULTS, placeLabel, type ContestPlace } from "./contest";
import { WRITING_RESULTS } from "./writingContest";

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

export type WritingEntry = {
  n: number;
  name: string;
  handle: string;
  url: string;
  kind: "thread" | "article";
  title: string;
  submittedAt: string;
  author: Author;
  postedAt: string | null;
  found: boolean;
  posts: Post[];
  article: { title: string; cover: string | null; blocks: ArticleBlock[] } | null;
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
export const WRITING_ENTRIES = (writingData as { entries: WritingEntry[] }).entries.slice().sort((a, b) => a.n - b.n);
/** When the posts were read from X. */
export const VIDEO_SNAPSHOT_AT = (videoData as { at: string }).at;
export const WRITING_SNAPSHOT_AT = (writingData as { at: string }).at;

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
export const writingStanding = (e: WritingEntry) => standingIn(WRITING_RESULTS, e);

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

/** What a writing entry opens with: the article's first paragraph, or the thread's first post. */
export function writingLead(e: WritingEntry): string {
  if (e.article) {
    const p = e.article.blocks.find((b) => b.t === "p");
    return p && "s" in p ? p.s : "";
  }
  return e.posts[0]?.text ?? "";
}

/**
 * What a writing entry is called: its title, or, for a thread sent without one
 * (titles were optional), its opening line. `rest` is what the card shows under it.
 */
export function writingHeading(e: WritingEntry): { title: string; rest: string } {
  const lead = writingLead(e).trim();
  if (e.title.trim()) return { title: e.title.trim(), rest: lead };
  const lines = lead.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const first = lines[0] ?? "";
  return { title: excerpt(first, 110) || `Entry #${e.n}`, rest: lines.slice(1).join(" ") };
}

/** How long a writing entry is: posts in a thread, words in an article. */
export function writingSize(e: WritingEntry): string {
  if (e.article) {
    const words = e.article.blocks.reduce((n, b) => n + ("s" in b ? b.s.split(/\s+/).filter(Boolean).length : 0), 0);
    return `${words.toLocaleString("en-US")} words`;
  }
  return `${e.posts.length} ${e.posts.length === 1 ? "post" : "posts"}`;
}
