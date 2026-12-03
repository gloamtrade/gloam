/**
 * The passkey key for the private-balance backup, the same one gloam.trade uses
 * (app/src/lib/recovery.ts passkeySecret): a passkey for gloam.trade whose PRF
 * output, for the salt SHA-256("gloam/recovery/prf/v1"), is the backup secret.
 * One synced passkey gives the same secret on the web and on the phone, so both
 * open one backup. The secret comes out of the authenticator only for the person
 * and never reaches Turnkey or Gloam.
 *
 * Needs a passkey provider with PRF (iCloud Keychain on iOS 18+, Google Password
 * Manager on Android) and the app associated with gloam.trade (webcredentials in
 * the AASA, get_login_creds in assetlinks).
 *
 * After a backup opens, its secret stays in this phone's Keychain or Keystore
 * (WHEN_UNLOCKED_THIS_DEVICE_ONLY), per account, so the balance opens without a
 * passkey prompt each time.
 */
import { sha256 } from '@noble/hashes/sha2';
import { Platform } from 'react-native';

import { TURNKEY } from '@/auth/config';

import { b64url } from './backupCreate';
import { randomBytes, fromB64, toB64 } from './vault/seal';

type PasskeyLib = typeof import('react-native-passkey');
type Keychain = typeof import('react-native-keychain');

function lib(): PasskeyLib {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('react-native-passkey') as PasskeyLib;
}
function chain(): Keychain {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('react-native-keychain') as Keychain;
}

export type PasskeyFailure = 'cancelled' | 'unsupported' | 'nokey' | 'failed';

export class PasskeyBackupError extends Error {
  constructor(
    message: string,
    readonly kind: PasskeyFailure,
  ) {
    super(message);
    this.name = 'PasskeyBackupError';
  }
}

const NO_PRF = "This phone or passkey can't make a backup key. Passkeys saved to iCloud Keychain (iOS 18 or later) or Google Password Manager can.";

const SALT = sha256(new TextEncoder().encode('gloam/recovery/prf/v1'));

/** iOS 18 added PRF to passkeys; Android depends on the passkey provider, so it is tried. */
export function passkeyBackupPossible(): boolean {
  try {
    if (!lib().Passkey.isSupported()) return false;
  } catch {
    return false;
  }
  if (Platform.OS === 'ios') return Number.parseInt(String(Platform.Version), 10) >= 18;
  return Platform.OS === 'android';
}

/** base64 or base64url text, a byte array, or an RN byte dictionary, as bytes. */
function bytesOf(v: unknown): Uint8Array | null {
  if (typeof v === 'string' && v) {
    const s = v.replace(/-/g, '+').replace(/_/g, '/');
    try {
      return fromB64(s + '='.repeat((4 - (s.length % 4)) % 4));
    } catch {
      return null;
    }
  }
  if (Array.isArray(v)) return Uint8Array.from(v as number[]);
  if (v && typeof v === 'object') {
    const vals = Object.entries(v as Record<string, number>)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([, x]) => x);
    return vals.length ? Uint8Array.from(vals) : null;
  }
  return null;
}

function prfOut(r: { clientExtensionResults?: { prf?: { results?: { first?: unknown } } } } | null | undefined): Uint8Array | null {
  const out = bytesOf(r?.clientExtensionResults?.prf?.results?.first);
  return out && out.length >= 32 ? out : null;
}

function failure(e: unknown): PasskeyBackupError {
  if (e instanceof PasskeyBackupError) return e;
  const name = (e as { error?: string })?.error ?? '';
  const text = `${name} ${(e as { message?: string })?.message ?? ''}`;
  if (/UserCancelled|cancel/i.test(text)) return new PasskeyBackupError('The passkey prompt was closed. Nothing changed.', 'cancelled');
  if (/NoCredentials/i.test(name)) return new PasskeyBackupError('No Gloam passkey is saved on this phone.', 'nokey');
  if (/NotSupported|NoCreateOption|PRF/i.test(text)) return new PasskeyBackupError(NO_PRF, 'unsupported');
  if (/BadConfiguration/i.test(name)) return new PasskeyBackupError("Passkeys aren't set up for this build of Gloam yet.", 'failed');
  return new PasskeyBackupError("The passkey didn't respond. Nothing changed. Try again.", 'failed');
}

async function prfGet(credentialId?: string): Promise<Uint8Array> {
  let res;
  try {
    res = await lib().Passkey.get({
      challenge: b64url(randomBytes(32)),
      rpId: TURNKEY.rpId,
      userVerification: 'required',
      timeout: 120_000,
      ...(credentialId ? { allowCredentials: [{ type: 'public-key' as const, id: credentialId }] } : {}),
      extensions: { prf: { eval: { first: SALT } } },
    });
  } catch (e) {
    throw failure(e);
  }
  const out = prfOut(res);
  if (!out) throw new PasskeyBackupError(NO_PRF, 'unsupported');
  return out;
}

/**
 * The backup secret from a passkey. "create" makes a new Gloam recovery passkey
 * (one more prompt may follow, to read its secret); "use" lets the person pick
 * one they made before, here or on gloam.trade, synced to this phone.
 */
export async function passkeySecret(mode: 'create' | 'use'): Promise<Uint8Array> {
  if (!passkeyBackupPossible()) throw new PasskeyBackupError(NO_PRF, 'unsupported');
  if (mode === 'use') return prfGet();
  let res;
  try {
    res = await lib().Passkey.create({
      challenge: b64url(randomBytes(32)),
      rp: { id: TURNKEY.rpId, name: 'Gloam' },
      user: { id: b64url(randomBytes(16)), name: 'Gloam recovery', displayName: 'Gloam recovery' },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      timeout: 120_000,
      extensions: { prf: { eval: { first: SALT } } },
    });
  } catch (e) {
    throw failure(e);
  }
  const direct = prfOut(res);
  if (direct) return direct;
  if (res.clientExtensionResults?.prf?.enabled === false) throw new PasskeyBackupError(NO_PRF, 'unsupported');
  // Many providers give the secret only on sign-in, not at creation.
  return prfGet(res.rawId || res.id);
}

const slot = (address: string) => `gloam.recovery.passkey.v1:${address.toLowerCase()}`;

/** This phone's copy of an account's passkey backup secret. */
export const passkeyKeys = {
  get: async (address: string): Promise<Uint8Array | null> => {
    try {
      const got = await chain().getGenericPassword({ service: slot(address) });
      return got ? fromB64(got.password) : null;
    } catch {
      return null;
    }
  },
  set: async (address: string, secret: Uint8Array): Promise<void> => {
    const kc = chain();
    const ok = await kc.setGenericPassword('gloam', toB64(secret), { service: slot(address), accessible: kc.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    if (!ok) throw new Error("Couldn't keep the backup key on this phone");
  },
  clear: async (address: string): Promise<void> => {
    await chain()
      .resetGenericPassword({ service: slot(address) })
      .catch(() => undefined);
  },
};
