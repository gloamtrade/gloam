/**
 * Staying signed in to Gloam on Solana on this device, the way the EVM app
 * keeps its private balance open (lib/noteVault: note secrets sealed at rest
 * under a non-extractable AES-GCM key that lives in IndexedDB).
 *
 *  - The main wallet: its name and address in localStorage (WALLET_KEY), public
 *    facts, so the app reconnects it on load without a prompt (Wallet Standard
 *    connect with `silent`) until the person signs out.
 *  - The private account: the 32-byte seed of the one account that is open
 *    (lib/solanaRings/account accountSeed), never the wallet's signature (which
 *    would open every account index), sealed with AES-GCM under a
 *    non-extractable key made for it. Both sit in IndexedDB; nothing secret
 *    touches localStorage. The record is bound to its network, main wallet and
 *    account index (they are the cipher's additional data, so a record moved to
 *    another wallet fails to open), and it ends KEEP_DAYS after it was last
 *    opened (each reopen seals it again, so an account in use stays open). Each
 *    wallet's account has its own record, so switching accounts in the wallet
 *    keeps every one; signing out removes them all, and the keys that sealed
 *    them.
 *
 * Like the EVM device key, this keeps the account from a storage dump or a
 * backup (the key can't be exported, so the ciphertext opens only inside this
 * origin in this browser). It does not keep it from code running on the page
 * itself, which could open it while it lasts, the same as the open account in
 * memory. That is the trade for not asking for a signature on every visit.
 */
import type { RingsNetwork } from "./config";

/** localStorage: the main wallet to reconnect, { name, address }. */
export const WALLET_KEY = "gloam:solana-wallet:v1";

/** How long a kept account stays open on this device after it was last opened. */
export const KEEP_DAYS = 30;
const KEEP_MS = KEEP_DAYS * 24 * 60 * 60 * 1000;

const DB_NAME = "gloam-solana-keep";
const STORE = "keep";
/** The list of kept slots, so signing out finds every one. */
const SLOTS_ID = "slots";
/** Before one record per wallet: the single record and its key. Read once, then moved to its slot. */
const LEGACY = { account: "account", wrap: "wrap" };

/** What keeps the sealed account: IndexedDB in the browser, a Map in tests. */
export type KeepDb = {
  get(id: string): Promise<unknown>;
  put(id: string, value: unknown): Promise<void>;
  del(id: string): Promise<void>;
};

/** Whose account a record is: its network, main wallet and account index. */
export type KeepSlot = { network: RingsNetwork; owner: string; index: number };

type Sealed = { v: 1; network: RingsNetwork; owner: string; index: number; expires: number; iv: Uint8Array; data: ArrayBuffer };

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

// ---------------------------------------------------------------- the main wallet

/** The main wallet to reconnect on load, or null. */
export function keptWallet(storage: Pick<Storage, "getItem"> | null): { name: string; address: string } | null {
  try {
    const raw = storage?.getItem(WALLET_KEY);
    const v = raw ? (JSON.parse(raw) as { name?: unknown; address?: unknown }) : null;
    if (v && typeof v.name === "string" && v.name && typeof v.address === "string" && SOLANA_ADDRESS.test(v.address)) {
      return { name: v.name, address: v.address };
    }
  } catch {
    /* malformed or blocked: nothing to reconnect */
  }
  return null;
}

export function keepWallet(storage: Pick<Storage, "setItem"> | null, w: { name: string; address: string }): void {
  if (!SOLANA_ADDRESS.test(w.address)) return;
  try {
    storage?.setItem(WALLET_KEY, JSON.stringify({ name: w.name, address: w.address }));
  } catch {
    /* blocked storage: the next visit connects by hand */
  }
}

export function forgetWallet(storage: Partial<Pick<Storage, "removeItem">> | null): void {
  try {
    storage?.removeItem?.(WALLET_KEY);
  } catch {
    /* blocked storage */
  }
}

// ---------------------------------------------------------------- the private account

const scope = (network: RingsNetwork, owner: string, index: number) => new TextEncoder().encode(`gloam/solana-keep/v1:${network}:${owner}:${index}`);
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const slotKey = (s: KeepSlot) => `${s.network}:${s.owner}:${s.index}`;
const idsOf = (key: string) => ({ account: `account:${key}`, wrap: `wrap:${key}` });
const sameSlot = (r: Sealed, s: KeepSlot) => r.v === 1 && r.network === s.network && r.owner === s.owner && r.index === s.index;

