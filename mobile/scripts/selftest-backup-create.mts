/**
 * Self-test: a backup the phone starts (src/money/backupCreate) is one the web
 * opens as its own.
 *
 *  - the receive identity imports into WebCrypto the way the web's own does
 *    (private JWK for ECDH deriveBits, base64url SPKI), and pays and opens
 *    with a WebCrypto key on the other side
 *  - the backup keys match the web's HKDF (salt gloam/recovery/v1)
 *  - a new backup is saved as version 1 with v: 2, opens to no notes and the
 *    identity, and gives a gloamr1 tag; an id that already holds one is kept
 *
 * Run: npx tsx scripts/selftest-backup-create.mts
 */
import assert from 'node:assert/strict';
import { webcrypto as wc } from 'node:crypto';

import { freshPayload, newIdentity, startBackup } from '../src/money/backupCreate';
import type { BackupServer } from '../src/money/backupWrite';
import { keysFromSecret, openBackup, receiveTagOf } from '../src/money/recovery';

let checks = 0;
const ok = (c: boolean, m: string) => {
  assert.ok(c, m);
  checks++;
};

const fromB64url = (s: string) => new Uint8Array(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
const hex = (b: ArrayBuffer | Uint8Array) => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString('hex');

// 1. The identity, as WebCrypto sees it.
const id = newIdentity(1_700_000_000_000);
ok(id.v === 1 && id.createdAt === 1_700_000_000_000, 'identity v1 with its time');
ok(!/[+/=]/.test(id.publicSpkiB64), 'SPKI is base64url without padding, as the web writes it');
const priv = await wc.subtle.importKey('jwk', id.privateJwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const pub = await wc.subtle.importKey('spki', fromB64url(id.publicSpkiB64), { name: 'ECDH', namedCurve: 'P-256' }, true, []);
ok(priv.type === 'private' && pub.type === 'public', 'both halves import into WebCrypto');
const { d: _d, key_ops: _ops, ext: _ext, ...pubJwk } = id.privateJwk;
const fromJwk = await wc.subtle.importKey('jwk', pubJwk, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
ok(hex(await wc.subtle.exportKey('spki', fromJwk)) === hex(fromB64url(id.publicSpkiB64)), 'the SPKI is the JWK point, byte for byte as WebCrypto exports it');
const other = await wc.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
const a = await wc.subtle.deriveBits({ name: 'ECDH', public: other.publicKey }, priv, 256);
const b = await wc.subtle.deriveBits({ name: 'ECDH', public: pub }, other.privateKey, 256);
ok(hex(a) === hex(b), 'a payer with WebCrypto and the phone key agree on the secret');
ok(newIdentity().publicSpkiB64 !== newIdentity().publicSpkiB64, 'every identity is new');

// 2. The keys, as the web derives them.
const secret = new Uint8Array(32).map((_, i) => i * 7 + 1);
const keys = keysFromSecret(secret);
const base = await wc.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
const web = async (info: string) =>
  hex(await wc.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode('gloam/recovery/v1'), info: new TextEncoder().encode(info) }, base, 256));
ok(keys.id === (await web('backup id')), 'backup id matches the web');
ok(keys.write === (await web('write token')), 'write token matches the web');
ok(hex(keys.key) === (await web('backup key')), 'backup key matches the web');

// 3. Starting a backup.
function server(held: { c: string; n: number; t: number } | null, putStatus = 200) {
  const puts: Parameters<BackupServer['put']>[0][] = [];
  let store = held;
  const s: BackupServer = {
    get: async () => store,
    put: async (body) => {
      puts.push(body);
      if (putStatus === 200) store = { c: body.c, n: body.n, t: 1 };
      if (putStatus === 409) store = { c: 'x', n: 1, t: 1 };
      return { status: putStatus, data: putStatus === 200 ? { n: body.n, t: 1 } : undefined };
    },
  };
  return { s, puts };
}
{
  const { s, puts } = server(null);
  ok((await startBackup(keys, s, () => 42)) === 'created', 'no backup there: one is made');
  ok(puts.length === 1 && puts[0].n === 1 && puts[0].v === 2 && puts[0].id === keys.id && puts[0].write === keys.write, 'saved as version 1, newer-key marker, its id and token');
  ok(!('mustExist' in puts[0]), 'never sent as must-exist');
  const p = openBackup(keys, puts[0].c);
  ok(p.v === 1 && p.savedAt === 42 && p.notes.length === 0, 'opens to no notes, saved now');
  ok(Boolean(p.receive?.current?.privateJwk?.d) && (p.receive?.previous ?? []).length === 0, 'with one receive identity');
  ok(receiveTagOf(p) === `gloamr1.${p.receive?.current?.publicSpkiB64}`, 'which gives the gloamr1 tag');
}
{
  const { s, puts } = server({ c: 'held', n: 7, t: 1 });
  ok((await startBackup(keys, s)) === 'existed' && puts.length === 0, 'a backup already there is kept, nothing written');
}
{
  const { s } = server(null, 409);
  ok((await startBackup(keys, s)) === 'existed', 'made by another device a moment ago: that one is used');
}
{
  const { s } = server(null, 500);
  await assert.rejects(startBackup(keys, s), /answered 500/);
  checks++;
}
ok(freshPayload(5).receive?.current?.createdAt === 5, 'fresh payload carries its time');

console.log(`selftest-backup-create: ${checks} checks passed`);
