"use client";

import { http, createConfig, createStorage, cookieStorage } from "wagmi";
import { injected } from "wagmi/connectors";
import { robinhood, robinhoodTestnet } from "./chain";
import { NETWORK_KEYS, arcMainnet, baseMainnet, baseTestnet, bnbMainnet, elysiumMainnet, elysiumTestnet, ethereumMainnet, ethereumTestnet, getNetwork, tempoMainnet, tempoTestnet } from "./networks";
import { BNB_BROWSER_ARCHIVE_RPC } from "./bnb";
import { BLOCK_POLL_MS, readTransport } from "./readTransport";
import { ORIGIN_CHAINS } from "./originChains";
import { turnkeyConnector } from "./turnkeyConnector";
import { tempoFeeAware } from "./feeSponsor";
import { tempoWalletConnector } from "./tempoWallet";
import { lazyWalletConnect } from "./walletConnect";
import { rpcListTransport } from "./rpcList";
import { rpcProxyUrl } from "./rpcProxy";
import { SHOW_TESTNETS } from "./showTestnets";

const walletConnectFn = lazyWalletConnect();

/**
 * Both older testnets Gloam targets are registered so the app can switch
 * between them at runtime. A mainnet is registered only once its pool is
 * filled in (MAINNET_POOLS in lib/mainnet.ts), and Base Sepolia and Ethereum
 * Sepolia once BASE_SEPOLIA_POOL and ETHEREUM_SEPOLIA_POOL are, after the
 * first two testnets so the first chain a connector starts on stays Robinhood
 * Chain testnet.
 *
 * Connectors:
 * - injected: browser wallets on every network. On Tempo (testnet and mainnet)
 *   it sets a fee token first when the account has none and no pathUSD
 *   (lib/feeSponsor.ts).
 * - Gloam wallet (Turnkey, email or passkey): every chain here, behind
 *   NEXT_PUBLIC_TURNKEY_ENABLED (lib/embeddedWallet). On Tempo it sets a fee
 *   token first like a browser wallet; elsewhere lib/embeddedGas picks who pays gas.
 * - Tempo Wallet: passkey sign-in on Tempo testnet, fees sponsored (lib/tempoWallet.ts).
 * - WalletConnect: a wallet app on a phone (or scanned from desktop) when the
 *   browser has no wallet, behind NEXT_PUBLIC_WC_PROJECT_ID (lib/walletConnect.ts).
 */
const mainnetChains = [
  ...(NETWORK_KEYS.includes("robinhood-mainnet") ? [robinhood] : []),
  ...(NETWORK_KEYS.includes("tempo-mainnet") ? [tempoMainnet] : []),
  ...(NETWORK_KEYS.includes("base-mainnet") ? [baseMainnet] : []),
  ...(NETWORK_KEYS.includes("ethereum-mainnet") ? [ethereumMainnet] : []),
  // Behind NEXT_PUBLIC_ELYSIUM_ENABLED and its values (lib/elysium.ts): only then is it a network.
  ...(NETWORK_KEYS.includes("elysium-mainnet") ? [elysiumMainnet] : []),
  // Behind NEXT_PUBLIC_BNB_ENABLED and its pool (lib/bnb.ts). Until then BNB Chain is only a
  // bridge origin (below), as before.
  ...(NETWORK_KEYS.includes("bnb-mainnet") ? [bnbMainnet] : []),
  // Behind NEXT_PUBLIC_ARC_ENABLED and its pool (lib/arc.ts). Until then Arc is not registered at all.
  ...(NETWORK_KEYS.includes("arc-mainnet") ? [arcMainnet] : []),
];
const baseTestnetChains = NETWORK_KEYS.includes("base") ? [baseTestnet] : [];
const ethereumTestnetChains = NETWORK_KEYS.includes("ethereum") ? [ethereumTestnet] : [];
// Elysium testnet: behind NEXT_PUBLIC_ELYSIUM_TESTNET_ENABLED and its pool (lib/elysium.ts).
const elysiumTestnetChains = NETWORK_KEYS.includes("elysium") ? [elysiumTestnet] : [];

// The chains a wallet can pay a private bridge order from (lib/originChains),
// only alongside a mainnet: the wallet switches to one to sign there. Base and
// Ethereum are among them, so once either is a Gloam network it is registered
// once, as that network (its RPC answers the vault's log reads).
const originChains = mainnetChains.length
  ? ORIGIN_CHAINS.filter((c) => !mainnetChains.some((m) => m.id === c.id))
  : [];

const testnetChains = [robinhoodTestnet, tempoTestnet, ...baseTestnetChains, ...ethereumTestnetChains, ...elysiumTestnetChains];

// wagmi narrows hook `chainId` options to the registered ids. The type names
// all ten (GloamChainId); at runtime only the testnets and mainnets with a pool
// are there, plus the bridge's origin chains. While the testnets are hidden
// (lib/showTestnets) they stay registered, so a claim link on one still works,
// but come after the mainnets: a wallet connecting starts on a mainnet, and a
// wallet app asked to approve the chains lists the mainnets first.
const chains = [
  ...(SHOW_TESTNETS || !mainnetChains.length ? [...testnetChains, ...mainnetChains] : [...mainnetChains, ...testnetChains]),
  ...originChains,
] as unknown as readonly [
  typeof robinhoodTestnet,
  typeof tempoTestnet,
  typeof baseTestnet,
  typeof ethereumTestnet,
  typeof robinhood,
  typeof tempoMainnet,
  typeof baseMainnet,
  typeof ethereumMainnet,
  typeof elysiumMainnet,
  typeof elysiumTestnet,
  typeof bnbMainnet,
  typeof arcMainnet,
];

