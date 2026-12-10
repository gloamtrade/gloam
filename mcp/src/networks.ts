/**
 * Per-network runtime config for the MCP's execution rail. Pool, chain id,
 * deploy block, key set and assets come from the SDK (single source of truth:
 * GLOAM_NETWORKS for the Robinhood Chain and Tempo testnets, testnetNetwork("base")
 * for Base Sepolia, testnetNetwork("ethereum") for Ethereum Sepolia,
 * mainnetNetwork() for the mainnets); the RPC (overridable),
 * explorer, native currency and the default asset are added here because the
 * SDK stays transport-agnostic.
 *
 * Robinhood Chain and Tempo, each on mainnet (the ceremony's final keys,
 * payments only, deposit limits) and testnet (dev keys); Base and
 * Ethereum, each on mainnet and on a testnet (Base Sepolia, Ethereum Sepolia)
 * that runs the mainnet pool and final keys. A network with a pool
 * to publish (every mainnet, Base Sepolia, Ethereum Sepolia) only exists here
 * once the SDK has its pool, so a build without it
 * never offers that network. The chains are separate deployments of the same
 * pool design, so the same execution code serves every network.
 *
 * GLOAM_RPC_URL_<chainId> points a network at another RPC (for example a
 * private one), read when this module loads. Without it, a network whose
 * public RPC keeps only recent history (Ethereum Sepolia) reads old logs and
 * state from the SDK's historyRpc for it (signer.ts, gloamReadTransport).
 *
 * BNB Chain mainnet ("bnb-mainnet", chain 56, gas in BNB) is offered once the
 * SDK has its pool (src/bnb.ts). Its public RPCs keep about a day of logs and
 * answer an empty list for older blocks, so its reads go through the SDK's
 * guardPrunedLogs (signer.ts): a pruned answer fails loudly instead of
 * reading as "no events". GLOAM_RPC_URL_56 should name an RPC that keeps every log.
 *
 * Arc mainnet ("arc-mainnet", chain 5042, Circle's stablecoin chain, gas in
 * USDC) is offered once the SDK has its pool (src/arc.ts). Its vault lists USDC
 * through the 6-decimal ERC-20 0x3600...0000 only, never the native coin (the
 * same USDC with 18 decimals), so nativeShield is off there.
 *
 * Post-quantum vaults: once the SDK's PQ_VAULTS names a network's new vault
 * (hash-based proofs), that network's `pool` and `deployBlock` are the new
 * vault's, `proofSystem` is "pq", and the old vault stays in `legacyVault` while
 * notes may still sit there, with the router that moves them across. Notes in
 * the old vault keep proving with Groth16 (networkForNote, oldVaultNetwork).
 * GLOAM_PQ_VAULTS=0 keeps every network on its old vault.
 */
import type { Address } from "viem";
import {
  GLOAM_NETWORKS,
  NATIVE_ASSET,
  TEMPO_PATHUSD,
  mainnetNetwork,
  testnetNetwork,
  type CeremonyKind,
  type GloamNetwork,
  type HistoryRpc,
  type LogCanary,
  type ProofSystem,
  pqVaultFor,
  isPqOnlyChain,
} from "@gloamtrade/sdk";

export type NetworkKey =
  | "robinhood"
  | "tempo"
  | "base"
  | "ethereum"
  | "robinhood-mainnet"
  | "tempo-mainnet"
  | "base-mainnet"
  | "ethereum-mainnet"
  | "elysium-mainnet"
  | "elysium"
  | "bnb-mainnet"
  | "arc-mainnet";
export type ChainFamily = "robinhood" | "tempo" | "base" | "ethereum" | "elysium" | "bnb" | "arc";

