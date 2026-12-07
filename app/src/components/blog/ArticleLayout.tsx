import Link from "next/link";
import type { ReactNode } from "react";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { AUTHOR, getPost, postHref, relatedPosts } from "@/lib/posts";
import { AuthorAvatar, CoverMorph, PostRow } from "./PostCard";
import { PostCover } from "./PostCover";
import { PostToc } from "./PostToc";
import { ShareLine } from "./ShareLine";

const SITE = "https://www.gloam.trade";
const BODY_ID = "post-body";

type LinkItem = { label: string; href: string };

const link =
  "text-foreground underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-foreground";

function LinkList({ title, items }: { title: string; items: LinkItem[] }) {
  return (
    <section aria-label={title} className="mt-16">
      <h2 className="text-[15px] font-medium text-foreground">{title}</h2>
      <ol className="mt-4 space-y-2.5 text-[15px] leading-relaxed text-mute">
        {items.map((s, i) => (
          <li key={s.href} className="flex gap-3">
            <span className="tnum w-5 shrink-0 text-faint">{i + 1}.</span>
            {s.href.startsWith("http") ? (
              <a href={s.href} target="_blank" rel="noreferrer" className={link}>
                {s.label}
              </a>
            ) : (
              <Link href={s.href} className={link}>
                {s.label}
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * The frame every research post shares. Across the top: the way back to
 * /research, the title, and one line with the author, date, reading time and
 * share. Below it, two columns: the post's contents on the left (wide screens
 * only, sticky) and the reading column on the right, which opens with the
 * cover, then the lede, the key facts and the body. Sources, the post's own
 * next step and more posts follow. The body is plain elements; .article-prose
 * sets its type.
 */
export function ArticleLayout({
  slug,
  lede,
  caption,
  facts,
  sources,
  actions,
  children,
}: {
  slug: string;
  lede: ReactNode;
  /** One line under the cover. */
  caption?: ReactNode;
  /** A few key facts, shown as a row under the lede. */
  facts?: { k: string; v: string }[];
  /** Sources or further reading, numbered after the body. */
  sources?: { title: string; items: LinkItem[] };
  /** The post's own next step (an app or docs link), after the body. */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const post = getPost(slug);
  const related = relatedPosts(slug, 3);
  const url = `${SITE}${postHref(post)}`;

  return (
    <div className="post-ground flex min-h-screen flex-col text-foreground">
      <Header />

      <main className="flex-1">
        <article className="mx-auto w-full max-w-[1048px] px-6">
          <header className="pt-8 sm:pt-12">
            <Link
              href="/research"
              className="-ml-2 inline-flex h-10 items-center gap-1.5 rounded-full px-2 text-[14px] text-mute transition-colors hover:text-foreground"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
                <path d="M9.5 3.5L5 8l4.5 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              Back to research
            </Link>
            <h1 className="mt-4 max-w-[24ch] text-balance text-[32px] leading-[1.15] tracking-[-0.025em] text-foreground sm:text-[42px]">
              {post.title}
            </h1>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
              <p className="tnum flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-mute">
                <span className="inline-flex items-center gap-2">
                  <AuthorAvatar size={24} />
                  <a href={AUTHOR.href} target="_blank" rel="noreferrer" className="text-foreground hover:underline">
                    {AUTHOR.name}
                  </a>
                </span>
                <span aria-hidden>·</span>
                <time dateTime={post.date}>{post.dateLabel}</time>
                <span aria-hidden>·</span>
                <span>{post.minutes} min read</span>
              </p>
              <ShareLine title={post.title} url={url} compact className="-mr-2.5" />
            </div>
          </header>

          <div className="post-columns mt-10 sm:mt-12">
            <aside className="post-aside">
              <PostToc bodyId={BODY_ID} />
            </aside>

            <div className="min-w-0">
              <figure>
                <CoverMorph slug={post.slug}>
                  <PostCover id={post.cover} />
                </CoverMorph>
                {caption && (
                  <figcaption className="mt-4 max-w-[60ch] text-[13.5px] leading-relaxed text-mute">{caption}</figcaption>
                )}
              </figure>

              <div className="mt-10 text-[19px] leading-relaxed text-soft sm:text-[20px]">{lede}</div>

              {facts && (
                <dl className="mt-10 grid grid-cols-2 gap-x-6 gap-y-5 border-y border-line py-6 sm:grid-cols-4">
                  {facts.map((f) => (
                    <div key={f.k} className="min-w-0">
                      <dt className="text-[13px] text-mute">{f.k}</dt>
                      <dd className="mt-1 text-[15px] leading-snug text-foreground">{f.v}</dd>
                    </div>
                  ))}
                </dl>
              )}

              <div id={BODY_ID} className="article-prose mt-12">
                {children}
              </div>

              {sources && <LinkList title={sources.title} items={sources.items} />}

              {actions && <div className="mt-12 flex flex-wrap items-center gap-2">{actions}</div>}

              <div className="mt-12 border-t border-line pt-6">
                <ShareLine title={post.title} url={url} className="-ml-3.5" />
              </div>
            </div>
          </div>
        </article>

        {related.length > 0 && (
          <section aria-labelledby="more-research" className="mx-auto mt-20 w-full max-w-[848px] px-6 sm:mt-28">
            <div className="flex items-end justify-between gap-4 border-t border-line pt-12">
              <h2 id="more-research" className="text-[24px] tracking-[-0.015em] text-foreground">
                More research
              </h2>
              <Link href="/research" className="gl-tap text-[15px] text-soft transition-colors hover:text-foreground">
                All posts
              </Link>
            </div>
            <ul className="mt-10 flex flex-col gap-12 sm:gap-14">
              {related.map((p) => (
                <li key={p.slug}>
                  <PostRow post={p} />
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>

      <div className="mt-24">
        <Footer />
      </div>
    </div>
  );
}
