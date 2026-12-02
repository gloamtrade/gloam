/**
 * The EVM networks whose private balance the phone reads, with the same pools,
 * public RPCs and stablecoins as gloam.trade (app/src/lib/networks.ts, tokens.ts
 * and @gloamtrade/sdk mainnet/elysium/bnb). Names match the app's network list.
 *
 * Solana (Privacy Rings) and Starknet (STRK20) keep balances in other systems
 * and are read through their own SDK entry points later.
 */
export type MoneyToken = {
  symbol: string;
  address: `0x${string}`;
  decimals: number;
  /**
   * Listed before the vault takes it (web lib/tokens opensWithLimit): its deposit
   * limit is queued through the vault's 3-day notice. Add offers it only while the
   * vault's live limit is open; balances, sends and cash outs never depend on it.
   */
  opensWithLimit?: true;
};

/**
 * A token valued at its market price: `coingecko` is its price id, CoinGecko's
 * (the source gloam.trade uses: lib/tokens coingecko ids), or `mark:<address>` for
 * a token only gloam.trade's own marks price (lib/tokens dexOnly).
 */
export type PricedToken = MoneyToken & { coingecko: string };

/** A payment-message board: where payers post sealed payments for the payee to find (SDK incoming.ts). */
export type MemoBoard = { address: `0x${string}`; deployBlock: bigint };

/** The vault's native coin: address(0) on every chain that holds one. */
const NATIVE = '0x0000000000000000000000000000000000000000';
const nativeOf = (symbol: string, coingecko: string): PricedToken => ({ symbol, address: NATIVE, decimals: 18, coingecko });
const ETH = nativeOf('ETH', 'ethereum');

export type MoneyNetwork = {
  name: string;
  chainId: number;
  pool: `0x${string}`;
  rpc: string[];
  /** Stablecoins counted in the balance at a dollar each. */
  stables: MoneyToken[];
  /** Tokens counted at their market price; left out of the balance while no price can be read. */
  priced: PricedToken[];
  memo: MemoBoard | null;
  /** Blocks per log query on the memo board (a range the node refuses is split). */
  logSpan: bigint;
  /** How far back the first memo-board read goes, in seconds (BNB Chain's public RPCs keep about a day of logs). */
  lookbackSec: number;
};

const WEEK = 7 * 24 * 3600;

const VAULT = '0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194';
const VAULT_2 = '0x89d3042390204f57b8b4F8949D3c2203E4002164';

export const MONEY_NETWORKS: MoneyNetwork[] = [
  {
    name: 'Robinhood Chain',
    chainId: 4663,
    pool: VAULT,
    rpc: ['https://rpc.mainnet.chain.robinhood.com'],
    stables: [{ symbol: 'USDG', address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', decimals: 6 }],
    priced: [ETH, { symbol: 'GLOAM', address: '0xDcD885F5c60b3aD49F6D58718696417314e8724d', decimals: 18, coingecko: 'gloam' }],
    memo: { address: '0x01B3172d9900Cb26d57E986429b9b23854c74598', deployBlock: 95_494_392n },
    logSpan: 5_000_000n,
    lookbackSec: WEEK,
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
    priced: [],
    memo: { address: '0x342E3745967FDB4223902E196Ceb792c15d8C1c4', deployBlock: 45_417_629n },
    logSpan: 100_000n,
    lookbackSec: WEEK,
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
    priced: [ETH, { symbol: 'EURC', address: '0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42', decimals: 6, coingecko: 'euro-coin' }],
    memo: { address: '0xfCa1887e77f738ef9C5751974b3f3873d029F2DC', deployBlock: 53_109_729n },
    // Base makes a block every 0.2 s and its public RPCs answer 50,000 blocks a query: three days back.
    logSpan: 50_000n,
    lookbackSec: 3 * 24 * 3600,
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
    priced: [ETH, { symbol: 'EURC', address: '0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c', decimals: 6, coingecko: 'euro-coin' }],
    memo: { address: '0x8699D015087dE6D25d55d5ceB63b34b9d773f135', deployBlock: 26_276_234n },
    logSpan: 50_000n,
    lookbackSec: WEEK,
  },
  {
    name: 'Elysium',
    chainId: 99901,
    pool: VAULT_2,
    rpc: ['https://rpc.elysium.kinetiq.xyz'],
    stables: [{ symbol: 'USDC', address: '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65', decimals: 6 }],
    priced: [
      nativeOf('HYPE', 'hyperliquid'),
      { symbol: 'KNTQ', address: '0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0', decimals: 18, coingecko: 'kinetiq', opensWithLimit: true },
      // Cloak: no CoinGecko listing yet, so gloam.trade's own marks price it (web lib/tokens dexOnly).
      { symbol: 'CLOAK', address: '0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877', decimals: 18, coingecko: 'mark:0x5ded55d1b995088658fd9cd7c4df7d7005a8d877', opensWithLimit: true },
    ],
    memo: { address: '0xB99DB19CdEAF3779013a75F2Cb7a13d0eecd075a', deployBlock: 6_033_047n },
    logSpan: 5_000_000n,
    lookbackSec: WEEK,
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
    priced: [nativeOf('BNB', 'binancecoin')],
    memo: { address: '0xb692c86B13f65a123f45cF9A21580b2dDC7B8a79', deployBlock: 134_431_743n },
    // publicnode answers 10,000 blocks of logs a query on BNB Chain.
    logSpan: 10_000n,
    lookbackSec: 24 * 3600,
  },
];

/** Where gloam.trade lives: the recovery backups, the circuit files and the relay. */
export const GLOAM_ORIGIN = 'https://www.gloam.trade';

export function moneyNetwork(chainId: number): MoneyNetwork | undefined {
  return MONEY_NETWORKS.find((n) => n.chainId === chainId);
}
