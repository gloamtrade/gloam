/**
 * Finding a partner's logo on the open web, for lib/partnerLogo. Server only.
 *
 * Order, first that gives a usable image wins:
 *  1. The X profile picture. X's own profile page names it in its og:image; from a
 *     server X often answers with a sign-in page instead, so then a public X mirror's
 *     profile API (api.fxtwitter.com, which the contest snapshot already reads) is
 *     asked for the same picture. Either way only a profile picture on X's own image
 *     host (pbs.twimg.com/profile_images/…) is taken, at 400 by 400.
 *  2. The website's own icon: its apple-touch-icon, a large icon link, its og:image,
 *     then /apple-touch-icon.png and /favicon.ico. SVG icons are skipped.
 *
 * Every request is made as if the URL were hostile, as lib/relay/webhook treats a
 * webhook: https only, on the standard port, no login in the URL, never an IP
 * address or a local name; every address a name resolves to is checked, any
 * private one refuses the lot, and the connection is pinned to what was checked
 * (guardedLookup), so DNS rebinding can't swap a public check for a private
 * connect. Redirects are followed by hand, each hop checked the same way, at most
 * three. Each request has its own time limit inside one budget for the whole
 * search, and its body is read only up to a cap (an image up to LOGO_MAX_BYTES,
 * a page only up to its </head>). An image counts only when the server calls it
 * an image and its own bytes are one of the kept kinds (lib/partnerLogo).
 * Nothing is sent but a plain GET: no cookie, no key, no partner data beyond the
 * handle or the site's address.
 */
import { request } from "node:https";
import { isIP } from "node:net";
import type { IncomingHttpHeaders } from "node:http";
import { guardedLookup } from "./relay/webhook";
import { LOGO_MAX_BYTES, logoProblem, type LogoSource } from "./partnerLogo";

const UA = "Mozilla/5.0 (compatible; GloamLogo/1.0; +https://gloam.trade/partners)";
const MAX_REDIRECTS = 3;
/** One request, start to end of body. */
const REQUEST_MS = 4_000;
/** The whole search: X, then the site's candidates. */
export const SEARCH_MS = 12_000;
/** How much of a page is read looking for its icons: the head is near the top. */
const PAGE_MAX_BYTES = 512 * 1024;
const JSON_MAX_BYTES = 64 * 1024;
/** Site candidates tried at most, after X. */
const SITE_TRIES = 4;

export class LogoFetchError extends Error {
  constructor(public code: string) {
    super(code);
    this.name = "LogoFetchError";
  }
}

/** One answer as the getter gives it: the body is read by the caller, up to its cap. */
export type RawResponse = {
  status: number;
  headers: IncomingHttpHeaders | Record<string, string | string[] | undefined>;
  body: AsyncIterable<Uint8Array>;
  cancel(): void;
};

/** One plain GET, no redirect followed. Swapped out in the self-tests. */
export type Getter = (url: URL, signal: AbortSignal) => Promise<RawResponse>;

/**
 * Why a URL is never fetched, or null when it may be: https only, the standard
 * port, no login in it, a public name (never an IP address, localhost or a
 * local suffix). The address the name resolves to is checked when connecting.
 */
export function fetchUrlProblem(raw: string | URL): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "not_a_url";
  }
  if (url.protocol !== "https:") return "not_https";
  if (url.username || url.password) return "login_in_url";
  if (url.port && url.port !== "443") return "port";
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(host)) return "ip_address";
  if (!host.includes(".") || /(^|\.)(localhost|local|internal|home\.arpa|lan|intranet)$/.test(host) || host.endsWith(".")) return "local_name";
  return null;
}

/** The real getter: node's https, the guarded lookup, no shared agent, no redirect followed. */
const httpsGet: Getter = (url, signal) =>
  new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "GET",
        lookup: guardedLookup as never,
        agent: false,
        signal,
        headers: {
          "User-Agent": UA,
          Accept: "text/html,application/json,image/png,image/jpeg,image/webp,image/gif,image/x-icon;q=0.9,*/*;q=0.1",
          "Accept-Encoding": "identity",
        },
      },
      (res) => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res, cancel: () => res.destroy() })
    );
    req.on("error", reject);
    req.end();
  });

