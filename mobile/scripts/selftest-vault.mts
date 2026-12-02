/**
 * Notes at rest on the phone (src/money/vault): sealed under a key in secure
 * storage, nothing readable without it, any changed byte refused, and the store
 * never loses a change made at the same time as another; the backup's copy and
 * the phone's put together without hiding what the phone learned.
 *
 * Run: npx tsx scripts/selftest-vault.mts
 */
import { webcrypto } from 'node:crypto';

import { combineNotes, createNoteStore, markNote, type BlobStore } from '../src/money/vault/notes';
import type { KeyStore } from '../src/money/vault/keyStore';
import { fromB64, openNotes, sealNotes, toB64, type PhoneNote } from '../src/money/vault/seal';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};
const throws = (fn: () => unknown, m: string) => {
  try {
    fn();
  } catch {
    checks++;
    return;
  }
  console.error('FAIL (no throw):', m);
  process.exit(1);
};

const SECRET = '0x1c3b6f0e9d2a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const note = (i: number, extra: Partial<PhoneNote> = {}): PhoneNote => ({
  id: `${1_700_000_000_000 + i}-0x${i.toString(16).padStart(8, '0')}`,
  chainId: 8453,
  pool: '0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194',
  asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
  amountWei: String(1_000_000 * (i + 1)),
  commitment: `0x${(0xabc000 + i).toString(16).padStart(64, '0')}`,
  secret: SECRET,
  createdAt: 1_700_000_000_000 + i,
  status: 'open',
  source: 'local',
  ...extra,
});

const key = new Uint8Array(32);
webcrypto.getRandomValues(key);

// 1. Seal and open.
const blob = sealNotes(key, [note(0), note(1, { note: 'Rent, Nov' })]);
const back = openNotes(key, blob);
ok(back.length === 2 && back[1].note === 'Rent, Nov' && back[0].secret === SECRET, 'round trip');
ok(sealNotes(key, [note(0)]) !== sealNotes(key, [note(0)]), 'a fresh IV every time');

// 2. Nothing readable without the key.
const raw = Buffer.from(fromB64(blob)).toString('latin1');
ok(!raw.includes(SECRET.slice(2, 20)) && !raw.includes('1000000') && !raw.includes('8453') && !raw.includes('Rent'), 'no secret, amount, chain or note text in the stored bytes');
const other = new Uint8Array(32);
webcrypto.getRandomValues(other);
throws(() => openNotes(other, blob), 'another key is refused');
const bytes = fromB64(blob);
bytes[20] ^= 1;
throws(() => openNotes(key, toB64(bytes)), 'a changed byte is refused');
throws(() => sealNotes(new Uint8Array(16), []), 'a short key is refused');

// 3. The store: key made once, notes deduped, concurrent changes all kept.
const mem = new Map<string, string>();
const blobs: BlobStore = { get: async (k) => mem.get(k) ?? null, set: async (k, v) => void mem.set(k, v), remove: async (k) => void mem.delete(k) };
let held: Uint8Array | null = null;
let made = 0;
const keys: KeyStore = {
  get: async () => held,
  set: async (k) => {
    made++;
    held = k;
  },
  clear: async () => {
    held = null;
  },
};
const store = createNoteStore('0xAbC0000000000000000000000000000000000001', keys, blobs);
ok((await store.list()).length === 0, 'empty at first');
const adds = await Promise.all([store.add([note(0)]), store.add([note(1)]), store.add([note(2), note(0)]), store.update(note(1).id, { sweepPending: true })]);
ok(adds[0] === 1 && adds[1] === 1 && adds[2] === 1, `concurrent adds each count: ${adds}`);
const all = await store.list();
ok(all.length === 3, 'no change lost');
ok(all.find((n) => n.id === note(1).id)?.sweepPending === true, 'the update applied after its add');
ok(made === 1, 'one key made for the account');
ok([...mem.keys()][0] === 'gloam.phone-notes.v1:0xabc0000000000000000000000000000000000001', 'stored per account, lowercased');
ok(!(mem.values().next().value as string).includes('sweepPending'), 'stored sealed');
await store.remove(note(2).id);
ok((await store.list()).length === 2, 'remove');

// 4. Sealed notes whose key is gone can't be opened (and say so) rather than reading as empty.
held = null;
const lost = await store.list().then(
  () => null,
  (e: Error) => e.message,
);
ok(lost && /key is gone/.test(lost), 'a lost key is an error, never an empty list');

// 5. The backup's copy with the phone's on top. The backup keeps a note the way it was saved (waiting, unspent).
const saved = note(10, { sweepPending: true, refundHeld: 'returning' });
const webNote = note(11, { fundsProofAt: 2_000 });
const both = combineNotes(
  [saved, webNote, note(12, { status: 'recovered' }), note(13, { sweepPending: true }), note(14, { secured: true })],
  [
    { ...saved, id: 'swr-1', sweepPending: false, txHash: '0xfeed' },
    { ...webNote, id: 'copy-11', fundsProofAt: 1_000 },
    note(12, { status: 'open' }),
    note(13, { sweepPending: true, refundHeld: 'blocked' }),
    note(14),
    note(15, { sweepPending: true }),
  ],
);
const at = (i: number) => both.find((n) => n.commitment === note(i).commitment)!;
ok(both.length === 6, `one note per commitment, phone-only ones after: ${both.length}`);
ok(at(10).sweepPending === false && at(10).id === 'swr-1' && at(10).txHash === '0xfeed', 'landed on the phone: counted, under the phone id');
ok(at(10).refundHeld === undefined, 'a landed note is no longer held');
ok(at(11).fundsProofAt === 2_000 && at(11).id === 'copy-11', 'the later proof time wins, whichever copy has it');
ok(at(12).status === 'recovered', 'spent on either side is spent');
ok(at(13).sweepPending === true && at(13).refundHeld === 'blocked', 'waiting on both: still waiting, the phone hold kept');
ok(at(14).secured === true, 'secured on either side is secured');
ok(at(15).sweepPending === true && both[5].commitment === note(15).commitment, 'a phone-only note comes last as it is');
ok(combineNotes([saved], [])[0] === saved, 'a backup-only note is the backup copy');

// 6. A mark on a note only the backup holds makes a phone copy; one the phone holds is updated in place.
held = new Uint8Array(32).fill(3);
mem.clear();
const fresh = createNoteStore('0xAbC0000000000000000000000000000000000002', keys, blobs);
await fresh.add([note(20)]);
await markNote(fresh, { ...note(20), id: 'other-id' }, { status: 'recovered' });
await markNote(fresh, note(21, { sweepPending: true }), { sweepPending: false, txHash: '0x1' });
const marked = await fresh.list();
ok(marked.length === 2 && marked.find((n) => n.id === note(20).id)?.status === 'recovered', 'same commitment, other id: the phone copy marked');
ok(marked.find((n) => n.id === note(21).id)?.sweepPending === false && marked.find((n) => n.id === note(21).id)?.secret === SECRET, 'backup-only: a phone copy with the mark');

console.log(`selftest-vault: ${checks} checks passed`);
