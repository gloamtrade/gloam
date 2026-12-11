"use client";

import { useState } from "react";

/** The partner's initials, for when there is no logo: "Acme Pay" is AP. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const two = words.length > 1 ? `${words[0]![0]}${words[1]![0]}` : (words[0] ?? "").slice(0, 2);
  return two.toUpperCase() || "G";
}

/**
 * A partner's mark: its logo from Gloam's own logo route (lib/partnerLogo), or its
 * initials when it has none or the image does not load. The same in the partner
 * portal and in Admin > Partners.
 */
export function PartnerMark({ name, src, size = 32, className = "" }: { name: string; src?: string | null; size?: number; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const radius = Math.max(6, Math.round(size * 0.3));
  if (src && failed !== src) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={src}
        alt=""
        aria-hidden
        width={size}
        height={size}
        loading="lazy"
        decoding="async"
        onError={() => setFailed(src)}
        className={`shrink-0 border border-line bg-panel object-cover ${className}`}
        style={{ width: size, height: size, borderRadius: radius }}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center bg-foreground font-medium tracking-[0.02em] text-background ${className}`}
      style={{ width: size, height: size, borderRadius: radius, fontSize: Math.max(10, Math.round(size * 0.37)) }}
    >
      {initials(name)}
    </span>
  );
}

/** "x.com/yourapp" as a link, and a site without its https://. */
export function xProfileUrl(handle: string): string {
  return `https://x.com/${encodeURIComponent(handle)}`;
}

export function siteLabel(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}