function header(h: RawResponse["headers"], name: string): string {
  const v = h[name];
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

export type FetchKind = "image" | "html" | "json";

const TYPE_OK: Record<FetchKind, RegExp> = {
  image: /^image\//i,
  html: /^(text\/html|application\/xhtml\+xml)\b/i,
  json: /^application\/([a-z0-9.+-]*\+)?json\b/i,
};

const CAP: Record<FetchKind, number> = { image: LOGO_MAX_BYTES, html: PAGE_MAX_BYTES, json: JSON_MAX_BYTES };

export type Fetched = { bytes: Buffer; type: string; url: URL };

/**
 * GET a public https URL (fetchUrlProblem), following up to three redirects by
 * hand, each hop checked; its body up to the kind's cap, and only when the server
 * names a type of that kind. A page stops being read at its </head>. Throws
 * LogoFetchError with a short code.
 */
export async function fetchPublic(
  raw: string,
  kind: FetchKind,
  opts: { get?: Getter; deadline?: number; now?: () => number } = {}
): Promise<Fetched> {
  const get = opts.get ?? httpsGet;
  const now = opts.now ?? Date.now;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new LogoFetchError("not_a_url");
  }
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const problem = fetchUrlProblem(url);
    if (problem) throw new LogoFetchError(problem);
    const left = Math.min(REQUEST_MS, (opts.deadline ?? Infinity) - now());
    if (!(left > 0)) throw new LogoFetchError("timeout");
    const signal = AbortSignal.timeout(left);
    let res: RawResponse;
    try {
      res = await get(url, signal);
    } catch (e) {
      if (e instanceof LogoFetchError) throw e;
      // guardedLookup refused it: the name points somewhere private
      const privateAddr = e instanceof Error && /private address/i.test(e.message);
      throw new LogoFetchError(signal.aborted ? "timeout" : privateAddr ? "private_address" : "unreachable");
    }
    if (res.status >= 300 && res.status < 400) {
      const location = header(res.headers, "location");
      res.cancel();
      if (!location) throw new LogoFetchError("status_" + res.status);
      try {
        url = new URL(location, url);
      } catch {
        throw new LogoFetchError("bad_redirect");
      }
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      res.cancel();
      throw new LogoFetchError("status_" + res.status);
    }
    const type = header(res.headers, "content-type").trim();
    if (!TYPE_OK[kind].test(type)) {
      res.cancel();
      throw new LogoFetchError("wrong_type");
    }
    const cap = CAP[kind];
    const declared = Number(header(res.headers, "content-length"));
    if (kind !== "html" && Number.isFinite(declared) && declared > cap) {
      res.cancel();
      throw new LogoFetchError("too_large");
    }
    const bytes = await readCapped(res, cap, kind === "html", signal);
    return { bytes, type: type.split(";")[0]!.toLowerCase(), url };
  }
  throw new LogoFetchError("too_many_redirects");
}

/**
 * The body, at most `cap` bytes. Past the cap: an error, or for a page (`page`),
 * what was read so far. A page also stops at its </head>.
 */
async function readCapped(res: RawResponse, cap: number, page: boolean, signal: AbortSignal): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  let tail = "";
  try {
    for await (const chunk of res.body) {
      if (signal.aborted) throw new LogoFetchError("timeout");
      const c = Buffer.from(chunk);
      if (total + c.length > cap) {
        if (!page) throw new LogoFetchError("too_large");
        chunks.push(c.subarray(0, cap - total));
        total = cap;
        break;
      }
      chunks.push(c);
      total += c.length;
      if (page) {
        const text = tail + c.toString("latin1");
        if (/<\/head\s*>/i.test(text)) break;
        tail = text.slice(-16);
      }
    }
  } catch (e) {
    throw e instanceof LogoFetchError ? e : new LogoFetchError(signal.aborted ? "timeout" : "read_failed");
  } finally {
    res.cancel();
  }
  return Buffer.concat(chunks, total);
}

// ---------------------------------------------------------------- X

/**
 * An X profile picture's address at 400 by 400, or null when it is anything else:
 * only https://pbs.twimg.com/profile_images/… is taken (X's default picture, a
 * banner or any other host is not a partner's logo).
 */
