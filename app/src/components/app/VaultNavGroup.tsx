"use client";

import { IntentLink } from "@/components/IntentLink";
import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { useNetwork } from "./NetworkProvider";
import { useAppAccount } from "@/lib/demo";
import { FRESH_WALLET_PATH, GAS_STATION_CHAIN_ID } from "@/lib/gasStation";
import { FRESH_WALLET_ENABLED } from "@/lib/freshWalletFlag";
import { swapOpenTo, vaultSwapRouter } from "@/lib/vaultSwap";
import { vaultActionFromParams, vaultActionsFor, type VaultAction, type VaultActionId } from "@/lib/vaultNav";
import { SOLANA_VAULT_ACTIONS } from "@/lib/solanaRings/vaultActions";
import { STARKNET_VAULT_ACTIONS } from "@/lib/starknetPrivacy/vaultActions";

/**
 * The fill that marks the current page. The sidebar is a panel, so a surface
 * shows on it; the phone sheet sits on the app ground, where only a panel does.
 */
export function navActiveFill(size: "desktop" | "sheet") {
  return size === "sheet" ? "bg-panel" : "bg-surface";
}

export type VaultTopId = VaultActionId | "fresh-wallet";

/**
 * The actions this network has, by the same rules the Vault page uses. Until
 * the network is known, only the ones every network has, so a Swap or Trade
 * entry never flashes in and out. Solana and Starknet have their own sets.
 */
function useNavActions(): readonly VaultAction[] {
  const { network, settled, solana, starknet } = useNetwork();
  const { address } = useAppAccount();
  if (solana) return SOLANA_VAULT_ACTIONS;
  if (starknet) return STARKNET_VAULT_ACTIONS;
  return vaultActionsFor({
    swap: settled && vaultSwapRouter(network.chainId) !== null && swapOpenTo(address),
    stocks: settled && Boolean(network.stocks),
  });
}

/**
 * A Vault action as a place of its own in the nav (Pay, Receive, Add funds,
 * Cash out, then Swap, Trade, Agents, and Fresh wallet on Robinhood Chain
 * mainnet while that flow is on). It shows only where the network has it and
 * is marked while its page is on screen. `look="tab"` is the phone tab bar's
 * cell: the mark over a short name.
 */
export function VaultTopLink(props: VaultTopProps) {
  const pathname = usePathname();
  const sp = useSearchParams();
  return <VaultTopRow {...props} pathname={pathname} tab={sp.get("tab")} mode={sp.get("mode")} />;
}

/** The same link before the URL's query is known (server render): nothing marked yet. */
export function VaultTopLinkStatic(props: VaultTopProps) {
  const pathname = usePathname();
  return <VaultTopRow {...props} onNavigate={undefined} pathname={pathname} tab={null} mode={null} />;
}

type VaultTopProps = {
  id: VaultTopId;
  label: string;
  icon: ReactNode;
  size?: "desktop" | "sheet";
  look?: "row" | "tab";
  onNavigate?: () => void;
};

function VaultTopRow({
  id,
  label,
  icon,
  size = "desktop",
  look = "row",
  onNavigate,
  pathname,
  tab,
  mode,
}: VaultTopProps & { pathname: string | null; tab: string | null; mode: string | null }) {
  const { network, settled, solana, starknet } = useNetwork();
  const actions = useNavActions();
  let href: string;
  let active: boolean;
  if (id === "fresh-wallet") {
    // Only while the flow is on (lib/freshWalletFlag), on Robinhood Chain mainnet.
    if (solana || starknet || !(FRESH_WALLET_ENABLED && settled && network.chainId === GAS_STATION_CHAIN_ID)) return null;
    href = FRESH_WALLET_PATH;
    active = pathname === FRESH_WALLET_PATH;
  } else {
    const action = actions.find((a) => a.id === id);
    if (!action) return null;
    href = action.href;
    active = pathname === "/app/vault" && vaultActionFromParams(tab, mode, actions) === id;
  }
  if (look === "tab") {
    return (
      <IntentLink
        href={href}
        aria-current={active ? "page" : undefined}
        className={`flex h-14 flex-col items-center justify-center gap-1 rounded-xl text-[11px] leading-none transition-colors ${
          active ? "font-medium text-foreground" : "text-mute hover:text-foreground"
        }`}
      >
        {icon}
        <span className="max-w-full truncate">{label}</span>
      </IntentLink>
    );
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
