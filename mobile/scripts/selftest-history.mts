/**
 * History from a backup's notes (src/money/history.ts) and dollar values
 * (src/money/balance.ts usdOf), with made-up notes. No network.
 *
 * Run: npx tsx scripts/selftest-history.mts
 */
import { usdOf } from '../src/money/balance';
import { MONEY_NETWORKS } from '../src/money/config';
import { heldRefundMoves, moneyInKind, movesFromNotes, nameMoves, swapMoves } from '../src/money/history';
import type { BackupNote } from '../src/money/recovery';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

const base = MONEY_NETWORKS.find((n) => n.name === 'Base')!;
const bnb = MONEY_NETWORKS.find((n) => n.name === 'BNB Chain')!;
const usdc = base.stables.find((t) => t.symbol === 'USDC')!;
const eurc = base.priced.find((t) => t.symbol === 'EURC')!;
const bnbUsdt = bnb.stables.find((t) => t.symbol === 'USDT')!;

const note = (id: string, over: Partial<BackupNote> = {}): BackupNote & { source?: 'local' | 'chain' } => ({
  id,
  chainId: base.chainId,
  pool: base.pool,
  asset: usdc.address,
  amountWei: '25000000',
  commitment: `0x${'1'.repeat(64)}`,
  secret: `0x${'2'.repeat(64)}`,
  createdAt: 1_700_000_000_000,
  ...over,
});

ok(moneyInKind({ id: '1764500000000-0xabc123' }) === 'deposit', 'a deposit id');
ok(moneyInKind({ id: 'vt-123' }) === 'deposit', 'a reshield after a swap');
ok(moneyInKind({ id: 'imp-rx-0xabc' }) === 'received', 'a received payment');
ok(moneyInKind({ id: 'chg-123' }) === null && moneyInKind({ id: 'sec-1' }) === null, 'change and secured moves are not money in');
ok(moneyInKind({ id: '1764500000000-0xabc', source: 'chain' }) === null, 'rebuilt from chain is not money in');

const prices = { 'euro-coin': 1.08 };
const notes = [
  note('1764500000000-0xaaaa', { createdAt: 3000 }),
  note('imp-rx-0xbbbb', { createdAt: 5000, amountWei: '10000000', note: 'Invoice 042' }),
  note('chg-1', { createdAt: 6000 }),
  note('vt-9', { createdAt: 4000, asset: eurc.address, amountWei: '2000000' }),
  note('1764500000001-0xcccc', { createdAt: 2000, chainId: bnb.chainId, pool: bnb.pool, asset: bnbUsdt.address, amountWei: '3000000000000000000' }),
  note('1764500000002-0xdddd', { createdAt: 1000, asset: '0x000000000000000000000000000000000000dEaD' }),
  note('1764500000000-0xaaaa', { createdAt: 3000 }),
];
const moves = movesFromNotes(notes, prices);
ok(moves.length === 4, `four rows: deposit, received, EURC reshield, BNB deposit (got ${moves.length})`);
ok(moves.map((m) => m.at).join(',') === '5000,4000,3000,2000', 'newest first');
const rx = moves[0];
ok(rx.kind === 'in' && rx.who === 'Private payment' && rx.usd === 10 && rx.note === 'Invoice 042', 'received: no invented payer, note kept');
const eu = moves[1];
ok(eu.kind === 'add' && eu.symbol === 'EURC' && Math.abs(eu.usd - 2.16) < 1e-9, 'EURC valued at its price');
ok(moves[2].who === 'From Base' && moves[2].network === 'Base' && moves[2].symbol === 'USDC' && moves[2].usd === 25, 'deposit on Base');
ok(moves[3].network === 'BNB Chain' && moves[3].usd === 3 && moves[3].coin === 'USDT', 'BNB Chain USDT has 18 decimals');
ok(!moves.some((m) => m.id === 'chg-1') && !moves.some((m) => m.id === '1764500000002-0xdddd'), 'change and unknown tokens are left out');
ok(movesFromNotes([note('vt-1', { asset: eurc.address })], {}).length === 0, 'no price, no row');

