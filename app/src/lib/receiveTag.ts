/**
 * Sticky Gloam receive tags, “direct” private pay like a shielded address.
 *
 * Recipient publishes:  gloamr2.<b64url P-256 point | ML-KEM-768 key>   post-quantum
 *                   or  gloamr1.<b64url SPKI>                            classic, P-256 only
 * Sender seals a ticket to the tag → gloam2t.<b64url payload>
 * Only the tag owner can open the ticket: to a gloamr2 tag it is sealed with
 * ML-KEM-768 and P-256 (both are needed to open it), to a gloamr1 tag with
 * P-256. The formats and the sealing are the SDK's (@gloamtrade/sdk
 * receiveTag), so the app and the SDK can never drift apart.
 *
 * An address upgrades on its own (NEXT_PUBLIC_PQ_ADDRESSES): the same P-256
 * key gains an ML-KEM half, so the gloamr1 address people already have keeps
 * working and opens here as before.
 *
 * The tag's private keys are sealed at rest like the notes (see storage below).
 */

import {
  classicReceiveTag,
  isPostQuantumTicket,
  isReceiveTag as isWholeReceiveTag,
  newMlkemSeed,
  openSealedTicket,
  receiveKeyTag,
  sealToReceiveTag,
  type ReceiveKeyJwk,
} from "@gloamtrade/sdk";
import { accountShown, scopedKey, SignedOutError, writableKey } from "./accountSlot";
import { readDemo } from "./demoFlag";
import { resetReceiveCursors } from "./receiveCursor";

/**
 * The receive key of the browser's first account. Every other sign-in's carries
 * a suffix (lib/accountSlot), so each has its own Gloam address and only the
 * account it belongs to opens payments sent to it.
 */
export const ID_KEY = "gloam.receive.identity.v1";
/** Earlier receive keys, kept so payments sent to an older Gloam address still open. */
export const PREV_KEY = "gloam.receive.identity.prev.v1";
/** Fired on window whenever the receive key changes (recovery backs it up). */
export const RECEIVE_IDENTITY_EVENT = "gloam:receive-identity";
/** A classic Gloam address (P-256 only). The names registry stores this form's key (GloamNamesPQ adds the rest). */
export const RECEIVE_TAG_PREFIX = "gloamr1.";
/** A post-quantum Gloam address (ML-KEM-768 and P-256). */
export const PQ_RECEIVE_TAG_PREFIX = "gloamr2.";
export const PAY_TO_TAG_PREFIX = "gloam2t.";

/**
 * Whether addresses upgrade to post-quantum (gloamr2). Off, every address
 * stays gloamr1 and nothing new is made; payments sealed to a gloamr2 address
 * are sealed and opened either way.
 */
export function pqAddressesOn(): boolean {
  return process.env.NEXT_PUBLIC_PQ_ADDRESSES === "1";
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export type ReceiveIdentity = {
  /** Share this, like a shielded receive address */
  tag: string;
  createdAt: number;
};

export type StoredIdentity = {
  v: 1;
  createdAt: number;
  privateJwk: JsonWebKey;
  publicSpkiB64: string;
  /**
   * The ML-KEM-768 half: a 64-byte seed, base64url, drawn at random (never
   * derived from the P-256 key, which a quantum computer could recover from the
   * address). Absent on a key that has not upgraded. Backed up with the rest.
   */
  mlkemSeed?: string;
};

async function generateIdentity(): Promise<StoredIdentity> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const spki = new Uint8Array(
    await crypto.subtle.exportKey("spki", pair.publicKey)
  );
  return {
    v: 1,
    createdAt: Date.now(),
    privateJwk,
    publicSpkiB64: b64urlEncode(spki),
    ...(pqAddressesOn() ? { mlkemSeed: newMlkemSeed() } : {}),
  };
}

