/**
 * Builds the contest entry pages' data (app/src/data/contest/*.json) from the
 * review sheets' CSV exports and what each post shows on X, read through
 * fxtwitter's public API. Run it again before an announcement to pick up late
 * edits; the pages read only the JSON it writes.
 *
 * Kept per entry: the entry number, name, X handle, post link and what the
 * entrant typed about it (title or "what it shows"), plus the post itself: its
 * text, a thread's posts, an X Article's blocks, images and the video. Nothing
 * else from the sheets (no reviewers, batches, scores, checks or emails).
 * Entrants agreed Gloam may use their entry for marketing, with credit.
 *
 * Run from app/:
 *   ../mcp/node_modules/.bin/tsx scripts/contest-snapshot.mts \
 *     --videos "<Gloam Contest Review>/entries-for-review.csv" \
 *     --writing "<Gloam Writing Review>/entries.csv"
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "../src/data/contest");
const API = "https://api.fxtwitter.com";
const UA = "GloamContestSnapshot/1.0";

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? null) : null;
}

/** RFC 4180 rows, quotes and newlines inside quotes included. */
function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  const [head, ...body] = rows.filter((r) => r.some((x) => x.trim()));
  return body.map((r) => Object.fromEntries(head!.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

async function get(path: string): Promise<Record<string, unknown> | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${API}${path}`, { headers: { "user-agent": UA }, signal: AbortSignal.timeout(20_000) });
      if (res.status === 404) return null;
      if (res.ok) return (await res.json()) as Record<string, unknown>;
    } catch {
      // try again
    }
    await sleep(1_500 * (attempt + 1));
  }
  return null;
}

const statusId = (url: string) => /\/status\/(\d+)/.exec(url)?.[1] ?? null;

type Tweet = {
  id: string;
  text?: string;
  created_timestamp?: number;
  author?: { name?: string; screen_name?: string; avatar_url?: string };
  media?: {
    photos?: { url: string; width?: number; height?: number }[];
    videos?: { url: string; thumbnail_url?: string; duration?: number; width?: number; height?: number; variants?: { url: string; bitrate?: number }[] }[];
  };
  article?: Article;
};
type Article = {
  title?: string;
  cover_media?: { media_info?: { original_img_url?: string } };
  content?: { blocks?: Block[]; entityMap?: { key: string; value: { type: string; data: Record<string, unknown> } }[] };
  media_entities?: { media_id: string; media_info?: { original_img_url?: string; original_img_width?: number; original_img_height?: number } }[];
};
type Block = { type: string; text: string; entityRanges?: { key: number; offset: number; length: number }[] };

export type Media = { src: string; w?: number; h?: number };
export type Video = { src: string; poster: string | null; seconds: number | null; w?: number; h?: number };
export type Post = { text: string; images: Media[]; video: Video | null };
export type ArticleBlock =
  | { t: "p" | "h1" | "h2" | "quote" | "ul" | "ol"; s: string; links?: { o: number; l: number; href: string }[] }
  | { t: "img"; src: string; w?: number; h?: number; caption?: string };

/** The 720p MP4 (or the smallest above it, else the best there is): plenty for a page, a fraction of 1080p. */
function videoOf(t: Tweet): Video | null {
  const v = t.media?.videos?.[0];
  if (!v) return null;
  const mp4 = (v.variants ?? []).filter((x) => /\.mp4/.test(x.url) && (x.bitrate ?? 0) > 0).sort((a, b) => (a.bitrate ?? 0) - (b.bitrate ?? 0));
  const pick = mp4.find((x) => /1280x720|720x1280/.test(x.url)) ?? mp4.find((x) => (x.bitrate ?? 0) >= 2_000_000) ?? mp4[mp4.length - 1];
  return { src: pick?.url ?? v.url, poster: v.thumbnail_url ?? null, seconds: v.duration ? Math.round(v.duration) : null, w: v.width, h: v.height };
}

function postOf(t: Tweet): Post {
  return {
    text: (t.text ?? "").trim(),
    images: (t.media?.photos ?? []).map((p) => ({ src: p.url, w: p.width, h: p.height })),
    video: videoOf(t),
  };
}

function articleBlocks(a: Article): ArticleBlock[] {
  const ents = new Map((a.content?.entityMap ?? []).map((e) => [String(e.key), e.value]));
  const media = new Map((a.media_entities ?? []).map((m) => [m.media_id, m.media_info]));
  const out: ArticleBlock[] = [];
  for (const b of a.content?.blocks ?? []) {
    if (b.type === "atomic") {
      for (const r of b.entityRanges ?? []) {
        const e = ents.get(String(r.key));
        if (e?.type !== "MEDIA") continue;
        const items = (e.data.mediaItems as { mediaId?: string }[] | undefined) ?? [];
        for (const it of items) {
          const info = it.mediaId ? media.get(it.mediaId) : undefined;
          if (info?.original_img_url) {
            out.push({ t: "img", src: info.original_img_url, w: info.original_img_width, h: info.original_img_height, ...(typeof e.data.caption === "string" && e.data.caption ? { caption: e.data.caption } : {}) });
          }
        }
      }
      continue;
    }
    const s = b.text ?? "";
    if (!s.trim()) continue;
    const t =
      b.type === "header-one" ? "h1" : b.type === "header-two" ? "h2" : b.type === "blockquote" ? "quote" : b.type === "unordered-list-item" ? "ul" : b.type === "ordered-list-item" ? "ol" : "p";
    const links = (b.entityRanges ?? [])
      .map((r) => {
        const e = ents.get(String(r.key));
        const href = e?.type === "LINK" ? String(e.data.url ?? "") : "";
        return /^https?:\/\//.test(href) ? { o: r.offset, l: r.length, href } : null;
      })
      .filter((x): x is { o: number; l: number; href: string } => Boolean(x));
    out.push({ t, s, ...(links.length ? { links } : {}) });
  }
  return out;
}

const author = (t: Tweet | null) => (t?.author ? { name: t.author.name ?? "", avatar: t.author.avatar_url ?? null } : null);

async function videos(path: string) {
  const rows = parseCsv(readFileSync(path, "utf8"));
  const out = [];
  for (const r of rows) {
    const url = r["Video"] ?? "";
    const id = statusId(url);
    const tw = id ? ((await get(`/status/${id}`))?.tweet as Tweet | undefined) ?? null : null;
    out.push({
      n: Number(r["#"]),
      name: r["Name"] ?? "",
      handle: (r["X handle"] ?? "").replace(/^@/, ""),
      url,
      network: r["Network"] ?? "",
      about: r["What it shows"] ?? "",
      submittedAt: r["Submitted (UTC)"] ?? "",
      author: author(tw),
      postedAt: tw?.created_timestamp ? new Date(tw.created_timestamp * 1000).toISOString() : null,
      post: tw ? postOf(tw) : null,
    });
    process.stdout.write(`video ${r["#"]}${tw ? "" : " (not on X)"}\n`);
    await sleep(150);
  }
  return out;
}

async function writing(path: string) {
  const rows = parseCsv(readFileSync(path, "utf8"));
  const out = [];
  for (const r of rows) {
    const url = r["Link"] ?? "";
    const id = statusId(url);
    const one = id ? (((await get(`/status/${id}`))?.tweet as Tweet | undefined) ?? null) : null;
    let posts: Post[] = [];
    let article: { title: string; cover: string | null; blocks: ArticleBlock[] } | null = null;
    if (one?.article) {
      const a = one.article;
      article = { title: a.title ?? r["Title"] ?? "", cover: a.cover_media?.media_info?.original_img_url ?? null, blocks: articleBlocks(a) };
    } else if (one && id) {
      const th = (await get(`/2/thread/${id}`)) as { thread?: Tweet[] } | null;
      const mine = (th?.thread ?? []).filter((t) => !one.author?.screen_name || t.author?.screen_name === one.author.screen_name);
      posts = (mine.length ? mine : [one]).map(postOf);
    }
    out.push({
      n: Number(r["#"]),
      name: r["Name"] ?? "",
      handle: (r["X handle"] ?? "").replace(/^@/, ""),
      url,
      kind: r["Kind"] === "article" ? "article" : "thread",
      title: (article?.title || r["Title"]) ?? "",
      submittedAt: r["Submitted (UTC)"] ?? "",
      author: author(one),
      postedAt: one?.created_timestamp ? new Date(one.created_timestamp * 1000).toISOString() : null,
      found: Boolean(one),
      posts,
      article,
    });
    process.stdout.write(`writing ${r["#"]}${one ? (article ? " article" : ` thread ${posts.length}`) : " (not on X)"}\n`);
    await sleep(150);
  }
  return out;
}

mkdirSync(OUT, { recursive: true });
const v = arg("videos");
const w = arg("writing");
if (!v && !w) throw new Error("Pass --videos <csv> and/or --writing <csv>.");
if (v) writeFileSync(join(OUT, "videos.json"), JSON.stringify({ at: new Date().toISOString(), entries: await videos(v) }));
if (w) writeFileSync(join(OUT, "writing.json"), JSON.stringify({ at: new Date().toISOString(), entries: await writing(w) }));
console.log("done");
