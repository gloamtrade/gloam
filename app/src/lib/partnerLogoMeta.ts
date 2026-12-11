/**
 * What a partner's logo is, without the image: kept under logo-meta:<id> and read
 * with the account on every load (lib/partners), so it stays small. The image and
 * everything that checks it are in lib/partnerLogo. No server-only imports here,
 * so lib/partners can read this without a loop back to itself.
 */
import { jsonOf } from "./partnersKv";

export type LogoType = "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/x-icon";
export const LOGO_TYPES: readonly LogoType[] = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/x-icon"];

/** Where a logo came from: the partner's X profile, its website, or the partner's own upload. */
export type LogoSource = "x" | "site" | "upload";
export const LOGO_SOURCES: readonly LogoSource[] = ["x", "site", "upload"];

export type LogoMeta = {
  source: LogoSource;
  /** The first 12 hex of the image's sha256: changes with the image, so a cached copy is never stale. */
  version: string;
  type: LogoType;
  width: number;
  height: number;
  /** When it was kept, ms. */
  at: number;
};

function isLogoMeta(v: unknown): v is LogoMeta {
  const m = v as Partial<LogoMeta> | null;
  return Boolean(
    m &&
      typeof m === "object" &&
      LOGO_SOURCES.includes(m.source as LogoSource) &&
      typeof m.version === "string" &&
      /^[0-9a-f]{12}$/.test(m.version) &&
      LOGO_TYPES.includes(m.type as LogoType) &&
      Number.isInteger(m.width) &&
      Number.isInteger(m.height) &&
      typeof m.at === "number"
  );
}

/** A stored logo-meta value, checked; null for nothing or anything malformed. */
export function readLogoMeta(raw: unknown): LogoMeta | null {
  const v = jsonOf<LogoMeta>(raw);
  return isLogoMeta(v) ? v : null;
}

/** Where the portal and the admin load a partner's logo: Gloam's own route, the version in the address. */
export function logoUrl(partnerId: string, meta: Pick<LogoMeta, "version">): string {
  return `/api/partners/logo/${partnerId}?v=${meta.version}`;
}

