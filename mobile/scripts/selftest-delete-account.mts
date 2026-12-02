/**
 * Delete account (src/money/accountFunds.ts): when the app refuses, and what a
 * deletion clears. No network: every read is a stand-in.
 *
 * 1. An empty account passes; anything the app can see stops it: a private
 *    note not spent (waiting, refunds and unclaimed links too), money the
 *    wallet holds publicly, a payment on its way, an open bring-in.
 * 2. Dust under a cent doesn't stop it; an amount with no price, a token the
 *    app doesn't know, or a pool it doesn't list does.
 * 3. A read that fails never counts as empty.
 * 4. The backup is deleted with its id and write token, and only those.
 * 5. The phone's copy goes; the shared notes key stays while another account's
 *    notes remain.
 *
 * Run: npx tsx scripts/selftest-delete-account.mts
 */
import type { Hex } from 'viem';

import { ACCOUNT_KEYS, deleteBackupOnServer, forgetAccount, fundsLeft, type FundsReads } from '../src/money/accountFunds';
import { MONEY_NETWORKS, type MoneyNetwork, type MoneyToken } from '../src/money/config';
import type { PhoneNote } from '../src/money/vault/seal';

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
const eth = base.priced.find((t) => t.symbol === 'ETH')!;

let seq = 0;
const note = (over: Partial<PhoneNote> = {}): PhoneNote => ({
  id: `n-${++seq}`,
  chainId: base.chainId,
  pool: base.pool,
  asset: usdc.address,
  amountWei: '5000000',
  commitment: `0x${seq.toString(16).padStart(64, '0')}`,
  secret: `0x${'aa'.repeat(31)}`,
  nullifier: `0x${(seq + 1000).toString(16).padStart(64, '0')}`,
  createdAt: 1,
  ...over,
});

type Opts = {
  backup?: PhoneNote[] | null;
  phone?: PhoneNote[];
  spent?: Set<string>;
  wallet?: Map<string, bigint>;
  prices?: Record<string, number>;
  arriving?: number;
  bringIn?: boolean;
  fail?: 'backup' | 'phone' | 'spent' | 'wallet';
};

const at = (net: MoneyNetwork, t: MoneyToken) => `${net.chainId}:${t.address.toLowerCase()}`;

function reads(o: Opts): FundsReads {
  return {
    backupNotes: async () => {
      if (o.fail === 'backup') throw new Error('Backup service answered 503');
      return o.backup === undefined ? null : o.backup;
    },
    phoneNotes: async () => {
      if (o.fail === 'phone') throw new Error('storage');
      return o.phone ?? [];
    },
    isSpent: async (_net, n: Hex) => {
      if (o.fail === 'spent') throw new Error('rpc');
      return o.spent?.has(n) ?? false;
    },
    walletBalance: async (net, t) => {
      if (o.fail === 'wallet' && net.chainId === bnb.chainId) throw new Error('rpc');
      return o.wallet?.get(at(net, t)) ?? 0n;
    },
    prices: async () => o.prices ?? { ethereum: 3000, binancecoin: 600, 'euro-coin': 1.1 },
    arriving: async () => o.arriving ?? 0,
    bringInOpen: async () => o.bringIn ?? false,
  };
}

// 1. Empty passes; what the app sees stops it.
ok((await fundsLeft(reads({}))).kind === 'empty', 'no backup, no notes, nothing held: empty');
ok((await fundsLeft(reads({ backup: [] }))).kind === 'empty', 'an empty backup: empty');

const live = note();
let r = await fundsLeft(reads({ backup: [live] }));
ok(r.kind === 'left' && r.left.length === 1 && r.left[0].kind === 'private' && r.left[0].symbol === 'USDC' && r.left[0].amount === '5' && r.left[0].network === 'Base', 'an unspent backup note stops it, shown as 5 USDC private on Base');

const spentNote = note();
ok((await fundsLeft(reads({ backup: [spentNote], spent: new Set([spentNote.nullifier!]) }))).kind === 'empty', 'a note the vault shows spent is not money');
ok((await fundsLeft(reads({ phone: [note({ sweepPending: true })] }))).kind === 'left', "a deposit waiting to land (phone only, no backup) stops it");
ok((await fundsLeft(reads({ phone: [note({ refundHeld: 'blocked' })] }))).kind === 'left', 'a refund held at an escrow stops it');
ok((await fundsLeft(reads({ phone: [note({ link: 'https://gloam.trade/c#x' })] }))).kind === 'left', 'an unclaimed claim link stops it');
ok((await fundsLeft(reads({ phone: [note({ nullifier: undefined })] }))).kind === 'left', 'a note with no nullifier to check counts');
ok((await fundsLeft(reads({ phone: [note({ id: 'pay-1' }), note({ secret: '' }), note({ status: 'recovered' }), note({ unfunded: true })] }))).kind === 'empty', 'payment records, secretless, recovered and unfunded notes are not money');
ok((await fundsLeft(reads({ phone: [note({ chainId: 84532 })] }))).kind === 'empty', 'a note on a chain the app does not run (old testnet) is not money');

