/**
 * Reads every network's vault once (isSpent of a nullifier nobody used) through
 * src/money/balance.ts with made-up notes, so a wrong pool, RPC or token shows up.
 * Read only: eth_call, nothing is signed or sent.
 *
 * Run: npx tsx scripts/selftest-balance.mts
 */
import { createPublicClient, fallback, http } from 'viem';

import { MONEY_NETWORKS } from '../src/money/config';
import { readHoldings, spendable } from '../src/money/balance';
import type { BackupNote } from '../src/money/recovery';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

const notes: BackupNote[] = [];
let i = 0;
for (const net of MONEY_NETWORKS) {
  const t = net.stables[0];
  notes.push({
    id: `n${i}`,
    chainId: net.chainId,
    pool: net.pool,
    asset: t.address,
    amountWei: (10n ** BigInt(t.decimals) * 5n).toString(),
    commitment: '0x01',
    secret: '0x02',
    nullifier: `0x${(0xabcdef00 + i++).toString(16).padStart(64, '0')}`,
    createdAt: 1,
  });
}
// Records that must never count.
notes.push({ ...notes[0], id: 'pay-x' });
notes.push({ ...notes[0], id: 'r1', status: 'recovered' });
notes.push({ ...notes[0], id: 'u1', unfunded: true });
notes.push({ ...notes[0], id: 's1', secret: '' });
ok(notes.filter(spendable).length === MONEY_NETWORKS.length, 'only real notes are spendable');

const t0 = Date.now();
const h = await readHoldings(notes);
console.log(h.map((x) => `${x.network} ${x.symbol} ${x.usd}`).join('\n'), `\n(${Date.now() - t0} ms)`);
for (const net of MONEY_NETWORKS) {
  const row = h.find((x) => x.network === net.name);
  ok(row && row.usd === 5 && row.symbol === net.stables[0].symbol, `${net.name}: unspent note counted at 5`);
}
// The balance counts a note whose read failed, so check each vault answers at all.
for (const net of MONEY_NETWORKS) {
  const c = createPublicClient({ transport: fallback(net.rpc.map((u) => http(u, { timeout: 12_000 }))) });
  const spent = await c.readContract({
    address: net.pool,
    abi: [{ type: 'function', name: 'isSpent', stateMutability: 'view', inputs: [{ name: 'n', type: 'bytes32' }], outputs: [{ type: 'bool' }] }] as const,
    functionName: 'isSpent',
    args: [`0x${'0'.repeat(63)}1`],
  });
  ok(spent === false, `${net.name}: vault answers isSpent`);
}
console.log(`selftest-balance: ok (${checks} checks)`);