export interface McpNetwork {
  key: NetworkKey;
  /** Which chain: Robinhood Chain, Tempo, Base or Ethereum, testnet or mainnet. */
  family: ChainFamily;
  /** Testnet (true) or mainnet (false). */
  testnet: boolean;
  /** The key set the pool's verifiers hold: dev on the older testnets, the ceremony's final keys on mainnet and Base Sepolia. */
  ceremony: CeremonyKind;
  name: string;
  chainId: number;
  pool: Address;
  /** The RPC at the chain head: receipts, fresh state, sends. */
  rpc: string;
  /** Where reads about old blocks go when `rpc` keeps only recent history; null when it keeps everything or GLOAM_RPC_URL_<chainId> is set. */
  historyRpc: HistoryRpc | null;
  /**
   * Set where public RPCs answer an empty list for logs they no longer keep (BNB
   * Chain): reads then go through the SDK's guardPrunedLogs, which fails loudly
   * instead. Kept with GLOAM_RPC_URL_<chainId> set too, so a pruned private RPC is caught.
   */
  logCanary: LogCanary | null;
  explorer: string;
  /** Block the pool was deployed at, for tree scans. */
  deployBlock: bigint;
  nativeCurrency: { name: string; symbol: string; decimals: number };
  /** Whether native-value shields are allowed (Tempo blocks native msg.value; Robinhood Chain, Base and Ethereum list ETH). */
  nativeShield: boolean;
  /** Default asset to shield: native ETH on Robinhood testnet, PathUSD on Tempo testnet, the first listed asset elsewhere (USDG, USDC.e, USDC). */
  defaultAsset: Address;
  defaultAssetSymbol: string;
  defaultAssetDecimals: number;
  /** How the vault at `pool` checks proofs: Groth16, or post-quantum (hash-based) on a network moved to its new vault. */
  proofSystem: ProofSystem;
  /** The old vault while notes may still sit there; null before the new vault exists (or with GLOAM_PQ_VAULTS=0). */
  legacyVault: { pool: Address; deployBlock: bigint } | null;
  /** The router that moves a note from the old vault to the new one; null when there is none yet. */
  moveRouter: Address | null;
}

type BaseNetwork = Omit<McpNetwork, "proofSystem" | "legacyVault" | "moveRouter">;

type Env = Record<string, string | undefined>;

const rpcFor = (chainId: number, fallback: string, env: Env = process.env) =>
  env[`GLOAM_RPC_URL_${chainId}`]?.trim() || fallback;

/** Whether networks with a new vault use it: on unless GLOAM_PQ_VAULTS is 0, off, false or no. */
export function pqVaultsOn(env: Env = process.env): boolean {
  const v = env.GLOAM_PQ_VAULTS?.trim().toLowerCase();
  return !(v === "0" || v === "off" || v === "false" || v === "no");
}

/**
 * A network pointed at its new vault when the SDK names one (and GLOAM_PQ_VAULTS
 * is not off): deposits and new notes go there and prove post-quantum, and the
 * old vault is kept for the notes still in it. Otherwise it is as it was, on Groth16.
 */
export function withPqVault(net: BaseNetwork, env: Env = process.env): McpNetwork {
  // Born post-quantum (Arc): its one vault proves post-quantum whatever GLOAM_PQ_VAULTS says; nothing older to move from.
  if (isPqOnlyChain(net.chainId)) return { ...net, proofSystem: "pq", legacyVault: null, moveRouter: null };
  const base: McpNetwork = { ...net, proofSystem: "groth16", legacyVault: null, moveRouter: null };
  if (!pqVaultsOn(env)) return base;
  const pq = pqVaultFor(net.chainId);
  if (!pq || pq.pool.toLowerCase() === net.pool.toLowerCase()) return base;
  return {
    ...net,
    pool: pq.pool,
    deployBlock: pq.deployBlock,
    proofSystem: "pq",
    legacyVault: { pool: net.pool, deployBlock: net.deployBlock },
    moveRouter: pq.router,
  };
}

const NATIVE = {
  robinhood: { name: "Ether", symbol: "ETH", decimals: 18 },
  tempo: { name: "US Dollar", symbol: "USD", decimals: 18 },
  base: { name: "Ether", symbol: "ETH", decimals: 18 },
  ethereum: { name: "Ether", symbol: "ETH", decimals: 18 },
  // Elysium, Kinetiq's Hyperliquid L2: gas in HYPE (mainnet and testnet, once the SDK has their values)
  elysium: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  // BNB Chain: gas in BNB, which its vault lists as address(0) (once the SDK has its pool)
  bnb: { name: "BNB", symbol: "BNB", decimals: 18 },
  // Arc: gas in USDC, 18 decimals natively; its vault lists USDC through the ERC-20 alone (once the SDK has its pool)
  arc: { name: "USDC", symbol: "USDC", decimals: 18 },
} as const;

const CHAIN_NAMES: Record<ChainFamily, string> = {
  robinhood: "Robinhood Chain",
  tempo: "Tempo",
  base: "Base",
  ethereum: "Ethereum",
  elysium: "Elysium",
  bnb: "BNB Chain",
  arc: "Arc",
};

/** A testnet's name: "Base Sepolia Testnet", "Ethereum Sepolia Testnet", "Tempo Testnet". */
function testnetName(family: ChainFamily): string {
  return family === "base" || family === "ethereum" ? `${CHAIN_NAMES[family]} Sepolia Testnet` : `${CHAIN_NAMES[family]} Testnet`;
}

