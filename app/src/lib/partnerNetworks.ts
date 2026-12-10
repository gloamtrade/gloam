/**
 * The networks partner activity is counted on, with no server code, so the
 * partner dashboard's own components can name and link them. lib/partners
 * re-exports all of it.
 */
import type { Hex } from "viem";
import { getNetwork, isNetworkKey, NETWORK_KEYS, networkName, SHOWN_NETWORK_KEYS, type ChainFamily, type NetworkKey } from "./networks";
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

/**
 * A chain a partner keeps a Gloam address for fees on (lib/partnerFeeMath
 * feeAddressFor). The address is stored under the chain's name ("robinhood",
 * "elysium", "bnb"), so one address serves the chain's mainnet and, where it is
 * shown, its testnet; an address stored under a network key ("elysium-mainnet")
 * still wins on that network.
 */
export type PartnerFeeChain = { key: ChainFamily; label: string; networks: NetworkKey[] };

/**
 * The chains the partner dashboard and the admin list fee addresses for, in the
 * app's own order: one entry per chain among the networks people can pick
 * (lib/networks SHOWN_NETWORK_KEYS). So every mainnet with a vault, Elysium,
 * BNB Chain and Arc while their switches are on, and the testnets only while
 * NEXT_PUBLIC_SHOW_TESTNETS is (lib/showTestnets). Never a hard-coded list: a
 * chain that goes live shows up here with nothing else to change.
 */
export function partnerFeeChains(keys: readonly NetworkKey[] = SHOWN_NETWORK_KEYS): PartnerFeeChain[] {
  const out = new Map<ChainFamily, PartnerFeeChain>();
  for (const key of keys) {
    if (!isNetworkKey(key)) continue;
    const n = getNetwork(key);
    if (!n.pool) continue;
    const c = out.get(n.family);
    if (c) c.networks.push(key);
    else out.set(n.family, { key: n.family, label: n.label, networks: [key] });
  }
  return [...out.values()];
}

/**
 * A key a fee address may be stored under: a network Gloam runs on, or the name
 * of a chain it runs on. Hidden testnets count: the server takes any network it
 * serves, only the menus leave them out.
 */
export function isPartnerFeeKey(raw: string): boolean {
  return isNetworkKey(raw) || NETWORK_KEYS.some((k) => getNetwork(k).family === raw);
}

/**
 * How a stored fee-address key reads: the chain's name ("Tempo", "BNB Chain"),
 * or a network's own name ("Elysium" for "elysium-mainnet"). A testnet's key
 * that is also its chain's name ("tempo") is the chain: feeAddressFor reads it
 * on every network of that chain.
 */
export function partnerFeeKeyLabel(key: string): string {
  const chain = NETWORK_KEYS.map(getNetwork).find((x) => x.family === key);
  if (chain) return chain.label;
  return isNetworkKey(key) ? networkName(getNetwork(key)) : key;
}

/**
 * The chains a partner's fees can arrive on, by name, in the list's order: each
 * chain of partnerFeeChains() with an address kept under its name or one of its
 * network keys, then any other key an address is kept under (a hidden testnet's).
 */
export function feeChainsSet(feeTo: Partial<Record<string, string>> | null | undefined, chains: readonly PartnerFeeChain[] = partnerFeeChains()): string[] {
  const set = Object.entries(feeTo ?? {}).filter(([, v]) => typeof v === "string" && v.trim() !== "").map(([k]) => k);
  const covered = new Set<string>();
  const out: string[] = [];
  for (const c of chains) {
    const keys = [c.key, ...c.networks].filter((k) => set.includes(k));
    if (keys.length === 0) continue;
    keys.forEach((k) => covered.add(k));
    out.push(c.label);
  }
  for (const k of set) if (!covered.has(k)) out.push(partnerFeeKeyLabel(k));
  return out;
}
