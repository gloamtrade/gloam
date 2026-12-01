/** Sample data for the first build. Nothing here touches a network. */

export type Holding = { symbol: string; name: string; network: string; usd: number; logo: number };

export const me = { name: 'duke', address: 'gloamr1q8x4m2v7k3t9p0s6d5f2h8j4l1z7c3n9b6v2x5' };

export const holdings: Holding[] = [
  { symbol: 'USDC', name: 'USD Coin', network: 'Base', usd: 2410, logo: require('../../assets/tokens/usdc.png') },
  { symbol: 'USDT', name: 'Tether', network: 'BNB Chain', usd: 1208.4, logo: require('../../assets/tokens/usdt.png') },
  { symbol: 'USDG', name: 'Global Dollar', network: 'Robinhood Chain', usd: 600, logo: require('../../assets/tokens/usdg.png') },
];

export const balance = holdings.reduce((s, h) => s + h.usd, 0);

export type Move = {
  id: string;
  kind: 'in' | 'out' | 'add' | 'cashout';
  who: string;
  when: string;
  usd: number;
  state?: 'arriving';
  eta?: string;
};

export const activity: Move[] = [
  { id: '1', kind: 'add', who: 'From Coinbase', when: 'Now', usd: 500, state: 'arriving', eta: 'About 2 min' },
  { id: '2', kind: 'in', who: '@yomi', when: '2:14 PM', usd: 250 },
  { id: '3', kind: 'out', who: '@robin', when: 'Yesterday', usd: 120 },
  { id: '4', kind: 'in', who: '@kris', when: 'Mon', usd: 1400 },
  { id: '5', kind: 'cashout', who: 'To 0x7a3f…c21e', when: 'Mon', usd: 300 },
  { id: '6', kind: 'out', who: 'Claim link', when: 'Nov 28', usd: 40 },
];

export const contacts = ['yomi', 'robin', 'kris', 'romeo'];

/** Blindfolded portraits: everyone's face, nobody's eyes on your money. */
export const avatars: Record<string, number> = {
  duke: require('../../assets/avatars/duke.png'),
  yomi: require('../../assets/avatars/yomi.png'),
  robin: require('../../assets/avatars/robin.png'),
  kris: require('../../assets/avatars/kris.png'),
  romeo: require('../../assets/avatars/romeo.png'),
};

export function usd(n: number): { whole: string; cents: string } {
  const [w, c] = Math.abs(n).toFixed(2).split('.');
  return { whole: Number(w).toLocaleString('en-US'), cents: c };
}
