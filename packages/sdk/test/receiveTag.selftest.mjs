/**
 * Receive tags and sealed payment notes.
 *
 * A payment note is a bearer secret, so an x402 payment carries it sealed to
 * the payee's receive tag (gloamr1.…): only the payee's key opens it. Checks the
 * seal round trip, that a different key cannot open it, that payTo must be a
 * real receive tag (refused before any proving), the explicit legacy escape
 * hatch, the gloam1. note package format, and byte compatibility with the Gloam
 * app's own receive-tag code (when this Node can load the app's TypeScript).
 *
 * Run after build:  node test/receiveTag.selftest.mjs
 */
import { existsSync } from "fs";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { dirname, join } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import {
  generateReceiveKey,
  upgradeReceiveKey,
  isOwnReceiveTag,
  receiveKeyTag,
  classicReceiveTag,
  isPostQuantumReceiveTag,
  isPostQuantumTicket,
  PQ_RECEIVE_TAG_PREFIX,
  isReceiveTag,
  assertReceiveTag,
  sealToReceiveTag,
  openSealedTicket,
  isSealedTicket,
  encodeNotePackage,
  decodeNotePackage,
  notePackageToExport,
  openGloamPaymentNote,
  buildGloamPaymentRequirements,
  buildGloamPayment,
  verifyGloamPayment,
  decodePaymentNote,
  IncrementalMerkleTreePoseidon,
  noteCommitmentPoseidon,
  noteNullifierPoseidon,
  fieldToHex,
  FIELD_PRIME,
  GLOAM_X402_SCHEME,
  GLOAM_X402_VERSION,
  GLOAM_VS_ZONE,
  SEALED_VAULT,
  RECEIVE_TAG_PREFIX,
} from "../dist/index.js";