export function xPictureUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let url: URL;
  try {
    url = new URL(raw.replace(/&amp;/g, "&"));
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "pbs.twimg.com" || url.port || url.username || url.password) return null;
  if (!/^\/profile_images\/\d+\/[A-Za-z0-9_-]+(\.(jpe?g|png|gif|webp))?$/i.test(url.pathname)) return null;
  url.pathname = url.pathname.replace(/_(normal|bigger|mini|200x200|400x400)(\.[a-z]+)?$/i, "_400x400$2");
  url.search = "";
  url.hash = "";
  return url.toString();
}

/** The X profile picture's address from the profile page (its og:image), or from the public mirror's API. */
async function xPicture(handle: string, ctx: Ctx): Promise<string | null> {
  try {
    const page = await fetchPublic(`https://x.com/${encodeURIComponent(handle)}`, "html", ctx);
    const head = headTags(page.bytes.toString("utf8"));
    for (const t of head) {
      if (t.tag !== "meta") continue;
      const key = (t.attrs.property ?? t.attrs.name ?? "").toLowerCase();
      if (key === "og:image" || key === "og:image:secure_url" || key === "twitter:image") {
        const pic = xPictureUrl(t.attrs.content);
        if (pic) return pic;
      }
    }
  } catch (e) {
    ctx.tried.push(`x_page:${e instanceof LogoFetchError ? e.code : "error"}`);
  }
  try {
    const api = await fetchPublic(`https://api.fxtwitter.com/${encodeURIComponent(handle)}`, "json", ctx);
    const body = JSON.parse(api.bytes.toString("utf8")) as { user?: { screen_name?: unknown; avatar_url?: unknown } };
    const name = body.user?.screen_name;
    // the profile asked for, not one it was renamed from or to
    if (typeof name === "string" && name.toLowerCase() === handle.toLowerCase()) return xPictureUrl(body.user?.avatar_url);
    ctx.tried.push("x_api:no_user");
  } catch (e) {
    ctx.tried.push(`x_api:${e instanceof LogoFetchError ? e.code : "error"}`);
  }
  return null;
}

// ---------------------------------------------------------------- site

type Tag = { tag: "link" | "meta"; attrs: Record<string, string> };

const ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", "#39": "'", "#x27": "'", "#47": "/", "#x2f": "/" };

