import type { Coin } from '@/data/mock';

/** The networks Gloam keeps private balances on. Starknet joins at its launch. */
export type Network = { name: string; logo: number; asset: string };

export const NETWORKS: Network[] = [
  { name: 'Base', logo: require('../../assets/chains/base.png'), asset: 'USDC' },
  { name: 'Ethereum', logo: require('../../assets/chains/ethereum.png'), asset: 'USDC or USDT' },
  { name: 'BNB Chain', logo: require('../../assets/chains/bnb.png'), asset: 'USDT or USDC' },
  { name: 'Solana', logo: require('../../assets/chains/solana.png'), asset: 'USDC' },
  { name: 'Robinhood Chain', logo: require('../../assets/chains/robinhood.png'), asset: 'USDG' },
  { name: 'Tempo', logo: require('../../assets/chains/tempo.png'), asset: 'USDC.e' },
];

/** Where each sample coin sits, so a network can filter the balance and activity. */
export const COIN_NETWORK: Record<Coin, string> = { USDC: 'Base', USDT: 'BNB Chain', USDG: 'Robinhood Chain' };
