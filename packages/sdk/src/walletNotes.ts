/**
 * Wallet notes: a private balance the wallet itself can find again.
 *
 * Without this, a note's secret, the receive key behind a Gloam address and its
 * ML-KEM seed are drawn at random and kept on the device (and in the backup).
 * With it, each is derived from one root, and the root comes from the wallet:
 *
 *   wallet   HKDF-SHA256 over a signature of walletNotesMessage(address), in
 *            its low-s form. Only for a wallet that signs the same bytes the
 *            same way every time (RFC 6979). setUpWalletNotes signs twice and
 *            refuses one that doesn't, or whose signature does not recover to
 *            the address (a smart or passkey wallet).
 *   passkey  HKDF-SHA256 over a passkey's PRF output for
 *            WALLET_NOTES_PRF_SALT_TEXT. For a Gloam wallet: Turnkey makes and
 *            keeps that wallet's signatures, so a root from one could be made
 *            without the person.
 *
 * Every value is HKDF-SHA256 from the root with its own label, so learning one
 * says nothing about another:
 *
 *   note/deposit/<chainId>/<vault>/<index>               a deposit's note secret (31 bytes)
 *   note/output/<chainId>/<vault>/<spent nullifier>/<k>  output k of a spend (31 bytes)
 *   receive/p256/<index>                                 the receive key's P-256 scalar (40 bytes, reduced)
 *   receive/mlkem/<index>                                its ML-KEM-768 seed (64 bytes)
 *   memo/change/<chainId>/<vault>/<change commitment>    the pad over a payment's change (12 bytes)
 *   check                                                the check value (16 bytes)
 *
 * The root itself is bound to the version ("gloam/wallet-notes/v1", the HKDF
 * salt and the signed message), the kind of root, the account's address and
 * an account number (0; room for more than one private account per wallet).
 *
 * A note secret is 31 bytes read as a number, the range randomSecretField
 * draws from, so a derived secret, and every commitment and nullifier made from
 * it, has the distribution a random one has. Nothing new goes on chain.
 *
 * Output secrets are keyed by the nullifier of the note being spent. The vault
 * takes a nullifier once, so two devices can never put the same output secret
 * on chain. Deposits have nothing on chain to key by, so they take an index
 * (the source's nextDepositIndex): see walletScan for the gap limit.
 */

import { getAddress, hexToBytes, isAddress, recoverMessageAddress, type Address, type Hex } from "viem";
import { FIELD_PRIME } from "./constants.js";
import { setNoteSecretSource, type NoteSecretRequest, type NoteSecretSource } from "./note.js";
import { fieldToHex } from "./poseidon.js";
import { receiveKeyTag, type ReceiveKey, type ReceiveKeyJwk } from "./receiveTag.js";

/** The version every label and the message carry. A new version is a new root: old notes stay found by scanning with the old keys. */
export const WALLET_NOTES_VERSION = 1;
const SALT = "gloam/wallet-notes/v1";

/** Where a root comes from. */
export type WalletRootKind = "wallet" | "passkey";

/** The PRF input text a passkey root is asked with (its SHA-256 is the salt). Never change it. */
export const WALLET_NOTES_PRF_SALT_TEXT = "gloam/wallet-notes/prf/v1";

const enc = new TextEncoder();

function subtle(): typeof globalThis.crypto.subtle {
  const s = globalThis.crypto?.subtle;
  if (!s) throw new WalletNotesError("This runtime has no Web Crypto, so it can't make wallet notes.", "unsupported");
  return s;
}

const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

export type WalletNotesErrorCode =
  /** The wallet signed twice and the two differ. */
  | "not_steady"
  /** Not a plain signature by this address (a smart account, a passkey wallet, another format). */
  | "not_plain"
  /** The wallet gave a different key than the one this account was set up with. */
  | "mismatch"
  | "bad_input"
  | "unsupported";

