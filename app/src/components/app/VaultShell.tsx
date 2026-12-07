"use client";

import { useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "./AppShell";
import { VAULT_OVERVIEW_LINE, vaultActionFromParams, vaultPageTitle } from "@/lib/vaultNav";

/**
 * The Vault page's frame. Each action is a place of its own in the nav, so the
 * header names the one on screen (Pay, Receive, Add funds, Cash out…) and says
 * "Vault" only on the overview of the private balance. The action's card drops
 * its title (globals.css .gl-titled), so a name shows once, and keeps a line
 * under it only where the line says something the form doesn't. It follows the
 * URL, so Pay switching to Receive after a claim retitles too.
 */
export function VaultShell({ children }: { children: ReactNode }) {
  const sp = useSearchParams();
  const tab = sp.get("tab");
  const mode = sp.get("mode");
  const id = vaultActionFromParams(tab, mode);
  return (
    <AppShell
      title={vaultPageTitle(tab, mode)}
      subtitle={id === null ? VAULT_OVERVIEW_LINE : undefined}
    >
      <div className={id === null ? undefined : "gl-titled"}>{children}</div>
    </AppShell>
  );
}
