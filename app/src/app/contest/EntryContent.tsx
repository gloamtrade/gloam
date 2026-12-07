import type { ReactNode } from "react";
import type { ArticleBlock, Media, Post, Video } from "@/lib/contestGallery";

/**
 * An entry's post as the entry pages show it: text with its links, a thread's
 * posts, an X Article's blocks, images and the video. Media load from X's own
 * hosts (pbs.twimg.com, video.twimg.com), lazily.
 */

const LINK = "text-foreground underline decoration-line-strong underline-offset-4 hover:decoration-foreground";
const URL_RE = /(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'])/g;

/** A link out: never followed for search, never told where it came from. */
function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="nofollow ugc noopener noreferrer" className={LINK}>
      {children}
    </a>
  );
}

/** Plain text with its web addresses as links. */
export function Linked({ text }: { text: string }) {
  const parts = text.split(URL_RE);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <Out key={i} href={p}>
            {p.replace(/^https?:\/\//, "").replace(/\/$/, "")}
          </Out>
        ) : (
          <span key={i}>{p}</span>
        )
      )}
    </>
  );
}

/** A paragraph of an X Article, its own links where the article set them. */
function ArticleText({ s, links }: { s: string; links?: { o: number; l: number; href: string }[] }) {
  if (!links?.length) return <Linked text={s} />;
  const out: ReactNode[] = [];
  let at = 0;
  for (const [i, k] of [...links].sort((a, b) => a.o - b.o).entries()) {
    if (k.o < at) continue;
    if (k.o > at) out.push(<Linked key={`t${i}`} text={s.slice(at, k.o)} />);
    out.push(
      <Out key={`l${i}`} href={k.href}>
        {s.slice(k.o, k.o + k.l)}
      </Out>
    );
    at = k.o + k.l;
  }
  if (at < s.length) out.push(<Linked key="end" text={s.slice(at)} />);
  return <>{out}</>;
}

export function Picture({ m, caption }: { m: Media; caption?: string }) {
  return (
    <figure className="overflow-hidden rounded-[14px] border border-line bg-surface">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={m.src}
        alt={caption ?? ""}
        width={m.w}
        height={m.h}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        className="mx-auto h-auto max-h-[760px] w-auto max-w-full"
      />
      {caption && <figcaption className="border-t border-line px-4 py-2.5 text-[13px] text-mute">{caption}</figcaption>}
    </figure>
  );
}

export function Player({ v, title }: { v: Video; title: string }) {
  const portrait = (v.h ?? 0) > (v.w ?? 0);
  return (
    <div className={`overflow-hidden rounded-[18px] border border-line bg-black ${portrait ? "mx-auto max-w-[420px]" : ""}`}>
      <video
        src={v.src}
        poster={v.poster ?? undefined}
        controls
        playsInline
        preload="none"
        aria-label={title}
        className={`block w-full ${portrait ? "aspect-[9/16]" : "aspect-video"} bg-black`}
      />
    </div>
  );
}

function PostMedia({ post, title }: { post: Post; title: string }) {
  if (!post.video && post.images.length === 0) return null;
  return (
    <div className={`mt-4 grid gap-2 ${post.images.length > 1 ? "grid-cols-2" : "grid-cols-1"}`}>
      {post.video && (
        <div className={post.images.length > 1 ? "col-span-2" : ""}>
          <Player v={post.video} title={title} />
        </div>
      )}
      {post.images.map((m, i) => (
        <Picture key={i} m={m} />
      ))}
    </div>
  );
}

/** A thread, post by post, numbered as on X. */
export function Thread({ posts, title }: { posts: Post[]; title: string }) {
  return (
    <ol className="relative space-y-8">
      {posts.map((p, i) => (
        <li key={i} className="relative grid grid-cols-[28px_minmax(0,1fr)] gap-x-4">
          <span aria-hidden className="tnum pt-0.5 text-right text-[13px] text-mute">
            {i + 1}
          </span>
          <div className="min-w-0">
            {p.text && <p className="whitespace-pre-line break-words text-[17px] leading-[1.65] text-foreground">{<Linked text={p.text} />}</p>}
            <PostMedia post={p} title={`${title}, post ${i + 1}`} />
          </div>
        </li>
      ))}
    </ol>
  );
}

/** An X Article, block by block: headings, paragraphs, lists, quotes and pictures. */
export function Article({ blocks }: { blocks: ArticleBlock[] }) {
  const out: ReactNode[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.t === "img") {
      out.push(
        <div key={i} className="my-8">
          <Picture m={b} caption={b.caption} />
        </div>
      );
    } else if (b.t === "ul" || b.t === "ol") {
      // a run of list items is one list
      const items: ArticleBlock[] = [];
      while (i < blocks.length && blocks[i]!.t === b.t) items.push(blocks[i++]!);
      i--;
      const List = b.t === "ul" ? "ul" : "ol";
      out.push(
        <List key={i} className={`my-5 space-y-2 pl-6 text-[17px] leading-[1.65] ${b.t === "ul" ? "list-disc" : "list-decimal"} marker:text-mute`}>
          {items.map((it, j) => ("s" in it ? <li key={j}><ArticleText s={it.s} links={it.links} /></li> : null))}
        </List>
      );
    } else if (b.t === "h1") {
      out.push(
        <h2 key={i} className="mt-12 text-balance text-[26px] font-light leading-tight tracking-[-0.015em] sm:text-[30px]">
          {b.s}
        </h2>
      );
    } else if (b.t === "h2") {
      out.push(
        <h3 key={i} className="mt-10 text-balance text-[21px] leading-snug tracking-[-0.01em]">
          {b.s}
        </h3>
      );
    } else if (b.t === "quote") {
      out.push(
        <blockquote key={i} className="my-6 border-l-2 border-sealed pl-5 text-[18px] leading-[1.6] text-soft">
          <ArticleText s={b.s} links={b.links} />
        </blockquote>
      );
    } else {
      out.push(
        <p key={i} className="mt-5 break-words text-[17px] leading-[1.7] text-foreground">
          <ArticleText s={b.s} links={b.links} />
        </p>
      );
    }
  }
  return <div>{out}</div>;
}