r = await fundsLeft(reads({ wallet: new Map([[at(base, usdc), 3_000_000n]]) }));
ok(r.kind === 'left' && r.left[0].kind === 'wallet' && r.left[0].amount === '3' && r.left[0].symbol === 'USDC', 'USDC in the Gloam wallet stops it');
r = await fundsLeft(reads({ arriving: 2 }));
ok(r.kind === 'left' && r.left[0].kind === 'arriving', 'a payment on its way stops it');
r = await fundsLeft(reads({ bringIn: true }));
ok(r.kind === 'left' && r.left[0].kind === 'bring-in', 'an open bring-in stops it');

// 2. Dust and things the app can't value.
ok((await fundsLeft(reads({ backup: [note({ amountWei: '9999' })] }))).kind === 'empty', 'a private note under a cent is dust');
ok((await fundsLeft(reads({ backup: [note({ amountWei: '6000' }), note({ amountWei: '6000' })] }))).kind === 'left', 'two dust notes adding to over a cent stop it');
ok((await fundsLeft(reads({ wallet: new Map([[at(base, eth), 2_000_000_000_000n]]) }))).kind === 'empty', 'ETH dust worth under a cent in the wallet does not stop it');
ok((await fundsLeft(reads({ wallet: new Map([[at(base, eth), 10_000_000_000_000_000n]]) }))).kind === 'left', '0.01 ETH in the wallet stops it');
ok((await fundsLeft(reads({ prices: {}, wallet: new Map([[at(base, eth), 1n]]) }))).kind === 'left', 'any ETH with no price to value it stops it');
r = await fundsLeft(reads({ backup: [note({ asset: '0x000000000000000000000000000000000000dEaD' })] }));
ok(r.kind === 'left' && r.left[0].symbol === null && r.left[0].amount === null, 'a token the app does not know stops it, with no amount shown');
const old = note({ pool: '0x1111111111111111111111111111111111111111' });
const pools: string[] = [];
const seenPool = reads({ backup: [old] });
r = await fundsLeft({ ...seenPool, isSpent: async (net, n) => (pools.push(net.pool), seenPool.isSpent(net, n)) });
ok(r.kind === 'left' && r.left[0].kind === 'private' && pools[0] === old.pool, 'a note in an older pool is read from that pool, and stops it while unspent');
ok((await fundsLeft(reads({ backup: [old], spent: new Set([old.nullifier!]) }))).kind === 'empty', 'and is not money once that pool shows it spent');

// 3. A read that fails is never empty.
for (const fail of ['backup', 'phone', 'spent', 'wallet'] as const) {
  ok((await fundsLeft(reads({ fail, backup: [note()] }))).kind === 'unread', `a failed ${fail} read: unread, not empty`);
}
ok((await fundsLeft(reads({ fail: 'wallet' }))).kind === 'unread', 'one network failing to answer: unread');

// 4. The backup's own id and write token, nothing else.
const sent: { url: string; init: RequestInit }[] = [];
const fake = (status: number) => (async (url: string, init: RequestInit) => {
  sent.push({ url, init });
  return new Response('{}', { status });
}) as unknown as typeof fetch;
const ids = { id: 'ab'.repeat(32), write: 'cd'.repeat(32) };
ok(await deleteBackupOnServer(ids, fake(200)), 'a deleted backup answers ok');
ok(sent[0].url === 'https://www.gloam.trade/api/recovery' && sent[0].init.method === 'DELETE', 'DELETE to the recovery route');
ok(sent[0].init.body === JSON.stringify(ids), 'with only the id and the write token');
ok(await deleteBackupOnServer(ids, fake(404)), 'a backup already gone counts as deleted');
ok(!(await deleteBackupOnServer(ids, fake(500))), 'a failed delete says so');

// 5. The phone's copy.
function phoneStore(keys: string[]) {
  const held = new Map(keys.map((k) => [k, 'x']));
  return {
    held,
    store: {
      get: async (k: string) => held.get(k) ?? null,
      set: async (k: string, v: string) => void held.set(k, v),
      remove: async (k: string) => void held.delete(k),
      all: async () => [...held.keys()],
    },
  };
}
const me = '0xAbC0000000000000000000000000000000000001';
let cleared = 0;
const one = phoneStore([`gloam.phone-notes.v1:${me.toLowerCase()}`, ...ACCOUNT_KEYS, 'gloam.appearance', 'gloam.session.v1']);
await forgetAccount(me, one.store, async () => void cleared++);
ok(!one.held.has(`gloam.phone-notes.v1:${me.toLowerCase()}`) && ACCOUNT_KEYS.every((k) => !one.held.has(k)), "the account's notes, people and bring-in go");
ok(one.held.has('gloam.appearance'), "the phone's own look stays");
ok(cleared === 1, 'the notes key goes when no other account keeps notes here');
const two = phoneStore([`gloam.phone-notes.v1:${me.toLowerCase()}`, 'gloam.phone-notes.v1:0xother']);
await forgetAccount(me, two.store, async () => void cleared++);
ok(cleared === 1 && two.held.has('gloam.phone-notes.v1:0xother'), "another account's notes and the shared key stay");

console.log(`selftest-delete-account: ok (${checks} checks)`);
