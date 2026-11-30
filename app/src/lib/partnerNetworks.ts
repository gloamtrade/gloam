/**
 * The networks partner activity is counted on, with no server code, so the
 * partner dashboard's own components can name and link them. lib/partners
 * re-exports all of it.
 */
import type { Hex } from "viem";
import { getNetwork, isNetworkKey, NETWORK_KEYS, networkName, type NetworkKey } from "./networks";
import { ringsExplorerTx } from "./solanaRings/config";

/**
 * Where a partner's activity happened: one of Gloam's EVM networks, or Solana
 * (Helius Privacy Rings), which is not a NetworkKey. Solana's chain id is the
 * number Relay and Gloam's lists use (SDK SOLANA_MAINNET_CHAIN_ID); devnet has
 * none, so it gets Gloam's own number ("SOLD"), as Starknet's list id is.
 */
export type SolanaPartnerKey = "solana" | "solana-devnet";
export type PartnerNetworkKey = NetworkKey | SolanaPartnerKey;
export const SOLANA_PARTNER_CHAIN_ID = 792703809;
export const SOLANA_DEVNET_PARTNER_CHAIN_ID = 0x534f4c44;
const SOLANA_PARTNER_KEYS: readonly SolanaPartnerKey[] = ["solana", "solana-devnet"];
export const PARTNER_NETWORK_KEYS: readonly PartnerNetworkKey[] = [...NETWORK_KEYS, ...SOLANA_PARTNER_KEYS];

/** What partner stats need of a network: its key, chain id, tier and how to name and link it. */
export type PartnerNet = {
  key: PartnerNetworkKey;
  chainId: number;
  testnet: boolean;
  /** Short, as the dashboard's tables show it. */
  label: string;
  /** Full, as exports and the admin show it. */
  name: string;
  explorerTx(hash: string): string;
};

export function isSolanaPartnerKey(raw: unknown): raw is SolanaPartnerKey {
  return raw === "solana" || raw === "solana-devnet";
}

export function isPartnerNetworkKey(raw: unknown): raw is PartnerNetworkKey {
  return isSolanaPartnerKey(raw) || (typeof raw === "string" && isNetworkKey(raw));
}

export function partnerNet(key: PartnerNetworkKey): PartnerNet {
  if (key === "solana" || key === "solana-devnet") {
    const devnet = key === "solana-devnet";
    return {
      key,
      chainId: devnet ? SOLANA_DEVNET_PARTNER_CHAIN_ID : SOLANA_PARTNER_CHAIN_ID,
      testnet: devnet,
      label: devnet ? "Solana devnet" : "Solana",
      name: devnet ? "Solana devnet" : "Solana",
      explorerTx: (h) => ringsExplorerTx(h, devnet ? "devnet" : "mainnet"),
    };
  }
  const n = getNetwork(key);
  return { key, chainId: n.chainId, testnet: n.testnet === true, label: n.label, name: networkName(n), explorerTx: (h) => n.explorerTx(h as Hex) };
}

/** The partner network with this chain id, if any. */
export function partnerNetForChain(chainId: number | string): PartnerNet | null {
  for (const key of PARTNER_NETWORK_KEYS) {
    const n = partnerNet(key);
    if (String(n.chainId) === String(chainId)) return n;
  }
  return null;
}
