/**
 * The phone's own notes, per account: deposits it made and payments it opened,
 * sealed at rest (./seal) under a key in secure storage (./keyStore). Every
 * change is one write at a time, read fresh from storage, so two changes never
 * lose each other.
 */
import { keyStore as deviceKeys, type KeyStore } from './keyStore';
import { openNotes, randomBytes, sealNotes, type PhoneNote } from './seal';

export type BlobStore = { get: (k: string) => Promise<string | null>; set: (k: string, v: string) => Promise<void>; remove: (k: string) => Promise<void> };

type Async = { getItem: (k: string) => Promise<string | null>; setItem: (k: string, v: string) => Promise<void>; removeItem: (k: string) => Promise<void> };

/** The app's storage, loaded when first used (the selftests bring their own). */
function asyncStorage(): BlobStore {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const a = (require('@react-native-async-storage/async-storage') as { default: Async }).default;
  return { get: (k) => a.getItem(k), set: (k, v) => a.setItem(k, v), remove: (k) => a.removeItem(k) };
}

export const noteKey = (n: Pick<PhoneNote, 'chainId' | 'commitment'>) => `${n.chainId}:${n.commitment.toLowerCase()}`;

export type NoteStore = {
  list: () => Promise<PhoneNote[]>;
  /** Adds notes not held yet (by chain and commitment); returns how many were new. */
  add: (notes: PhoneNote[]) => Promise<number>;
  update: (id: string, patch: Partial<PhoneNote>) => Promise<void>;
  remove: (id: string) => Promise<void>;
};

export function createNoteStore(account: string, keys: KeyStore = deviceKeys, blobStore?: BlobStore): NoteStore {
  const blobs = blobStore ?? asyncStorage();
  const slot = `gloam.phone-notes.v1:${account.toLowerCase()}`;
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };

  async function key(create: boolean): Promise<Uint8Array | null> {
    const k = await keys.get();
    if (k || !create) return k;
    const fresh = randomBytes(32);
    await keys.set(fresh);
    return fresh;
  }

  async function read(): Promise<PhoneNote[]> {
    const blob = await blobs.get(slot);
    if (!blob) return [];
    const k = await key(false);
    // Sealed text and no key (the phone was restored, or the key was cleared): the notes can't be opened here.
    if (!k) throw new Error("This phone's saved notes can't be opened: their key is gone");
    return openNotes(k, blob);
  }

  async function write(notes: PhoneNote[]): Promise<void> {
    const k = await key(true);
    await blobs.set(slot, sealNotes(k!, notes));
  }

  return {
    list: () => serial(read),
    add: (notes) =>
      serial(async () => {
        const held = await read();
        const have = new Set(held.map(noteKey));
        const fresh = notes.filter((n) => !have.has(noteKey(n)));
        if (fresh.length) await write([...fresh, ...held]);
        return fresh.length;
      }),
    update: (id, patch) =>
      serial(async () => {
        const held = await read();
        if (!held.some((n) => n.id === id)) return;
        await write(held.map((n) => (n.id === id ? { ...n, ...patch } : n)));
      }),
    remove: (id) =>
      serial(async () => {
        const held = await read();
        await write(held.filter((n) => n.id !== id));
      }),
  };
}

/**
 * Every note the account has: the backup's copy, with what this phone learned
 * about it on top, then the phone's own notes the backup doesn't hold yet.
 *
 * The backup is append only, so its copy of a note this phone saved keeps the
 * marks it had when saved (waiting to land, unspent). Each mark here only ever
 * moves one way, whichever device saw it first: a note is waiting only while
 * both copies say so, spent once either does, secured once either does, and
 * last proven at the later time. The phone's id wins, so a later change to the
 * note lands on its copy.
 */
export function combineNotes(backup: PhoneNote[], phone: PhoneNote[]): PhoneNote[] {
  const mine = new Map(phone.map((n) => [noteKey(n), n]));
  const held = new Set<string>();
  const out = backup.map((b) => {
    const k = noteKey(b);
    held.add(k);
    const p = mine.get(k);
    if (!p) return b;
    const recovered = b.status === 'recovered' || p.status === 'recovered';
    const waiting = Boolean(b.sweepPending) && Boolean(p.sweepPending) && !recovered;
    const proved = Math.max(b.fundsProofAt ?? 0, p.fundsProofAt ?? 0);
    const n: PhoneNote = {
      ...b,
      ...p,
      status: recovered ? 'recovered' : (p.status ?? b.status),
      sweepPending: waiting,
      txHash: p.txHash ?? b.txHash,
      leafIndex: p.leafIndex ?? b.leafIndex,
      swapRecovery: p.swapRecovery ?? b.swapRecovery,
    };
    if (b.secured || p.secured) n.secured = true;
    if (proved) n.fundsProofAt = proved;
    else delete n.fundsProofAt;
    // A refund that landed, or a note spent, is no longer held anywhere.
    if (waiting) n.refundHeld = p.refundHeld ?? b.refundHeld;
    else delete n.refundHeld;
    return n;
  });
  return [...out, ...phone.filter((n) => !held.has(noteKey(n)))];
}

/**
 * Marks a note on this phone. A note only the backup holds gets a phone copy
 * carrying the mark (the backup is never rewritten for it): combineNotes puts
 * the two together, so the mark shows everywhere this phone reads.
 */
export async function markNote(store: NoteStore, note: PhoneNote, patch: Partial<PhoneNote>): Promise<void> {
  const held = await store.list();
  const own = held.find((n) => n.id === note.id) ?? held.find((n) => noteKey(n) === noteKey(note));
  if (own) await store.update(own.id, patch);
  else await store.add([{ ...note, ...patch }]);
}