async function slotList(db: KeepDb): Promise<string[]> {
  try {
    const v = await db.get(SLOTS_ID);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Keep the open account's seed on this device for KEEP_DAYS: sealed under a
 * fresh non-extractable key, replacing what this wallet's slot held.
 */
export async function keepAccount(db: KeepDb, input: KeepSlot & { seed: Uint8Array; now?: number }): Promise<void> {
  if (input.seed.length !== 32 || !SOLANA_ADDRESS.test(input.owner)) throw new Error("Nothing to keep.");
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: buf(iv), additionalData: buf(scope(input.network, input.owner, input.index)) },
    key,
    buf(input.seed)
  );
  const sealed: Sealed = {
    v: 1,
    network: input.network,
    owner: input.owner,
    index: input.index,
    expires: (input.now ?? Date.now()) + KEEP_MS,
    iv,
    data,
  };
  const k = slotKey(input);
  const ids = idsOf(k);
  // Listed first, so a sign out always finds it; the slot's old pair goes before the new one
  // is written (a half-written pair never opens: the new key can't open the old data).
  const list = await slotList(db);
  if (!list.includes(k)) await db.put(SLOTS_ID, [...list, k]);
  await db.del(ids.account);
  await db.del(ids.wrap);
  await db.put(ids.wrap, key);
  await db.put(ids.account, sealed);
  await dropLegacy(db, input);
}

/**
 * The kept seed of `owner`'s account `index` on `network`, or null: none kept
 * for it, ended, or unreadable. Only this slot's record is read, and only an
 * ended or unreadable one is removed; other wallets' records stay.
 */
export async function keptAccount(db: KeepDb, input: KeepSlot & { now?: number }): Promise<Uint8Array | null> {
  let ids = idsOf(slotKey(input));
  let sealed: Sealed | null = null;
  let key: CryptoKey | null = null;
  try {
    sealed = ((await db.get(ids.account)) as Sealed | undefined) ?? null;
    key = ((await db.get(ids.wrap)) as CryptoKey | undefined) ?? null;
    if (!sealed) {
      const old = ((await db.get(LEGACY.account)) as Sealed | undefined) ?? null;
      if (!old || !sameSlot(old, input)) return null;
      ids = LEGACY;
      sealed = old;
      key = ((await db.get(LEGACY.wrap)) as CryptoKey | undefined) ?? null;
    }
  } catch {
    return null;
  }
  const now = input.now ?? Date.now();
  const drop = async () => {
    await db.del(ids.account).catch(() => {});
    await db.del(ids.wrap).catch(() => {});
  };
  if (!sameSlot(sealed, input) || !key || !(sealed.expires > now) || sealed.expires > now + KEEP_MS) {
    await drop();
    return null;
  }
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: buf(new Uint8Array(sealed.iv)), additionalData: buf(scope(sealed.network, sealed.owner, sealed.index)) },
      key,
      sealed.data
    );
    const seed = new Uint8Array(plain);
    if (seed.length === 32) return seed;
    seed.fill(0);
  } catch {
    /* tampered or from another key */
  }
  await drop();
  return null;
}

async function dropLegacy(db: KeepDb, slot?: KeepSlot): Promise<void> {
  if (slot) {
    const old = ((await db.get(LEGACY.account).catch(() => undefined)) as Sealed | undefined) ?? null;
    if (!old || !sameSlot(old, slot)) return;
  }
  await db.del(LEGACY.account);
  await db.del(LEGACY.wrap);
}

/**
 * Remove a kept account and the key that sealed it: `slot`'s only, or with no
 * slot every one kept on this device (signing out).
 */
export async function forgetAccount(db: KeepDb, slot?: KeepSlot): Promise<void> {
  const list = await slotList(db);
  const gone = slot ? [slotKey(slot)] : list;
  for (const k of gone) {
    const ids = idsOf(k);
    await db.del(ids.account);
    await db.del(ids.wrap);
  }
  if (slot) {
    if (list.includes(gone[0]!)) await db.put(SLOTS_ID, list.filter((k) => k !== gone[0]));
  } else {
    await db.del(SLOTS_ID);
  }
  await dropLegacy(db, slot);
}

// ---------------------------------------------------------------- IndexedDB

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}

function request<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        let out: T;
        req.onsuccess = () => void (out = req.result as T);
        tx.oncomplete = () => {
          db.close();
          resolve(out);
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
        tx.onabort = () => {
          db.close();
          reject(tx.error);
        };
      })
  );
}

/** The browser's IndexedDB as a KeepDb, or null where there is none (the server, some private modes). */
export function browserKeepDb(): KeepDb | null {
  if (typeof indexedDB === "undefined") return null;
  return {
    get: (id) => request<unknown>("readonly", (s) => s.get(id)),
    put: (id, value) => request<void>("readwrite", (s) => s.put(value, id)).then(() => {}),
    del: (id) => request<void>("readwrite", (s) => s.delete(id)).then(() => {}),
  };
}
