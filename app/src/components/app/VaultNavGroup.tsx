"use client";

import { IntentLink } from "@/components/IntentLink";
import { usePathname, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useNetwork } from "./NetworkProvider";
import { useAppAccount } from "@/lib/demo";
import { FRESH_WALLET_PATH, GAS_STATION_CHAIN_ID } from "@/lib/gasStation";
import { FRESH_WALLET_ENABLED } from "@/lib/freshWalletFlag";
import { swapOpenTo, vaultSwapRouter } from "@/lib/vaultSwap";
import { vaultActionFromParams, vaultActionsFor, type VaultActionId } from "@/lib/vaultNav";
import { SOLANA_VAULT_ACTIONS } from "@/lib/solanaRings/vaultActions";
import { STARKNET_VAULT_ACTIONS } from "@/lib/starknetPrivacy/vaultActions";

/**
 * The fill that marks the current page. The sidebar is a panel, so a surface
 * shows on it; the phone sheet sits on the app ground, where only a panel does.
 */
export function navActiveFill(size: "desktop" | "sheet") {
  return size === "sheet" ? "bg-panel" : "bg-surface";
}

/**
 * Vault in the app nav, with its actions folded under it: Add privately, Pay
 * privately, Receive, Swap and Cash out (plus Trade and Public send where the
 * network has them). They show while you are in the Vault, where the one on
 * screen is marked, and anywhere else one tap on the arrow opens them, so the
 * nav stays short and every money move is still one look away. On Robinhood
 * Chain mainnet, Fresh wallet (its own page, not a Vault tab) follows Agent
 * top-ups.
 */
export function VaultNavGroup({
  icon,
  onNavigate,
  size = "desktop",
}: {
  icon: ReactNode;
  onNavigate?: () => void;
  size?: "desktop" | "sheet";
}) {
  const pathname = usePathname();
  const sp = useSearchParams();
  return <VaultNavList icon={icon} onNavigate={onNavigate} size={size} pathname={pathname} tab={sp.get("tab")} mode={sp.get("mode")} />;
}

/** The same list before the URL's query is known (server render): open on a Vault page, no action marked yet. */
export function VaultNavGroupStatic(props: { icon: ReactNode; size?: "desktop" | "sheet" }) {
  const pathname = usePathname();
  return <VaultNavList {...props} pathname={pathname} tab={null} mode={null} />;
}

function VaultNavList({
  icon,
  onNavigate,
  size = "desktop",
  pathname,
  tab,
  mode,
}: {
  icon: ReactNode;
  onNavigate?: () => void;
  size?: "desktop" | "sheet";
  pathname: string | null;
  tab: string | null;
  mode: string | null;
}) {
  const { network, settled, solana, starknet } = useNetwork();
  const { address } = useAppAccount();
  // Until this browser's network is known, only the actions every network has,
  // so a Swap or Trade entry never flashes in and out. On Solana, Solana's four; on Starknet, Starknet's.
  const actions = solana
    ? SOLANA_VAULT_ACTIONS
    : starknet
      ? STARKNET_VAULT_ACTIONS
      : vaultActionsFor({
        swap: settled && vaultSwapRouter(network.chainId) !== null && swapOpenTo(address),
        stocks: settled && Boolean(network.stocks),
      });
  const rows: { id: VaultActionId | "fresh-wallet"; label: string; href: string }[] = [...actions];
  // Same wait for the network, so Fresh wallet never flashes in and out either.
  // Only while the flow is on (lib/freshWalletFlag).
  if (FRESH_WALLET_ENABLED && settled && !solana && !starknet && network.chainId === GAS_STATION_CHAIN_ID) {
    rows.splice(rows.findIndex((a) => a.id === "topups") + 1, 0, { id: "fresh-wallet", label: "Fresh wallet", href: FRESH_WALLET_PATH });
  }
  const inVault = pathname === "/app/vault";
  const current: VaultActionId | "fresh-wallet" | null = inVault
    ? vaultActionFromParams(tab, mode, actions)
    : pathname === FRESH_WALLET_PATH
      ? "fresh-wallet"
      : null;
  // The Vault's overview (no action in the URL) is the Vault row itself.
  const onOverview = inVault && current === null;
  const rowH = size === "sheet" ? "h-10" : "h-9";
  // Open while you are in the Vault; anywhere else, folded unless you open it.
  // A choice holds until you move into or out of the Vault.
  const inVaultArea = inVault || current !== null;
  const [choice, setChoice] = useState<{ open: boolean; inVaultArea: boolean } | null>(null);
  const open = choice !== null && choice.inVaultArea === inVaultArea ? choice.open : inVaultArea;
  const listId = `nav-vault-actions-${size}`;

  return (
    <div role="group" aria-labelledby={`nav-vault-${size}`}>
      <div
        className={`flex h-10 items-center rounded-xl transition-colors ${
          onOverview ? navActiveFill(size) : "hover:bg-surface/70"
        }`}
      >
        <IntentLink
          id={`nav-vault-${size}`}
          href="/app/vault"
          onClick={onNavigate}
          aria-current={onOverview ? "page" : undefined}
          className={`flex h-10 min-w-0 flex-1 items-center gap-3 rounded-xl pl-3 text-[14px] transition-colors ${
            onOverview || current !== null ? "font-medium text-foreground" : "text-mute hover:text-foreground"
          }`}
        >
          {icon}
          Vault
        </IntentLink>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          aria-label={open ? "Hide the Vault's actions" : "Show the Vault's actions"}
          onClick={() => setChoice({ open: !open, inVaultArea })}
          className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-mute transition-colors hover:text-foreground"
        >
          <svg
            className={`h-4 w-4 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden
          >
            <path d="M6 9.5l6 6 6-6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      {/* Folded with the grid-rows trick, so it eases open to its own height; inert while folded, so Tab skips it. */}
      <div
        id={listId}
        inert={!open}
        className={`grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
        }`}
      >
      <ul className="flex min-h-0 flex-col gap-0.5 overflow-hidden pt-0.5">
        {rows.map((a) => {
          const active = current === a.id;
          return (
            <li key={a.id}>
              <IntentLink
                href={a.href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                className={`flex ${rowH} items-center rounded-xl pl-[42px] pr-3 text-[13.5px] transition-colors ${
                  active ? `${navActiveFill(size)} font-medium text-foreground` : "text-mute hover:bg-surface/70 hover:text-foreground"
                }`}
              >
                {a.label}
              </IntentLink>
            </li>
          );
        })}
      </ul>
      </div>
    </div>
  );
}
