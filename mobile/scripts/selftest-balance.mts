/**
 * Reads every network's vault once (isSpent of a nullifier nobody used) through
 * src/money/balance.ts with made-up notes, so a wrong pool, RPC or token shows up.
 * Read only: eth_call, nothing is signed or sent.
 *
 * Run: npx tsx scripts/selftest-balance.mts
 */
import './stub-images.mts';
import { createPublicClient, fallback, http } from 'viem';

import { MONEY_NETWORKS } from '../src/money/config';
import { tokenLogo } from '../src/money/tokenLogo';
import { pricesFor, readHoldings, spendable } from '../src/money/balance';
import { usdPrices } from '../src/money/prices';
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
// prices: CoinGecko by id, gloam.trade's own marks for `mark:<address>` ids
{
  const asked: string[] = [];
  const fake = (async (input: string | URL | Request) => {
    const url = String(input);
    asked.push(url);
    if (url.includes('api.coingecko.com')) return new Response(JSON.stringify({ ethereum: { usd: 3000 }, gloam: { usd: 0.3 } }));
    if (url.endsWith('/api/token-marks')) return new Response(JSON.stringify({ marks: { '0x5ded55d1b995088658fd9cd7c4df7d7005a8d877': 0.0000715 } }));
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const got = await usdPrices(['ethereum', 'mark:0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877', 'gloam'], 10 ** 13, fake);
  ok(got.ethereum === 3000 && got.gloam === 0.3 && got['mark:0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877'] === 0.0000715, 'CoinGecko by id, and a marked token from gloam.trade by its address');
  ok(asked.length === 2 && asked.some((u) => u.endsWith('/api/token-marks')), 'one read of each');
  const onlyGecko = await usdPrices(['ethereum'], 10 ** 13 + 1, fake);
  ok(onlyGecko.ethereum === 3000 && !('mark:' in onlyGecko), 'no marked id, no marks in the answer');
  // an id CoinGecko leaves out is not asked again on every refresh while the read is fresh
  const before = asked.length;
  const unlisted = await usdPrices(['ethereum', 'not-listed-yet'], 10 ** 13 + 2, fake);
  const again = await usdPrices(['ethereum', 'not-listed-yet'], 10 ** 13 + 3, fake);
  ok(asked.length === before + 1 && unlisted.ethereum === 3000 && again.ethereum === 3000 && !('not-listed-yet' in again), 'an unlisted id is asked once per fresh read, not every time');
  // a price from a read that keeps failing is not shown forever
  const down = (async () => new Response('{}', { status: 503 })) as typeof fetch;
  const hourLater = await usdPrices(['ethereum', 'mark:0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877'], 10 ** 13 + 60 * 60_000, down);
  ok(hourLater.ethereum === 3000 && hourLater['mark:0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877'] === 0.0000715, 'an hour of failed reads keeps the last good prices');
  const dayLater = await usdPrices(['ethereum', 'mark:0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877'], 10 ** 13 + 7 * 60 * 60_000, down);
  ok(!('ethereum' in dayLater) && !('mark:0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877' in dayLater), 'after six hours without a fresh read, the old prices are dropped');
}
{
  // A marked token is priced by its own address: a typo in the id would price it from another token, or not at all.
  for (const net of MONEY_NETWORKS) {
    for (const t of net.priced.filter((p) => p.coingecko.startsWith('mark:'))) {
      ok(t.coingecko === `mark:${t.address.toLowerCase()}`, `${net.name} ${t.symbol}: priced by its own address`);
    }
  }
  // CLOAK on Elysium, as the web lists it (app/src/lib/tokens.ts: dexOnly, opensWithLimit): gloam.trade's marks
  // price it (DEX Screener's deepest pool), since CoinGecko has no listing; it has its own logo, not a monogram.
  const ely = MONEY_NETWORKS.find((n) => n.chainId === 99901);
  const cloak = ely?.priced.find((t) => t.symbol === 'CLOAK');
  ok(
    cloak?.address === '0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877' && cloak.decimals === 18 && cloak.opensWithLimit === true,
    'Elysium lists CLOAK: its address, 18 decimals, offered once its live limit is open'
  );
  ok(cloak?.coingecko === 'mark:0x5ded55d1b995088658fd9cd7c4df7d7005a8d877', 'CLOAK is priced by gloam.trade marks, the web source');
  ok(tokenLogo('CLOAK') !== undefined, 'CLOAK has its own logo');
}
{
  // the fixed list: what is asked (and so what comes back) does not depend on what is held
  const none = Object.keys(await pricesFor([])).sort();
  const some = Object.keys(await pricesFor(notes)).sort();
  ok(none.length > 0 && JSON.stringify(none) === JSON.stringify(some), `the same prices with no notes and with notes (${none.join(', ')})`);
}

console.log(`selftest-balance: ok (${checks} checks)`);
