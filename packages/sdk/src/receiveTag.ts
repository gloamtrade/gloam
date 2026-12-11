/**
 * Gloam receive tags: seal a payment so only its payee can open it.
 *
 * A payee publishes a receive tag, like a shielded address. There are two kinds:
 *
 *   gloamr2.<base64url( P-256 public key, uncompressed (65) | ML-KEM-768 encapsulation key (1184) )>
 *   gloamr1.<base64url SPKI of a P-256 ECDH public key>
 *
 * gloamr2 is the post-quantum address: a payment sealed to it is sealed twice,
 * with ML-KEM-768 (NIST FIPS 203) and with P-256, and opening it takes both
 * keys. gloamr1 is the classic address, P-256 only; it keeps working, and a
 * gloamr2 key opens payments sent to its own gloamr1 form too.
 *
 * A payer seals a payment ticket to a tag:
 *
 *   gloam2t.<base64url( 0xff 0x02 | ephemeral P-256 key (65) | ML-KEM ciphertext (1088) | iv (12) | AES-GCM ciphertext )>   to a gloamr2 tag
 *   gloam2t.<base64url( ephemLen (2 bytes, big endian) | ephemSpki | iv (12) | AES-GCM ciphertext )>                         to a gloamr1 tag
 *
 * Post-quantum: the AES-256-GCM key is HKDF-SHA256 (empty salt) over the ML-KEM
 * shared secret followed by the ECDH shared secret, with info
 * "gloam-pay-to-tag-v2" | ephemeral P-256 key | the tag's P-256 key |
 * SHA-256(ML-KEM ciphertext). Breaking one of the two is not enough to open it.
 *
 * Classic: HKDF-SHA256 (empty salt, info "gloam-pay-to-tag-v1") over the ECDH
 * shared secret alone.
 *
 * A classic ticket starts with its key's length (0x005b), so a reader that
 * only knows classic tickets refuses a post-quantum one as corrupt rather than
 * misreading it. The ticket inside is a compact note package (gloam1.<base64url JSON>).
 *
 * Byte-compatible with the Gloam app (app/src/lib/receiveTag.ts and
 * notePackage.ts): a ticket sealed here opens in the app's Receive screen, and a
 * ticket the app seals opens here. P-256 and AES-GCM run on WebCrypto, ML-KEM
 * on @noble/post-quantum, so it runs in the browser and in Node 20+.
 */

import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import type { Address, Hex } from "viem";
import { FIELD_PRIME, NATIVE_ASSET } from "./constants.js";
import { noteNullifierPoseidon } from "./note.js";
import { fieldToHex, hexToField } from "./poseidon.js";
import { cleanPaymentNote } from "./paymentNote.js";
import { seedMakesSecret } from "./shortLink.js";
import type { NoteExport } from "./witness.js";

/** A classic Gloam address: a P-256 key. */
export const RECEIVE_TAG_PREFIX = "gloamr1.";
/** A post-quantum Gloam address: a P-256 key and an ML-KEM-768 key. */
export const PQ_RECEIVE_TAG_PREFIX = "gloamr2.";
export const SEALED_TICKET_PREFIX = "gloam2t.";
export const NOTE_PACKAGE_PREFIX = "gloam1.";

const HKDF_INFO = "gloam-pay-to-tag-v1";
const HKDF_INFO_PQ = "gloam-pay-to-tag-v2";
const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;
/** DER header of an uncompressed P-256 public key in SPKI form (id-ecPublicKey, prime256v1), up to the 0x04. */
const P256_SPKI_HEADER = "3059301306072a8648ce3d020106082a8648ce3d030107034200";
const P256_SPKI_LENGTH = 91;
/** An uncompressed P-256 point: 0x04 | x | y. */
const P256_POINT_LENGTH = 65;
const MLKEM_KEY_LENGTH = 1184;
const MLKEM_CIPHERTEXT_LENGTH = 1088;
const MLKEM_SEED_LENGTH = 64;
/** The first two bytes of a post-quantum ticket. */
const PQ_TICKET_MARK = [0xff, 0x02] as const;

