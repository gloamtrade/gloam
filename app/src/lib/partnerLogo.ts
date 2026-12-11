/**
 * A partner's logo: the picture shown beside its name in the partner portal and
 * in Admin > Partners. It comes from the partner's X profile, else its website's
 * icon (lib/partnerLogoFetch), or the partner uploads one. Server only.
 *
 * Kept in the partner store (lib/partnersKv), beside the account and apart from
 * its record, so a save of the record never changes it:
 *   logo:<id>       { type, data }  the image, base64
 *   logo-meta:<id>  LogoMeta        small: read with the account on every load
 *
 * Only raster images Gloam can check byte for byte are kept: PNG, JPEG, GIF, WebP
 * and ICO, read by their own signature (never by what a server or a browser says
 * they are), at most LOGO_MAX_BYTES and LOGO_MAX_SIDE pixels a side. No SVG: it
 * can carry script. The image is served back only from Gloam's own route
 * (app/api/partners/logo/[id]) with its checked type, nosniff and a policy that
 * runs nothing.
 */
import { createHash } from "node:crypto";
import { PartnerError } from "./partners";
import { jsonOf, k, kv, kv1 } from "./partnersKv";
import { readLogoMeta, type LogoMeta, type LogoSource, type LogoType } from "./partnerLogoMeta";

export * from "./partnerLogoMeta";

/** The largest image kept, fetched or uploaded. A 400 by 400 profile picture is a small part of this. */
export const LOGO_MAX_BYTES = 256 * 1024;
/** Smaller than this a side is a speck, larger is no logo. */
export const LOGO_MIN_SIDE = 16;
export const LOGO_MAX_SIDE = 4096;

export type ImageInfo = { type: LogoType; width: number; height: number };

const u16be = (b: Uint8Array, i: number) => (b[i]! << 8) | b[i + 1]!;
const u16le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8);
const u24le = (b: Uint8Array, i: number) => b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16);
const u32be = (b: Uint8Array, i: number) => ((b[i]! << 24) >>> 0) + ((b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!);
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    // fill bytes, and markers with no length
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = u16be(b, i + 2);
    if (len < 2) return null;
    // a start of frame (SOF0 to SOF15, not DHT, JPG or DAC) holds the size
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: u16be(b, i + 5), width: u16be(b, i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

/**
 * What an image is, read from its own bytes: its type and size in pixels, or
 * null when it is none of the kept kinds or its header does not parse. Pure.
 */
export function sniffImage(bytes: Uint8Array): ImageInfo | null {
  const b = bytes;
  if (b.length < 12) return null;
  // PNG: the signature, then IHDR with width and height
  if (b[0] === 0x89 && ascii(b, 1, 3) === "PNG" && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    if (b.length < 24 || ascii(b, 12, 4) !== "IHDR") return null;
    return { type: "image/png", width: u32be(b, 16), height: u32be(b, 20) };
  }
  // GIF87a / GIF89a: the logical screen's size
  if (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a") {
    return { type: "image/gif", width: u16le(b, 6), height: u16le(b, 8) };
  }
  // JPEG: SOI, then the first start-of-frame marker
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    const s = jpegSize(b);
    return s ? { type: "image/jpeg", ...s } : null;
  }
  // WebP: RIFF....WEBP, then a VP8, VP8L or VP8X chunk
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP" && b.length >= 30) {
    const chunk = ascii(b, 12, 4);
    if (chunk === "VP8 ") {
      if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return null;
      return { type: "image/webp", width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
    }
    if (chunk === "VP8L") {
      if (b[20] !== 0x2f) return null;
      const width = 1 + (((b[22]! & 0x3f) << 8) | b[21]!);
      const height = 1 + (((b[24]! & 0x0f) << 10) | (b[23]! << 2) | ((b[22]! & 0xc0) >> 6));
      return { type: "image/webp", width, height };
    }
    if (chunk === "VP8X") return { type: "image/webp", width: 1 + u24le(b, 24), height: 1 + u24le(b, 27) };
    return null;
  }
  // ICO: reserved 0, type 1, at least one image; a size byte of 0 means 256
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) {
    const count = u16le(b, 4);
    if (count < 1 || count > 64 || b.length < 6 + 16 * count) return null;
    let width = 0;
    let height = 0;
    for (let j = 0; j < count; j++) {
      const w = b[6 + 16 * j]! || 256;
      const h = b[7 + 16 * j]! || 256;
      if (w * h > width * height) {
        width = w;
        height = h;
      }
    }
    return { type: "image/x-icon", width, height };
  }
  return null;
}

