/**
 * Opens the same private-balance backup gloam.trade keeps (app/src/lib/recovery.ts),
 * so the phone and the web show one balance.
 *
 * The web files an encrypted copy of a browser's notes and receive keys on its
 * server. The key comes from a wallet signature of a fixed message (version 2,
 * below) or from a passkey's PRF output. HKDF over that secret gives the backup
 * id, a write token and the AES-256-GCM key; the server only ever sees the id,
 * the token's hash and ciphertext.
 *
 * A Gloam wallet (Turnkey) signs the version 2 message the same way every time,
 * so the phone, signed in to the same account, rebuilds the same key with no
 * prompt and opens a backup made that way. Like the web (lib/embeddedRecovery),
 * a new backup is never turned on by itself: the person picks a passkey
 * (./passkey, ./backupCreate), or the signature only where a passkey can't work,
 * after being told Turnkey holds the signature too.
 *
 * Every byte here must match the web: the message text, the HKDF salt and
 * labels, and the sealed format (12-byte IV, then ciphertext, AAD = backup id).
 */
import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { getAddress, hexToBytes, keccak256, type Hex } from 'viem';

import { GLOAM_ORIGIN } from './config';

const RECOVERY_DOMAIN = 'www.gloam.trade';
const RECOVERY_STATEMENT =
  'Create the key that backs up and restores your private balance on Gloam. It costs nothing and sends nothing. Anyone with this signature could open your backup, so only sign it on www.gloam.trade.';
const RECOVERY_NONCE = 'gloamrecovery2';
const RECOVERY_ISSUED_AT = '2026-10-31T00:00:00.000Z';
const RECOVERY_CHAIN_ID = 1;

/** Version 2 of the web's wallet message, byte for byte (app/src/lib/recovery.ts recoveryMessageV2). */
export function recoveryMessageV2(address: string): string {
  return [
    `${RECOVERY_DOMAIN} wants you to sign in with your Ethereum account:`,
    getAddress(address),
    '',
    RECOVERY_STATEMENT,
    '',
    `URI: https://${RECOVERY_DOMAIN}`,
    'Version: 1',
    `Chain ID: ${RECOVERY_CHAIN_ID}`,
    `Nonce: ${RECOVERY_NONCE}`,
    `Issued At: ${RECOVERY_ISSUED_AT}`,
  ].join('\n');
}

export type RecoveryKeys = { id: string; write: string; key: Uint8Array };

const enc = new TextEncoder();
const SALT = enc.encode('gloam/recovery/v1');

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export function keysFromSecret(secret: Uint8Array): RecoveryKeys {
  const derive = (info: string) => hkdf(sha256, secret, SALT, enc.encode(info), 32);
  return { id: toHex(derive('backup id')), write: toHex(derive('write token')), key: derive('backup key') };
}

/** keccak256(r | s) of the signature: wallets disagree on v, never on r and s (web walletSecret). */
export function secretFromSignature(r: string, s: string): Uint8Array {
  const strip = (h: string) => h.replace(/^0x/i, '').padStart(64, '0');
  const rs = hexToBytes(`0x${strip(r)}${strip(s)}` as Hex);
  if (rs.length !== 64) throw new Error('Unexpected signature length');
  return hexToBytes(keccak256(rs));
}

/** A note as the web saves it (app/src/lib/shield.ts LocalNote), the fields the phone reads. */
export type BackupNote = {
  id: string;
  chainId: number;
  pool: string;
  asset: string;
  amountWei: string;
  commitment: string;
  secret: string;
  nullifier?: string;
  leafIndex?: number;
  createdAt: number;
  status?: 'open' | 'recovered';
  unfunded?: boolean;
  note?: string;
  /** local = the browser made it; chain = rebuilt from a public event (not money in). */
  source?: 'local' | 'chain';
  secured?: boolean;
  /** Saved before its transaction was sent: out of the balance until the vault shows it (web LocalNote). */
  sweepPending?: boolean;
  txHash?: string;
  /** When this note last backed a proof of funds (ms), as the web keeps it. */
  fundsProofAt?: number;
};

export type BackupIdentity = { v: 1; createdAt: number; publicSpkiB64: string; privateJwk: JsonWebKey };

export type BackupPayload = {
  v: 1;
  savedAt: number;
  notes: BackupNote[];
  receive?: { current: BackupIdentity | null; previous?: BackupIdentity[] };
};

/** UTF-8 bytes to text; Hermes may not have TextDecoder. */
function utf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i++];
    let cp = b;
    if (b >= 0xf0) cp = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
    else if (b >= 0xe0) cp = ((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f);
    else if (b >= 0xc0) cp = ((b & 0x1f) << 6) | (bytes[i++] & 0x3f);
    out += String.fromCodePoint(cp);
  }
  return out;
}

function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Decrypts a sealed backup (web seal: base64 of IV(12) | AES-GCM ciphertext+tag, AAD = id). */
export function openBackup(keys: RecoveryKeys, blob: string): BackupPayload {
  const raw = fromB64(blob);
  const plain = gcm(keys.key, raw.slice(0, 12), enc.encode(keys.id)).decrypt(raw.slice(12));
  const p = JSON.parse(utf8(plain)) as BackupPayload;
  if (p?.v !== 1 || !Array.isArray(p.notes)) throw new Error('Unexpected backup format');
  return p;
}

/** The sealed backup filed under `id`, or null when there is none. */
export async function fetchBackup(id: string): Promise<{ c: string; n: number; t: number } | null> {
  const res = await fetch(`${GLOAM_ORIGIN}/api/recovery?id=${id}`, { headers: { Accept: 'application/json' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Backup service answered ${res.status}`);
  const json = (await res.json()) as { data: { c: string; n: number; t: number } };
  return json.data;
}

/** The receive tag people pay (gloamr1.…), from the backup's current receive identity. */
export function receiveTagOf(p: BackupPayload): string | null {
  const cur = p.receive?.current;
  return cur?.publicSpkiB64 ? `gloamr1.${cur.publicSpkiB64}` : null;
}
