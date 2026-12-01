/**
 * The private balance from a backup's notes, the same rule as gloam.trade:
 * a note counts when it has its secret, isn't marked spent or unfunded, isn't
 * an outgoing payment record (`pay-` ids), and the vault doesn't show its
 * nullifier spent (app/src/lib/recovery.ts spendable, lib/spentCheck.ts).
 *
 * Read only: nothing here signs or sends.
 */
import { createPublicClient, fallback, formatUnits, http, type Hex } from 'viem';

import { MONEY_NETWORKS, type MoneyNetwork, type MoneyToken } from './config';
import { usdPrices } from './prices';
import type { BackupNote } from './recovery';

export type LiveHolding = { symbol: string; network: string; usd: number; notes: number };

const isSpentAbi = [
  { type: 'function', name: 'isSpent', stateMutability: 'view', inputs: [{ name: 'nullifier', type: 'bytes32' }], outputs: [{ type: 'bool' }] },
] as const;

export function spendable(n: BackupNote): boolean {
  if (!n?.id || !n.secret || n.secret === '0x' || !n.commitment || !n.amountWei) return false;
  if (n.id.startsWith('pay-') || n.status === 'recovered' || n.unfunded) return false;
  return true;
}

function client(net: MoneyNetwork) {
  return createPublicClient({ transport: fallback(net.rpc.map((u) => http(u, { timeout: 12_000, retryCount: 1 }))) });
}

/** Which of these notes the vault shows spent. A read that fails leaves the note counted (the web does the same). */
export async function spentOnChain(net: MoneyNetwork, notes: BackupNote[]): Promise<Set<string>> {
  const asked = notes.filter((n) => n.nullifier && n.nullifier !== '0x');
  const out = new Set<string>();
  if (!asked.length) return out;
  const c = client(net);
  const answers = await Promise.allSettled(
    asked.map((n) => c.readContract({ address: net.pool, abi: isSpentAbi, functionName: 'isSpent', args: [n.nullifier as Hex] })),
  );
  answers.forEach((a, i) => {
    if (a.status === 'fulfilled' && a.value === true) out.add(asked[i].id);
  });
  return out;
}

/** The token a note holds on its network, and what one whole unit is worth (1 for a dollar stablecoin). */
export function tokenOf(net: MoneyNetwork, asset: string): { token: MoneyToken; coingecko: string | null } | null {
  const a = asset.toLowerCase();
  const stable = net.stables.find((t) => t.address.toLowerCase() === a);
  if (stable) return { token: stable, coingecko: null };
  const priced = net.priced.find((t) => t.address.toLowerCase() === a);
  return priced ? { token: priced, coingecko: priced.coingecko } : null;
}

/** Every price the notes need, in one read. */
export async function pricesFor(notes: BackupNote[]): Promise<Record<string, number>> {
  const ids = new Set<string>();
  for (const n of notes) {
    const net = MONEY_NETWORKS.find((x) => x.chainId === n.chainId);
    const t = net ? tokenOf(net, n.asset) : null;
    if (t?.coingecko) ids.add(t.coingecko);
  }
  return usdPrices([...ids]);
}

/** Dollars for an amount of a token: $1 a unit for stablecoins, the market price otherwise, null with no price. */
export function usdOf(net: MoneyNetwork, asset: string, amountWei: bigint, prices: Record<string, number>): { usd: number; symbol: string } | null {
  const t = tokenOf(net, asset);
  if (!t) return null;
  const units = Number(formatUnits(amountWei, t.token.decimals));
  if (t.coingecko === null) return { usd: units, symbol: t.token.symbol };
  const price = prices[t.coingecko];
  return price === undefined ? null : { usd: units * price, symbol: t.token.symbol };
}

/** Balances per network and token, in dollars. A token with no price (or one the phone doesn't know) is left out. */
export async function readHoldings(notes: BackupNote[], prices?: Record<string, number>): Promise<LiveHolding[]> {
  const holdings: LiveHolding[] = [];
  const priceList = prices ?? (await pricesFor(notes));
  await Promise.all(
    MONEY_NETWORKS.map(async (net) => {
      const mine = notes.filter((n) => n.chainId === net.chainId && n.pool.toLowerCase() === net.pool.toLowerCase() && spendable(n));
      if (!mine.length) return;
      const spent = await spentOnChain(net, mine);
      for (const t of [...net.stables, ...net.priced]) {
        const live = mine.filter((n) => n.asset.toLowerCase() === t.address.toLowerCase() && !spent.has(n.id));
        if (!live.length) continue;
        const wei = live.reduce((s, n) => s + BigInt(n.amountWei), 0n);
        const value = usdOf(net, t.address, wei, priceList);
        if (!value) continue;
        holdings.push({ symbol: t.symbol, network: net.name, usd: value.usd, notes: live.length });
      }
    }),
  );
  return holdings.sort((a, b) => b.usd - a.usd);
}