// Ethereum's 12 s blocks: receipt waits look for a new one every 2 s. Keyed by
// chain id, and only for chains registered here: wagmi hands a map with none of
// a client's chain ids to that client whole. Other chains keep viem's default.
const pollingInterval: { [id: number]: number } = Object.fromEntries(
  chains.flatMap((c) => (BLOCK_POLL_MS[c.id] ? [[c.id, BLOCK_POLL_MS[c.id]!]] : []))
);

export const wagmiConfig = createConfig({
  chains,
  connectors: [
    tempoFeeAware(injected({ shimDisconnect: true })),
    tempoFeeAware(turnkeyConnector()),
    tempoWalletConnector(),
    ...(walletConnectFn ? [tempoFeeAware(walletConnectFn)] : []),
  ],
  // Each chain's public RPCs in order (lib/rpcList): one that is down is passed
  // over for a while instead of failing every read. Robinhood Chain, Tempo and
  // Elysium mainnet have one public RPC each, so in the browser gloam.trade's own
  // RPC proxy comes after it (lib/rpcProxy): when that one host is blocked or
  // refuses someone's IP, balances still load. Reads only, never a send. On the
  // server rpcProxyUrl is null and the list is the public RPC alone.
  transports: {
    // Robinhood Chain's public RPC answers JSON-RPC batches: the reads after a wallet
    // connects (balances, allowances, vault state) go out together instead of one by one.
    [robinhoodTestnet.id]: rpcListTransport(robinhoodTestnet.rpcUrls.default.http, { batch: { wait: 16 } }),
    [tempoTestnet.id]: rpcListTransport(tempoTestnet.rpcUrls.default.http),
    [robinhood.id]: rpcListTransport(robinhood.rpcUrls.default.http, { batch: { wait: 16 }, retryCount: 2 }, { proxy: rpcProxyUrl(robinhood.id) }),
    [tempoMainnet.id]: rpcListTransport(tempoMainnet.rpcUrls.default.http, { retryCount: 2 }, { proxy: rpcProxyUrl(tempoMainnet.id) }),
    [baseTestnet.id]: rpcListTransport(baseTestnet.rpcUrls.default.http, { batch: { wait: 16 }, retryCount: 2 }),
    [baseMainnet.id]: rpcListTransport(baseMainnet.rpcUrls.default.http, { batch: { wait: 16 }, retryCount: 2 }),
    // Until Ethereum is a Gloam network, the origin-chain entry below replaces this one.
    [ethereumMainnet.id]: rpcListTransport(ethereumMainnet.rpcUrls.default.http, { batch: { wait: 16 }, retryCount: 2 }),
    // Ethereum Sepolia: the list for the head, old logs and state from its history RPC (lib/readTransport)
    [ethereumTestnet.id]: readTransport(getNetwork("ethereum"), { batch: { wait: 16 }, retryCount: 2 }),
    // Elysium, once it is a network: its one RPC from lib/elysium.ts.
    ...(NETWORK_KEYS.includes("elysium-mainnet")
      ? { [elysiumMainnet.id]: rpcListTransport(elysiumMainnet.rpcUrls.default.http, { batch: { wait: 16 }, retryCount: 2 }, { proxy: rpcProxyUrl(elysiumMainnet.id) }) }
      : {}),
    // BNB Chain, once it is a network: its public RPCs (publicnode reads logs, the dataseed the
    // rest), and the pruned-logs check: old logs the public RPC dropped come from
    // NEXT_PUBLIC_BNB_ARCHIVE_RPC_URL when set, else from gloam.trade's proxy (lib/readTransport).
    // While it is off, 56 is a bridge origin only and the origin entry below replaces this one.
    [bnbMainnet.id]: NETWORK_KEYS.includes("bnb-mainnet")
      ? readTransport(getNetwork("bnb-mainnet"), { batch: { wait: 16 }, retryCount: 2 }, { proxy: rpcProxyUrl(bnbMainnet.id), archive: BNB_BROWSER_ARCHIVE_RPC })
      : http(),
    // Arc, once it is a network: its own public RPC (it keeps every log), then gloam.trade's proxy.
    // While it is off, 5042 is not registered and this entry is never used.
    [arcMainnet.id]: NETWORK_KEYS.includes("arc-mainnet")
      ? rpcListTransport(arcMainnet.rpcUrls.default.http, { batch: { wait: 16 }, retryCount: 2 }, { proxy: rpcProxyUrl(arcMainnet.id) })
      : http(),
    // Elysium testnet: Kinetiq's RPC, then Conduit's. Only used once it is a network (registered above).
    [elysiumTestnet.id]: rpcListTransport(elysiumTestnet.rpcUrls.default.http, { batch: { wait: 16 }, retryCount: 2 }),
    ...Object.fromEntries(originChains.map((c) => [c.id, http()])),
  },
  ...(Object.keys(pollingInterval).length ? { pollingInterval } : {}),
  ssr: true,
  storage: createStorage({
    storage: cookieStorage,
  }),
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