export const MCP_NETWORKS: Record<"robinhood" | "tempo", McpNetwork> = {
  robinhood: withPqVault({
    key: "robinhood",
    family: "robinhood",
    testnet: true,
    ceremony: "dev",
    name: "Robinhood Chain Testnet",
    chainId: GLOAM_NETWORKS.robinhood.chainId,
    pool: GLOAM_NETWORKS.robinhood.pool,
    rpc: rpcFor(GLOAM_NETWORKS.robinhood.chainId, "https://rpc.testnet.chain.robinhood.com"),
    historyRpc: null,
    logCanary: null,
    explorer: "https://explorer.testnet.chain.robinhood.com",
    deployBlock: GLOAM_NETWORKS.robinhood.deployBlock,
    nativeCurrency: NATIVE.robinhood,
    nativeShield: true,
    defaultAsset: NATIVE_ASSET,
    defaultAssetSymbol: "ETH",
    defaultAssetDecimals: 18,
  }),
  tempo: withPqVault({
    key: "tempo",
    family: "tempo",
    testnet: true,
    ceremony: "dev",
    name: "Tempo Moderato Testnet",
    chainId: GLOAM_NETWORKS.tempo.chainId,
    pool: GLOAM_NETWORKS.tempo.pool,
    rpc: rpcFor(GLOAM_NETWORKS.tempo.chainId, "https://rpc.moderato.tempo.xyz"),
    historyRpc: null,
    logCanary: null,
    explorer: "https://explore.testnet.tempo.xyz",
    deployBlock: GLOAM_NETWORKS.tempo.deployBlock,
    nativeCurrency: NATIVE.tempo,
    nativeShield: false,
    defaultAsset: TEMPO_PATHUSD,
    defaultAssetSymbol: "PathUSD",
    defaultAssetDecimals: 6,
  }),
};

/** An SDK network with a published pool (a mainnet, or Base Sepolia), or null while it has none. */
function fromSdk(n: GloamNetwork | null): McpNetwork | null {
  if (!n) return null;
  // The first listed asset is the default: USDG on Robinhood Chain, USDC.e on Tempo, USDC on Base and Ethereum, USDT on BNB Chain.
  const first = n.assets[0]!;
  return withPqVault({
    key: n.key,
    family: n.family,
    testnet: n.testnet,
    ceremony: n.ceremony,
    name: n.testnet ? testnetName(n.family) : `${CHAIN_NAMES[n.family]} Mainnet`,
    chainId: n.chainId,
    pool: n.pool,
    rpc: rpcFor(n.chainId, n.rpcUrl),
    // an RPC set by hand serves everything itself, as before
    historyRpc: process.env[`GLOAM_RPC_URL_${n.chainId}`]?.trim() ? null : n.historyRpc,
    logCanary: n.logCanary ?? null,
    explorer: n.explorerUrl,
    deployBlock: n.deployBlock,
    nativeCurrency: NATIVE[n.family],
    nativeShield: n.nativeShield,
    defaultAsset: first.address,
    defaultAssetSymbol: first.symbol,
    defaultAssetDecimals: first.decimals,
  });
}

/** The mainnets this build has a pool for, Robinhood Chain first. Empty before deploy day. */
export const MCP_MAINNETS: McpNetwork[] = [
  fromSdk(mainnetNetwork("robinhood")),
  fromSdk(mainnetNetwork("tempo")),
  fromSdk(mainnetNetwork("base")),
  fromSdk(mainnetNetwork("ethereum")),
  // Elysium: once every value in the SDK's src/elysium.ts is in (chain id, RPC, USDC, pool)
  fromSdk(mainnetNetwork("elysium")),
  // BNB Chain: once the SDK's src/bnb.ts has its pool and deploy block
  fromSdk(mainnetNetwork("bnb")),
  // Arc: once the SDK's src/arc.ts has its pool and deploy block
  fromSdk(mainnetNetwork("arc")),
].filter((n): n is McpNetwork => n !== null);

/** Base Sepolia, once the SDK has its pool; null before. */
export const MCP_BASE_TESTNET: McpNetwork | null = fromSdk(testnetNetwork("base"));

/** Ethereum Sepolia, once the SDK has its pool; null before. */
export const MCP_ETHEREUM_TESTNET: McpNetwork | null = fromSdk(testnetNetwork("ethereum"));

/** Elysium testnet (99801, gas in HYPE, test USDC), once the SDK has its pool; null before. */
export const MCP_ELYSIUM_TESTNET: McpNetwork | null = fromSdk(testnetNetwork("elysium"));

