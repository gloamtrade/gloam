/**
 * The phone's @name lookup (src/money/names.ts) against the live registry on
 * Robinhood Chain: a registered name's key becomes a Gloam address, and that
 * address finds a name pointing at it. Plus the pure parts with made-up data.
 * Read only: eth_getLogs and eth_call.
 *
 * Run: npx tsx scripts/selftest-names.mts
 */
import { findMyName, isBlockedName, namesClient, namesPointingAt, NAMES_ADDRESS, tagPoint } from '../src/money/names';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

const HEAD = [0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04];
const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const tagFrom = (x: string, y: string) => {
  const bytes = new Uint8Array(91);
  bytes.set(HEAD);
  bytes.set(Buffer.from(x.slice(2), 'hex'), 27);
  bytes.set(Buffer.from(y.slice(2), 'hex'), 59);
  return `gloamr1.${b64url(bytes)}`;
};

// Pure: point round trip and the latest-key rule.
const X = `0x${'11'.repeat(32)}` as const;
const Y = `0x${'22'.repeat(32)}` as const;
const Z = `0x${'33'.repeat(32)}` as const;
const pt = tagPoint(tagFrom(X, Y));
ok(pt && pt.x === X && pt.y === Y, 'tagPoint reads x and y back');
ok(tagPoint('gloamr1.short') === null && tagPoint('0xabc') === null, 'tagPoint refuses a partial address');
const n1 = `0x${'a1'.repeat(32)}` as const;
const n2 = `0x${'a2'.repeat(32)}` as const;
const n3 = `0x${'a3'.repeat(32)}` as const;
const regs = [
  { node: n1, name: 'alice', x: X, y: Y, order: 1 },
  { node: n2, name: 'bob', x: X, y: Y, order: 2 },
  { node: n3, name: 'support', x: X, y: Y, order: 3 },
];
const changes = [{ node: n1, x: Z, y: Z, order: 5 }];
const got = namesPointingAt({ x: X, y: Y }, regs, changes);
ok(got.length === 1 && got[0] === 'bob', `latest key wins, blocked names dropped (got ${got.join(',')})`);
ok(isBlockedName('support') && isBlockedName('h3lp_desk') && isBlockedName('gloam_x') && !isBlockedName('duke'), 'blocked names match the web');

// Live: every registered name's own key finds a name that points at it.
const c = namesClient();
const resolveAbi = [
  { type: 'function', name: 'resolve', stateMutability: 'view', inputs: [{ name: 'name', type: 'string' }], outputs: [{ name: 'holder', type: 'address' }, { name: 'keyX', type: 'bytes32' }, { name: 'keyY', type: 'bytes32' }, { name: 'expires', type: 'uint64' }] },
] as const;
const [holder, kx, ky] = await c.readContract({ address: NAMES_ADDRESS, abi: resolveAbi, functionName: 'resolve', args: ['duke'] });
ok(holder !== '0x0000000000000000000000000000000000000000', '@duke is registered');
const dukeTag = tagFrom(kx, ky);
const t0 = Date.now();
const found = await findMyName(dukeTag, c);
ok(found !== null, `the registry finds a name for @duke's address (got ${found})`);
const [, fx, fy] = await c.readContract({ address: NAMES_ADDRESS, abi: resolveAbi, functionName: 'resolve', args: [found!] });
ok(fx.toLowerCase() === kx.toLowerCase() && fy.toLowerCase() === ky.toLowerCase(), 'the found name points at the same address');
ok((await findMyName(tagFrom(X, Y), c)) === null, 'an address nobody named has no name');
console.log(`selftest-names: ok (${checks} checks, live lookup ${Date.now() - t0} ms, found @${found})`);
