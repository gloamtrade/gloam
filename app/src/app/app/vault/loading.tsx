"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { AppShell } from "@/components/app/AppShell";
import { VAULT_OVERVIEW_LINE, vaultActionFromParams, vaultPageTitle } from "@/lib/vaultNav";

/**
 * The Vault while its page comes from the server. The page reads the link's
 * query for its title and link previews, so every visit is rendered on
 * request, and Pay, Receive, Cash out and the rest all open it: without this a
 * tap in the nav left the last page on screen until the server answered. Now
 * the Vault's frame, with the action's name, shows at once (the nav fetches it
 * ahead, IntentLink), the same frame and skeleton the page itself shows first.
 */
export default function VaultLoading() {
  // The query is read in the browser: this frame is built ahead of any one visit.
  return (
    <Suspense fallback={null}>
      <VaultFrame />
    </Suspense>
  );
}

function VaultFrame() {
  const sp = useSearchParams();
  const tab = sp.get("tab");
  const mode = sp.get("mode");
  return (
    <AppShell placeholder title={vaultPageTitle(tab, mode)} subtitle={vaultActionFromParams(tab, mode) === null ? VAULT_OVERVIEW_LINE : undefined}>
      <div className="space-y-6" aria-busy="true" aria-label="Loading the vault">
        <div className="gl-card h-[260px] motion-safe:animate-pulse" />
        <div className="gl-card h-[380px] motion-safe:animate-pulse xl:h-[190px]" />
      </div>
    </AppShell>
  );
}
