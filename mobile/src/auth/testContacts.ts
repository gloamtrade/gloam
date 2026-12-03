import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';

/**
 * Turnkey treats every @example.com email as a test contact, in production
 * too: no mail is sent and the code is always 000000. Anyone could open any
 * such account, so the app turns them away.
 *
 * One exception: the App Review account. Its address lives only in App Store
 * Connect; the build carries just its SHA-256 (lowercased, trimmed) in
 * EXPO_PUBLIC_REVIEW_EMAIL_SHA256. Pick a long random address, since a short
 * one could be guessed from the hash, and keep only a few dollars in it.
 */
const REVIEW_SHA = (process.env.EXPO_PUBLIC_REVIEW_EMAIL_SHA256 ?? '').trim().toLowerCase();

export function isTestContact(email: string): boolean {
  return email.trim().toLowerCase().endsWith('@example.com');
}

/** True for a test-contact email the app won't sign in with. */
export function testContactBlocked(email: string): boolean {
  const e = email.trim().toLowerCase();
  if (!isTestContact(e)) return false;
  return !(REVIEW_SHA.length === 64 && bytesToHex(sha256(utf8ToBytes(e))) === REVIEW_SHA);
}
