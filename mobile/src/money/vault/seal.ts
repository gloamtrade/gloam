/**
 * Notes at rest on the phone. A note's secret is the money, so the list is
 * sealed with AES-256-GCM under a key that lives only in this phone's secure
 * storage (iOS Keychain / Android Keystore, ./keyStore), and the sealed text sits
 * in the app's ordinary storage. Without the key, the stored text says nothing
 * about the notes or their amounts.
 */
import { gcm } from '@noble/ciphers/aes';

import type { NameRefundInfo } from '../nameClaim';
import type { SwapRefundInfo } from '../prover/types';
import type { BackupNote } from '../recovery';

const AAD = new TextEncoder().encode('gloam/phone-notes/v1');

export function toB64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

function utf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') return new TextDecoder().decode(bytes);
  return decodeURIComponent(Array.from(bytes, (b) => `%${b.toString(16).padStart(2, '0')}`).join(''));
}

/** A note the phone keeps: the web's note fields, plus a deposit still on its way. */
export type PhoneNote = BackupNote & {
  bound?: boolean;
  scheme?: 'poseidon';
  from?: string;
  txHash?: string;
  /** Saved before the deposit was sent; out of the balance until the vault shows it (as on the web). */
  sweepPending?: boolean;
  /**
   * A payment sent or a cash out made from this phone, kept for its history
   * only: no secret, never in the balance (pay-/out- ids), never in the backup
   * (the web doesn't record them there either).
   */
  sent?: { kind: 'out' | 'cashout'; to: string };
  /** A claim link sent from this phone (gloam.trade/c#...): the payment's own note, kept so it can be taken back while unclaimed. */
  link?: string;
  /** A swap's new note or refund note (sw-, swr-): the note it came from, as the web keeps it (settled together). */
  sweptFrom?: { id: string; nullifier: string };
  /** On a swap's refund note: what finishing the refund needs (web LocalNote vaultSwap), so gloam.trade can finish it too. */
  vaultSwap?: SwapRefundInfo;
  /** On a refund note this phone made: the SDK's recovery record, so the phone can finish the refund itself. */
  swapRecovery?: unknown;
  /** A refund found waiting at its swap's escrow: on its way back, or held while the vault has no room (web refundHeld). */
  refundHeld?: 'returning' | 'blocked';
  /** On a name claim's refund note (nmr- ids): the claim it was made for, as the web keeps it, plus its escrow. */
  nameClaim?: NameRefundInfo;
  /**
   * When this note last backed a proof of funds (ms): its nullifier is in that proof, so
   * a cash out, swap or name claim of the whole note moves it to a fresh note first
   * (web LocalNote fundsProofAt, cashOutSplit spendPlanFor).
   */
  fundsProofAt?: number;
  /** A name claimed from this phone (name- ids): history only, never counted. */
  claimedName?: string;
  /** A swap made from this phone (swap- ids): history only, never counted. */
  swapped?: { fromAsset: string; fromWei: string; toAsset: string; toWei: string; refunded?: boolean };
};

/** base64(IV(12) | ciphertext+tag), AES-256-GCM, AAD "gloam/phone-notes/v1". */
export function sealNotes(key: Uint8Array, notes: PhoneNote[]): string {
  if (key.length !== 32) throw new Error('A notes key is 32 bytes');
  const iv = randomBytes(12);
  const ct = gcm(key, iv, AAD).encrypt(new TextEncoder().encode(JSON.stringify({ v: 1, notes })));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return toB64(out);
}

/** Opens what sealNotes made; throws on a wrong key or any changed byte. */
export function openNotes(key: Uint8Array, blob: string): PhoneNote[] {
  const raw = fromB64(blob);
  const plain = gcm(key, raw.slice(0, 12), AAD).decrypt(raw.slice(12));
  const p = JSON.parse(utf8(plain)) as { v: number; notes: PhoneNote[] };
  if (p?.v !== 1 || !Array.isArray(p.notes)) throw new Error('Unexpected notes format');
  return p.notes;
}