/** A receive key made elsewhere (lib/walletNotes derives one from the wallet), in the form this page stores. */
export function storedIdentityOf(k: { privateJwk: JsonWebKey; spki: Uint8Array; mlkemSeed?: string }): StoredIdentity {
  return {
    v: 1,
    createdAt: Date.now(),
    privateJwk: k.privateJwk,
    publicSpkiB64: b64urlEncode(k.spki),
    ...(k.mlkemSeed ? { mlkemSeed: k.mlkemSeed } : {}),
  };
}

/**
 * Where a new receive key comes from: "new" for an account with none yet,
 * "rotate" for a new Gloam address. Null (or a maker that answers null) draws
 * one at random, as before. lib/walletNotes sets one while wallet notes are on.
 * It must not call back into this module's reads or writes (they run one at a time).
 */
export type ReceiveIdentityMaker = (why: "new" | "rotate") => Promise<StoredIdentity | null>;
let identityMaker: ReceiveIdentityMaker | null = null;

export function setReceiveIdentityMaker(fn: ReceiveIdentityMaker | null): void {
  identityMaker = fn;
}

async function newIdentity(why: "new" | "rotate"): Promise<StoredIdentity> {
  const made = identityMaker ? await identityMaker(why) : null;
  return made && validStored(made) ? made : generateIdentity();
}

/* ------------------------------------------------------------ storage */

/*
 * The private halves are sealed at rest under the same data key as the notes
 * (lib/noteVault: a non-extractable AES-GCM key in IndexedDB, or that key
 * wrapped by a passkey), never kept as plain JSON. Sealed values carry the
 * vault's prefix, so turning a passkey on or off reseals them with the notes.
 * Keys an earlier version saved as plain JSON are sealed the first time they
 * are read. Reads and writes run one at a time, so two callers can never make
 * two different addresses or drop an earlier key.
 */

/** Thrown while the vault is locked behind a passkey (recording demo only; elsewhere reads wait for the unlock). */
export class ReceiveKeysLocked extends Error {
  constructor() {
    super("Unlock Gloam to open your Gloam address.");
    this.name = "ReceiveKeysLocked";
  }
}

let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => undefined);
  return run;
}

/** Loaded on first use: this module also serves server code that only needs the prefixes. */
function vault() {
  return import("./noteVault");
}

/** Keep a copy of a value that would not open before anything can replace it. */
function setAside(key: string, raw: string) {
  const aside = `${key}.unreadable`;
  try {
    const list = JSON.parse(localStorage.getItem(aside) ?? "[]") as unknown;
    const kept = Array.isArray(list) ? list : [];
    if (!kept.includes(raw)) localStorage.setItem(aside, JSON.stringify([...kept, raw]));
  } catch {
    localStorage.setItem(aside, JSON.stringify([raw]));
  }
}

/** One slot: sealed (opened), plain JSON from an earlier version (sealed now), or null. Null too with no account bound. */
async function readSlot(base: string): Promise<unknown> {
  const key = scopedKey(base);
  if (!key) return null;
  const raw = localStorage.getItem(key);
  if (!raw) return null;
  const v = await vault();
  if (!v.isSealedValue(raw)) {
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      setAside(key, raw);
      return null;
    }
    localStorage.setItem(key, await v.sealJson(value));
    return value;
  }
  if (readDemo() && v.dataKeyLocked()) throw new ReceiveKeysLocked();
  // A key that cannot be had right now is not a damaged value: let it throw.
  await v.vaultKeyReady();
  try {
    return await v.openJsonStrict(raw);
  } catch {
    setAside(key, raw);
    return null;
  }
}

async function loadKeys(): Promise<{ current: StoredIdentity | null; previous: StoredIdentity[] }> {
  if (typeof window === "undefined") return { current: null, previous: [] };
  const current = await readSlot(ID_KEY);
  const previous = await readSlot(PREV_KEY);
  return {
    current: validStored(current) ? current : null,
    previous: Array.isArray(previous) ? previous.filter(validStored) : [],
  };
}

async function saveCurrent(s: StoredIdentity) {
  const key = writableKey(ID_KEY);
  localStorage.setItem(key, await (await vault()).sealJson(s));
  window.dispatchEvent(new Event(RECEIVE_IDENTITY_EVENT));
}

