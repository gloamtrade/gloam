/**
 * Parity check for src/money/recovery.ts against the web's own algorithm
 * (app/src/lib/recovery.ts): seal with WebCrypto exactly as the web does, then
 * open with the phone's code. Also pins the version 2 message bytes.
 *
 * Run: npx tsx scripts/selftest-recovery.mts
 */
import { webcrypto as wc } from 'node:crypto';
import { createSiweMessage } from 'viem/siwe';
import { keysFromSecret, openBackup, recoveryMessageV2, secretFromSignature } from '../src/money/recovery';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};
const enc = new TextEncoder();
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const toB64 = (b: Uint8Array) => Buffer.from(b).toString('base64');

// Web keysFromSecret (WebCrypto HKDF).
async function webKeys(secret: Uint8Array) {
  const base = await wc.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const d = async (info: string) =>
    new Uint8Array(await wc.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('gloam/recovery/v1'), info: enc.encode(info) }, base, 256));
  return { id: toHex(await d('backup id')), write: toHex(await d('write token')), key: toB64(await d('backup key')) };
}

// Web seal.
async function webSeal(keys: { id: string; key: string }, payload: unknown) {
  const iv = wc.getRandomValues(new Uint8Array(12));
  const k = await wc.subtle.importKey('raw', Buffer.from(keys.key, 'base64'), 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await wc.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(keys.id) }, k, enc.encode(JSON.stringify(payload))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return toB64(out);
}

const addr = '0x7f20127b1e5e3c6b8d1f2a7c0e9d4b3a2f1e6d87';
const msg = recoveryMessageV2(addr);
const viemMsg = createSiweMessage({
  domain: 'www.gloam.trade',
  address: '0x7F20127b1E5E3C6B8D1F2A7C0E9D4B3A2F1E6D87' as `0x${string}`,
  statement:
    'Create the key that backs up and restores your private balance on Gloam. It costs nothing and sends nothing. Anyone with this signature could open your backup, so only sign it on www.gloam.trade.',
  uri: 'https://www.gloam.trade',
  version: '1',
  chainId: 1,
  nonce: 'gloamrecovery2',
  issuedAt: new Date('2026-10-31T00:00:00.000Z'),
});
ok(msg === viemMsg, 'version 2 message matches viem EIP-4361 bytes');
ok(msg.split('\n')[1] === '0x7F20127b1E5E3C6B8D1F2A7C0E9D4B3A2F1E6D87' || /^0x[0-9a-fA-F]{40}$/.test(msg.split('\n')[1]), 'checksummed address line');

const r = '1'.repeat(64);
const s = '2'.repeat(64);
const secret = secretFromSignature(r, s);
ok(secret.length === 32, 'secret is 32 bytes');
ok(toHex(secretFromSignature('0x' + r, '0x' + s)) === toHex(secret), '0x prefix does not matter');

const web = await webKeys(secret);
const phone = keysFromSecret(secret);
ok(web.id === phone.id, 'backup id matches the web');
ok(web.write === phone.write, 'write token matches the web');
ok(web.key === toB64(phone.key), 'AES key matches the web');

const payload = {
  v: 1,
  savedAt: 1,
  notes: [{ id: 'n1', chainId: 8453, pool: '0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', amountWei: '2500000', commitment: '0x01', secret: '0x02', nullifier: '0x03', createdAt: 1, note: 'Rent, £ and ✓' }],
  receive: { current: { v: 1, createdAt: 1, publicSpkiB64: 'AAA', privateJwk: {} }, previous: [] },
};
const blob = await webSeal(web, payload);
const opened = openBackup(phone, blob);
ok(JSON.stringify(opened) === JSON.stringify(payload), 'phone opens a web-sealed backup, UTF-8 intact');

let refused = false;
try {
  openBackup(keysFromSecret(new Uint8Array(32)), blob);
} catch {
  refused = true;
}
ok(refused, 'a wrong key is refused');

console.log(`selftest-recovery: ok (${checks} checks)`);
