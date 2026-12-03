/**
 * Starts a private-balance backup from the phone, in the web's format
 * (app/src/lib/recovery.ts), so gloam.trade opens it with the same passkey.
 *
 * A new backup holds no notes and one new receive identity: the P-256 ECDH key
 * people pay privately (gloamr1.…), shaped exactly like the web's WebCrypto
 * export (private JWK, base64url SPKI), so the web imports it as its own.
 *
 * It is saved as version 1 with the newer-key marker (v: 2) and never with
 * mustExist. If the id already holds a backup (this passkey made one before),
 * nothing is written and that backup is used as it is.
 */
import { p256 } from '@noble/curves/p256';

import { recoveryServer, sealBackup, type BackupServer } from './backupWrite';
import type { BackupIdentity, BackupPayload, RecoveryKeys } from './recovery';

/** DER prefix of a P-256 SubjectPublicKeyInfo for an uncompressed point (WebCrypto's spki export). */
const SPKI_P256_PREFIX = Uint8Array.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);

export function b64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A receive identity, as the web's generateIdentity (lib/receiveTag) makes it. */
export function newIdentity(now: number = Date.now(), secret: Uint8Array = p256.utils.randomPrivateKey()): BackupIdentity {
  const point = p256.getPublicKey(secret, false);
  const spki = new Uint8Array(SPKI_P256_PREFIX.length + point.length);
  spki.set(SPKI_P256_PREFIX);
  spki.set(point, SPKI_P256_PREFIX.length);
  return {
    v: 1,
    createdAt: now,
    publicSpkiB64: b64url(spki),
    privateJwk: {
      kty: 'EC',
      crv: 'P-256',
      x: b64url(point.slice(1, 33)),
      y: b64url(point.slice(33, 65)),
      d: b64url(secret),
      ext: true,
      key_ops: ['deriveBits'],
    },
  };
}

/** A new backup's contents: no notes yet, and a receive identity. */
export function freshPayload(now: number = Date.now()): BackupPayload {
  return { v: 1, savedAt: now, notes: [], receive: { current: newIdentity(now), previous: [] } };
}

/**
 * Makes the backup filed under `keys`, unless one is already there.
 * "created": saved now. "existed": the id already held one, which is kept.
 */
export async function startBackup(keys: RecoveryKeys, server: BackupServer = recoveryServer, now: () => number = Date.now): Promise<'created' | 'existed'> {
  if (await server.get(keys.id)) return 'existed';
  const res = await server.put({ id: keys.id, write: keys.write, c: sealBackup(keys, freshPayload(now())), n: 1, v: 2 });
  if (res.status >= 200 && res.status < 300) return 'created';
  // Another device made it a moment ago with the same passkey.
  if (res.status === 409 && (await server.get(keys.id))) return 'existed';
  if (res.status === 429) throw new Error('Too many new backups from this connection today. Try again tomorrow.');
  throw new Error(`The backup service answered ${res.status}`);
}