export class WalletNotesError extends Error {
  constructor(
    message: string,
    readonly code: WalletNotesErrorCode,
  ) {
    super(message);
    this.name = "WalletNotesError";
  }
}

// ── the message a wallet signs ────────────────────────────────────────────────

/*
 * A Sign-In with Ethereum message naming Gloam's host, so a wallet that checks
 * warns when any other site asks for it: this signature can spend the private
 * balance. Every field that is normally fresh is fixed, because the same wallet
 * must sign the same bytes forever. It is written out by hand, not through a
 * library, so no library update can change it. Its text is part of every key.
 */
const NOTES_DOMAIN = "www.gloam.trade";
const NOTES_STATEMENT =
  "Make the key to your Gloam private balance. Anyone with this signature can spend that balance, so only sign it on www.gloam.trade. It costs nothing and sends nothing.";
const NOTES_NONCE = "gloamwalletnotes1";
const NOTES_ISSUED_AT = "2026-12-11T00:00:00.000Z";

/** The text a wallet signs to make its wallet-notes root (EIP-4361, for this address in EIP-55 form). Never change it. */
export function walletNotesMessage(address: string): string {
  if (!isAddress(address, { strict: false })) throw new WalletNotesError("Not an address.", "bad_input");
  return [
    `${NOTES_DOMAIN} wants you to sign in with your Ethereum account:`,
    getAddress(address),
    "",
    NOTES_STATEMENT,
    "",
    `URI: https://${NOTES_DOMAIN}`,
    "Version: 1",
    "Chain ID: 1",
    `Nonce: ${NOTES_NONCE}`,
    `Issued At: ${NOTES_ISSUED_AT}`,
  ].join("\n");
}

// ── signatures ────────────────────────────────────────────────────────────────

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

function bytesToBig(b: Uint8Array): bigint {
  let v = 0n;
  for (const x of b) v = (v << 8n) | BigInt(x);
  return v;
}