/** Every network this build can use: mainnets first, then the testnets. */
export function allNetworks(): McpNetwork[] {
  return [
    ...MCP_MAINNETS,
    MCP_NETWORKS.robinhood,
    MCP_NETWORKS.tempo,
    ...(MCP_BASE_TESTNET ? [MCP_BASE_TESTNET] : []),
    ...(MCP_ETHEREUM_TESTNET ? [MCP_ETHEREUM_TESTNET] : []),
    ...(MCP_ELYSIUM_TESTNET ? [MCP_ELYSIUM_TESTNET] : []),
  ];
}

/** Every key a Gloam network can have, whether or not this build has its pool. */
export const ALL_NETWORK_KEYS: readonly NetworkKey[] = [
  "robinhood-mainnet",
  "tempo-mainnet",
  "base-mainnet",
  "ethereum-mainnet",
  "elysium-mainnet",
  "bnb-mainnet",
  "arc-mainnet",
  "robinhood",
  "tempo",
  "base",
  "ethereum",
  "elysium",
];

/** The network keys this build offers, for tool schemas (mainnets first). */
export const NETWORK_KEYS = allNetworks().map((n) => n.key) as [NetworkKey, ...NetworkKey[]];

export function isNetworkKey(v: unknown): v is NetworkKey {
  return typeof v === "string" && (NETWORK_KEYS as string[]).includes(v);
}

export function networkByKey(key: NetworkKey): McpNetwork {
  const n = allNetworks().find((x) => x.key === key);
  if (!n) throw new Error(`${key} is not available in this version of @gloamtrade/mcp: its pool is not published in the SDK it ships with. Update the package.`);
  return n;
}

export function networkByChainId(chainId: number): McpNetwork | undefined {
  return allNetworks().find((n) => n.chainId === chainId);
}

const samePool = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * A moved network as its old vault: the old pool and deploy block, on Groth16,
 * for reading and spending the notes still there. Null when the network has no old vault.
 */
export function oldVaultNetwork(net: McpNetwork): McpNetwork | null {
  if (!net.legacyVault) return null;
  return { ...net, pool: net.legacyVault.pool, deployBlock: net.legacyVault.deployBlock, proofSystem: "groth16", legacyVault: null, moveRouter: null };
}

/** The network as the vault at `pool`: its old vault when `pool` is the old one, else as it is. */
export function networkForPool(net: McpNetwork, pool: string): McpNetwork {
  return net.legacyVault && samePool(pool, net.legacyVault.pool) ? oldVaultNetwork(net)! : net;
}

/** The network a stored note lives on, as the vault it sits in (the old one keeps proving with Groth16). */
export function networkForNote(n: { chainId: number; pool: string }): McpNetwork | undefined {
  const net = networkByChainId(n.chainId);
  return net ? networkForPool(net, n.pool) : undefined;
}

/** True for a note in a moved network's old vault, which gloam_move_to_new_vault moves across. */
export function inOldVault(n: { chainId: number; pool: string }): boolean {
  const net = networkByChainId(n.chainId);
  return Boolean(net?.legacyVault && samePool(n.pool, net.legacyVault.pool));
}

/** "Robinhood Chain mainnet" / "Tempo testnet" / "Ethereum Sepolia", for messages. */
export function describeNetwork(n: McpNetwork): string {
  const chain = CHAIN_NAMES[n.family];
  if (n.testnet && n.family === "ethereum") return "Ethereum Sepolia";
  return n.testnet ? `${chain} testnet` : `${chain} mainnet`;
}

/**
 * The network tools use when the agent does not name one: GLOAM_NETWORK when it
 * names a network this build has, else Robinhood Chain testnet as in earlier
 * versions. A GLOAM_NETWORK this build does not have fails loudly instead of
 * quietly using another network.
 */
export function defaultNetworkKey(env: Env = process.env): NetworkKey {
  const raw = env.GLOAM_NETWORK?.trim();
  if (!raw) return "robinhood";
  if (isNetworkKey(raw)) return raw;
  throw new Error(
    (ALL_NETWORK_KEYS as readonly string[]).includes(raw)
      ? `GLOAM_NETWORK=${raw}, but this version of @gloamtrade/mcp has no ${raw} pool yet. Update the package, or pick one of: ${NETWORK_KEYS.join(", ")}.`
      : `GLOAM_NETWORK=${raw} is not a Gloam network. Use one of: ${NETWORK_KEYS.join(", ")}.`
  );
}

/**
 * The Tempo network a Tempo access key lives on: Tempo mainnet when
 * GLOAM_NETWORK names a mainnet, otherwise Tempo testnet. An access key is
 * authorized per chain, so one made on testnet does nothing on mainnet.
 */
export function tempoAccessNetwork(env: Env = process.env): McpNetwork {
  return networkByKey(defaultNetworkKey(env)).testnet ? MCP_NETWORKS.tempo : networkByKey("tempo-mainnet");
}
