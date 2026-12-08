/**
 * Claim links on Starknet: what a link carries and how it reads back. Pure (no
 * SDK, no storage, no network), so scripts/selftest-starknet-claim-links.mts
 * holds every rule here; lib/starknetPrivacy/claim says how a link is paid,
 * claimed and taken back.
 *
 * A claim link is a one-time private account on the Starknet privacy pool.
 * The link carries the 16 random bytes its key comes from (claimSeed), so
 * whoever opens the link holds that account: they move what it holds into
 * their own private account, and the sender, who kept the link, can do the
 * same to take back one nobody used. The account's key exists nowhere else.
 *
 *   https://gloam.trade/c#sn=<base58>
 *
 * The body is base58 (letters and digits only) behind "sn=", so the whole
 * fragment is letters, digits and "=": what every chat app keeps inside a
 * link. It never collides with the other links: /c reads a bare run of letters
 * and digits (an EVM short code, no "="), "#claim=gloam1=" (EVM) and "#sol="
 * (Solana); "sn" is none of those, and base58 has no "=" in it. It rides in the
 * fragment, which browsers never send to a server.
 *
 * Body, 31 bytes:
 *   [0]      version, 1
 *   [1]      network: 0 mainnet, 1 sepolia, 2 devnet
 *   [2]      token: 0, the network's first listed token (USDC)
 *   [3..11]  amount, u64 little-endian, base units: for the pages to show; the
 *            claim moves whatever the account holds
 *   [11..27] the secret (16 bytes)
 *   [27..31] check: FNV-1a 32 over [0..27), so a cut or mistyped link is
 *            refused instead of opening an empty account
 *
 * A link locked with a phrase (lib/claimLock) is version 2, 59 bytes (80
 * characters). An app from before it reads nothing from it (it reads version 1
 * only) and says the link is cut short or mistyped. Version 1 is never locked.
 *   [0]      version, 2
 *   [1..11]  network, token and amount, as in version 1 (shown before unlocking)
 *   [11..27] salt (16 random bytes)
 *   [27..55] the secret sealed with the phrase (16 bytes and a 12-byte tag)
 *   [55..59] check: FNV-1a 32 over [0..55)
 * Unlocking gives back the claim with the same secret, so the one-time
 * account, the claim, Sent links and Take back all run as before.
 *
 * Versions 3 (unlocked) and 4 (locked) are laid out as 1 and 2, and say the
 * one-time account's seed names its network (claimSeedV2): a link's secret
 * then holds an account on its own network only, so a testnet link can't
 * open the same account on mainnet. Every reader here takes 1 to 4. New links
 * stay 1 or 2 until WRITE_SEED_V2 is turned on, after @gloamtrade/sdk with the
 * version 3 reader is released. Links from before (1 and 2) keep their seed
 * (claimSeed) and open as they always did.
 */
import { LOCK_SALT_BYTES, LOCK_SEALED_BYTES, newLockSalt, openSecret, sealSecret } from "@/lib/claimLock";
import type { StarknetNetwork } from "./config";

/** The fragment key. Never an EVM or Solana fragment's. */
export const CLAIM_KEY = "sn";

const VERSION = 1;
/** A link locked with a phrase. */
const LOCKED_VERSION = 2;
/** Versions 1 and 2 with the seed per network (claimSeedV2). */
const VERSION_V2_SEED = 3;
const LOCKED_VERSION_V2_SEED = 4;
export const SECRET_BYTES = 16;
const BODY_BYTES = 3 + 8 + SECRET_BYTES + 4;
const LOCKED_BYTES = 3 + 8 + LOCK_SALT_BYTES + LOCK_SEALED_BYTES + 4;
/** What a lock on a Starknet link is bound to (lib/claimLock): never another chain's. */
const LOCK_CONTEXT = "gloam/starknet-claim-lock/v2";
const NETWORK_CODES: Readonly<Record<StarknetNetwork, number>> = { mainnet: 0, sepolia: 1, devnet: 2 };
const U64_MAX = (1n << 64n) - 1n;

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;

/** Base58 (Bitcoin's alphabet), leading zero bytes kept as "1"s. */
export function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = "1" + out;
  }
  return out;
}

export function unbase58(s: string): Uint8Array | null {
  if (!BASE58.test(s)) return null;
  let n = 0n;
  for (const ch of s) n = n * 58n + BigInt(ALPHABET.indexOf(ch));
  const body: number[] = [];
  while (n > 0n) {
    body.unshift(Number(n & 255n));
    n >>= 8n;
  }
  let zeros = 0;
  while (s[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...body]);
}

/** FNV-1a, 32 bits, little-endian: catches a cut or mistyped link. Not a secret and not a signature. */
function check(bytes: Uint8Array): Uint8Array {
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return Uint8Array.of(h & 255, (h >>> 8) & 255, (h >>> 16) & 255, h >>> 24);
}