/** The <link> and <meta> tags in a page's head, their attributes lowercased by name. Pure. */
export function headTags(html: string): Tag[] {
  const end = html.search(/<\/head\s*>/i);
  const head = end === -1 ? html : html.slice(0, end);
  const out: Tag[] = [];
  for (const m of head.matchAll(/<(link|meta)\b([^>]*)>/gi)) {
    const attrs: Record<string, string> = {};
    for (const a of m[2]!.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) {
      const value = (a[2] ?? a[3] ?? a[4] ?? "").replace(/&(#?[a-z0-9]+);/gi, (all, e: string) => ENTITIES[e.toLowerCase()] ?? all).trim();
      attrs[a[1]!.toLowerCase()] = value;
    }
    out.push({ tag: m[1]!.toLowerCase() as Tag["tag"], attrs });
  }
  return out;
}

/** The largest side a sizes attribute names ("180x180", "16x16 32x32"); 0 when none, "any" counts as large. */
function largestSize(sizes: string | undefined): number {
  if (!sizes) return 0;
  if (/\bany\b/i.test(sizes)) return 512;
  return Math.max(0, ...[...sizes.matchAll(/(\d+)\s*[xX]\s*(\d+)/g)].map((m) => Math.min(Number(m[1]), Number(m[2]))));
}

const isSvg = (href: string, type?: string) => /svg/i.test(type ?? "") || /\.svgz?(\?|#|$)/i.test(href);

/**
 * The site's logo candidates, best first: apple-touch-icon, icons of 96 pixels or
 * more, og:image, smaller icons, then the usual paths. Absolute https addresses only,
 * no SVG, each once. Pure.
 */
export function siteLogoCandidates(html: string, page: URL): string[] {
  const scored: { url: string; score: number }[] = [];
  const add = (href: string | undefined, score: number) => {
    if (!href || /^data:/i.test(href)) return;
    try {
      const u = new URL(href, page);
      u.hash = "";
      if (u.protocol === "http:" && u.hostname === page.hostname) u.protocol = "https:";
      if (u.protocol !== "https:") return;
      scored.push({ url: u.toString(), score });
    } catch {
      /* not an address */
    }
  };
  for (const t of headTags(html)) {
    if (t.tag === "link") {
      const rel = (t.attrs.rel ?? "").toLowerCase().split(/\s+/);
      const href = t.attrs.href;
      if (!href || isSvg(href, t.attrs.type)) continue;
      const size = largestSize(t.attrs.sizes);
      if (rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed")) add(href, 300 + Math.min(size || 180, 512) / 10);
      else if (rel.includes("icon")) add(href, size >= 96 ? 200 + Math.min(size, 512) / 10 : 50 + size / 10);
      else if (rel.includes("mask-icon")) continue;
    } else {
      const key = (t.attrs.property ?? t.attrs.name ?? "").toLowerCase();
      if ((key === "og:image" || key === "og:image:secure_url" || key === "twitter:image") && t.attrs.content && !isSvg(t.attrs.content)) {
        add(t.attrs.content, 100);
      }
    }
  }
  add("/apple-touch-icon.png", 20);
  add("/favicon.ico", 10);
  const seen = new Set<string>();
  return scored
    .sort((a, b) => b.score - a.score)
    .map((x) => x.url)
    .filter((u) => (seen.has(u) ? false : (seen.add(u), true)));
}

/** The site's home page as https, whatever the partner typed. Null when it can't be fetched (fetchUrlProblem). */
export function siteHome(website: string): string | null {
  try {
    const u = new URL(website);
    const home = `https://${u.hostname}${u.pathname === "/" ? "" : u.pathname}`;
    return fetchUrlProblem(home) ? null : home;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- search

type Ctx = { get?: Getter; deadline: number; now: () => number; tried: string[] };

async function image(url: string, ctx: Ctx, label: string): Promise<Buffer | null> {
  try {
    const got = await fetchPublic(url, "image", ctx);
    const problem = logoProblem(got.bytes);
    if (!problem) return got.bytes;
    ctx.tried.push(`${label}:not_a_logo`);
  } catch (e) {
    ctx.tried.push(`${label}:${e instanceof LogoFetchError ? e.code : "error"}`);
  }
  return null;
}

export type FoundLogo = { bytes: Buffer; source: Exclude<LogoSource, "upload"> };

/**
 * The partner's logo from its X profile, else its site; null when neither gave a
 * usable image in time. `tried` collects short codes of what failed, for the logs
 * (never a URL or a handle).
 */
export async function findLogo(
  input: { x: string | null | undefined; website: string | null | undefined },
  opts: { get?: Getter; now?: () => number; budgetMs?: number } = {}
): Promise<{ found: FoundLogo | null; tried: string[] }> {
  const now = opts.now ?? Date.now;
  const ctx: Ctx = { get: opts.get, now, deadline: now() + (opts.budgetMs ?? SEARCH_MS), tried: [] };
  if (input.x) {
    const pic = await xPicture(input.x, ctx);
    if (pic) {
      const bytes = await image(pic, ctx, "x_picture");
      if (bytes) return { found: { bytes, source: "x" }, tried: ctx.tried };
    }
  }
  const home = input.website ? siteHome(input.website) : null;
  if (home) {
    let candidates: string[] = [];
    try {
      const page = await fetchPublic(home, "html", ctx);
      candidates = siteLogoCandidates(page.bytes.toString("utf8"), page.url);
    } catch (e) {
      ctx.tried.push(`site_page:${e instanceof LogoFetchError ? e.code : "error"}`);
      candidates = siteLogoCandidates("", new URL(home));
    }
    for (const url of candidates.slice(0, SITE_TRIES)) {
      if (ctx.deadline - now() <= 0) break;
      const bytes = await image(url, ctx, "site_icon");
      if (bytes) return { found: { bytes, source: "site" }, tried: ctx.tried };
    }
  }
  return { found: null, tried: ctx.tried };
}