/** The private half of a receive tag's P-256 key, as a JWK (what the app keeps in localStorage). */
export interface ReceiveKeyJwk {
  kty?: string;
  crv?: string;
  x?: string;
  y?: string;
  d?: string;
  ext?: boolean;
  key_ops?: string[];
}

/** A receive identity: the tag to share and the private keys that open tickets sealed to it. */
export interface ReceiveKey {
  tag: string;
  privateJwk: ReceiveKeyJwk;
  /**
   * The ML-KEM-768 half of a post-quantum key: its 64-byte seed, base64url.
   * As secret as `privateJwk`, and kept with it: without it, payments sealed to
   * the key's gloamr2 tag cannot be opened. Absent on a classic (gloamr1) key.
   */
  mlkemSeed?: string;
  createdAt?: number;
}

type WebCryptoKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

// ── encoding helpers (same alphabet and padding rules as the app) ─────────────

function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Fresh ArrayBuffer-backed copy, so strict BufferSource typing accepts it. */
function buf(bytes: Uint8Array) {
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (b) => parseInt(b, 16));
const SPKI_HEAD_BYTES = fromHex(P256_SPKI_HEADER);

// P-256 (secp256r1): y^2 = x^3 - 3x + b over the prime field p.
const P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;

/**
 * Whether an uncompressed point (x | y, 32 bytes each) is on P-256. A tag with
 * the right header and length but a point off the curve passes a shape check
 * and only fails when a payment is sealed to it ("DataError: Invalid keyData"),
 * so it is refused here, when the tag is read.
 */
function onP256(xy: Uint8Array): boolean {
  if (xy.length !== 64) return false;
  const x = BigInt(`0x${hex(xy.subarray(0, 32))}`);
  const y = BigInt(`0x${hex(xy.subarray(32))}`);
  if (x >= P256_P || y >= P256_P) return false;
  const rhs = (((x * x) % P256_P) * x - 3n * x + P256_B) % P256_P;
  return (y * y) % P256_P === (rhs + P256_P) % P256_P;
}

/**
 * The FIPS 203 check on an ML-KEM-768 encapsulation key: 1184 bytes, and each
 * of its 768 twelve-bit coefficients below q = 3329 (the modulus check). A key
 * that fails it is refused when the tag is read, not after the payment is proven.
 */
function mlkemKeyValid(ek: Uint8Array): boolean {
  if (ek.length !== MLKEM_KEY_LENGTH) return false;
  for (let i = 0; i < 1152; i += 3) {
    const a = ek[i]! | ((ek[i + 1]! & 0x0f) << 8);
    const b = (ek[i + 1]! >> 4) | (ek[i + 2]! << 4);
    if (a >= 3329 || b >= 3329) return false;
  }
  return true;
}

// ── tags ──────────────────────────────────────────────────────────────────────

/** The keys inside a receive tag. */
interface TagKeys {
  /** The P-256 public key, uncompressed (0x04 | x | y). */
  point: Uint8Array;
  /** The ML-KEM-768 encapsulation key, on a post-quantum tag. */
  mlkem: Uint8Array | null;
}

function decodeBody(tag: string, prefix: string): Uint8Array | null {
  const body = tag.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]+$/.test(body)) return null;
  try {
    return b64urlDecode(body);
  } catch {
    return null;
  }
}