/** Why these bytes can't be a logo, in plain words, or null when they can. Pure. */
export function logoProblem(bytes: Uint8Array): string | null {
  if (bytes.length === 0) return "The image is empty.";
  if (bytes.length > LOGO_MAX_BYTES) return `The image is larger than ${LOGO_MAX_BYTES / 1024} KB.`;
  const info = sniffImage(bytes);
  if (!info) return "Use a PNG, JPEG, WebP or GIF image.";
  if (info.width < LOGO_MIN_SIDE || info.height < LOGO_MIN_SIDE) return `The image is too small: at least ${LOGO_MIN_SIDE} pixels a side.`;
  if (info.width > LOGO_MAX_SIDE || info.height > LOGO_MAX_SIDE) return `The image is too large: at most ${LOGO_MAX_SIDE} pixels a side.`;
  return null;
}

/**
 * An uploaded image's bytes, from a data URL ("data:image/png;base64,…") or bare
 * base64. Throws a PartnerError for anything else. The type a data URL names is
 * not trusted: the bytes are checked on their own (logoProblem).
 */
export function decodeUpload(raw: unknown): Uint8Array {
  if (typeof raw !== "string" || raw.length === 0) throw new PartnerError("Send the image as a data URL.", 400, "bad_image");
  const m = /^data:([a-z0-9.+/-]*)(;[a-z0-9=-]+)*;base64,(.*)$/is.exec(raw);
  const b64 = (m ? m[3]! : raw).replace(/\s+/g, "");
  if (b64.length === 0 || b64.length > Math.ceil((LOGO_MAX_BYTES * 4) / 3) + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    throw new PartnerError(b64.length > LOGO_MAX_BYTES ? `The image is larger than ${LOGO_MAX_BYTES / 1024} KB.` : "That is not an image file.", 400, "bad_image");
  }
  return new Uint8Array(Buffer.from(b64, "base64"));
}

/** Keeps the image as the partner's logo, replacing any before it. Throws a PartnerError for bytes that can't be one. */
export async function setLogo(partnerId: string, bytes: Uint8Array, source: LogoSource, now = Date.now()): Promise<LogoMeta> {
  const problem = logoProblem(bytes);
  if (problem) throw new PartnerError(problem, 400, "bad_image");
  const info = sniffImage(bytes)!;
  const meta: LogoMeta = {
    source,
    version: createHash("sha256").update(bytes).digest("hex").slice(0, 12),
    type: info.type,
    width: info.width,
    height: info.height,
    at: now,
  };
  // the image first, then its meta: the meta is what says there is a logo
  await kv([
    ["SET", k("logo", partnerId), JSON.stringify({ type: info.type, data: Buffer.from(bytes).toString("base64") })],
    ["SET", k("logo-meta", partnerId), JSON.stringify(meta)],
  ]);
  return meta;
}

/** The partner's logo and its bytes, or null when it has none. */
export async function readLogo(partnerId: string): Promise<{ meta: LogoMeta; bytes: Buffer } | null> {
  const [rawMeta, rawLogo] = await kv([
    ["GET", k("logo-meta", partnerId)],
    ["GET", k("logo", partnerId)],
  ]);
  const meta = readLogoMeta(rawMeta);
  const logo = jsonOf<{ type?: unknown; data?: unknown }>(rawLogo);
  if (!meta || !logo || typeof logo.data !== "string" || logo.type !== meta.type) return null;
  const bytes = Buffer.from(logo.data, "base64");
  // what is served is what was checked when it was kept
  if (sniffImage(bytes)?.type !== meta.type) return null;
  return { meta, bytes };
}

/** Drops the partner's logo: it shows its initials again. */
export async function clearLogo(partnerId: string): Promise<void> {
  await kv([
    ["DEL", k("logo-meta", partnerId)],
    ["DEL", k("logo", partnerId)],
  ]);
}

/** The meta of a partner's logo, or null. */
export async function getLogoMeta(partnerId: string): Promise<LogoMeta | null> {
  return readLogoMeta(await kv1(["GET", k("logo-meta", partnerId)]));
}