async function savePrevious(list: StoredIdentity[]) {
  const key = writableKey(PREV_KEY);
  localStorage.setItem(key, await (await vault()).sealJson(list));
}

function validStored(s: unknown): s is StoredIdentity {
  const x = s as StoredIdentity | null;
  return Boolean(
    x && x.v === 1 && x.privateJwk && typeof x.publicSpkiB64 === "string" && (x.mlkemSeed === undefined || typeof x.mlkemSeed === "string")
  );
}

/**
 * The address a stored key answers to: gloamr2 once it has an ML-KEM half and
 * addresses upgrade, else gloamr1. A seed that will not make a key falls back
 * to the gloamr1 address, which the same key always opens.
 */
export function tagOfStored(s: Pick<StoredIdentity, "privateJwk" | "publicSpkiB64" | "mlkemSeed">): string {
  if (s.mlkemSeed && pqAddressesOn()) {
    try {
      return receiveKeyTag({ privateJwk: s.privateJwk as ReceiveKeyJwk, mlkemSeed: s.mlkemSeed });
    } catch {
      /* the classic address below */
    }
  }
  return RECEIVE_TAG_PREFIX + s.publicSpkiB64;
}

function identityOf(s: StoredIdentity): ReceiveIdentity {
  return { tag: tagOfStored(s), createdAt: s.createdAt };
}

/**
 * Whether key `a` holds everything key `b` does: the same P-256 key, and b's
 * ML-KEM half if it has one. A key with an ML-KEM half covers its own
 * P-256-only form; two halves made on two devices are two different keys.
 */
function covers(a: StoredIdentity, b: StoredIdentity): boolean {
  return a.publicSpkiB64 === b.publicSpkiB64 && (!b.mlkemSeed || a.mlkemSeed === b.mlkemSeed);
}

/**
 * What a backup must still hold for each of these keys (lib/recovery): the
 * P-256 key, with its ML-KEM half when it has one. `held` lists what a set of
 * keys stands for, a key with an ML-KEM half its P-256-only form too.
 */
export function receiveKeyIds(keys: (StoredIdentity | null | undefined)[], held = false): string[] {
  return keys.flatMap((k) => {
    if (!k) return [];
    const full = k.mlkemSeed ? `${k.publicSpkiB64}.${k.mlkemSeed}` : k.publicSpkiB64;
    return held && k.mlkemSeed ? [full, k.publicSpkiB64] : [full];
  });
}

/** The earlier keys without any the current key or an earlier entry already covers. */
function tidy(current: StoredIdentity | null, list: StoredIdentity[]): StoredIdentity[] {
  const out: StoredIdentity[] = [];
  for (const k of list) {
    if (current && covers(current, k)) continue;
    if (out.some((x) => covers(x, k))) continue;
    for (let i = out.length - 1; i >= 0; i--) if (covers(k, out[i]!)) out.splice(i, 1);
    out.push(k);
  }
  return out;
}

/** Every receive key on this browser, for the recovery backup. */
export function exportReceiveKeys(): Promise<{ current: StoredIdentity | null; previous: StoredIdentity[] }> {
  return serial(loadKeys);
}

/**
 * Bring back receive keys from a recovery backup. The backup's current key
 * becomes this browser's current key (it is the Gloam address people were
 * given); a different local key is kept among the earlier ones, so nothing
 * stops opening.
 */
