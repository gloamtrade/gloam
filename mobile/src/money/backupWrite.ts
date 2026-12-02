/**
 * Puts notes the phone made (a deposit, a payment it opened) into the same
 * private-balance backup gloam.trade keeps (app/src/lib/recovery.ts), so the web
 * sees them too and a lost phone loses nothing.
 *
 * Append only, and always on top of the newest copy: read the backup, open it,
 * add only notes it doesn't hold (by chain and commitment), keep every other
 * field exactly as it was (sent links, payroll runs, receive keys, anything a
 * newer web adds), seal it the web's way, and save it as version n + 1. The
 * server refuses any save that isn't newer than what it holds (409); then the
 * phone reads the newer copy and adds again. The web does the same on its side,
 * so neither device ever drops what the other saved.
 *
 * Like the web (lib/embeddedRecovery), the phone never turns a backup on: with
 * none there, nothing is written and the caller says so.
 */
import { gcm } from '@noble/ciphers/aes';

import { MONEY_SEND_LIVE } from '@/data/flags';

import { GLOAM_ORIGIN } from './config';
import { fetchBackup, openBackup, type BackupNote, type BackupPayload, type RecoveryKeys } from './recovery';
import { randomBytes, toB64 } from './vault/seal';

const enc = new TextEncoder();

export class NoBackupError extends Error {
  constructor() {
    super('No backup is turned on for this account. Turn it on at gloam.trade first.');
    this.name = 'NoBackupError';
  }
}

/** The web's seal: base64 of IV(12) | AES-256-GCM(JSON), AAD = the backup id. */
export function sealBackup(keys: RecoveryKeys, payload: BackupPayload): string {
  const iv = randomBytes(12);
  const ct = gcm(keys.key, iv, enc.encode(keys.id)).encrypt(enc.encode(JSON.stringify(payload)));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return toB64(out);
}

/** What a restore would take (web restorable): a real note with its secret, not an outgoing record. */
export function restorable(n: BackupNote): boolean {
  if (!n?.id || !n.secret || n.secret === '0x' || !n.commitment || !n.amountWei) return false;
  return !n.id.startsWith('pay-') && n.status !== 'recovered';
}

const keyOf = (n: Pick<BackupNote, 'chainId' | 'commitment'>) => `${n.chainId}:${n.commitment.toLowerCase()}`;

export type BackupServer = {
  get: (id: string) => Promise<{ c: string; n: number; t: number } | null>;
  put: (body: { id: string; write: string; c: string; n: number; v: 2 }) => Promise<{ status: number; data?: { n: number; t: number } }>;
};

/** gloam.trade's /api/recovery. Saving is a write, so it only happens with sending on. */
export const recoveryServer: BackupServer = {
  get: fetchBackup,
  put: async (body) => {
    if (!MONEY_SEND_LIVE) throw new Error('Saving the backup is switched off in this build');
    const res = await fetch(`${GLOAM_ORIGIN}/api/recovery`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = res.ok ? ((await res.json()) as { data: { n: number; t: number } }) : null;
    return { status: res.status, data: json?.data };
  },
};

/**
 * Adds `notes` to the backup. Returns the version saved and how many notes were
 * new (0 and no save when the backup already held them all).
 */
export async function addNotesToBackup(
  keys: RecoveryKeys,
  notes: BackupNote[],
  server: BackupServer = recoveryServer,
  now: () => number = Date.now,
): Promise<{ n: number; added: number }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = await server.get(keys.id);
    if (!remote) throw new NoBackupError();
    const payload = openBackup(keys, remote.c);
    const held = new Set(payload.notes.map(keyOf));
    const fresh = notes.filter((n) => restorable(n) && !held.has(keyOf(n)));
    if (!fresh.length) return { n: remote.n, added: 0 };
    // Every other field stays exactly as the newest copy has it.
    const next: BackupPayload = { ...payload, savedAt: now(), notes: [...fresh, ...payload.notes] };
    const res = await server.put({ id: keys.id, write: keys.write, c: sealBackup(keys, next), n: remote.n + 1, v: 2 });
    if (res.status >= 200 && res.status < 300 && res.data) return { n: res.data.n, added: fresh.length };
    // Another device saved first: read its copy and add on top of it.
    if (res.status === 409) continue;
    throw new Error(`The backup service answered ${res.status}`);
  }
  throw new Error('The backup kept changing while saving. Try again in a moment.');
}

/**
 * What this phone learned about a note the backup already holds. Only marks that
 * never undo another device's work: it landed (the vault shows it), and when it
 * last backed a proof of funds (the later time wins).
 */
export type BackupMark = { chainId: number; commitment: string; landed?: { txHash?: string }; fundsProofAt?: number };

/**
 * Puts `marks` on the notes the backup holds, on top of the newest copy, the way
 * adding does (read, open, change, seal, save as n + 1, again on 409). Notes it
 * doesn't hold, and every other field, stay as they are; with nothing to change,
 * nothing is saved.
 */
export async function markBackupNotes(
  keys: RecoveryKeys,
  marks: BackupMark[],
  server: BackupServer = recoveryServer,
  now: () => number = Date.now,
): Promise<{ n: number | null; marked: number }> {
  if (!marks.length) return { n: null, marked: 0 };
  const want = new Map<string, BackupMark>();
  for (const m of marks) {
    const had = want.get(keyOf(m));
    want.set(keyOf(m), {
      ...m,
      landed: had?.landed || m.landed ? { txHash: m.landed?.txHash ?? had?.landed?.txHash } : undefined,
      fundsProofAt: Math.max(had?.fundsProofAt ?? 0, m.fundsProofAt ?? 0) || undefined,
    });
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = await server.get(keys.id);
    if (!remote) throw new NoBackupError();
    const payload = openBackup(keys, remote.c);
    let marked = 0;
    const notes = payload.notes.map((n) => {
      const m = want.get(keyOf(n));
      if (!m) return n;
      const patch: Partial<BackupNote> = {};
      if (m.landed && n.sweepPending) {
        patch.sweepPending = false;
        if (m.landed.txHash && !n.txHash) patch.txHash = m.landed.txHash;
      }
      if (m.fundsProofAt && m.fundsProofAt > (n.fundsProofAt ?? 0)) patch.fundsProofAt = m.fundsProofAt;
      if (!Object.keys(patch).length) return n;
      marked++;
      return { ...n, ...patch };
    });
    if (!marked) return { n: remote.n, marked: 0 };
    const next: BackupPayload = { ...payload, savedAt: now(), notes };
    const res = await server.put({ id: keys.id, write: keys.write, c: sealBackup(keys, next), n: remote.n + 1, v: 2 });
    if (res.status >= 200 && res.status < 300 && res.data) return { n: res.data.n, marked };
    if (res.status === 409) continue;
    throw new Error(`The backup service answered ${res.status}`);
  }
  throw new Error('The backup kept changing while saving. Try again in a moment.');
}
