/**
 * The EVM networks whose private balance the phone reads, with the same pools,
 * public RPCs and stablecoins as gloam.trade (app/src/lib/networks.ts, tokens.ts
 * and @gloamtrade/sdk mainnet/elysium/bnb). Names match the app's network list.
 *
 * Solana (Privacy Rings) and Starknet (STRK20) keep balances in other systems
 * and are read through their own SDK entry points later.
 */
export type MoneyToken = { symbol: string; address: `0x${string}`; decimals: number };

export type MoneyNetwork = {
  name: string;
  chainId: number;
  pool: `0x${string}`;
  rpc: string[];
  /** Stablecoins counted in the balance at a dollar each. EURC and volatile tokens wait for prices. */
  stables: MoneyToken[];
};

const VAULT = '0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194';
const VAULT_2 = '0x89d3042390204f57b8b4F8949D3c2203E4002164';

export const MONEY_NETWORKS: MoneyNetwork[] = [
  {
    name: 'Robinhood Chain',
    chainId: 4663,
    pool: VAULT,
    rpc: ['https://rpc.mainnet.chain.robinhood.com'],
    stables: [{ symbol: 'USDG', address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', decimals: 6 }],
  },
  {
    name: 'Tempo',
    chainId: 4217,
    pool: VAULT,
    rpc: ['https://rpc.tempo.xyz'],
    stables: [
      { symbol: 'USDC.e', address: '0x20c000000000000000000000b9537d11c60e8b50', decimals: 6 },
      { symbol: 'pathUSD', address: '0x20c0000000000000000000000000000000000000', decimals: 6 },
      { symbol: 'USDT0', address: '0x20c00000000000000000000014f22ca97301eb73', decimals: 6 },
    ],
  },
  {
    name: 'Base',
    chainId: 8453,
    pool: VAULT,
    rpc: ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'],
    stables: [
      { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 },
      { symbol: 'USDT', address: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2', decimals: 6 },
    ],
  },
  {
    name: 'Ethereum',
    chainId: 1,
    pool: VAULT,
    rpc: ['https://ethereum-rpc.publicnode.com', 'https://rpc.mevblocker.io'],
    stables: [
      { symbol: 'USDC', address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 },
      { symbol: 'USDT', address: '0xdAC17F958D2ee523a2206206994597C13D831ec7', decimals: 6 },
      { symbol: 'USDG', address: '0xe343167631d89B6Ffc58B88d6b7fB0228795491D', decimals: 6 },
      { symbol: 'PYUSD', address: '0x6c3ea9036406852006290770BEdFcAbA0e23A0e8', decimals: 6 },
    ],
  },
  {
    name: 'Elysium',
    chainId: 99901,
    pool: VAULT_2,
    rpc: ['https://rpc.elysium.kinetiq.xyz'],
    stables: [{ symbol: 'USDC', address: '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65', decimals: 6 }],
  },
  {
    name: 'BNB Chain',
    chainId: 56,
    pool: VAULT_2,
    rpc: ['https://bsc-rpc.publicnode.com', 'https://bsc.drpc.org', 'https://1rpc.io/bnb'],
    // Both have 18 decimals on BNB Chain.
    stables: [
      { symbol: 'USDT', address: '0x55d398326f99059fF775485246999027B3197955', decimals: 18 },
      { symbol: 'USDC', address: '0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d', decimals: 18 },
    ],
  },
];

/** Where gloam.trade lives: the recovery backups, the circuit files and the relay. */
export const GLOAM_ORIGIN = 'https://www.gloam.trade';

export function moneyNetwork(chainId: number): MoneyNetwork | undefined {
  return MONEY_NETWORKS.find((n) => n.chainId === chainId);
}