export function importReceiveKeys(data: { current?: unknown; previous?: unknown } | null | undefined): Promise<void> {
  return serial(async () => {
    if (!data || typeof window === "undefined") return;
    const restored = validStored(data.current) ? data.current : null;
    const { current: local, previous } = await loadKeys();
    const incoming = Array.isArray(data.previous) ? data.previous.filter(validStored) : [];
    let current = local;
    let prev = [...previous];
    if (restored && !(local && covers(local, restored))) {
      if (local && local.publicSpkiB64 === restored.publicSpkiB64 && !local.mlkemSeed) {
        // The same key, and the backup has its ML-KEM half: take it, so this browser opens what was sent to it.
        current = { ...local, mlkemSeed: restored.mlkemSeed };
      } else {
        if (local) prev.unshift(local);
        current = restored;
      }
    }
    for (const p of incoming) {
      if (current && current.publicSpkiB64 === p.publicSpkiB64 && !current.mlkemSeed && p.mlkemSeed) {
        // This browser's key, upgraded on another device first: one post-quantum address for both.
        current = { ...current, mlkemSeed: p.mlkemSeed };
      } else prev.push(p);
    }
    prev = tidy(current, prev);
    await savePrevious(prev);
    if (current && current !== local) await saveCurrent(current);
    // payments to these keys may sit on blocks already read without them: read every board again
    resetReceiveCursors();
  });
}

/**
 * Load or create the signed-in account's sticky receive identity. With no
 * account bound to this page it throws SignedOutError and makes nothing: a
 * signed-out page shows no Gloam address.
 */
export function getOrCreateReceiveIdentity(): Promise<ReceiveIdentity> {
  return serial(async () => {
    if (typeof window !== "undefined" && (scopedKey(ID_KEY) === null || !accountShown())) throw new SignedOutError();
    const keys = await loadKeys();
    const previous = keys.previous;
    let current = keys.current;
    if (!current) {
      current = await newIdentity("new");
      await saveCurrent(current);
    } else if (pqAddressesOn() && !current.mlkemSeed) {
      // Upgrade in place: the same P-256 key gains an ML-KEM half, so the old
      // gloamr1 address keeps working. One another device already made (from a
      // backup) is reused, so both devices give out the same address.
      const made = previous.find((p) => p.publicSpkiB64 === current!.publicSpkiB64 && p.mlkemSeed);
      current = { ...current, mlkemSeed: made?.mlkemSeed ?? newMlkemSeed() };
      if (made) await savePrevious(tidy(current, previous));
      await saveCurrent(current);
    }
    return identityOf(current);
  });
}

/** New tag. Payments to the old tag still open: its key is kept among the earlier ones. */
export function rotateReceiveIdentity(): Promise<ReceiveIdentity> {
  return serial(async () => {
    if (scopedKey(ID_KEY) === null || !accountShown()) throw new SignedOutError();
    const { current: old, previous } = await loadKeys();
    if (old && !previous.some((p) => covers(p, old))) {
      await savePrevious(tidy(null, [old, ...previous]));
    }
    const s = await newIdentity("rotate");
    await saveCurrent(s);
    resetReceiveCursors();
    return identityOf(s);
  });
}

/** Starts like a Gloam address (gloamr2. or gloamr1.); whether it is a whole one is isValidReceiveTag's call. */
export function isReceiveTag(input: string): boolean {
  const t = input.trim();
  return t.startsWith(PQ_RECEIVE_TAG_PREFIX) || t.startsWith(RECEIVE_TAG_PREFIX);
}

/** A post-quantum Gloam address (gloamr2.). */
export function isPostQuantumAddress(input: string): boolean {
  return input.trim().startsWith(PQ_RECEIVE_TAG_PREFIX) && isValidReceiveTag(input);
}

/**
 * A whole Gloam address, not just the prefix: gloamr2. with a P-256 key on the
 * curve and an ML-KEM-768 key that passes the FIPS 203 check, or gloamr1. with
 * a P-256 key on the curve. "gloamr1.", "gloamr1.invalid" or a key off the
 * curve fail here, so a payroll row or a payment is refused when it is entered,
 * not after it is proven.
 */
export function isValidReceiveTag(input: string): boolean {
  return typeof input === "string" && isWholeReceiveTag(input);
}

/** DER header of a P-256 public key (SPKI), then 0x04 for an uncompressed point. */
const P256_SPKI_HEAD = [
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48,
  0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04,
];

