/**
 * The history the backup can honestly tell: money that came in.
 *
 * A note's id says how it got there (app/src/lib/cashOutPlan.ts moneyInKind):
 * a deposit (`<ms>-0x…` from Add or a bring-in, `vt-` for a reshield after a
 * public swap) or a payment received here (`imp-`). Change, splits, secured
 * moves and swap outputs are the person's own money moving inside the vault,
 * so they are not listed. A spent deposit is still listed: it happened.
 *
 * Who paid is never in a note, so a received payment says "Private payment"
 * unless the payer wrote a note. Payments sent and cash outs are not in the
 * backup at all (the web doesn't record them there), so none are invented.
 */
import type { Coin, Move } from '@/data/mock';

import { MONEY_NETWORKS } from './config';
import { usdOf } from './balance';
import type { BackupNote } from './recovery';

export type InKind = 'deposit' | 'received';

export function moneyInKind(n: Pick<BackupNote, 'id'> & { source?: string }): InKind | null {
  if (n.source === 'chain') return null;
  const id = n.id ?? '';
  if (/^\d{12,}-0x[0-9a-f]+$/i.test(id)) return 'deposit';
  if (id.startsWith('vt-')) return 'deposit';
  if (id.startsWith('imp-')) return 'received';
  return null;
}

/** The logo family a token's symbol belongs to, or undefined when the app has no logo for it. */
const FAMILY: Record<string, Coin> = { USDC: 'USDC', 'USDC.e': 'USDC', USDT: 'USDT', USDT0: 'USDT', USDG: 'USDG' };
export const coinFamily = (symbol: string): Coin | undefined => FAMILY[symbol];

/** Money in, newest first, in the app's Move shape. A note in a token with no price yet is left out. */
export function movesFromNotes(notes: (BackupNote & { source?: string })[], prices: Record<string, number>): Move[] {
  const seen = new Set<string>();
  const out: Move[] = [];
  for (const n of notes) {
    if (!n?.id || seen.has(n.id)) continue;
    const kind = moneyInKind(n);
    if (!kind) continue;
    const net = MONEY_NETWORKS.find((x) => x.chainId === n.chainId && x.pool.toLowerCase() === (n.pool ?? '').toLowerCase());
    if (!net) continue;
    let wei: bigint;
    try {
      wei = BigInt(n.amountWei || '0');
    } catch {
      continue;
    }
    if (wei <= 0n) continue;
    const value = usdOf(net, n.asset, wei, prices);
    if (!value) continue;
    seen.add(n.id);
    out.push({
      id: n.id,
      kind: kind === 'deposit' ? 'add' : 'in',
      who: kind === 'deposit' ? `From ${net.name}` : 'Private payment',
      at: Number.isFinite(n.createdAt) ? n.createdAt : 0,
      usd: value.usd,
      coin: coinFamily(value.symbol) ?? 'USDC',
      symbol: value.symbol,
      network: net.name,
      ...(n.note ? { note: n.note } : {}),
    });
  }
  return out.sort((a, b) => b.at - a.at);
}

const shortAddress = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** Payments sent and cash outs made from this phone (its own sealed records), newest first. */
export function sentMoves(notes: (BackupNote & { sent?: { kind: 'out' | 'cashout'; to: string } })[], prices: Record<string, number>): Move[] {
  const out: Move[] = [];
  for (const n of notes) {
    if (!n?.sent || !/^(pay|out)-\d+$/.test(n.id)) continue;
    const net = MONEY_NETWORKS.find((x) => x.chainId === n.chainId && x.pool.toLowerCase() === (n.pool ?? '').toLowerCase());
    if (!net) continue;
    let wei: bigint;
    try {
      wei = BigInt(n.amountWei || '0');
    } catch {
      continue;
    }
    const value = usdOf(net, n.asset, wei, prices);
    if (!value || wei <= 0n) continue;
    const cash = n.sent.kind === 'cashout';
    out.push({
      id: n.id,
      kind: cash ? 'cashout' : 'out',
      who: cash ? `To ${shortAddress(n.sent.to)}` : n.sent.to.startsWith('@') ? n.sent.to : shortAddress(n.sent.to),
      at: n.createdAt,
      usd: value.usd,
      coin: coinFamily(value.symbol) ?? 'USDC',
      symbol: value.symbol,
      network: net.name,
      to: n.sent.to,
    });
  }
  return out.sort((a, b) => b.at - a.at);
}