function bigToBytes(v: bigint, len: number): Uint8Array {
  const out = new Uint8Array(len);
  for (let i = len - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/**
 * r || s of a signature with s in low form (EIP-2), or null when it is not a
 * secp256k1 signature. A signature (r, s) and (r, n - s) are the same
 * signature, and wallets differ on which they write: the low form is the one
 * every wallet that signs deterministically agrees on. Takes 65 bytes (r, s, v)
 * or 64 (EIP-2098: r, then v folded into s's top bit).
 */
export function lowSSignature(signature: Hex): Uint8Array | null {
  let bytes: Uint8Array;
  try {
    bytes = hexToBytes(signature);
  } catch {
    return null;
  }
  if (bytes.length !== 65 && bytes.length !== 64) return null;
  const r = bytesToBig(bytes.slice(0, 32));
  let s = bytesToBig(bytes.slice(32, 64));
  if (bytes.length === 64) s &= (1n << 255n) - 1n;
  if (r === 0n || r >= SECP256K1_N || s === 0n || s >= SECP256K1_N) return null;
  if (s > SECP256K1_N >> 1n) s = SECP256K1_N - s;
  const out = new Uint8Array(64);
  out.set(bigToBytes(r, 32));
  out.set(bigToBytes(s, 32), 32);
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

// ── HKDF ──────────────────────────────────────────────────────────────────────

async function hkdf(ikm: Uint8Array, info: string, bytes: number): Promise<Uint8Array> {
  const key = await subtle().importKey("raw", ab(ikm), "HKDF", false, ["deriveBits"]);
  const bits = await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: ab(enc.encode(SALT)), info: ab(enc.encode(info)) }, key, bytes * 8);
  return new Uint8Array(bits);
}

function accountIndexOk(i: number): number {
  if (!Number.isSafeInteger(i) || i < 0 || i > 0xffff) throw new WalletNotesError("An account number is 0 to 65535.", "bad_input");
  return i;
}

/** The root a wallet signature makes (32 bytes). Keep it as secret as the notes: it spends them. */
export async function walletRootFromSignature(p: { address: string; signature: Hex; accountIndex?: number }): Promise<Uint8Array> {
  if (!isAddress(p.address, { strict: false })) throw new WalletNotesError("Not an address.", "bad_input");
  const rs = lowSSignature(p.signature);
  if (!rs) throw new WalletNotesError("This wallet's signature can't make a key.", "not_plain");
  return hkdf(rs, `root/wallet/${p.address.toLowerCase()}/${accountIndexOk(p.accountIndex ?? 0)}`, 32);
}

/** The root a passkey's PRF output makes (32 bytes), for the account `account` (the signed-in address). */
export async function walletRootFromPasskey(p: { account: string; prf: Uint8Array; accountIndex?: number }): Promise<Uint8Array> {
  if (!isAddress(p.account, { strict: false })) throw new WalletNotesError("Not an address.", "bad_input");
  if (!(p.prf instanceof Uint8Array) || p.prf.length < 16) throw new WalletNotesError("A passkey's PRF output is at least 16 bytes.", "bad_input");
  return hkdf(p.prf, `root/passkey/${p.account.toLowerCase()}/${accountIndexOk(p.accountIndex ?? 0)}`, 32);
}

/** The PRF input (salt) a passkey is asked with for a wallet-notes root. */
export async function walletNotesPrfSalt(): Promise<Uint8Array> {
  return new Uint8Array(await subtle().digest("SHA-256", ab(enc.encode(WALLET_NOTES_PRF_SALT_TEXT))));
}

// ── P-256, for the receive key ────────────────────────────────────────────────

/*
 * Web Crypto can't make a P-256 key from given bytes, so the public point is
 * computed here: d·G in Jacobian coordinates (a = -3). Runs once per receive
 * key; the self-test checks the point against Web Crypto's own ECDH.
 */
const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n;
const GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n;

type Jac = [bigint, bigint, bigint];
const md = (a: bigint) => {
  const r = a % P;
  return r < 0n ? r + P : r;
};

function powMod(b: bigint, e: bigint): bigint {
  let r = 1n;
  b = md(b);
  while (e > 0n) {
    if (e & 1n) r = (r * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return r;
}

function jDouble([x, y, z]: Jac): Jac {
  if (z === 0n || y === 0n) return [0n, 1n, 0n];
  const delta = md(z * z);
  const gamma = md(y * y);
  const beta = md(x * gamma);
  const alpha = md(3n * md(x - delta) * md(x + delta));
  const x3 = md(alpha * alpha - 8n * beta);
  const z3 = md(md((y + z) * (y + z)) - gamma - delta);
  const y3 = md(alpha * md(4n * beta - x3) - 8n * md(gamma * gamma));
  return [x3, y3, z3];
}

function jAdd(p1: Jac, p2: Jac): Jac {
  if (p1[2] === 0n) return p2;
  if (p2[2] === 0n) return p1;
  const [x1, y1, z1] = p1;
  const [x2, y2, z2] = p2;
  const z1z1 = md(z1 * z1);
  const z2z2 = md(z2 * z2);
  const u1 = md(x1 * z2z2);
  const u2 = md(x2 * z1z1);
  const s1 = md(y1 * z2 * z2z2);
  const s2 = md(y2 * z1 * z1z1);
  const h = md(u2 - u1);
  const r = md(s2 - s1);
  if (h === 0n) return r === 0n ? jDouble(p1) : [0n, 1n, 0n];
  const hh = md(h * h);
  const hhh = md(h * hh);
  const v = md(u1 * hh);
  const x3 = md(r * r - hhh - 2n * v);
  const y3 = md(r * md(v - x3) - s1 * hhh);
  const z3 = md(z1 * z2 * h);
  return [x3, y3, z3];
}

function p256Public(d: bigint): { x: bigint; y: bigint } {
  if (d <= 0n || d >= N) throw new WalletNotesError("A P-256 scalar is 1 to n - 1.", "bad_input");
  let acc: Jac = [0n, 1n, 0n];
  const g: Jac = [GX, GY, 1n];
  for (let i = 255; i >= 0; i--) {
    acc = jDouble(acc);
    if ((d >> BigInt(i)) & 1n) acc = jAdd(acc, g);
  }
  const zi = powMod(acc[2], P - 2n);
  const zi2 = md(zi * zi);
  return { x: md(acc[0] * zi2), y: md(acc[1] * zi2 * zi) };
}

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** DER header of an uncompressed P-256 public key in SPKI form, then the point. */
const P256_SPKI_HEADER = Uint8Array.from(
  [0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00],
);

/** A receive key made from the root: what generateReceiveKey makes, with its index. */
export interface DerivedReceiveKey extends ReceiveKey {
  index: number;
  /** The post-quantum Gloam address (gloamr2.…). Same as `tag`. */
  tag: string;
  /** The same P-256 key as a classic Gloam address (gloamr1.…). */
  classicTag: string;
  /** The P-256 public key in SPKI form (what the app stores as publicSpkiB64, base64url). */
  spki: Uint8Array;
  privateJwk: ReceiveKeyJwk;
  mlkemSeed: string;
}

// ── the keys ──────────────────────────────────────────────────────────────────

function indexOk(i: number, what: string): number {
  if (!Number.isSafeInteger(i) || i < 0 || i > 0x7fffffff) throw new WalletNotesError(`${what} is 0 to 2^31 - 1.`, "bad_input");
  return i;
}

function chainOk(chainId: number): number {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new WalletNotesError("A chain id is a positive whole number.", "bad_input");
  return chainId;
}

function poolOk(pool: string): string {
  if (!isAddress(pool, { strict: false })) throw new WalletNotesError("A vault is an address.", "bad_input");
  return pool.toLowerCase();
}

function fieldOk(v: bigint | Hex, what: string): string {
  const n = typeof v === "bigint" ? v : BigInt(v);
  if (n < 0n || n >= FIELD_PRIME) throw new WalletNotesError(`${what} is not a field element.`, "bad_input");
  return fieldToHex(n);
}

/** Every value a root makes. Built by walletNoteKeys; holds the root as a non-extractable key. */
export interface WalletNoteKeys {
  readonly version: typeof WALLET_NOTES_VERSION;
  readonly kind: WalletRootKind;
  /** The account the root is for, lowercase. */
  readonly account: string;
  readonly accountIndex: number;
  /** 16 bytes (hex) that name this root without giving it away: stored, and compared on every later sign-in. */
  readonly check: Hex;
  /** The secret of the deposit with this index into this vault. */
  depositSecret(chainId: number, pool: Address, index: number): Promise<bigint>;
  /** The secret of output `k` of the spend of the note whose nullifier is `spent`, in this vault. */
  outputSecret(chainId: number, pool: Address, spent: bigint | Hex, k: number): Promise<bigint>;
  /** Receive key `index` (0 first; a new Gloam address takes the next). The same on every chain. */
  receiveKey(index: number): Promise<DerivedReceiveKey>;
  /** 12 bytes that mask a payment's change amount in its ticket's IV (changeMemoIv). */
  changePad(chainId: number, pool: Address, changeCommitment: bigint | Hex): Promise<Uint8Array>;
}

/** The highest output k a source hands out (see NoteSecretRequest). */
export const MAX_OUTPUT_K = 15;

/** The keys a root makes. `root` is 32 bytes from walletRootFromSignature or walletRootFromPasskey. */
export async function walletNoteKeys(root: Uint8Array, meta: { kind: WalletRootKind; account: string; accountIndex?: number }): Promise<WalletNoteKeys> {
  if (!(root instanceof Uint8Array) || root.length !== 32) throw new WalletNotesError("A wallet-notes root is 32 bytes.", "bad_input");
  if (meta.kind !== "wallet" && meta.kind !== "passkey") throw new WalletNotesError("Unknown root kind.", "bad_input");
  if (!isAddress(meta.account, { strict: false })) throw new WalletNotesError("Not an address.", "bad_input");
  const account = meta.account.toLowerCase();
  const accountIndex = accountIndexOk(meta.accountIndex ?? 0);
  const key = await subtle().importKey("raw", ab(root), "HKDF", false, ["deriveBits"]);
  const bits = async (info: string, bytes: number) =>
    new Uint8Array(await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt: ab(enc.encode(SALT)), info: ab(enc.encode(info)) }, key, bytes * 8));
  const secret = async (info: string) => {
    // 31 bytes: the range randomSecretField draws from, so a derived secret looks like a random one
    const v = bytesToBig(await bits(info, 31));
    if (v === 0n) throw new WalletNotesError("This label makes a zero secret.", "bad_input"); // 2^-248
    return v;
  };
  const check = `0x${Array.from(await bits("check", 16), (b) => b.toString(16).padStart(2, "0")).join("")}` as Hex;
  const receiveCache = new Map<number, Promise<DerivedReceiveKey>>();

  return {
    version: WALLET_NOTES_VERSION,
    kind: meta.kind,
    account,
    accountIndex,
    check,
    depositSecret: (chainId, pool, index) => secret(`note/deposit/${chainOk(chainId)}/${poolOk(pool)}/${indexOk(index, "A deposit index")}`),
    outputSecret: (chainId, pool, spent, k) => {
      if (!Number.isSafeInteger(k) || k < 0 || k > MAX_OUTPUT_K) throw new WalletNotesError(`An output k is 0 to ${MAX_OUTPUT_K}.`, "bad_input");
      return secret(`note/output/${chainOk(chainId)}/${poolOk(pool)}/${fieldOk(spent, "The spent nullifier")}/${k}`);
    },
    receiveKey: (index) => {
      indexOk(index, "A receive key index");
      let hit = receiveCache.get(index);
      if (!hit) {
        hit = (async () => {
          // FIPS 186-5 A.2.1: 64 extra bits, then d = c mod (n - 1) + 1
          const d = (bytesToBig(await bits(`receive/p256/${index}`, 40)) % (N - 1n)) + 1n;
          const { x, y } = p256Public(d);
          const point = new Uint8Array(65);
          point[0] = 4;
          point.set(bigToBytes(x, 32), 1);
          point.set(bigToBytes(y, 32), 33);
          const privateJwk: ReceiveKeyJwk = {
            kty: "EC",
            crv: "P-256",
            x: b64url(bigToBytes(x, 32)),
            y: b64url(bigToBytes(y, 32)),
            d: b64url(bigToBytes(d, 32)),
            ext: true,
            key_ops: ["deriveBits"],
          };
          const mlkemSeed = b64url(await bits(`receive/mlkem/${index}`, 64));
          const spki = new Uint8Array(P256_SPKI_HEADER.length + 65);
          spki.set(P256_SPKI_HEADER);
          spki.set(point, P256_SPKI_HEADER.length);
          return {
            index,
            tag: receiveKeyTag({ privateJwk, mlkemSeed }),
            classicTag: receiveKeyTag({ privateJwk }),
            spki,
            privateJwk,
            mlkemSeed,
          };
        })();
        if (receiveCache.size > 32) receiveCache.clear();
        receiveCache.set(index, hit);
      }
      return hit;
    },
    changePad: (chainId, pool, changeCommitment) => bits(`memo/change/${chainOk(chainId)}/${poolOk(pool)}/${fieldOk(changeCommitment, "The change commitment")}`, 12),
  };
}

// ── setting up, and opening again ─────────────────────────────────────────────

/** The wallet as wallet notes use it. `sign` is one prompt in the wallet (personal_sign of the text). */
export interface WalletNotesSigner {
  address: string;
  sign(message: string): Promise<Hex>;
}

/** Whether `signature` is `address`'s plain EIP-191 signature of `message`. */
async function signedBy(address: string, message: string, signature: Hex): Promise<boolean> {
  try {
    return (await recoverMessageAddress({ message, signature })).toLowerCase() === address.toLowerCase();
  } catch {
    return false;
  }
}

/** What a later sign-in must make: the check stored at setup. */
function assertCheck(keys: WalletNoteKeys, expected: string | null | undefined) {
  if (expected && expected.toLowerCase() !== keys.check.toLowerCase()) {
    throw new WalletNotesError(
      "Your wallet gave a different key than the one your private balance was made with, so nothing new was made with it. Sign in with the same wallet, or turn wallet notes off.",
      "mismatch",
    );
  }
}

const NOT_PLAIN_TEXT = "This wallet signs in a way that can't be your backup (a smart or passkey wallet). Your balance stays on this device and in your backup.";
const NOT_STEADY_TEXT = "This wallet signs differently each time, so it can't be your backup. Your balance stays on this device and in your backup.";

/**
 * Set up wallet notes with a wallet: two signatures of the same message. Refused
 * (WalletNotesError) when either does not recover to the address (not_plain) or
 * the two differ in their low-s form (not_steady). With `check` (from an earlier
 * setup), refused unless the root is that one (mismatch).
 */
export async function setUpWalletNotes(
  signer: WalletNotesSigner,
  opts: { accountIndex?: number; check?: string | null } = {},
): Promise<{ keys: WalletNoteKeys; root: Uint8Array }> {
  const message = walletNotesMessage(signer.address);
  const first = await signer.sign(message);
  if (!(await signedBy(signer.address, message, first))) throw new WalletNotesError(NOT_PLAIN_TEXT, "not_plain");
  const second = await signer.sign(message);
  if (!(await signedBy(signer.address, message, second))) throw new WalletNotesError(NOT_PLAIN_TEXT, "not_plain");
  const a = lowSSignature(first);
  const b = lowSSignature(second);
  if (!a || !b) throw new WalletNotesError(NOT_PLAIN_TEXT, "not_plain");
  if (!sameBytes(a, b)) throw new WalletNotesError(NOT_STEADY_TEXT, "not_steady");
  const root = await walletRootFromSignature({ address: signer.address, signature: first, accountIndex: opts.accountIndex });
  const keys = await walletNoteKeys(root, { kind: "wallet", account: signer.address, accountIndex: opts.accountIndex });
  assertCheck(keys, opts.check);
  return { keys, root };
}

/**
 * Open wallet notes again with one signature, where an earlier setup stored its
 * check: the check stands for the second signature. Refused unless it matches.
 */
export async function openWalletNotes(
  signer: WalletNotesSigner,
  opts: { check: string; accountIndex?: number },
): Promise<{ keys: WalletNoteKeys; root: Uint8Array }> {
  if (!opts.check) throw new WalletNotesError("Opening again needs the stored check. Set up instead.", "bad_input");
  const message = walletNotesMessage(signer.address);
  const signature = await signer.sign(message);
  if (!(await signedBy(signer.address, message, signature))) throw new WalletNotesError(NOT_PLAIN_TEXT, "not_plain");
  const root = await walletRootFromSignature({ address: signer.address, signature, accountIndex: opts.accountIndex });
  const keys = await walletNoteKeys(root, { kind: "wallet", account: signer.address, accountIndex: opts.accountIndex });
  assertCheck(keys, opts.check);
  return { keys, root };
}

/** Keys from a passkey's PRF output, checked against `check` when one is stored. */
export async function passkeyWalletNotes(p: { account: string; prf: Uint8Array; accountIndex?: number; check?: string | null }): Promise<{ keys: WalletNoteKeys; root: Uint8Array }> {
  const root = await walletRootFromPasskey(p);
  const keys = await walletNoteKeys(root, { kind: "passkey", account: p.account, accountIndex: p.accountIndex });
  assertCheck(keys, p.check);
  return { keys, root };
}

// ── the source ────────────────────────────────────────────────────────────────

/**
 * A note secret source (setNoteSecretSource) that derives every new note from
 * `keys`. `networkOf` names the chain and vault of the note a spend spends, when
 * the request does not (the app looks it up from its notes); `nextDepositIndex`
 * hands out a vault's next deposit index, saved before it is used. With either
 * missing, that kind of secret falls back to random (still found by the device
 * and the backup, not by a scan).
 */
export function walletNoteSource(opts: {
  keys: WalletNoteKeys | (() => Promise<WalletNoteKeys | null>);
  networkOf?: (spent: bigint) => Promise<{ chainId: number; pool: Address } | null> | { chainId: number; pool: Address } | null;
  nextDepositIndex?: (chainId: number, pool: Address) => Promise<number>;
}): NoteSecretSource {
  const keysNow = async () => (typeof opts.keys === "function" ? await opts.keys() : opts.keys);
  return {
    async secret(req: NoteSecretRequest): Promise<bigint | null> {
      const keys = await keysNow();
      if (!keys) return null;
      if (req.kind === "deposit") {
        if (!opts.nextDepositIndex) return null;
        const index = await opts.nextDepositIndex(req.chainId, req.pool);
        return keys.depositSecret(req.chainId, req.pool, index);
      }
      const net = req.chainId !== undefined && req.pool ? { chainId: req.chainId, pool: req.pool } : opts.networkOf ? await opts.networkOf(req.spent) : null;
      if (!net) return null;
      return keys.outputSecret(net.chainId, net.pool, req.spent, req.k);
    },
  };
}

/** Set `walletNoteSource(opts)` as this process's note secret source. Returns a function that clears it. */
export function installWalletNotes(opts: Parameters<typeof walletNoteSource>[0]): () => void {
  setNoteSecretSource(walletNoteSource(opts));
  return () => setNoteSecretSource(null);
}

// ── the change amount, in a payment ticket's IV ──────────────────────────────

/** A change amount the IV can carry: below 2^96 base units (79 billion of an 18-decimal token). */
export const CHANGE_IV_LIMIT = 1n << 96n;

/**
 * The IV for the ticket of a payment whose change note is `changeCommitment`
 * holding `changeAmount`: the amount (12 bytes, big endian) masked by the
 * root's pad for that commitment. The pad is used once (a commitment goes in
 * the vault once) and looks random, so the IV does too. Null when the amount
 * is too large to carry: seal with a random IV then.
 */
export async function changeMemoIv(
  keys: WalletNoteKeys,
  p: { chainId: number; pool: Address; changeCommitment: bigint | Hex; changeAmount: bigint },
): Promise<Uint8Array | null> {
  if (p.changeAmount < 0n || p.changeAmount >= CHANGE_IV_LIMIT) return null;
  const pad = await keys.changePad(p.chainId, p.pool, p.changeCommitment);
  const amount = bigToBytes(p.changeAmount, 12);
  return pad.map((b, i) => b ^ amount[i]!);
}

/** The change amount an IV carries, if `changeMemoIv` made it (check it against the commitment). */
export async function changeFromMemoIv(
  keys: WalletNoteKeys,
  p: { chainId: number; pool: Address; changeCommitment: bigint | Hex; iv: Uint8Array },
): Promise<bigint> {
  if (p.iv.length !== 12) throw new WalletNotesError("A ticket's IV is 12 bytes.", "bad_input");
  const pad = await keys.changePad(p.chainId, p.pool, p.changeCommitment);
  return bytesToBig(pad.map((b, i) => b ^ p.iv[i]!));
}