ok(usdOf(base, usdc.address, 1_500_000n, {})?.usd === 1.5, 'a stablecoin is a dollar a unit');
ok(usdOf(base, eurc.address, 1_000_000n, {}) === null, 'a priced token with no price is left out');
ok(usdOf(base, '0x0000000000000000000000000000000000000000', 10n ** 18n, { ethereum: 3000 })?.usd === 3000, 'native ETH at its price');

// swaps made from the phone (swap- records): what came in, and what it gave
const rh = MONEY_NETWORKS.find((n) => n.name === 'Robinhood Chain')!;
const usdg = rh.stables[0];
const gloam = rh.priced.find((t) => t.symbol === 'GLOAM')!;
const swapNote = (id: string, swapped: { fromAsset: string; fromWei: string; toAsset: string; toWei: string; refunded?: boolean }, at: number) => ({
  ...note(id, { chainId: rh.chainId, pool: rh.pool, asset: swapped.fromAsset, amountWei: swapped.fromWei, createdAt: at, secret: '0x', status: 'recovered' as const }),
  swapped,
});
const swaps = swapMoves(
  [
    swapNote('swap-1', { fromAsset: usdg.address, fromWei: '100000000', toAsset: gloam.address, toWei: '261185883687240891072' }, 10),
    swapNote('swap-2', { fromAsset: usdg.address, fromWei: '100000000', toAsset: gloam.address, toWei: '99000000', refunded: true }, 20),
    swapNote('swap-3', { fromAsset: usdg.address, fromWei: '5000000', toAsset: gloam.address, toWei: '1' }, 30),
    { ...note('sw-4'), swapped: { fromAsset: usdg.address, fromWei: '1', toAsset: gloam.address, toWei: '1' } },
  ],
  { gloam: 0.5 },
);
ok(swaps.length === 3 && swaps[0].id === 'swap-3', 'swap records only (swap-<ms>), newest first');
const sw = swaps.find((m) => m.id === 'swap-1')!;
ok(sw.kind === 'swap' && sw.who === 'USDG to GLOAM' && sw.symbol === 'GLOAM' && Math.abs(sw.usd - 130.59) < 0.01 && sw.gave?.amount === '100' && sw.gave.symbol === 'USDG', 'a swap: USDG to GLOAM, valued at what came in, gave 100 USDG');
const back = swaps.find((m) => m.id === 'swap-2')!;
ok(back.who === 'Swap refunded' && back.symbol === 'USDG' && back.usd === 99, 'a refunded swap is the refund, in the coin it gave');
ok(swaps[0].gave?.amount === '5' && swapMoves([swapNote('swap-9', { fromAsset: usdg.address, fromWei: '1000000', toAsset: gloam.address, toWei: '1' }, 1)], {}).length === 0, 'no price for what came in, no row');

// names claimed from the phone, and refunds still coming back
const named = nameMoves([{ ...note('name-5', { chainId: rh.chainId, pool: rh.pool, asset: gloam.address, amountWei: '5025125628140703517', createdAt: 50, secret: '0x', status: 'recovered' }), claimedName: 'duke' }], {});
ok(named.length === 1 && named[0].claimed === 'duke' && named[0].who === '@duke' && named[0].kind === 'out' && named[0].usd === 0 && named[0].symbol === 'GLOAM', 'a claimed name shows even with no GLOAM price');
const held = heldRefundMoves(
  [
    { ...note('nmr-7', { chainId: rh.chainId, pool: rh.pool, asset: gloam.address, amountWei: '4974874371859296482', createdAt: 70 }), sweepPending: true, refundHeld: 'blocked' as const },
    { ...note('swr-8', { chainId: rh.chainId, pool: rh.pool, asset: usdg.address, amountWei: '99000000', createdAt: 80 }), sweepPending: true, refundHeld: 'returning' as const },
    { ...note('swr-9', { chainId: rh.chainId, pool: rh.pool, asset: usdg.address, amountWei: '99000000', createdAt: 90 }), sweepPending: true },
  ],
  { gloam: 1 },
);
ok(held.length === 2 && held.some((m) => m.who === 'Name claim refund' && m.eta === 'Waiting for room in the vault') && held.some((m) => m.who === 'Swap refund' && m.eta === 'Coming back' && m.usd === 99), 'held refunds show as arriving; a pending note with nothing held does not');

console.log(`selftest-history: ok (${checks} checks)`);
