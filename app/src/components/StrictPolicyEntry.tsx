"use client";

import { useEffect } from "react";

/**
 * /app and the partner portal are served with the enforced app policy
 * (next.config: CSP_APP_ENFORCED, where Gloam wallets sign with no prompt). A
 * policy belongs to the document, so arriving here by a client-side link from
 * a page served without it (the site, the docs) kept the site's framing-only
 * policy for the whole visit (30 November sweep). This loads the page again,
 * once, whenever the document wasn't first loaded on one of these paths. After
 * that load the document is theirs, so it never repeats.
 */
const ENFORCED = [/^\/app(\/|$)/, /^\/partners\/dashboard(\/|$)/];

// Next inlines these at build time: the same test as csp.config.mjs embeddedWalletsBuild.
const POLICY_ON =
  process.env.NODE_ENV === "production" &&
  process.env.NEXT_PUBLIC_TURNKEY_ENABLED?.trim() === "true" &&
  Boolean(process.env.NEXT_PUBLIC_TURNKEY_ORGANIZATION_ID?.trim()) &&
  Boolean(process.env.NEXT_PUBLIC_TURNKEY_AUTH_PROXY_CONFIG_ID?.trim());

/** Whether the document was loaded on a path that gets the enforced policy. */
export function documentUnderStrictPolicy(documentUrl: string): boolean {
  try {
    const path = new URL(documentUrl).pathname;
    return ENFORCED.some((r) => r.test(path));
  } catch {
    return true; // can't tell: never loop
  }
}

export function StrictPolicyEntry() {
  useEffect(() => {
    if (!POLICY_ON) return;
    const nav = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    if (!nav?.name || documentUnderStrictPolicy(nav.name)) return;
    window.location.replace(window.location.href);
  }, []);
  return null;
}