const toHex32 = (bytes: Uint8Array): `0x${string}` =>
  `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;

/**
 * The P-256 point (x, y) inside a whole Gloam address, as two 32-byte hex
 * words: what the GloamNames registry stores for a name. A gloamr2 address
 * gives its P-256 point (names carry the classic key). null when the address
 * is not whole.
 */
export function receiveTagPoint(tag: string): { x: `0x${string}`; y: `0x${string}` } | null {
  const classic = classicReceiveTag(tag);
  if (!classic) return null;
  const xy = b64urlDecode(classic.slice(RECEIVE_TAG_PREFIX.length)).subarray(P256_SPKI_HEAD.length);
  return { x: toHex32(xy.subarray(0, 32)), y: toHex32(xy.subarray(32)) };
}

/** The gloamr1 form of a whole Gloam address (the same P-256 key), or null. */
export function classicAddress(tag: string): string | null {
  return classicReceiveTag(tag);
}

/**
 * The Gloam address for a P-256 point (x, y) read from the GloamNames registry.
 * null unless the point is on the curve, so a bad record never becomes an address.
 */
export function receiveTagFromPoint(x: string, y: string): string | null {
  const word = /^0x[0-9a-fA-F]{64}$/;
  if (!word.test(x) || !word.test(y)) return null;
  const bytes = new Uint8Array(P256_SPKI_HEAD.length + 64);
  bytes.set(P256_SPKI_HEAD);
  for (let i = 0; i < 32; i++) {
    bytes[P256_SPKI_HEAD.length + i] = parseInt(x.slice(2 + i * 2, 4 + i * 2), 16);
    bytes[P256_SPKI_HEAD.length + 32 + i] = parseInt(y.slice(2 + i * 2, 4 + i * 2), 16);
  }
  const tag = RECEIVE_TAG_PREFIX + b64urlEncode(bytes);
  return isValidReceiveTag(tag) ? tag : null;
}

/** ML-KEM-768 encapsulation key length, in bytes (FIPS 203). */
const MLKEM_KEY_BYTES = 1184;

/**
 * The post-quantum Gloam address for a P-256 point (x, y) from the GloamNames
 * registry and an ML-KEM-768 key from GloamNamesPQ, both as hex. null unless
 * they make a whole gloamr2 address (the point on the curve, the key passing
 * the FIPS 203 check), so a bad record never becomes an address.
 */
export function pqReceiveTagFromKeys(x: string, y: string, mlkemKey: string): string | null {
  const word = /^0x[0-9a-fA-F]{64}$/;
  if (!word.test(x) || !word.test(y) || !new RegExp(`^0x[0-9a-fA-F]{${MLKEM_KEY_BYTES * 2}}$`).test(mlkemKey)) return null;
  const hexBytes = (h: string) => Uint8Array.from(h.slice(2).match(/../g) ?? [], (b) => parseInt(b, 16));
  const bytes = new Uint8Array(65 + MLKEM_KEY_BYTES);
  bytes[0] = 0x04;
  bytes.set(hexBytes(x), 1);
  bytes.set(hexBytes(y), 33);
  bytes.set(hexBytes(mlkemKey), 65);
  const tag = PQ_RECEIVE_TAG_PREFIX + b64urlEncode(bytes);
  return isValidReceiveTag(tag) ? tag : null;
}

/**
 * The ML-KEM-768 key inside a post-quantum Gloam address, as hex: what a name's
 * holder adds to GloamNamesPQ so the name pays this address. null for a gloamr1
 * address or anything that is not a whole gloamr2 one.
 */
export function receiveTagMlkemKey(tag: string): `0x${string}` | null {
  if (!isPostQuantumAddress(tag)) return null;
  const bytes = b64urlDecode(tag.trim().slice(PQ_RECEIVE_TAG_PREFIX.length)).subarray(65);
  if (bytes.length !== MLKEM_KEY_BYTES) return null;
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function isPayToTagPackage(input: string): boolean {
  return input.trim().startsWith(PAY_TO_TAG_PREFIX);
}

/** Sealed tickets grow in steps of this many bytes before they are encrypted. */
const SEAL_PAD_STEP = 512;
/**
 * The largest plaintext a ticket can be (a 78-digit amount, an 8-digit chain id
 * and an 80-character note at its worst, RELAY_MEMO_MAX_BYTES in
 * lib/relay/server has the sums): the last step stops here, so padding never
 * makes a ticket bigger than the biggest one already was. The SDK pads the same.
 */
const SEAL_PAD_MAX = 1177;

/**
 * Pads a ticket with spaces to the next 512-byte step (512, 1024, then 1177),
 * so a payment message's length on the public board no longer gives away how
 * many digits the amount has or how long the note is. Readers trim it. The SDK's
 * sealToReceiveTag pads exactly this way before it seals.
 */
export function padSealed(raw: Uint8Array): Uint8Array {
  const size = Math.min(Math.ceil(raw.length / SEAL_PAD_STEP) * SEAL_PAD_STEP, SEAL_PAD_MAX);
  if (raw.length >= size) return raw;
  const out = new Uint8Array(size).fill(0x20);
  out.set(raw);
  return out;
}

/**
 * Seal a payment ticket (a gloam1. package or JSON) to a Gloam address, padded:
 * with ML-KEM-768 and P-256 to a gloamr2 address, with P-256 to a gloamr1 one.
 * Returns gloam2t.…, which only the address's owner can open. `opts.iv` is the
 * 12-byte IV to seal with (lib/walletNotes walletChangeIv), random when left out.
 */
export async function encryptTicketForTag(plainTicketJsonOrGloam1: string, recipientTag: string, opts: { iv?: Uint8Array } = {}): Promise<string> {
  if (!isValidReceiveTag(recipientTag)) {
    throw new Error("Not a whole Gloam address (gloamr2… or gloamr1…).");
  }
  return sealToReceiveTag(plainTicketJsonOrGloam1, recipientTag.trim(), opts.iv ? { iv: opts.iv } : {});
}

/**
 * Decrypt gloam2t.… using this browser’s receive keys. Returns the ticket as it
 * was sealed, without the padding. A post-quantum ticket is tried only with
 * keys that have an ML-KEM half, a classic one once per P-256 key.
 */
export async function decryptTicketWithLocalTag(sealed: string): Promise<string> {
  const s = sealed.trim();
  if (!s.startsWith(PAY_TO_TAG_PREFIX)) {
    throw new Error("Not a pay-to-tag package (gloam2t…).");
  }
  // Only the signed-in account's keys: a payment sent to another account's address waits for that account.
  if (!accountShown()) throw new SignedOutError();
  const { current, previous } = await serial(loadKeys);
  const keys = [...(current ? [current] : []), ...previous];
  if (!keys.length) {
    if (scopedKey(ID_KEY) === null) throw new SignedOutError();
    throw new Error("No receive tag in this browser, generate one under Claim.");
  }
  let raw: Uint8Array;
  try {
    raw = b64urlDecode(s.slice(PAY_TO_TAG_PREFIX.length));
  } catch {
    throw new Error("Corrupt pay-to-tag package.");
  }
  if (raw.length < 2 + 12 + 16) throw new Error("Corrupt pay-to-tag package.");
  const pq = isPostQuantumTicket(s);
  // The current key first, then earlier ones (payments sent to an older address).
  const tried = new Set<string>();
  for (const key of keys) {
    if (pq ? !key.mlkemSeed : tried.has(key.publicSpkiB64)) continue;
    tried.add(key.publicSpkiB64);
    try {
      return await openSealedTicket(s, { tag: "", privateJwk: key.privateJwk as ReceiveKeyJwk, mlkemSeed: key.mlkemSeed });
    } catch {
      /* not for this key */
    }
  }
  throw new Error("Could not open this ticket with your tag, it was encrypted for someone else.");
}

export function shortTag(tag: string, head = 14, tail = 8): string {
  const t = tag.trim();
  if (t.length <= head + tail + 1) return t;
  return `${t.slice(0, head)}…${t.slice(-tail)}`;
}