/** The keys inside a well-formed receive tag, or null if it is not one. */
function tagKeys(tag: string): TagKeys | null {
  if (typeof tag !== "string") return null;
  const t = tag.trim();
  if (t.startsWith(PQ_RECEIVE_TAG_PREFIX)) {
    const bytes = decodeBody(t, PQ_RECEIVE_TAG_PREFIX);
    if (!bytes || bytes.length !== P256_POINT_LENGTH + MLKEM_KEY_LENGTH || bytes[0] !== 0x04) return null;
    const point = bytes.subarray(0, P256_POINT_LENGTH);
    const mlkem = bytes.subarray(P256_POINT_LENGTH);
    if (!onP256(point.subarray(1)) || !mlkemKeyValid(mlkem)) return null;
    return { point, mlkem };
  }
  if (t.startsWith(RECEIVE_TAG_PREFIX)) {
    const spki = decodeBody(t, RECEIVE_TAG_PREFIX);
    if (!spki || spki.length !== P256_SPKI_LENGTH || !hex(spki).startsWith(`${P256_SPKI_HEADER}04`)) return null;
    const point = spki.subarray(SPKI_HEAD_BYTES.length);
    if (!onP256(point.subarray(1))) return null;
    return { point, mlkem: null };
  }
  return null;
}

const spkiOf = (point: Uint8Array) => concat(SPKI_HEAD_BYTES, point);

/**
 * True for a well-formed Gloam receive tag: gloamr2. (a P-256 key on the curve
 * and an ML-KEM-768 key that passes the FIPS 203 check) or gloamr1. (a P-256
 * key on the curve).
 */
export function isReceiveTag(input: string): boolean {
  return tagKeys(input) !== null;
}

/** True for a well-formed post-quantum receive tag (gloamr2.…). Payments to it are sealed with ML-KEM-768 and P-256. */
export function isPostQuantumReceiveTag(input: string): boolean {
  return tagKeys(input)?.mlkem != null;
}

/**
 * The classic (gloamr1.) form of a receive tag: the same P-256 key without the
 * ML-KEM half. Payments sealed to it are P-256 only, and the same receive key
 * opens them. A gloamr1 tag comes back as it is; null when it is no tag.
 */
export function classicReceiveTag(tag: string): string | null {
  const keys = tagKeys(tag);
  return keys ? RECEIVE_TAG_PREFIX + b64urlEncode(spkiOf(keys.point)) : null;
}

/**
 * Whether payments to `tag` open with `key`: its own tag, or the classic
 * (gloamr1.) form of the same P-256 key, which a payer may still hold from
 * before the key gained its ML-KEM half. Another gloamr2 tag on the same P-256
 * key is not the key's: its ML-KEM half belongs to some other key.
 */
export function isOwnReceiveTag(tag: string, key: Pick<ReceiveKey, "tag">): boolean {
  const t = String(tag ?? "").trim();
  const own = String(key?.tag ?? "").trim();
  if (!t || !own) return false;
  if (t === own) return true;
  if (!t.startsWith(RECEIVE_TAG_PREFIX)) return false;
  const classic = classicReceiveTag(t);
  return classic !== null && classic === classicReceiveTag(own);
}

/** Throw a plain error unless `input` is a receive tag. */
export function assertReceiveTag(input: string, what = "payTo"): void {
  if (isReceiveTag(input)) return;
  const shown = typeof input === "string" && input.length > 40 ? `${input.slice(0, 24)}…` : String(input);
  throw new Error(
    `${what} must be a Gloam receive tag (gloamr2.… or gloamr1.…) so the payment can be sealed to the payee and only the payee can open it. Got "${shown}". A payee makes one with generateReceiveKey(), or copies it from the Gloam app under Receive.`
  );
}

export function isSealedTicket(input: string): boolean {
  return typeof input === "string" && input.trim().startsWith(SEALED_TICKET_PREFIX);
}

/** True for a sealed ticket in the post-quantum layout (sealed to a gloamr2 tag). */
export function isPostQuantumTicket(input: string): boolean {
  if (!isSealedTicket(input)) return false;
  try {
    const head = b64urlDecode(input.trim().slice(SEALED_TICKET_PREFIX.length, SEALED_TICKET_PREFIX.length + 4));
    return head[0] === PQ_TICKET_MARK[0] && head[1] === PQ_TICKET_MARK[1];
  } catch {
    return false;
  }
}

// ── ML-KEM keys ───────────────────────────────────────────────────────────────