export type StarknetClaim = {
  network: StarknetNetwork;
  /** Index into the network's listed tokens (0: USDC). */
  token: number;
  /** Base units, what was sent (for display). */
  amount: bigint;
  secret: Uint8Array;
  /** 2: the account's seed names its network (claimSeedV2), once WRITE_SEED_V2 is on. Absent on links from before. */
  seed?: 2;
};

/** What opens a link's one-time account: its secret, and which seed it uses. */
export type StarknetLinkKey = Pick<StarknetClaim, "secret" | "seed">;

/** The link's body (base58). */
export function claimBody(c: StarknetClaim): string {
  if (c.secret.length !== SECRET_BYTES) throw new Error("A claim secret is 16 bytes.");
  if (c.amount < 0n || c.amount > U64_MAX) throw new Error("That amount is too large for a link.");
  if (!Number.isInteger(c.token) || c.token < 0 || c.token > 255) throw new Error("Invalid token.");
  const b = new Uint8Array(BODY_BYTES);
  b[0] = c.seed === 2 ? VERSION_V2_SEED : VERSION;
  b[1] = NETWORK_CODES[c.network];
  b[2] = c.token;
  new DataView(b.buffer).setBigUint64(3, c.amount, true);
  b.set(c.secret, 11);
  b.set(check(b.subarray(0, 27)), 27);
  return base58(b);
}

/** The link itself: gloam.trade/c#sn=<body>. */
export function claimLinkUrl(c: StarknetClaim, origin = "https://www.gloam.trade"): string {
  return `${origin}/c#${CLAIM_KEY}=${claimBody(c)}`;
}

/** A body back to its claim, or null when it isn't one (cut short, mistyped, another version). */
export function readClaimBody(body: string): StarknetClaim | null {
  const b = unbase58(body.trim());
  if (!b || b.length !== BODY_BYTES || (b[0] !== VERSION && b[0] !== VERSION_V2_SEED)) return null;
  const sum = check(b.subarray(0, 27));
  if (!sum.every((x, i) => x === b[27 + i])) return null;
  const network = (Object.keys(NETWORK_CODES) as StarknetNetwork[]).find((k) => NETWORK_CODES[k] === b[1]);
  if (!network) return null;
  const claim: StarknetClaim = { network, token: b[2]!, amount: new DataView(b.buffer, b.byteOffset).getBigUint64(3, true), secret: b.slice(11, 27) };
  return b[0] === VERSION_V2_SEED ? { ...claim, seed: 2 } : claim;
}

