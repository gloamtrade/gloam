/**
 * A phrase lock for the one-time-account claim links on Solana ("#sol=",
 * lib/solanaRings/claimLink) and Starknet ("#sn=", lib/starknetPrivacy/claimLink).
 * A locked link carries its 16-byte secret sealed with a phrase the sender
 * shares apart from the link, so the link alone claims nothing. The EVM links
 * have had the same option since launch (lib/notePackage, "gloam1e.").
 *
 *  - The key: scrypt (N 2^17, r 8, p 1: OWASP's floor), memory-hard, over the
 *    phrase in its matched form (lockPhrase: the same rule as the EVM lock, so
 *    a phone's capital letter or curly apostrophe still opens it), salted with
 *    16 random bytes the link carries and the lock's context (its chain). It
 *    gives 44 bytes: an AES-256-GCM key and that key's 12-byte nonce. Every
 *    link has a fresh salt, so every link has its own key, used once.
 *  - The seal: AES-256-GCM over the secret, with a 96-bit tag and the link's
 *    head (version, network, token, amount, salt) as associated data. A wrong
 *    phrase, or a head changed on the way, fails the tag: never another secret.
 *    The tag is 96 bits (NIST SP 800-38D allows it) so a locked link stays at
 *    80 characters, which every Solana reader already takes as a link.
 *
 * The phrase is used here and nowhere else: never stored, never sent, never
 * logged. Pure (Web Crypto and noble's scrypt; no storage, no network), so
 * scripts/selftest-solana-claim-links.mts and selftest-starknet-claim-links.mts
 * hold every rule here.
 */
import { scryptAsync } from "@noble/hashes/scrypt.js";

/** Random salt bytes a locked link carries. */
export const LOCK_SALT_BYTES = 16;
/** The sealed secret a locked link carries: 16 bytes and a 12-byte tag. */
export const LOCK_SEALED_BYTES = 16 + 12;
const TAG_BITS = 96;
const SECRET_BYTES = 16;

/** scrypt's cost. Changing it is a new link version: links already sent were locked with this. */
export const LOCK_SCRYPT = { N: 2 ** 17, r: 8, p: 1 } as const;

/** Said everywhere a wrong phrase is. */
export const WRONG_PHRASE = "Wrong phrase. Check it with the person who sent the link.";

/**
 * The phrase as it is locked and unlocked: NFKC, curly quotes made straight,
 * runs of spaces made one, trimmed, lower case. The same rule as the EVM lock
 * (lib/notePackage canonicalPhrase; the self-tests hold them equal).
 */
export function lockPhrase(phrase: string): string {
  return phrase
    .normalize("NFKC")
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Whether a phrase field holds a phrase (anything once tidied). An empty field leaves the link unlocked. */
export function hasPhrase(phrase: string | null | undefined): phrase is string {
  return typeof phrase === "string" && lockPhrase(phrase).length > 0;
}

/** A fresh salt for a new locked link. */
export function newLockSalt(random: (n: number) => Uint8Array = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))): Uint8Array {
  const salt = random(LOCK_SALT_BYTES);
  if (salt.length !== LOCK_SALT_BYTES || salt.every((b) => b === 0)) throw new Error("No randomness for a locked link.");
  return salt;
}

const enc = new TextEncoder();
const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

type LockInput = {
  /** Which links this lock is for ("gloam/solana-claim-lock/v2"): a lock never opens on another chain's link. */
  context: string;
  /** The link's bytes before the sealed secret (version, network, token, amount, salt), bound to the seal. */
  head: Uint8Array;
  /** The salt, as it sits in `head`. */
  salt: Uint8Array;
  phrase: string;
};

async function lockKey(o: LockInput): Promise<{ key: CryptoKey; iv: Uint8Array }> {
  if (o.salt.length !== LOCK_SALT_BYTES) throw new Error("A lock's salt is 16 bytes.");
  const phrase = lockPhrase(o.phrase);
  if (!phrase) throw new Error("Enter the phrase.");
  const ctx = enc.encode(`${o.context}\n`);
  const salt = new Uint8Array(ctx.length + o.salt.length);
  salt.set(ctx);
  salt.set(o.salt, ctx.length);
  const out = await scryptAsync(enc.encode(phrase), salt, { ...LOCK_SCRYPT, dkLen: 44 });
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) throw new Error("This browser can't lock or open a link (no Web Crypto).");
    const key = await subtle.importKey("raw", ab(out.subarray(0, 32)), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    return { key, iv: out.slice(32, 44) };
  } finally {
    out.fill(0);
  }
}

/** The secret sealed with the phrase: LOCK_SEALED_BYTES bytes, for the link to carry after `head`. */
export async function sealSecret(o: LockInput & { secret: Uint8Array }): Promise<Uint8Array> {
  if (o.secret.length !== SECRET_BYTES) throw new Error("A claim secret is 16 bytes.");
  const { key, iv } = await lockKey(o);
  const sealed = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv: ab(iv), additionalData: ab(o.head), tagLength: TAG_BITS }, key, ab(o.secret)));
  if (sealed.length !== LOCK_SEALED_BYTES) throw new Error("This browser sealed the link the wrong length.");
  return sealed;
}

/** The secret back, or null when the phrase is wrong (or the head or the seal changed). Never throws on a wrong phrase. */
export async function openSecret(o: LockInput & { sealed: Uint8Array }): Promise<Uint8Array | null> {
  if (o.sealed.length !== LOCK_SEALED_BYTES || !hasPhrase(o.phrase)) return null;
  const { key, iv } = await lockKey(o);
  try {
    const plain = new Uint8Array(await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: ab(iv), additionalData: ab(o.head), tagLength: TAG_BITS }, key, ab(o.sealed)));
    return plain.length === SECRET_BYTES ? plain : null;
  } catch {
    return null;
  }
}
