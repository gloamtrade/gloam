import Image from "next/image";
import Link from "next/link";
import { ViewTransition, type ReactNode } from "react";
import { AUTHOR, postHref, type Post } from "@/lib/posts";
import { PostCover } from "./PostCover";

/**
 * A post's cover, named for the view transition: the same cover on /research
 * and on the post morphs from one place to the other when you open it, so
 * moving between the two reads as one page. The child is one element, so the
 * name lands on exactly one box.
 */
export function CoverMorph({ slug, children }: { slug: string; children: ReactNode }) {
  return (
    <ViewTransition name={`post-cover-${slug}`} share="post-morph" default="none">
      <div>{children}</div>
    </ViewTransition>
  );
}

/** Date and reading time, with the kind first where a list mixes them. */
export function PostMeta({ post, kind = false, className = "" }: { post: Post; kind?: boolean; className?: string }) {
  return (
    <p className={`tnum flex flex-wrap items-center gap-x-2 text-[13px] text-mute ${className}`}>
      {kind && (
        <>
          <span>{post.kind}</span>
          <span aria-hidden>·</span>
        </>
      )}
      <time dateTime={post.date}>{post.dateLabel}</time>
      <span aria-hidden>·</span>
      <span>{post.minutes} min read</span>
    </p>
  );
}

export function AuthorAvatar({ size = 24 }: { size?: number }) {
  return (
    <Image
      src={AUTHOR.avatar}
      alt=""
      width={size * 2}
      height={size * 2}
      className="shrink-0 rounded-full bg-surface"
      style={{ width: size, height: size }}
    />
  );
}

/**
 * One post in a list: the cover on the left, then the title, a line on it
 * and the meta. On a phone the cover sits on top.
 */
export function PostRow({ post, headingLevel = 3 }: { post: Post; headingLevel?: 2 | 3 }) {
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <Link
      href={postHref(post)}
      className="post-row group grid items-center gap-x-9 gap-y-5 rounded-[22px] outline-offset-4 sm:grid-cols-[minmax(0,300px)_minmax(0,1fr)]"
    >
      <CoverMorph slug={post.slug}>
        <PostCover id={post.cover} size="thumb" className="post-thumb-wide" />
      </CoverMorph>
      <div className="min-w-0">
        <H className="text-balance text-[19px] leading-snug tracking-[-0.01em] text-foreground decoration-line-strong underline-offset-4 group-hover:underline">
          {post.title}
        </H>
        <p className="mt-2 line-clamp-2 text-[14.5px] leading-relaxed text-mute">{post.summary}</p>
        <PostMeta post={post} kind className="mt-3" />
      </div>
    </Link>
  );
}