const mlkemCache = new Map<string, { publicKey: Uint8Array; secretKey: Uint8Array }>();

/** The ML-KEM-768 key pair a seed makes (FIPS 203 ML-KEM.KeyGen_internal over d | z). */
function mlkemKeys(seed: string): { publicKey: Uint8Array; secretKey: Uint8Array } {
  const hit = mlkemCache.get(seed);
  if (hit) return hit;
  let bytes: Uint8Array;
  try {
    bytes = b64urlDecode(seed);
  } catch {
    bytes = new Uint8Array(0);
  }
  if (!/^[A-Za-z0-9_-]+$/.test(seed) || bytes.length !== MLKEM_SEED_LENGTH) {
    throw new Error("The receive key's mlkemSeed is not a 64-byte base64url seed.");
  }
  const pair = ml_kem768.keygen(bytes);
  if (mlkemCache.size > 64) mlkemCache.clear();
  mlkemCache.set(seed, pair);
  return pair;
}

/** A fresh ML-KEM-768 seed (64 random bytes, base64url) for a receive key. */
export function newMlkemSeed(): string {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(MLKEM_SEED_LENGTH)));
}

/** The P-256 public key behind a private JWK, uncompressed (0x04 | x | y). */
function jwkPoint(jwk: ReceiveKeyJwk): Uint8Array {
  const x = jwk.x ? b64urlDecode(jwk.x) : new Uint8Array(0);
  const y = jwk.y ? b64urlDecode(jwk.y) : new Uint8Array(0);
  if (x.length !== 32 || y.length !== 32 || !onP256(concat(x, y))) throw new Error("The receive key's P-256 JWK has no valid public point.");
  return concat(Uint8Array.of(4), x, y);
}

/**
 * The tag a receive key answers to: gloamr2 when it has an ML-KEM half,
 * gloamr1 when it is P-256 only. Computed from the private key, so it can be
 * checked against a stored tag.
 */
export function receiveKeyTag(key: { privateJwk: ReceiveKeyJwk; mlkemSeed?: string }): string {
  const point = jwkPoint(key.privateJwk);
  if (!key.mlkemSeed) return RECEIVE_TAG_PREFIX + b64urlEncode(spkiOf(point));
  return PQ_RECEIVE_TAG_PREFIX + b64urlEncode(concat(point, mlkemKeys(key.mlkemSeed).publicKey));
}

/**
 * Make a new receive identity. Keep `privateJwk` and `mlkemSeed` secret; share
 * `tag`. Post-quantum (gloamr2) by default; `{ postQuantum: false }` makes a
 * classic gloamr1 key, which payers on SDK 0.11 and older can still pay.
 */
export async function generateReceiveKey(opts: { postQuantum?: boolean } = {}): Promise<ReceiveKey> {
  const pair = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
  const privateJwk = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as ReceiveKeyJwk;
  if (opts.postQuantum === false) {
    const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
    return { tag: RECEIVE_TAG_PREFIX + b64urlEncode(spki), privateJwk, createdAt: Date.now() };
  }
  const mlkemSeed = newMlkemSeed();
  return { tag: receiveKeyTag({ privateJwk, mlkemSeed }), privateJwk, mlkemSeed, createdAt: Date.now() };
}

/**
 * A classic receive key made post-quantum: the same P-256 key with a fresh
 * ML-KEM-768 half, and its new gloamr2 tag. Payments to the old gloamr1 tag
 * still open with it. A key that already has an ML-KEM half comes back as it
 * is. Save the result in place of the old key: its mlkemSeed is new.
 */
export function upgradeReceiveKey(key: ReceiveKey): ReceiveKey {
  if (key.mlkemSeed) return { ...key, tag: receiveKeyTag(key) };
  const mlkemSeed = newMlkemSeed();
  return { ...key, mlkemSeed, tag: receiveKeyTag({ privateJwk: key.privateJwk, mlkemSeed }) };
}

