/**
 * The phone adding notes to the web's backup (src/money/backupWrite.ts), against
 * a stand-in for gloam.trade's /api/recovery with the server's own rules
 * (app/src/lib/recoveryStore.ts writeBackup): one write at a time per backup,
 * and a save must be newer than what is held, or 409.
 *
 *  - the phone's seal opens with WebCrypto exactly as the web opens it
 *  - added notes land, everything else in the backup is kept byte for byte
 *  - the phone and the web saving at the same moment: both notes survive
 *  - nothing new: no save; no backup: no save, a clear error
 *  - marks (landed, proven) land only on notes held, only ever one way
 *  - the real server refuses to write with sending off
 *
 * Run: npx tsx scripts/selftest-backup-write.mts
 */
import { webcrypto as wc } from 'node:crypto';

import { addNotesToBackup, markBackupNotes, NoBackupError, recoveryServer, sealBackup, type BackupServer } from '../src/money/backupWrite';
import { keysFromSecret, openBackup, type BackupNote, type BackupPayload } from '../src/money/recovery';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};
const enc = new TextEncoder();

const keys = keysFromSecret(new Uint8Array(32).fill(7));
const note = (i: number, chainId = 8453): BackupNote => ({
  id: `${1_700_000_000_000 + i}-0x${i.toString(16).padStart(8, '0')}`,
  chainId,
  pool: '0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194',
  asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  amountWei: String(1_000_000 * (i + 1)),
  commitment: `0x${(0xc0de00 + i).toString(16).padStart(64, '0')}`,
  secret: `0x${(0x5ec000 + i).toString(16).padStart(64, '0')}`,
  createdAt: 1_700_000_000_000 + i,
  status: 'open',
  source: 'local',
});

// 1. The phone's seal opens the way the web opens it (WebCrypto AES-GCM, AAD = id).
const sample: BackupPayload = { v: 1, savedAt: 1, notes: [note(0)] };
const sealed = sealBackup(keys, sample);
const raw = Uint8Array.from(atob(sealed), (ch) => ch.charCodeAt(0));
const k = await wc.subtle.importKey('raw', keys.key, 'AES-GCM', false, ['decrypt']);
const plain = await wc.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12), additionalData: enc.encode(keys.id) }, k, raw.slice(12));
ok(JSON.parse(new TextDecoder().decode(plain)).notes[0].secret === note(0).secret, 'the web opens the phone seal');

// A stand-in server with the real rules.
function server(start: BackupPayload | null) {
  let held = start ? { c: sealBackup(keys, start), n: 5, t: 1 } : null;
  let lock: Promise<unknown> = Promise.resolve();
  let puts = 0;
  const api: BackupServer & { puts: () => number; payload: () => BackupPayload } = {
    get: async () => (held ? { ...held } : null),
    put: (body) => {
      const run = lock.then(async () => {
        puts++;
        if (body.v !== 2) return { status: 400 };
        if (held && body.n <= held.n) return { status: 409 };
        held = { c: body.c, n: body.n, t: Date.now() };
        return { status: 200, data: { n: held.n, t: held.t } };
      });
      lock = run.catch(() => undefined);
      return run;
    },
    puts: () => puts,
    payload: () => openBackup(keys, held!.c),
  };
  return api;
}

const extra = {
  links: [{ code: 'gloam1.sent', at: 3 }],
  payroll: [{ id: 'run-1', rows: 4 }],
  receive: { current: { v: 1 as const, createdAt: 2, publicSpkiB64: 'MFkw', privateJwk: { kty: 'EC', crv: 'P-256', d: 'x' } } },
  someFutureField: { kept: true },
};
const start = { v: 1 as const, savedAt: 1, notes: [note(0)], ...extra } as BackupPayload;

// 2. Adding lands the note and keeps everything else.
const s1 = server(start);
const r1 = await addNotesToBackup(keys, [note(1)], s1, () => 42);
ok(r1.added === 1 && r1.n === 6, `added one as version 6: ${JSON.stringify(r1)}`);
const p1 = s1.payload() as BackupPayload & typeof extra;
ok(p1.notes.length === 2 && p1.notes[0].id === note(1).id, 'new note first, old note kept');
ok(JSON.stringify(p1.links) === JSON.stringify(extra.links) && JSON.stringify(p1.payroll) === JSON.stringify(extra.payroll), 'links and payroll kept');
ok(JSON.stringify(p1.receive) === JSON.stringify(extra.receive) && p1.someFutureField?.kept === true, 'receive keys and unknown fields kept');
ok(p1.savedAt === 42, 'savedAt is the save time');

