"use client";

import { IntentLink } from "@/components/IntentLink";
import { usePathname, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { useNetwork } from "./NetworkProvider";
import { useAppAccount } from "@/lib/demo";
import { FRESH_WALLET_PATH, GAS_STATION_CHAIN_ID } from "@/lib/gasStation";
import { FRESH_WALLET_ENABLED } from "@/lib/freshWalletFlag";
import { swapOpenTo, vaultSwapRouter } from "@/lib/vaultSwap";
import { NAV_VAULT_GROUP, VAULT_ACTIONS, navVaultGroup, vaultActionFromParams, vaultActionsFor, type VaultActionId } from "@/lib/vaultNav";
import { SOLANA_VAULT_ACTIONS } from "@/lib/solanaRings/vaultActions";
import { STARKNET_VAULT_ACTIONS } from "@/lib/starknetPrivacy/vaultActions";

/**
 * The fill that marks the current page. The sidebar is a panel, so a surface
 * shows on it; the phone sheet sits on the app ground, where only a panel does.
 */
export function navActiveFill(size: "desktop" | "sheet") {
  return size === "sheet" ? "bg-panel" : "bg-surface";
}

/** The marks for the Vault's rows: smaller than the top-level icons, the same stroke. */
const sub = "h-4 w-4 shrink-0";
const GROUP_ICON: Record<string, ReactNode> = {
  shield: (
    <svg className={sub} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  ),
  receive: (
    <svg className={sub} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M17 7L7 17M15 17H7V9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  pay: (
    <svg className={sub} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M7 17L17 7M9 7h8v8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
  cashout: (
    <svg className={sub} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M12 4v10m0 0l-4-4m4 4l4-4M5 19h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  ),
};

/**
 * Vault in the app nav, with only the private money moves folded under it,
 * money in before money out: Add privately, Receive, Pay privately, Cash out.
 * Swap, Trade and Agent top-ups are places of their own at the top level
 * (VaultTopLink), and Public send sits on the Portfolio's wallet card. The
 * moves show while you are in the Vault, where the one on screen is marked,
 * and anywhere else one tap on the arrow opens them.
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
  const rows = navVaultGroup(actions);
  const inVault = pathname === "/app/vault";
  // The action on screen, from every action this network has: a top-level one
  // (Swap, Agents) or Public send is not the Vault group's, so it marks nothing here.
  const current: VaultActionId | null = inVault ? vaultActionFromParams(tab, mode, actions) : null;
  const groupCurrent = current !== null && NAV_VAULT_GROUP.includes(current) ? current : null;
  // The Vault's overview (no action in the URL) is the Vault row itself.
  const onOverview = inVault && current === null;
  const rowH = size === "sheet" ? "h-10" : "h-9";
  // Open on the Vault's overview and its money moves; anywhere else, folded
  // unless you open it. A choice holds until you move into or out of that area.
  const inVaultArea = onOverview || groupCurrent !== null;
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
            onOverview || groupCurrent !== null ? "font-medium text-foreground" : "text-mute hover:text-foreground"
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
          const active = groupCurrent === a.id;
          return (
            <li key={a.id}>
              <IntentLink
                href={a.href}
                onClick={onNavigate}
                aria-current={active ? "page" : undefined}
                className={`flex ${rowH} items-center gap-2.5 rounded-xl pl-[42px] pr-3 text-[13.5px] transition-colors ${
                  active ? `${navActiveFill(size)} font-medium text-foreground` : "text-mute hover:bg-surface/70 hover:text-foreground"
                }`}
              >
                {GROUP_ICON[a.id]}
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

export type VaultTopId = "swap" | "trade" | "topups" | "fresh-wallet";

/**
 * A Vault action that stands at the top level of the nav (Swap, Trade, Agents,
 * and Fresh wallet on Robinhood Chain mainnet while that flow is on). It shows
 * only where the network has it, after the network is known so it never
 * flashes in and out, and it is marked while its Vault tab is on screen.
 */
export function VaultTopLink(props: { id: VaultTopId; label: string; icon: ReactNode; size?: "desktop" | "sheet"; onNavigate?: () => void }) {
  const pathname = usePathname();
  const sp = useSearchParams();
  return <VaultTopRow {...props} pathname={pathname} tab={sp.get("tab")} mode={sp.get("mode")} />;
}

/** The same link before the URL's query is known (server render): nothing marked yet. */
export function VaultTopLinkStatic(props: { id: VaultTopId; label: string; icon: ReactNode; size?: "desktop" | "sheet" }) {
  const pathname = usePathname();
  return <VaultTopRow {...props} pathname={pathname} tab={null} mode={null} />;
}

function VaultTopRow({
  id,
  label,
  icon,
  size = "desktop",
  onNavigate,
  pathname,
  tab,
  mode,
}: {
  id: VaultTopId;
  label: string;
  icon: ReactNode;
  size?: "desktop" | "sheet";
  onNavigate?: () => void;
  pathname: string | null;
  tab: string | null;
  mode: string | null;
}) {
  const { network, settled, solana, starknet } = useNetwork();
  const { address } = useAppAccount();
  if (solana || starknet) return null;
  let href: string;
  let active: boolean;
  if (id === "fresh-wallet") {
    // Only while the flow is on (lib/freshWalletFlag), on Robinhood Chain mainnet.
    if (!(FRESH_WALLET_ENABLED && settled && network.chainId === GAS_STATION_CHAIN_ID)) return null;
    href = FRESH_WALLET_PATH;
    active = pathname === FRESH_WALLET_PATH;
  } else {
    const actions = vaultActionsFor({
      swap: settled && vaultSwapRouter(network.chainId) !== null && swapOpenTo(address),
      stocks: settled && Boolean(network.stocks),
    });
    if (!actions.some((a) => a.id === id)) return null;
    href = VAULT_ACTIONS.find((a) => a.id === id)!.href;
    active = pathname === "/app/vault" && vaultActionFromParams(tab, mode, actions) === id;
  }
  return (
    <IntentLink
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={`flex h-10 items-center gap-3 rounded-xl px-3 text-[14px] transition-colors ${
        active ? `${navActiveFill(size)} font-medium text-foreground` : "text-mute hover:bg-surface/70 hover:text-foreground"
      }`}
    >
      {icon}
      {label}
    </IntentLink>
  );
}