// ── sealing ───────────────────────────────────────────────────────────────────

async function importPublic(spki: Uint8Array): Promise<WebCryptoKey> {
  return crypto.subtle.importKey("spki", buf(spki), ECDH, false, []);
}

async function importPoint(point: Uint8Array): Promise<WebCryptoKey> {
  return crypto.subtle.importKey("raw", buf(point), ECDH, false, []);
}

async function importPrivate(jwk: ReceiveKeyJwk): Promise<WebCryptoKey> {
  return crypto.subtle.importKey("jwk", jwk, ECDH, false, ["deriveBits"]);
}

async function aesFromHkdf(ikm: Uint8Array, info: Uint8Array): Promise<WebCryptoKey> {
  const base = await crypto.subtle.importKey("raw", buf(ikm), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: buf(info) },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function ecdhBits(privateKey: WebCryptoKey, publicKey: WebCryptoKey): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256));
}

async function ecdhAesKey(privateKey: WebCryptoKey, publicKey: WebCryptoKey): Promise<WebCryptoKey> {
  return aesFromHkdf(await ecdhBits(privateKey, publicKey), new TextEncoder().encode(HKDF_INFO));
}

/**
 * The post-quantum ticket key: HKDF-SHA256 over ML-KEM's shared secret then
 * ECDH's, bound to both ephemeral values and the payee's P-256 key. The ML-KEM
 * ciphertext goes in as its SHA-256: WebCrypto in Node takes at most 1024
 * bytes of HKDF info, and the ciphertext alone is 1088.
 */
async function hybridAesKey(
  mlkemSecret: Uint8Array,
  ecdhSecret: Uint8Array,
  ephemPoint: Uint8Array,
  payeePoint: Uint8Array,
  ciphertext: Uint8Array
): Promise<WebCryptoKey> {
  const ctHash = new Uint8Array(await crypto.subtle.digest("SHA-256", buf(ciphertext)));
  const info = concat(new TextEncoder().encode(HKDF_INFO_PQ), ephemPoint, payeePoint, ctHash);
  return aesFromHkdf(concat(mlkemSecret, ecdhSecret), info);
}

/**
 * A sealed ticket's length would show the amount's size and the note's length,
 * so the plaintext is padded with spaces to a 512-byte step. The cap is the
 * largest note package (1177 bytes: a 78-digit amount, an 8-digit chain id and
 * an 80-character note), so no ticket grows past what the memo board and the
 * relay take, and the app pads the same. Openers trim the padding off.
 */
const SEAL_PAD_STEP = 512;
const SEAL_PAD_MAX = 1177;

function padSealed(raw: Uint8Array): Uint8Array {
  if (raw.length >= SEAL_PAD_MAX) return raw;
  const out = new Uint8Array(Math.min(Math.ceil(raw.length / SEAL_PAD_STEP) * SEAL_PAD_STEP, SEAL_PAD_MAX)).fill(0x20);
  out.set(raw);
  return out;
}

async function aesSeal(aes: WebCryptoKey, plaintext: string, ivIn?: Uint8Array): Promise<{ iv: Uint8Array; cipher: Uint8Array }> {
  if (ivIn !== undefined && ivIn.length !== 12) throw new Error("A ticket's IV is 12 bytes.");
  // Every seal has its own AES key (a fresh ephemeral P-256 key, and a fresh ML-KEM
  // encapsulation), so the IV only has to look random: a caller may supply one.
  const iv = ivIn ? Uint8Array.from(ivIn) : crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv) }, aes, buf(padSealed(new TextEncoder().encode(plaintext))))
  );
  return { iv, cipher };
}

/**
 * Seal a ticket (any string, usually a gloam1. note package) so only `tag`'s
 * owner can open it: with ML-KEM-768 and P-256 to a gloamr2 tag, with P-256 to
 * a gloamr1 tag.
 *
 * `opts.iv` (12 bytes) replaces the random IV. The AES key is new for every
 * seal, so any IV is safe; wallet notes put the payer's change amount there,
 * masked so only the payer's wallet can read it (changeMemoIv). It must still
 * look random to everyone else.
 */
