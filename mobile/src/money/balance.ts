/**
 * The private balance from a backup's notes, the same rule as gloam.trade:
 * a note counts when it has its secret, isn't marked spent or unfunded, isn't
 * an outgoing payment record (`pay-` ids), and the vault doesn't show its
 * nullifier spent (app/src/lib/recovery.ts spendable, lib/spentCheck.ts).
 *
 * Read only: nothing here signs or sends.
 */
import { createPublicClient, fallback, formatUnits, http, type Hex } from 'viem';

import { MONEY_NETWORKS, type MoneyNetwork } from './config';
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
async function spentOnChain(net: MoneyNetwork, notes: BackupNote[]): Promise<Set<string>> {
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

/** Stablecoin balances per network and coin. Notes in other tokens are left out until prices are in. */
export async function readHoldings(notes: BackupNote[]): Promise<LiveHolding[]> {
  const holdings: LiveHolding[] = [];
  await Promise.all(
    MONEY_NETWORKS.map(async (net) => {
      const mine = notes.filter((n) => n.chainId === net.chainId && n.pool.toLowerCase() === net.pool.toLowerCase() && spendable(n));
      if (!mine.length) return;
      const spent = await spentOnChain(net, mine);
      for (const t of net.stables) {
        const live = mine.filter((n) => n.asset.toLowerCase() === t.address.toLowerCase() && !spent.has(n.id));
        if (!live.length) continue;
        const wei = live.reduce((s, n) => s + BigInt(n.amountWei), 0n);
        holdings.push({ symbol: t.symbol, network: net.name, usd: Number(formatUnits(wei, t.decimals)), notes: live.length });
      }
    }),
  );
  return holdings.sort((a, b) => b.usd - a.usd);
}
