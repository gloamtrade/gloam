/**
 * Payments on their way (src/money/incoming.ts).
 *
 * 1. A code sealed exactly the way @gloamtrade/sdk seals it (WebCrypto: ECDH
 *    P-256, HKDF-SHA256 "gloam-pay-to-tag-v1", AES-256-GCM, padded to 512
 *    bytes) opens on the phone's code path (noble), and only with the right key.
 * 2. The note package inside reads back (its secret only as the secret), and a
 *    malformed one is refused.
 * 3. A live read of every network's payment-message board with a key nobody
 *    uses: each board answers over the lookback window and finds nothing.
 *    Read only: eth_getLogs, eth_getBlock.
 *
 * Run: npx tsx scripts/selftest-incoming.mts
 */
import { MONEY_NETWORKS } from '../src/money/config';
import { openSealed, readPackage, scanIncoming } from '../src/money/incoming';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

const subtle = globalThis.crypto.subtle;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The SDK's sealToReceiveTag, byte for byte (packages/sdk/src/receiveTag.ts). */
async function seal(plaintext: string, theirSpki: Uint8Array): Promise<string> {
  const theirPub = await subtle.importKey('spki', theirSpki, ECDH, false, []);
  const ephem = await subtle.generateKey(ECDH, true, ['deriveBits']);
  const ephemSpki = new Uint8Array(await subtle.exportKey('spki', ephem.publicKey));
  const bits = await subtle.deriveBits({ name: 'ECDH', public: theirPub }, ephem.privateKey, 256);
  const base = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const aes = await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('gloam-pay-to-tag-v1') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const raw = new TextEncoder().encode(plaintext);
  const padded = new Uint8Array(Math.min(Math.ceil(raw.length / 512) * 512, 1177)).fill(0x20);
  padded.set(raw);
  const cipher = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, aes, padded));
  const out = new Uint8Array(2 + ephemSpki.length + 12 + cipher.length);
  out[0] = (ephemSpki.length >> 8) & 0xff;
  out[1] = ephemSpki.length & 0xff;
  out.set(ephemSpki, 2);
  out.set(iv, 2 + ephemSpki.length);
  out.set(cipher, 2 + ephemSpki.length + 12);
  return `gloam2t.${b64url(out)}`;
}

const mine = await subtle.generateKey(ECDH, true, ['deriveBits']);
const myJwk = (await subtle.exportKey('jwk', mine.privateKey)) as JsonWebKey;
const mySpki = new Uint8Array(await subtle.exportKey('spki', mine.publicKey));
const other = await subtle.generateKey(ECDH, true, ['deriveBits']);
const otherJwk = (await subtle.exportKey('jwk', other.privateKey)) as JsonWebKey;

const base = MONEY_NETWORKS.find((n) => n.name === 'Base')!;
const pack = {
  v: 1,
  t: 'gloam-private-note',
  s: 'poseidon',
  p: base.pool,
  a: base.stables[0].address,
  w: '12500000',
  k: `0x${'0a'.repeat(31)}`,
  c: `0x${'1b'.repeat(32)}`,
  ch: base.chainId,
  n: 'Invoice 042 ünïcode',
};
const packText = `gloam1.${b64url(new TextEncoder().encode(JSON.stringify(pack)))}`;
const sealed = await seal(packText, mySpki);

const opened = openSealed(sealed, myJwk);
ok(opened === packText, 'the sealed code opens with the right key, padding trimmed');
ok(openSealed(sealed, otherJwk) === null, 'and not with another key');
ok(openSealed(`gloam2t.${sealed.slice(10)}`, myJwk) === null, 'a damaged code opens to nothing');
ok(openSealed('hello', myJwk) === null && openSealed(sealed, {}) === null, 'not a code, or no key: nothing');

const read = readPackage(opened!);
ok(read && read.pool === base.pool && read.amountWei === '12500000' && read.chainId === base.chainId, 'the package reads back');
ok(read?.note === 'Invoice 042 ünïcode', 'the payer note survives UTF-8');
// The secret is read only to open the payment in the money engine (receiveOpen.ts), never into any shown field.
ok(read?.secret === pack.k && read?.note !== pack.k && read?.commitment !== pack.k, 'the secret is read only as the secret');
ok(readPackage('gloam1.bm90IGpzb24') === null, 'a malformed package is refused');
ok(readPackage(JSON.stringify({ ...pack, w: '-5' })) === null, 'a negative amount is refused');

// Live: every board answers over its lookback window, and a fresh key finds nothing there.
const fresh = { v: 1 as const, createdAt: Date.now(), publicSpkiB64: b64url(mySpki), privateJwk: myJwk };
const t0 = Date.now();
const reads: string[] = [];
const found = await scanIncoming([fresh], new Set(), undefined, (net, blocks, err) => {
  if (err) console.error(`  ${net}: ${err instanceof Error ? err.message.slice(0, 160) : String(err)}`);
  else reads.push(`${net} ${blocks} blocks`);
  ok(!err, `${net}'s board answers`);
});
ok(reads.length === MONEY_NETWORKS.filter((n) => n.memo).length, 'every board was read');
ok(found.length === 0, `a key nobody paid has nothing on its way (got ${found.length})`);
console.log(`  ${reads.join(', ')}`);
console.log(`selftest-incoming: ok (${checks} checks, live scan of ${MONEY_NETWORKS.filter((n) => n.memo).length} boards in ${Date.now() - t0} ms)`);