export async function sealToReceiveTag(plaintext: string, tag: string, opts: { iv?: Uint8Array } = {}): Promise<string> {
  const keys = tagKeys(tag);
  if (!keys) {
    assertReceiveTag(tag, "The receive tag");
    throw new Error("Not a Gloam receive tag.");
  }
  const ephem = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
  if (keys.mlkem) {
    const ephemPoint = new Uint8Array(await crypto.subtle.exportKey("raw", ephem.publicKey));
    const ecdh = await ecdhBits(ephem.privateKey, await importPoint(keys.point));
    const { cipherText, sharedSecret } = ml_kem768.encapsulate(keys.mlkem);
    const aes = await hybridAesKey(sharedSecret, ecdh, ephemPoint, keys.point, cipherText);
    const { iv, cipher } = await aesSeal(aes, plaintext, opts.iv);
    return SEALED_TICKET_PREFIX + b64urlEncode(concat(Uint8Array.from(PQ_TICKET_MARK), ephemPoint, cipherText, iv, cipher));
  }
  const ephemSpki = new Uint8Array(await crypto.subtle.exportKey("spki", ephem.publicKey));
  const aes = await ecdhAesKey(ephem.privateKey, await importPublic(spkiOf(keys.point)));
  const { iv, cipher } = await aesSeal(aes, plaintext, opts.iv);
  const len = Uint8Array.of((ephemSpki.length >> 8) & 0xff, ephemSpki.length & 0xff);
  return SEALED_TICKET_PREFIX + b64urlEncode(concat(len, ephemSpki, iv, cipher));
}

/**
 * The 12-byte IV of a sealed ticket (gloam2t.…), read without opening it, or
 * null when it is no ticket. Anyone can read it: it is in the clear on the memo
 * board. See sealToReceiveTag's `opts.iv`.
 */
export function sealedTicketIv(sealed: string): Uint8Array | null {
  const s = typeof sealed === "string" ? sealed.trim() : "";
  if (!s.startsWith(SEALED_TICKET_PREFIX)) return null;
  let raw: Uint8Array;
  try {
    raw = b64urlDecode(s.slice(SEALED_TICKET_PREFIX.length));
  } catch {
    return null;
  }
  if (raw.length < 2 + 12 + 16) return null;
  if (raw[0] === PQ_TICKET_MARK[0] && raw[1] === PQ_TICKET_MARK[1]) {
    const at = 2 + P256_POINT_LENGTH + MLKEM_CIPHERTEXT_LENGTH;
    return raw.length >= at + 12 + 16 ? raw.slice(at, at + 12) : null;
  }
  const ephemLen = (raw[0]! << 8) | raw[1]!;
  const at = 2 + ephemLen;
  return raw.length >= at + 12 + 16 ? raw.slice(at, at + 12) : null;
}

async function aesOpen(aes: WebCryptoKey, iv: Uint8Array, cipher: Uint8Array): Promise<string> {
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(iv) }, aes, buf(cipher));
    return new TextDecoder().decode(new Uint8Array(plain)).trimEnd();
  } catch {
    throw new Error("This ticket was sealed to a different receive tag.");
  }
}

/**
 * Open a gloam2t. ticket with the receive key it was sealed to (padding
 * trimmed). A post-quantum ticket needs the whole key, its mlkemSeed included;
 * a classic one opens with the P-256 key alone. Throws if it was sealed to
 * someone else.
 */