/** The claim in a "#sn=" fragment (or a pasted link that has one), or null. */
export function claimFromHash(hash: string): StarknetClaim | null {
  const m = hash.match(/#sn=([1-9A-HJ-NP-Za-km-z]+)/);
  return m ? readClaimBody(m[1]!) : null;
}

// ------------------------------------------------------------------ links locked with a phrase

/** A locked link: what it shows before its phrase opens it, and its body. */
export type StarknetLockedClaim = Omit<StarknetClaim, "secret"> & { body: string };

/** A locked body (version 2) back to what it shows, or null when it isn't one (cut, mistyped, unlocked). */
export function readLockedBody(body: string): StarknetLockedClaim | null {
  const t = body.trim();
  const b = unbase58(t);
  if (!b || b.length !== LOCKED_BYTES || (b[0] !== LOCKED_VERSION && b[0] !== LOCKED_VERSION_V2_SEED)) return null;
  const sum = check(b.subarray(0, LOCKED_BYTES - 4));
  if (!sum.every((x, i) => x === b[LOCKED_BYTES - 4 + i])) return null;
  const network = (Object.keys(NETWORK_CODES) as StarknetNetwork[]).find((k) => NETWORK_CODES[k] === b[1]);
  if (!network) return null;
  const locked: StarknetLockedClaim = { network, token: b[2]!, amount: new DataView(b.buffer, b.byteOffset).getBigUint64(3, true), body: t };
  return b[0] === LOCKED_VERSION_V2_SEED ? { ...locked, seed: 2 } : locked;
}

/** What a "#sn=" fragment (or a pasted link) carries: a claim, a locked claim, or nothing. */
export type StarknetLinkRead = { claim: StarknetClaim; locked?: undefined } | { claim?: undefined; locked: StarknetLockedClaim };

export function linkFromHash(hash: string): StarknetLinkRead | null {
  const m = hash.match(/#sn=([1-9A-HJ-NP-Za-km-z]+)/);
  if (!m) return null;
  const claim = readClaimBody(m[1]!);
  if (claim) return { claim };
  const locked = readLockedBody(m[1]!);
  return locked ? { locked } : null;
}

/**
 * The claim locked with `phrase` (lib/claimLock): a version 2 body. The phrase
 * is used here only; the sender keeps the secret (Sent links), so taking it
 * back never needs the phrase.
 */
export async function lockClaimBody(c: StarknetClaim, phrase: string, random?: (n: number) => Uint8Array): Promise<string> {
  claimBody(c); // the same checks as an unlocked link
  const head = new Uint8Array(11 + LOCK_SALT_BYTES);
  // the version, and so the seed, is in the head the lock binds: it can't be changed without the phrase
  head[0] = c.seed === 2 ? LOCKED_VERSION_V2_SEED : LOCKED_VERSION;
  head[1] = NETWORK_CODES[c.network];
  head[2] = c.token;
  new DataView(head.buffer).setBigUint64(3, c.amount, true);
  head.set(newLockSalt(random), 11);
  const sealed = await sealSecret({ context: LOCK_CONTEXT, head, salt: head.subarray(11), phrase, secret: c.secret });
  const b = new Uint8Array(LOCKED_BYTES);
  b.set(head);
  b.set(sealed, head.length);
  b.set(check(b.subarray(0, LOCKED_BYTES - 4)), LOCKED_BYTES - 4);
  return base58(b);
}

/** A locked body opened with its phrase, or null when the phrase is wrong (or it isn't a locked body). Never stored. */
export async function unlockClaimBody(body: string, phrase: string): Promise<StarknetClaim | null> {
  const locked = readLockedBody(body);
  if (!locked) return null;
  const b = unbase58(locked.body)!;
  const head = b.subarray(0, 11 + LOCK_SALT_BYTES);
  const secret = await openSecret({ context: LOCK_CONTEXT, head, salt: head.subarray(11), phrase, sealed: b.subarray(head.length, LOCKED_BYTES - 4) });
  if (!secret) return null;
  const claim: StarknetClaim = { network: locked.network, token: locked.token, amount: locked.amount, secret };
  return locked.seed === 2 ? { ...claim, seed: 2 } : claim;
}

/** The locked link itself: gloam.trade/c#sn=<locked body>. */
export function lockedLinkUrl(body: string, origin = "https://www.gloam.trade"): string {
  return `${origin}/c#${CLAIM_KEY}=${body}`;
}

/** Whether a fragment is a Starknet claim link's (read before anything else claims it). */
export function isStarknetClaimHash(hash: string): boolean {
  return /^#sn=[1-9A-HJ-NP-Za-km-z]+$/.test(hash.trim());
}

/** Where a claim link opens in the app: the Vault's Receive, which claims it (no ?net=: that names an EVM network). */
export function appClaimPathFor(body: string): string {
  return `/app/vault?tab=move&mode=receive#${CLAIM_KEY}=${body}`;
}

const enc = new TextEncoder();
const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

async function seedFrom(secret: Uint8Array, salt: string, info: string): Promise<Uint8Array> {
  if (secret.length !== SECRET_BYTES) throw new Error("A claim secret is 16 bytes.");
  const subtle = globalThis.crypto.subtle;
  const key = await subtle.importKey("raw", ab(secret), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: ab(enc.encode(salt)), info: ab(enc.encode(info)) }, key, 256));
}

/**
 * The one-time account's 32-byte seed from the secret of a link from before
 * (versions 1 and 2): HKDF-SHA256 (salt "gloam/starknet-claim/v1", info
 * "account"). Its keys and address come from it as any private account's do
 * (lib/starknetPrivacy/account keysFromSeed), with this salt so no other
 * account ever shares them. It names no network, so the same secret holds the
 * same address on every network.
 */
export function claimSeed(secret: Uint8Array): Promise<Uint8Array> {
  return seedFrom(secret, "gloam/starknet-claim/v1", "account");
}

/**
 * The seed of a version 3 or 4 link: salt "gloam/starknet-claim/v2",
 * info "account/<network>", as Solana's claim seeds name theirs.
 */
export function claimSeedV2(secret: Uint8Array, network: StarknetNetwork): Promise<Uint8Array> {
  return seedFrom(secret, "gloam/starknet-claim/v2", `account/${network}`);
}

/** The seed of a link's one-time account on `network`, the network it is opened on. */
export function linkAccountSeed(link: StarknetLinkKey, network: StarknetNetwork): Promise<Uint8Array> {
  return link.seed === 2 ? claimSeedV2(link.secret, network) : claimSeed(link.secret);
}

/**
 * Whether new links are made with the seed per network (versions 3 and 4).
 * Off until @gloamtrade/sdk with the version 3 reader is out: an SDK 0.12
 * reader takes a version 3 link as mistyped. Turning it on is this one line.
 */
export const WRITE_SEED_V2 = false;

/**
 * A new link's one-time account seed, and what its link and Sent link record
 * carry to say which (spread into both): the seed per network when `perNetwork`.
 */
export async function newLinkSeed(
  secret: Uint8Array,
  network: StarknetNetwork,
  perNetwork: boolean = WRITE_SEED_V2
): Promise<{ seed: Uint8Array; tag: { seed?: 2 } }> {
  return perNetwork ? { seed: await claimSeedV2(secret, network), tag: { seed: 2 } } : { seed: await claimSeed(secret), tag: {} };
}

/** A fresh secret for a new link. */
export function newClaimSecret(): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(SECRET_BYTES));
}

export const hexOf = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
export const bytesOf = (h: string): Uint8Array => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