let checks = 0;
function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exit(1);
  }
  checks++;
}
async function rejects(fn, re, msg) {
  try {
    await fn();
  } catch (e) {
    assert(!re || re.test(e.message), `${msg} (message: ${e.message})`);
    return;
  }
  assert(false, `${msg} (did not throw)`);
}
const b64url = (bytes) => Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// ── tags ──────────────────────────────────────────────────────────────────────
// Classic (P-256 only) keys first: everything below this section holds for them as it always did.
const payee = await generateReceiveKey({ postQuantum: false });
const other = await generateReceiveKey({ postQuantum: false });
assert(payee.tag.startsWith(RECEIVE_TAG_PREFIX), "tag has the gloamr1. prefix");
assert(isReceiveTag(payee.tag), "a generated tag is a receive tag");
assert(payee.privateJwk.d && payee.privateJwk.crv === "P-256", "private half is a P-256 JWK");
assert(!payee.tag.includes(payee.privateJwk.d), "the tag does not contain the private key");
for (const bad of [
  "gloam:rcpt:demo-payee",
  "gloamr1.payee-tag-for-tests",
  "gloamr1." + b64url(new Uint8Array(91).fill(7)), // right length, not a P-256 key
  "gloamr1." + payee.tag.slice(8, 60), // truncated
  "0x000000000000000000000000000000000000dEaD",
  "",
]) {
  assert(!isReceiveTag(bad), `not a receive tag: ${bad.slice(0, 30)}`);
}
await rejects(() => assertReceiveTag("gloam:rcpt:x"), /must be a Gloam receive tag \(gloamr2\.… or gloamr1/, "assertReceiveTag explains what a tag is");
// The right SPKI header and length are not enough: the key must be a point on P-256.
// A payer that trusted the header alone would move the money, then fail to seal it.
{
  const header = Buffer.from("3059301306072a8648ce3d020106082a8648ce3d03010703420004", "hex");
  const tagOf = (xy) => "gloamr1." + b64url(Buffer.concat([header, xy]));
  const P = (1n << 256n) - (1n << 224n) + (1n << 192n) + (1n << 96n) - 1n;
  const be = (n) => Buffer.from(n.toString(16).padStart(64, "0"), "hex");
  const realXY = Buffer.from(payee.tag.slice(8).replace(/-/g, "+").replace(/_/g, "/"), "base64").subarray(27);
  const x = BigInt("0x" + realXY.subarray(0, 32).toString("hex"));
  const y = BigInt("0x" + realXY.subarray(32).toString("hex"));
  assert(isReceiveTag(tagOf(Buffer.concat([be(x), be(y)]))), "the same point rebuilt is a receive tag");
  for (const [what, xy] of [
    ["0x01 bytes, off the curve", Buffer.alloc(64, 1)],
    ["y nudged by one", Buffer.concat([be(x), be((y + 1n) % P)])],
    ["x and y both zero", Buffer.alloc(64, 0)],
    ["x at the field prime", Buffer.concat([be(P), be(y)])],
  ]) {
    const bad = tagOf(xy);
    assert(!isReceiveTag(bad), `not a receive tag: ${what}`);
    await rejects(() => sealToReceiveTag("x", bad), /receive tag/, `cannot seal to ${what}`);
  }
  // Every tag isReceiveTag accepts is one WebCrypto can seal to.
  for (let i = 0; i < 8; i++) {
    const k = await generateReceiveKey();
    assert(isReceiveTag(k.tag), "a fresh tag is a receive tag");
    assert((await openSealedTicket(await sealToReceiveTag("ok", k.tag), k)) === "ok", "a fresh tag seals and opens");
  }
}

// ── seal / open ───────────────────────────────────────────────────────────────
const plain = "gloam1.hello / ünïcödé / " + "x".repeat(300);
const sealed = await sealToReceiveTag(plain, payee.tag);
assert(isSealedTicket(sealed) && sealed.startsWith("gloam2t."), "sealed ticket has the gloam2t. prefix");
assert(!sealed.includes("hello"), "sealed ticket hides the plaintext");
assert((await openSealedTicket(sealed, payee)) === plain, "payee's key opens the ticket");
assert((await openSealedTicket(sealed, payee.privateJwk)) === plain, "a bare JWK opens it too");
await rejects(() => openSealedTicket(sealed, other), /different receive tag/, "another key cannot open it");
assert((await sealToReceiveTag(plain, payee.tag)) !== sealed, "each seal is fresh (ephemeral key + iv)");
await rejects(() => sealToReceiveTag(plain, "gloam:rcpt:x"), /receive tag/, "cannot seal to a non-tag");
// The plaintext is padded to a 512-byte step, so a ticket's length does not show
// how large the amount is or how long the note is.
{
  const sealedFor = async (amountWei, note) =>
    sealToReceiveTag(encodeNotePackage({ pool: SEALED_VAULT, asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", amountWei, secret: fieldToHex(7n), commitment: fieldToHex(8n), note }), payee.tag);
  const sizes = new Set();
  for (const [w, n] of [["1", undefined], ["10000", undefined], ["100000000000", undefined], ["1", "Invoice 042"], ["25000000", "agent:42"]]) {
    const t = await sealedFor(w, n);
    sizes.add(t.length);
    const opened = await openSealedTicket(t, payee);
    assert(opened === encodeNotePackage({ pool: SEALED_VAULT, asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", amountWei: w, secret: fieldToHex(7n), commitment: fieldToHex(8n), note: n }), "a padded ticket opens to the exact package");
  }
  assert(sizes.size === 1, `small and large amounts, with or without a short note, seal to one length (got ${[...sizes].join(", ")})`);
  const largest = await sealedFor(((1n << 128n) - 1n).toString(), "\u{1F600}".repeat(20) + "x".repeat(60));
  assert(largest.length <= 1739, `the largest ticket stays within what the board and the relay take (${largest.length} bytes)`);
}
// tamper one ciphertext byte: AES-GCM rejects it
const flip = sealed.slice(0, -3) + (sealed.at(-3) === "A" ? "B" : "A") + sealed.slice(-2);
await rejects(() => openSealedTicket(flip, payee), null, "a tampered ticket does not open");

// ── post-quantum keys (gloamr2: ML-KEM-768 and P-256) ─────────────────────────
const unb64 = (s) => new Uint8Array(Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
const pq = await generateReceiveKey();
const pqOther = await generateReceiveKey();
assert(pq.tag.startsWith(PQ_RECEIVE_TAG_PREFIX) && PQ_RECEIVE_TAG_PREFIX === "gloamr2.", "a new key is post-quantum by default (gloamr2.)");
assert(pq.tag.length === 8 + 1666, `a gloamr2 tag is 1674 characters (got ${pq.tag.length})`);
assert(isReceiveTag(pq.tag) && isPostQuantumReceiveTag(pq.tag), "a gloamr2 tag is a receive tag, and a post-quantum one");
assert(!isPostQuantumReceiveTag(payee.tag), "a gloamr1 tag is not post-quantum");
assert(typeof pq.mlkemSeed === "string" && unb64(pq.mlkemSeed).length === 64, "the ML-KEM half is a 64-byte seed");
assert(!pq.tag.includes(pq.mlkemSeed) && !pq.tag.includes(pq.privateJwk.d), "the tag holds neither private half");
assert(receiveKeyTag(pq) === pq.tag, "the tag is computed from the key (P-256 point, then the ML-KEM key the seed makes)");
{
  const body = unb64(pq.tag.slice(8));
  assert(body.length === 65 + 1184 && body[0] === 4, "body: an uncompressed P-256 point (65) then the ML-KEM-768 key (1184)");
  const ek = ml_kem768.keygen(unb64(pq.mlkemSeed)).publicKey;
  assert(Buffer.from(body.subarray(65)).equals(Buffer.from(ek)), "the ML-KEM key is FIPS 203 KeyGen over the seed");
}
const pqClassic = classicReceiveTag(pq.tag);
assert(pqClassic.startsWith(RECEIVE_TAG_PREFIX) && isReceiveTag(pqClassic) && !isPostQuantumReceiveTag(pqClassic), "a gloamr2 tag has a classic gloamr1 form");
assert(pqClassic === receiveKeyTag({ privateJwk: pq.privateJwk }), "the classic form is the same P-256 key");
assert(classicReceiveTag(payee.tag) === payee.tag, "a gloamr1 tag's classic form is itself");
assert(classicReceiveTag("gloam:rcpt:x") === null, "no classic form for a non-tag");
const classicOnly = await generateReceiveKey({ postQuantum: false });
assert(classicOnly.tag.startsWith(RECEIVE_TAG_PREFIX) && classicOnly.mlkemSeed === undefined, "postQuantum: false makes a gloamr1 key");

// Seal and open.
const pqPlain = "gloam1.post-quantum / " + "y".repeat(200);
const pqSealed = await sealToReceiveTag(pqPlain, pq.tag);
assert(pqSealed.startsWith("gloam2t.") && isPostQuantumTicket(pqSealed), "sealing to a gloamr2 tag makes a post-quantum ticket");
assert(!isPostQuantumTicket(sealed), "a classic ticket is not a post-quantum one");
assert((await openSealedTicket(pqSealed, pq)) === pqPlain, "the payee's whole key opens it");
await rejects(() => openSealedTicket(pqSealed, pq.privateJwk), /no ML-KEM half/, "the P-256 half alone cannot open it");
await rejects(() => openSealedTicket(pqSealed, payee), /no ML-KEM half/, "a classic key cannot open it");
await rejects(() => openSealedTicket(pqSealed, pqOther), /different receive tag/, "another post-quantum key cannot open it");
// Each half is needed: the right P-256 key with another ML-KEM seed fails, and the right seed with another P-256 key fails.
await rejects(() => openSealedTicket(pqSealed, { ...pq, mlkemSeed: pqOther.mlkemSeed }), /different receive tag/, "the right P-256 key with the wrong ML-KEM key fails");
await rejects(() => openSealedTicket(pqSealed, { ...pq, privateJwk: pqOther.privateJwk }), /different receive tag/, "the right ML-KEM key with the wrong P-256 key fails");
assert((await sealToReceiveTag(pqPlain, pq.tag)) !== pqSealed, "each post-quantum seal is fresh");
// Tampering anywhere fails: the ephemeral point, the ML-KEM ciphertext, the AES-GCM ciphertext.
for (const [what, at] of [["ephemeral point", 10], ["ML-KEM ciphertext", 600], ["AES-GCM ciphertext", 1400], ["AES-GCM tag", -1]]) {
  const raw = unb64(pqSealed.slice(8));
  const i = at < 0 ? raw.length + at : at;
  assert(i < raw.length, `${what} is inside the ticket`);
  raw[i] ^= 0x01;
  await rejects(() => openSealedTicket("gloam2t." + b64url(raw), pq), null, `a ticket with its ${what} changed does not open`);
}
// The same key opens payments sent to its classic form.
const toClassicForm = await sealToReceiveTag("classic form", pqClassic);
assert(!isPostQuantumTicket(toClassicForm), "sealing to the classic form makes a classic ticket");
assert((await openSealedTicket(toClassicForm, pq)) === "classic form", "a post-quantum key opens payments to its classic form");
assert((await openSealedTicket(toClassicForm, pq.privateJwk)) === "classic form", "so does its P-256 half alone");
// A reader that knows only classic tickets reads the first two bytes as a key length
// (0xff02 = 65282), longer than any ticket: it refuses the ticket instead of misreading it.
{
  const raw = unb64(pqSealed.slice(8));
  assert(((raw[0] << 8) | raw[1]) > raw.length, "an older reader sees a key length past the end and refuses the ticket");
}
// The layout and key schedule exactly as documented, rebuilt here from FIPS 203 and WebCrypto.
{
  const raw = unb64(pqSealed.slice(8));
  assert(raw[0] === 0xff && raw[1] === 0x02, "marker 0xff 0x02");
  const ephem = raw.subarray(2, 67), ct = raw.subarray(67, 67 + 1088), iv = raw.subarray(1155, 1167), cipher = raw.subarray(1167);
  const ssK = ml_kem768.decapsulate(ct, ml_kem768.keygen(unb64(pq.mlkemSeed)).secretKey);
  const ECDH_ = { name: "ECDH", namedCurve: "P-256" };
  const priv = await crypto.subtle.importKey("jwk", pq.privateJwk, ECDH_, false, ["deriveBits"]);
  const ssE = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", ephem, ECDH_, false, []) }, priv, 256));
  const payeePoint = unb64(pq.tag.slice(8)).subarray(0, 65);
  const ctHash = new Uint8Array(await crypto.subtle.digest("SHA-256", ct));
  const info = Buffer.concat([Buffer.from("gloam-pay-to-tag-v2"), ephem, payeePoint, ctHash]);
  const base = await crypto.subtle.importKey("raw", Buffer.concat([ssK, ssE]), "HKDF", false, ["deriveKey"]);
  const aes = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const opened = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, aes, cipher)).trimEnd();
  assert(opened === pqPlain, "HKDF-SHA256(ML-KEM secret | ECDH secret, info v2 | ephemeral | payee point | SHA-256(ciphertext)) opens it");
}
// Padded to the same steps as a classic ticket; the largest fits the board and the relay.
{
  const sealedFor = async (amountWei, note) =>
    sealToReceiveTag(encodeNotePackage({ pool: SEALED_VAULT, asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", amountWei, secret: fieldToHex(7n), commitment: fieldToHex(8n), note }), pq.tag);
  const sizes = new Set();
  for (const [w, n] of [["1", undefined], ["100000000000", undefined], ["25000000", "agent:42"]]) sizes.add((await sealedFor(w, n)).length);
  assert(sizes.size === 1, `post-quantum tickets for small and large amounts are one length (got ${[...sizes].join(", ")})`);
  const largest = await sealedFor(((1n << 128n) - 1n).toString(), "\u{1F600}".repeat(20) + "x".repeat(60));
  assert(largest.length <= 3155, `the largest post-quantum ticket is at most 3155 bytes (${largest.length})`);
  assert((await openSealedTicket(largest, pq)).startsWith("gloam1."), "and opens");
}
// Tags that look right but are not.
{
  const body = unb64(pq.tag.slice(8));
  const tagOf = (bytes) => "gloamr2." + b64url(bytes);
  const variant = (f) => {
    const b = Uint8Array.from(body);
    f(b);
    return b;
  };
  assert(isReceiveTag(tagOf(body)), "the same bytes rebuilt are a tag");
  for (const [what, bad] of [
    ["a point with prefix 0x02", tagOf(variant((b) => (b[0] = 2)))],
    ["a point off the curve", tagOf(variant((b) => (b[64] ^= 1)))],
    ["an ML-KEM coefficient at q or above (the FIPS 203 modulus check)", tagOf(variant((b) => ((b[65] = 0xff), (b[66] |= 0x0f))))],
    ["a cut ML-KEM key", tagOf(body.subarray(0, 1200))],
    ["one byte too many", tagOf(Buffer.concat([body, Buffer.of(0)]))],
    ["a classic body under gloamr2.", "gloamr2." + payee.tag.slice(8)],
    ["a post-quantum body under gloamr1.", "gloamr1." + pq.tag.slice(8)],
    ["characters outside base64url", pq.tag.slice(0, 40) + "+" + pq.tag.slice(41)],
  ]) {
    assert(!isReceiveTag(bad), `not a receive tag: ${what}`);
    await rejects(() => sealToReceiveTag("x", bad), /must be a Gloam receive tag/, `cannot seal to ${what}`);
  }
}
// Upgrading a classic key keeps its P-256 key, so its old tag keeps working.
{
  const old = await generateReceiveKey({ postQuantum: false });
  const before = await sealToReceiveTag("sent before the upgrade", old.tag);
  const up = upgradeReceiveKey(old);
  assert(up.tag.startsWith("gloamr2.") && up.mlkemSeed && up.privateJwk === old.privateJwk, "the upgrade adds an ML-KEM half to the same P-256 key");
  assert(classicReceiveTag(up.tag) === old.tag, "the upgraded tag's classic form is the old tag");
  assert((await openSealedTicket(before, up)) === "sent before the upgrade", "payments sent to the old tag still open");
  assert((await openSealedTicket(await sealToReceiveTag("after", up.tag), up)) === "after", "payments to the new tag open");
  assert(upgradeReceiveKey(up).mlkemSeed === up.mlkemSeed && upgradeReceiveKey(up).tag === up.tag, "upgrading twice changes nothing");
  assert(upgradeReceiveKey(old).mlkemSeed !== up.mlkemSeed, "each upgrade draws a fresh seed");
  assert(isOwnReceiveTag(up.tag, up) && isOwnReceiveTag(`  ${up.tag} `, up), "a key's own tag is its own");
  assert(isOwnReceiveTag(old.tag, up), "the old gloamr1 tag of the same P-256 key opens with the upgraded key");
  assert(!isOwnReceiveTag(upgradeReceiveKey(old).tag, up), "another gloamr2 tag on the same P-256 key is not this key's");
  assert(isOwnReceiveTag(up.tag, old) === false, "a classic key does not own a post-quantum tag");
  assert(!isOwnReceiveTag(old.tag, { tag: "" }) && !isOwnReceiveTag("", up) && !isOwnReceiveTag("gloamr1.x", up), "empty or broken tags are no one's");
}
// A bad seed is refused plainly.
await rejects(() => openSealedTicket(pqSealed, { ...pq, mlkemSeed: "short" }), /64-byte/, "a seed that is not 64 bytes is refused");

// ── note package format (same bytes as the app) ───────────────────────────────
const STABLE = "0x00000000000000000000000000000000000000ee";
const pkg = { pool: SEALED_VAULT, asset: STABLE, amountWei: "250", secret: fieldToHex(99n), commitment: fieldToHex(await noteCommitmentPoseidon(99n, 250n, STABLE)) };
const expected =
  "gloam1." +
  b64url(Buffer.from(JSON.stringify({ v: 1, t: "gloam-private-note", s: "poseidon", p: pkg.pool, a: pkg.asset, w: pkg.amountWei, k: pkg.secret, c: pkg.commitment })));
assert(encodeNotePackage(pkg) === expected, "gloam1. package is byte-identical to the app's compact form");
const back = decodeNotePackage(expected);
assert(back.secret === pkg.secret && back.amountWei === "250" && back.pool === SEALED_VAULT, "gloam1. package decodes");
// The app may add a private note under "n"; it must not break decoding.
const withNote = "gloam1." + b64url(Buffer.from(JSON.stringify({ v: 1, t: "gloam-private-note", s: "poseidon", p: pkg.pool, a: pkg.asset, w: "250", k: pkg.secret, c: pkg.commitment, n: "Invoice 042" })));
assert(decodeNotePackage(withNote).secret === pkg.secret, "a package with the app's optional note still decodes");
const exp = await notePackageToExport(back);
assert(exp.nullifier === fieldToHex(await noteNullifierPoseidon(99n, BigInt(pkg.commitment))), "export derives the nullifier");
// A package names its chain (the vault and ETH have one address on every chain): the same
// key and place as the app's codes, read back, and absent from an older package.
const named = encodeNotePackage({ ...pkg, chainId: 84532 });
const namedExpected =
  "gloam1." +
  b64url(Buffer.from(JSON.stringify({ v: 1, t: "gloam-private-note", s: "poseidon", p: pkg.pool, a: pkg.asset, w: pkg.amountWei, k: pkg.secret, c: pkg.commitment, ch: 84532 })));
assert(named === namedExpected, "a package with its chain is byte-identical to the app's (ch after c, before n)");
assert(decodeNotePackage(named).chainId === 84532, "the chain reads back");
assert((await notePackageToExport(decodeNotePackage(named))).chainId === 84532, "and travels with the opened note");
assert(decodeNotePackage(expected).chainId === undefined, "an older package names no chain");

// Only canonical fields decode. Poseidon reads its inputs mod p, so a package
// claiming 250 + p (or secret + p) opens the same commitment as the real one.
const rawPack = (over) => "gloam1." + b64url(Buffer.from(JSON.stringify({ v: 1, t: "gloam-private-note", s: "poseidon", p: pkg.pool, a: pkg.asset, w: "250", k: pkg.secret, c: pkg.commitment, ...over })));
for (const [over, why] of [
  [{ w: (250n + FIELD_PRIME).toString() }, "an amount of real + p"],
  [{ w: (1n << 128n).toString() }, "an amount of 2^128 (the circuits' range check)"],
  [{ w: "0x10" }, "an amount in hex"],
  [{ w: "-1" }, "a negative amount"],
  [{ k: fieldToHex(99n + FIELD_PRIME) }, "a secret of real + p"],
  [{ k: "0x" + "0".repeat(65) + "1" }, "a secret longer than 32 bytes"],
  [{ c: fieldToHex(BigInt(pkg.commitment) + FIELD_PRIME) }, "a commitment of real + p"],
  [{ a: "0x" + (BigInt(STABLE) + FIELD_PRIME).toString(16) }, "an asset of real + p"],
  [{ a: "not-hex" }, "an asset that is not an address"],
]) {
  await rejects(async () => decodeNotePackage(rawPack(over)), /Not a valid Gloam note package/, `decode refuses ${why}`);
}
assert(decodeNotePackage(rawPack({ w: ((1n << 128n) - 1n).toString() })).amountWei === ((1n << 128n) - 1n).toString(), "the largest amount the circuits take still decodes");

// ── x402: payTo must be a receive tag ─────────────────────────────────────────
const SECRET = 4242n, NOTE_AMOUNT = 1000n, PRICE = 400n;
const tree = new IncrementalMerkleTreePoseidon();
await tree.insert(await noteCommitmentPoseidon(SECRET, NOTE_AMOUNT, STABLE));
const path = await tree.path(0);
await rejects(
  async () => buildGloamPaymentRequirements({ amountWei: PRICE, asset: STABLE, payTo: "gloam:rcpt:demo", resource: "r" }),
  /payTo must be a Gloam receive tag/,
  "requirements refuse a payTo that is not a receive tag"
);
// A requirements object from an older server, built by hand with a non-tag payTo.
const legacyReq = {
  x402Version: GLOAM_X402_VERSION, scheme: GLOAM_X402_SCHEME, network: 46630, maxAmountRequired: PRICE.toString(),
  asset: STABLE, assetSymbol: "USD", payTo: "gloam:rcpt:demo", resource: "r", description: "d",
  poolAddress: SEALED_VAULT, maxTimeoutSeconds: 120, privacy: GLOAM_VS_ZONE,
};
let proved = 0;
const countingProve = async () => (proved++, { proofBytes: "0xdeadbeef" });
await rejects(
  () => buildGloamPayment({ requirements: legacyReq, senderSecretHex: fieldToHex(SECRET), senderNoteAmountWei: NOTE_AMOUNT, path, prove: countingProve }),
  /requirements\.payTo must be a Gloam receive tag/,
  "the payer refuses a payTo that is not a receive tag"
);
assert(proved === 0, "refused before any proving");
// The right header and length, but a point off P-256 (one bit of y flipped): it
// used to pass as a tag and only fail at the seal ("Invalid keyData"), after the
// proof. Now it is no tag at all, and nothing is proven for it.
const spki = Buffer.from(payee.tag.slice(RECEIVE_TAG_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/"), "base64");
spki[90] ^= 1;
const offCurve = RECEIVE_TAG_PREFIX + b64url(spki);
assert(offCurve.length === payee.tag.length && offCurve !== payee.tag, "the off-curve tag has a real tag's shape");
assert(!isReceiveTag(offCurve), "a tag whose key is off the curve is not a receive tag");
await rejects(() => sealToReceiveTag("x", offCurve), /must be a Gloam receive tag/, "sealing to it is refused plainly, not with a WebCrypto DataError");
await rejects(
  async () => buildGloamPaymentRequirements({ amountWei: PRICE, asset: STABLE, payTo: offCurve, resource: "r" }),
  /payTo must be a Gloam receive tag/,
  "requirements refuse an off-curve payTo"
);
await rejects(
  () => buildGloamPayment({ requirements: { ...legacyReq, payTo: offCurve }, senderSecretHex: fieldToHex(SECRET), senderNoteAmountWei: NOTE_AMOUNT, path, prove: countingProve }),
  /requirements\.payTo must be a Gloam receive tag/,
  "the payer refuses an off-curve payTo"
);
assert(proved === 0, "nothing proven for an off-curve payTo");
// The explicit legacy escape hatch: plain note in the header (unsafe, documented).
const legacy = await buildGloamPayment({ requirements: legacyReq, senderSecretHex: fieldToHex(SECRET), senderNoteAmountWei: NOTE_AMOUNT, path, prove: countingProve, legacyUnsealed: true });
assert(legacy.sealed === false && legacy.payload.payload.paymentNote.startsWith("gloamnote1:"), "legacyUnsealed sends a plain note");
assert(decodePaymentNote(legacy.payload.payload.paymentNote).secret === legacy.paymentNote.secret, "plain note is readable by anyone (why it is unsafe)");
const vLegacy = verifyGloamPayment({ requirements: legacyReq, payload: legacy.payload });
assert(vLegacy.ok === true && vLegacy.sealed === false && vLegacy.final === false, "a plain note still verifies, never final");
// Sealed payment: only the payee opens it, and the header never carries the secret.
const req = buildGloamPaymentRequirements({ amountWei: PRICE, asset: STABLE, assetSymbol: "USD", payTo: payee.tag, resource: "r" });
const built = await buildGloamPayment({ requirements: req, senderSecretHex: fieldToHex(SECRET), senderNoteAmountWei: NOTE_AMOUNT, path, prove: countingProve });
const secretHex = built.paymentNote.secret.slice(2).toLowerCase();
assert(!built.header.toLowerCase().includes(secretHex), "header does not contain the payment note secret");
assert(!JSON.stringify(built.payload, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).toLowerCase().includes(secretHex), "payload does not contain the payment note secret");
await rejects(() => openGloamPaymentNote(built.payload.payload.paymentNote), /sealed/, "a sealed note needs the receive key");
await rejects(() => openGloamPaymentNote(built.payload.payload.paymentNote, other), /different receive tag/, "someone else's key cannot open the payment");
const opened = await openGloamPaymentNote(built.payload.payload.paymentNote, payee);
assert(opened.secret === built.paymentNote.secret && opened.nullifier === built.paymentNote.nullifier, "payee opens the exact payment note");
assert(opened.pool === SEALED_VAULT, "opened note names its pool");
// To a post-quantum payee: the note is sealed with ML-KEM and P-256, and only the whole key opens it.
{
  const pqReq = buildGloamPaymentRequirements({ amountWei: PRICE, asset: STABLE, assetSymbol: "USD", payTo: pq.tag, resource: "r" });
  const pqBuilt = await buildGloamPayment({ requirements: pqReq, senderSecretHex: fieldToHex(SECRET), senderNoteAmountWei: NOTE_AMOUNT, path, prove: countingProve });
  const note = pqBuilt.payload.payload.paymentNote;
  assert(isPostQuantumTicket(note), "an x402 payment to a gloamr2 payTo carries a post-quantum ticket");
  assert(!pqBuilt.header.toLowerCase().includes(pqBuilt.paymentNote.secret.slice(2).toLowerCase()), "and the header does not hold the secret");
  await rejects(() => openGloamPaymentNote(note, pq.privateJwk), /no ML-KEM half/, "the P-256 half alone cannot open it");
  const pqOpened = await openGloamPaymentNote(note, pq);
  assert(pqOpened.secret === pqBuilt.paymentNote.secret, "the payee's whole key opens the exact note");
}

// ── byte compatibility with the app's receiveTag.ts ───────────────────────────
// Node 22.6+ can load the app's TypeScript directly (type stripping). On older
// Node this part is skipped; the format checks above still ran.
let appChecked = false;
const appFile = join(dirname(fileURLToPath(import.meta.url)), "../../../app/src/lib/receiveTag.ts");
if (existsSync(appFile)) {
  let app = null;
  try {
    process.removeAllListeners("warning"); // Node notes it is reparsing the app file as ESM
    app = await import(pathToFileURL(appFile).href);
  } catch {
    app = null;
  }
  if (app?.encryptTicketForTag) {
    const store = new Map();
    globalThis.window = globalThis;
    globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
    // The app's browser identity, holding the SDK-generated key.
    store.set("gloam.receive.identity.v1", JSON.stringify({ v: 1, createdAt: 1, privateJwk: payee.privateJwk, publicSpkiB64: payee.tag.slice(RECEIVE_TAG_PREFIX.length) }));
    assert((await app.getOrCreateReceiveIdentity()).tag === payee.tag, "app reads the same tag from the same key");
    assert((await app.decryptTicketWithLocalTag(sealed)).trimEnd() === plain, "the app opens a ticket the SDK sealed");
    assert((await app.decryptTicketWithLocalTag(built.payload.payload.paymentNote)).startsWith("gloam1."), "the app opens an x402 payment note as a gloam1. package");
    const fromApp = await app.encryptTicketForTag(plain, payee.tag);
    assert((await openSealedTicket(fromApp, payee)) === plain, "the SDK opens a ticket the app sealed");
    store.clear();
    const appTag = (await app.getOrCreateReceiveIdentity()).tag;
    assert(isReceiveTag(appTag), "a tag the app generates passes the SDK's receive-tag check");
    appChecked = true;
  }
}

console.log(`receiveTag.selftest: ok (${checks} assertions${appChecked ? ", app byte-compat checked" : ", app byte-compat skipped on this Node"})`);