export async function openSealedTicket(sealed: string, key: ReceiveKey | ReceiveKeyJwk): Promise<string> {
  const s = sealed.trim();
  if (!s.startsWith(SEALED_TICKET_PREFIX)) throw new Error("Not a sealed Gloam ticket (gloam2t.…).");
  let raw: Uint8Array;
  try {
    raw = b64urlDecode(s.slice(SEALED_TICKET_PREFIX.length));
  } catch {
    throw new Error("Corrupt sealed ticket.");
  }
  if (raw.length < 2 + 12 + 16) throw new Error("Corrupt sealed ticket.");
  const jwk = "privateJwk" in key ? key.privateJwk : key;

  if (raw[0] === PQ_TICKET_MARK[0] && raw[1] === PQ_TICKET_MARK[1]) {
    const at = 2 + P256_POINT_LENGTH + MLKEM_CIPHERTEXT_LENGTH;
    if (raw.length < at + 12 + 16 + 1) throw new Error("Corrupt sealed ticket length.");
    const seed = "privateJwk" in key ? key.mlkemSeed : undefined;
    if (!seed) throw new Error("This ticket was sealed to a post-quantum receive tag (gloamr2.…), and this key has no ML-KEM half.");
    const ephemPoint = raw.slice(2, 2 + P256_POINT_LENGTH);
    const ciphertext = raw.slice(2 + P256_POINT_LENGTH, at);
    let ephem: WebCryptoKey;
    try {
      ephem = await importPoint(ephemPoint);
    } catch {
      throw new Error("Corrupt sealed ticket.");
    }
    const ecdh = await ecdhBits(await importPrivate(jwk), ephem);
    const mlkem = ml_kem768.decapsulate(ciphertext, mlkemKeys(seed).secretKey);
    const aes = await hybridAesKey(mlkem, ecdh, ephemPoint, jwkPoint(jwk), ciphertext);
    return aesOpen(aes, raw.slice(at, at + 12), raw.slice(at + 12));
  }

  const ephemLen = (raw[0]! << 8) | raw[1]!;
  if (raw.length < 2 + ephemLen + 12 + 1) throw new Error("Corrupt sealed ticket length.");
  const ephemSpki = raw.slice(2, 2 + ephemLen);
  const iv = raw.slice(2 + ephemLen, 2 + ephemLen + 12);
  const cipher = raw.slice(2 + ephemLen + 12);
  const aes = await ecdhAesKey(await importPrivate(jwk), await importPublic(ephemSpki));
  return aesOpen(aes, iv, cipher);
}

// ── note packages (the ticket inside a seal) ─────────────────────────────────

/** A spendable note as the app shares it. `secret` is the spend authority. */
export interface NotePackage {
  v: 1;
  type: "gloam-private-note";
  scheme: "poseidon";
  pool: Address;
  asset: Address;
  amountWei: string;
  secret: Hex;
  commitment: Hex;
  message?: string;
  /** The payer's private note to the payee (an invoice number, an agent ID), cleaned, at most 80 characters. */
  note?: string;
  /**
   * The chain the payment is on. The vault has one address on every chain and
   * native ETH is 0x0 everywhere, so pool and asset alone can't tell Base from
   * Base Sepolia or Ethereum. Packages made since SDK 0.4.0 carry it (`ch`);
   * older ones don't, and readers skip a key they don't know.
   */
  chainId?: number;
  /** The 16-byte seed (hex) the secret was made from, when it was: lets the payment have a short link. */
  seed?: Hex;
}

function validChainId(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
}

/** Notes are range checked to < 2^128 in every Gloam circuit. */
const AMOUNT_LIMIT = 1n << 128n;

const FIELD_HEX = /^0x[0-9a-fA-F]{1,64}$/;

/**
 * Why a note's fields are not the values the circuits see, or null when they
 * are. Poseidon reduces its inputs modulo the field prime, so a note claiming
 * amount + p (or secret + p) opens the same commitment as the real one: a payer
 * holding 1 base unit could claim it holds 1 + p. Only canonical fields count:
 * secret and commitment below the field prime, the amount in plain digits below
 * 2^128, and the asset a 20-byte address.
 */