// 3. Nothing new: no save.
const r2 = await addNotesToBackup(keys, [note(1), note(0)], s1);
ok(r2.added === 0 && s1.puts() === 1, 'nothing new, nothing saved');
// A note that isn't restorable is never added.
const r3 = await addNotesToBackup(keys, [{ ...note(9), id: 'pay-123' }, { ...note(8), secret: '0x' }], s1);
ok(r3.added === 0, 'outgoing records and secretless notes are left out');

// 4. The phone and the web at the same moment.
const s2 = server(start);
const web = async (n: BackupNote) => {
  // The web's upload: read, absorb, save n+1, and on 409 read again and save on top.
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = (await s2.get(keys.id))!;
    const p = openBackup(keys, remote.c);
    const next = { ...p, savedAt: 7, notes: p.notes.some((x) => x.commitment === n.commitment) ? p.notes : [n, ...p.notes] };
    const res = await s2.put({ id: keys.id, write: keys.write, c: sealBackup(keys, next), n: remote.n + 1, v: 2 });
    if (res.status === 200) return;
    if (res.status !== 409) throw new Error(String(res.status));
  }
  throw new Error('web gave up');
};
await Promise.all([addNotesToBackup(keys, [note(2)], s2), web(note(3)), addNotesToBackup(keys, [note(4, 1)], s2)]);
const p2 = s2.payload();
const ids = new Set(p2.notes.map((x) => x.id));
ok([0, 2, 3].every((i) => ids.has(note(i).id)) && ids.has(note(4, 1).id), `every device's note survived: ${[...ids].length}`);
ok(p2.notes.length === 4, 'no duplicates');
ok(s2.puts() >= 4, `a conflict was met and retried (${s2.puts()} saves tried)`);

// 5. No backup: nothing written, a clear error.
const s3 = server(null);
const none = await addNotesToBackup(keys, [note(1)], s3).then(
  () => null,
  (e) => e,
);
ok(none instanceof NoBackupError && s3.puts() === 0, 'no backup: no save, NoBackupError');

// 6. Marks: a note saved waiting lands, a proof time only moves later, nothing else changes.
const waiting = { ...note(5), sweepPending: true };
const s4 = server({ ...start, notes: [waiting, { ...note(6), fundsProofAt: 900 }, note(0)] } as BackupPayload);
const m1 = await markBackupNotes(
  keys,
  [
    { chainId: waiting.chainId, commitment: waiting.commitment.toUpperCase().replace('0X', '0x'), landed: { txHash: '0xabc' } },
    { chainId: 8453, commitment: note(6).commitment, fundsProofAt: 500 },
    { chainId: 8453, commitment: note(0).commitment, fundsProofAt: 1_000 },
    { chainId: 8453, commitment: note(0).commitment, fundsProofAt: 800 },
    { chainId: 8453, commitment: note(7).commitment, landed: {} },
  ],
  s4,
  () => 77,
);
const p4 = s4.payload() as BackupPayload & typeof extra;
const byId = (i: number) => p4.notes.find((x) => x.id === note(i).id)!;
ok(m1.marked === 2 && s4.puts() === 1, `two notes marked in one save: ${JSON.stringify(m1)}`);
ok(byId(5).sweepPending === false && byId(5).txHash === '0xabc', 'the waiting note landed, with its hash');
ok(byId(6).fundsProofAt === 900, 'an older proof time never replaces a newer one');
ok(byId(0).fundsProofAt === 1_000, 'the latest proof time of the marks wins');
ok(p4.notes.length === 3 && byId(0).secret === note(0).secret && p4.someFutureField?.kept === true, 'no note added, everything else kept');
const m2 = await markBackupNotes(keys, [{ chainId: 8453, commitment: note(5).commitment, landed: { txHash: '0xdef' } }], s4);
ok(m2.marked === 0 && s4.puts() === 1 && byId(5).txHash === '0xabc', 'already marked: nothing saved');
const m3 = await markBackupNotes(keys, [], s4);
ok(m3.marked === 0 && s4.puts() === 1, 'no marks: no read, no save');

// 7. The real server writes nothing with sending off.
const refused = await recoveryServer.put({ id: keys.id, write: keys.write, c: 'x', n: 1, v: 2 }).then(
  () => null,
  (e: Error) => e.message,
);
ok(refused && /switched off/.test(refused), 'the live backup write is off in this build');

console.log(`selftest-backup-write: ${checks} checks passed`);