export function noteFieldProblem(note: { secret: string; commitment: string; amountWei: string; asset: string }): string | null {
  const { secret, commitment, amountWei, asset } = note;
  if (typeof secret !== "string" || !FIELD_HEX.test(secret) || BigInt(secret) >= FIELD_PRIME) {
    return "The secret is not a field element.";
  }
  if (typeof commitment !== "string" || !FIELD_HEX.test(commitment) || BigInt(commitment) >= FIELD_PRIME) {
    return "The commitment is not a field element.";
  }
  if (typeof amountWei !== "string" || !/^\d{1,39}$/.test(amountWei) || BigInt(amountWei) >= AMOUNT_LIMIT) {
    return "The amount is not a whole number of base units below 2^128.";
  }
  if (typeof asset !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(asset)) return "The asset is not an address.";
  return null;
}

/** Compact gloam1. form, byte-identical to the app's encodeNotePackage (a note goes under "n"). */
export function encodeNotePackage(pack: Omit<NotePackage, "v" | "type" | "scheme"> & Partial<NotePackage>): string {
  const note = cleanPaymentNote(pack.note);
  const json = JSON.stringify({
    v: 1,
    t: "gloam-private-note",
    s: "poseidon",
    p: pack.pool,
    a: pack.asset ?? NATIVE_ASSET,
    w: pack.amountWei,
    k: pack.secret,
    c: pack.commitment,
    // The chain, when known (same key and place as the app's codes).
    ...(validChainId(pack.chainId) ? { ch: pack.chainId } : {}),
    // Only when there is one, so a package without a note keeps the old bytes.
    ...(note ? { n: note } : {}),
    // The seed, only when it makes the secret (same key as the app's codes).
    ...(seedMakesSecret(pack.seed, pack.secret) ? { sd: pack.seed } : {}),
  });
  return NOTE_PACKAGE_PREFIX + b64urlEncode(new TextEncoder().encode(json));
}

/** Parse a gloam1. package or its JSON (compact or long keys). Sealed tickets must be opened first. */
export function decodeNotePackage(input: string): NotePackage {
  const s = input.trim();
  let obj: Record<string, unknown>;
  try {
    obj = s.startsWith(NOTE_PACKAGE_PREFIX)
      ? JSON.parse(new TextDecoder().decode(b64urlDecode(s.slice(NOTE_PACKAGE_PREFIX.length))))
      : JSON.parse(s);
  } catch {
    throw new Error("Not a Gloam note package (gloam1.…).");
  }
  const pack: NotePackage = {
    v: 1,
    type: "gloam-private-note",
    scheme: "poseidon",
    pool: String(obj.pool ?? obj.p ?? "") as Address,
    asset: String(obj.asset ?? obj.a ?? NATIVE_ASSET) as Address,
    amountWei: String(obj.amountWei ?? obj.w ?? ""),
    secret: String(obj.secret ?? obj.k ?? "") as Hex,
    commitment: String(obj.commitment ?? obj.c ?? "") as Hex,
  };
  const note = cleanPaymentNote(obj.note ?? obj.n);
  if (note) pack.note = note;
  const ch = obj.ch ?? obj.chainId;
  if (validChainId(ch)) pack.chainId = ch;
  const sd = typeof obj.sd === "string" ? obj.sd : undefined;
  if (sd && seedMakesSecret(sd, pack.secret)) pack.seed = sd as Hex;
  const problem = noteFieldProblem(pack);
  if (problem) throw new Error(`Not a valid Gloam note package. ${problem}`);
  return pack;
}

/** A note package as the NoteExport the spend builders take (nullifier derived). */
export async function notePackageToExport(pack: NotePackage): Promise<NoteExport & { pool: Address; chainId?: number }> {
  const nullifier = await noteNullifierPoseidon(hexToField(pack.secret), hexToField(pack.commitment));
  return {
    secret: pack.secret,
    commitment: pack.commitment,
    nullifier: fieldToHex(nullifier),
    amountWei: pack.amountWei,
    asset: pack.asset,
    pool: pack.pool,
    ...(pack.chainId !== undefined ? { chainId: pack.chainId } : {}),
  };
}
