/**
 * Self-test: receive keys sealed at rest (lib/receiveTag on lib/noteVault).
 *
 * Runs the app's own storage code with an in-memory localStorage and
 * IndexedDB. Covers: a new key is sealed, never stored as plain JSON; keys an
 * earlier version stored as plain JSON keep working and are sealed on first
 * read; rotation keeps old keys opening; the recovery export and import still
 * round-trip; concurrent first use makes one address, not several; a value
 * that will not open is set aside, not destroyed; and turning a passkey on
 * reseals the keys with the notes. A padded sealed ticket (L-2) opens to the
 * same payment in the app and in the SDK, which both trim the padding.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-receive-keys.mts
 */
import assert from "node:assert/strict";
import { countEvents, localStorage } from "./browser-shim.mjs";

const rt = await import("../src/lib/receiveTag");
const vault = await import("../src/lib/noteVault");
const { b64url, randomBytes } = await import("../src/lib/passkeyWrap");

const ID_KEY = "gloam.receive.identity.v1";
const PREV_KEY = "gloam.receive.identity.prev.v1";

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

/** No private key material anywhere in localStorage, in any form a reader could use. */
function assertNoPlainKeys() {
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)!;
    const v = localStorage.getItem(k) ?? "";
    if (k.endsWith(".unreadable")) continue;
    assert.ok(!/privateJwk|"d"\s*:/.test(v), `plain key material under ${k}`);
  }
}

/** A key as an earlier version stored it: plain JSON, private half included. */
async function legacyIdentity() {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  return {
    v: 1 as const,
    createdAt: Date.now() - 86_400_000,
    privateJwk: await crypto.subtle.exportKey("jwk", pair.privateKey),
    publicSpkiB64: b64url(spki),
  };
}

function clearReceiveSlots() {
  for (const k of [ID_KEY, PREV_KEY, `${ID_KEY}.unreadable`, `${PREV_KEY}.unreadable`]) localStorage.removeItem(k);
}

await test("a new receive key is sealed, never plain JSON", async () => {
  clearReceiveSlots();
  const events = countEvents(rt.RECEIVE_IDENTITY_EVENT);
  const a = await rt.getOrCreateReceiveIdentity();
  assert.ok(a.tag.startsWith("gloamr1."));
  assert.ok(vault.isSealedValue(localStorage.getItem(ID_KEY)), "stored sealed");
  assertNoPlainKeys();
  const b = await rt.getOrCreateReceiveIdentity();
  assert.equal(b.tag, a.tag, "sticky");
  assert.equal(events(), 1, "recovery hears about the new key once");
});

await test("plain JSON keys from an earlier version keep working and get sealed", async () => {
  clearReceiveSlots();
  const cur = await legacyIdentity();
  const old = await legacyIdentity();
  localStorage.setItem(ID_KEY, JSON.stringify(cur));
  localStorage.setItem(PREV_KEY, JSON.stringify([old]));
  // A payment sent to each before the upgrade.
  const toCur = await rt.encryptTicketForTag("gloam1.to-current", `gloamr1.${cur.publicSpkiB64}`);
  const toOld = await rt.encryptTicketForTag("gloam1.to-old", `gloamr1.${old.publicSpkiB64}`);

  const id = await rt.getOrCreateReceiveIdentity();
  assert.equal(id.tag, `gloamr1.${cur.publicSpkiB64}`, "same address, not a new one");
  assert.equal(id.createdAt, cur.createdAt);
  assert.ok(vault.isSealedValue(localStorage.getItem(ID_KEY)), "current sealed");
  assert.ok(vault.isSealedValue(localStorage.getItem(PREV_KEY)), "earlier keys sealed");
  assertNoPlainKeys();
  assert.equal(await rt.decryptTicketWithLocalTag(toCur), "gloam1.to-current");
  assert.equal(await rt.decryptTicketWithLocalTag(toOld), "gloam1.to-old");
  const exported = await rt.exportReceiveKeys();
  assert.equal(exported.current?.publicSpkiB64, cur.publicSpkiB64);
  assert.deepEqual(exported.previous.map((p) => p.publicSpkiB64), [old.publicSpkiB64]);
});

await test("rotating keeps payments to the old address opening", async () => {
  const before = await rt.getOrCreateReceiveIdentity();
  const toBefore = await rt.encryptTicketForTag("gloam1.before", before.tag);
  const after = await rt.rotateReceiveIdentity();
  assert.notEqual(after.tag, before.tag);
  assert.equal((await rt.getOrCreateReceiveIdentity()).tag, after.tag);
  assert.equal(await rt.decryptTicketWithLocalTag(toBefore), "gloam1.before");
  assert.equal(await rt.decryptTicketWithLocalTag(await rt.encryptTicketForTag("gloam1.after", after.tag)), "gloam1.after");
  const { previous } = await rt.exportReceiveKeys();
  assert.ok(previous.some((p) => `gloamr1.${p.publicSpkiB64}` === before.tag));
  assertNoPlainKeys();
});

await test("recovery export and import still round-trip", async () => {
  const backup = JSON.parse(JSON.stringify(await rt.exportReceiveKeys()));
  const tag = (await rt.getOrCreateReceiveIdentity()).tag;
  const ticket = await rt.encryptTicketForTag("gloam1.restored", tag);
  const olderTicket = await rt.encryptTicketForTag(
    "gloam1.restored-older",
    `gloamr1.${backup.previous[0].publicSpkiB64}`
  );
  // A browser that lost its keys, restoring from the backup.
  clearReceiveSlots();
  const fresh = await rt.getOrCreateReceiveIdentity();
  assert.notEqual(fresh.tag, tag);
  await rt.importReceiveKeys(backup);
  assert.equal((await rt.getOrCreateReceiveIdentity()).tag, tag, "the backup's address is current again");
  assert.equal(await rt.decryptTicketWithLocalTag(ticket), "gloam1.restored");
  assert.equal(await rt.decryptTicketWithLocalTag(olderTicket), "gloam1.restored-older");
  const after = await rt.exportReceiveKeys();
  assert.ok(after.previous.some((p) => `gloamr1.${p.publicSpkiB64}` === fresh.tag), "the interim key is kept too");
  assertNoPlainKeys();
});

await test("first use from several places at once makes one address", async () => {
  clearReceiveSlots();
  const tags = await Promise.all(Array.from({ length: 5 }, () => rt.getOrCreateReceiveIdentity()));
  assert.equal(new Set(tags.map((t) => t.tag)).size, 1);
});

await test("a value that will not open is set aside, not destroyed", async () => {
  clearReceiveSlots();
  const damaged = "gloamenc1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  localStorage.setItem(ID_KEY, damaged);
  const id = await rt.getOrCreateReceiveIdentity();
  assert.ok(id.tag.startsWith("gloamr1."));
  assert.deepEqual(JSON.parse(localStorage.getItem(`${ID_KEY}.unreadable`)!), [damaged]);
  await rt.getOrCreateReceiveIdentity();
  assert.equal(JSON.parse(localStorage.getItem(`${ID_KEY}.unreadable`)!).length, 1, "kept once");
});

await test("turning a passkey on reseals the receive keys with the notes", async () => {
  clearReceiveSlots();
  const id = await rt.getOrCreateReceiveIdentity();
  const ticket = await rt.encryptTicketForTag("gloam1.passkey", id.tag);
  const sealedBefore = localStorage.getItem(ID_KEY);
  const prf = randomBytes(32);
  await vault.protectVaultWithPrf({
    credentialId: b64url(randomBytes(16)),
    rpId: "gloam.trade",
    prfSalt: randomBytes(32),
    prfOutput: prf,
  });
  const sealedAfter = localStorage.getItem(ID_KEY);
  assert.ok(vault.isSealedValue(sealedAfter));
  assert.notEqual(sealedAfter, sealedBefore, "resealed under the passkey's data key");
  assert.equal((await rt.getOrCreateReceiveIdentity()).tag, id.tag, "same address");
  assert.equal(await rt.decryptTicketWithLocalTag(ticket), "gloam1.passkey");
  await vault.removeVaultPasskey(prf);
  assert.equal((await rt.getOrCreateReceiveIdentity()).tag, id.tag);
  assertNoPlainKeys();
});

await test("a padded sealed ticket opens to the same payment in the app and in the SDK", async () => {
  const { buildNotePackage, decodeNotePackage, encodeNotePackage } = await import("../src/lib/notePackage");
  const sdk = await import("@gloamtrade/sdk");
  clearReceiveSlots();
  const id = await rt.getOrCreateReceiveIdentity();
  const pack = buildNotePackage({
    pool: "0x39e28cDe55caB798874746aC52Cb4B5Cc99a0194",
    asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    amountWei: "100000000",
    secret: ("0x" + "1f".repeat(32)) as `0x${string}`,
    commitment: ("0x" + "2e".repeat(32)) as `0x${string}`,
    note: "rent",
  });
  const code = encodeNotePackage(pack);
  const sealed = await rt.encryptTicketForTag(code, id.tag);
  assert.equal(await rt.decryptTicketWithLocalTag(sealed), code);
  const inApp = await decodeNotePackage(sealed, undefined, { tryTagDecrypt: true });
  assert.deepEqual([inApp.amountWei, inApp.secret, inApp.commitment, inApp.note], [pack.amountWei, pack.secret, pack.commitment, "rent"]);
  // the SDK opens it to the code, with the padding already off
  const { current } = await rt.exportReceiveKeys();
  const opened = await sdk.openSealedTicket(sealed, current!.privateJwk);
  assert.equal(opened, code);
  const inSdk = sdk.decodeNotePackage(opened);
  assert.deepEqual([inSdk.amountWei, inSdk.secret, inSdk.commitment, inSdk.note], [pack.amountWei, pack.secret, pack.commitment, "rent"]);
  // what a reader gets straight out of AES-GCM: the code, then spaces up to the step
  const raw = code.padEnd(512, " ");
  assert.equal((await decodeNotePackage(raw)).commitment, pack.commitment, "the app's decoder trims it");
  assert.equal(sdk.decodeNotePackage(raw).commitment, pack.commitment, "and so does the SDK's");
});

// ---------------------------------------------------------------- post-quantum (gloamr2)

const PQ = "NEXT_PUBLIC_PQ_ADDRESSES";
const pqOn = () => (process.env[PQ] = "1");
const pqOff = () => delete process.env[PQ];

await test("post-quantum on: a key upgrades in place, and its gloamr1 address keeps opening", async () => {
  const sdk = await import("@gloamtrade/sdk");
  pqOff();
  clearReceiveSlots();
  const before = await rt.getOrCreateReceiveIdentity();
  assert.ok(before.tag.startsWith("gloamr1."), "off: a classic address");
  const toOld = await rt.encryptTicketForTag("gloam1.to-the-old-address", before.tag);
  pqOn();
  const events = countEvents(rt.RECEIVE_IDENTITY_EVENT);
  const after = await rt.getOrCreateReceiveIdentity();
  assert.ok(after.tag.startsWith("gloamr2.") && rt.isPostQuantumAddress(after.tag), "on: the address is post-quantum");
  assert.equal(rt.classicAddress(after.tag), before.tag, "the same P-256 key: its gloamr1 form is the old address");
  assert.equal(after.createdAt, before.createdAt, "the same key, upgraded, not a new one");
  assert.equal(events(), 1, "recovery hears about the upgrade, so the backup carries the ML-KEM half");
  assert.equal((await rt.getOrCreateReceiveIdentity()).tag, after.tag, "sticky: one ML-KEM half, not one per call");
  assert.equal(events(), 1);
  assert.equal(await rt.decryptTicketWithLocalTag(toOld), "gloam1.to-the-old-address", "payments to the old address still open");
  const toNew = await rt.encryptTicketForTag("gloam1.to-the-new-address", after.tag);
  assert.ok(sdk.isPostQuantumTicket(toNew), "a payment to it is sealed post-quantum");
  assert.equal(await rt.decryptTicketWithLocalTag(toNew), "gloam1.to-the-new-address");
  const { current } = await rt.exportReceiveKeys();
  assert.ok(current?.mlkemSeed, "the ML-KEM half is stored with the key");
  assert.ok(vault.isSealedValue(localStorage.getItem(ID_KEY)), "and sealed at rest with it");
  assert.equal(await sdk.openSealedTicket(toNew, { tag: after.tag, privateJwk: current!.privateJwk as never, mlkemSeed: current!.mlkemSeed }), "gloam1.to-the-new-address", "the SDK opens it with the same key");
  await assert.rejects(sdk.openSealedTicket(toNew, current!.privateJwk as never), /no ML-KEM half/, "the P-256 half alone cannot");
  assertNoPlainKeys();
});

await test("post-quantum on: a new key is post-quantum from the start, and rotation keeps both kinds opening", async () => {
  pqOn();
  clearReceiveSlots();
  const a = await rt.getOrCreateReceiveIdentity();
  assert.ok(a.tag.startsWith("gloamr2."));
  const toA = await rt.encryptTicketForTag("gloam1.a", a.tag);
  const toAClassic = await rt.encryptTicketForTag("gloam1.a-classic", rt.classicAddress(a.tag)!);
  const b = await rt.rotateReceiveIdentity();
  assert.ok(b.tag.startsWith("gloamr2.") && b.tag !== a.tag);
  assert.equal(await rt.decryptTicketWithLocalTag(toA), "gloam1.a");
  assert.equal(await rt.decryptTicketWithLocalTag(toAClassic), "gloam1.a-classic");
  assert.equal(await rt.decryptTicketWithLocalTag(await rt.encryptTicketForTag("gloam1.b", b.tag)), "gloam1.b");
});

await test("post-quantum: a restore from the backup opens post-quantum payments", async () => {
  pqOn();
  clearReceiveSlots();
  const id = await rt.getOrCreateReceiveIdentity();
  const ticket = await rt.encryptTicketForTag("gloam1.restore-pq", id.tag);
  const backup = JSON.parse(JSON.stringify(await rt.exportReceiveKeys()));
  clearReceiveSlots();
  await rt.getOrCreateReceiveIdentity();
  await rt.importReceiveKeys(backup);
  assert.equal((await rt.getOrCreateReceiveIdentity()).tag, id.tag, "the backup's post-quantum address is current again");
  assert.equal(await rt.decryptTicketWithLocalTag(ticket), "gloam1.restore-pq");
});

await test("post-quantum: two devices that upgraded apart open both addresses once they swap backups", async () => {
  // One key on two devices, from a backup made before the upgrade.
  pqOff();
  clearReceiveSlots();
  const classic = await rt.getOrCreateReceiveIdentity();
  const preUpgrade = JSON.parse(JSON.stringify(await rt.exportReceiveKeys()));
  // Device A upgrades first.
  pqOn();
  const a = await rt.getOrCreateReceiveIdentity();
  const toA = await rt.encryptTicketForTag("gloam1.paid-on-a", a.tag);
  const backupA = JSON.parse(JSON.stringify(await rt.exportReceiveKeys()));
  // Device B restored the old backup and upgraded before it saw A's.
  clearReceiveSlots();
  pqOff();
  await rt.getOrCreateReceiveIdentity();
  await rt.importReceiveKeys(preUpgrade);
  assert.equal((await rt.getOrCreateReceiveIdentity()).tag, classic.tag);
  pqOn();
  const b = await rt.getOrCreateReceiveIdentity();
  assert.ok(b.tag.startsWith("gloamr2.") && b.tag !== a.tag, "B drew its own ML-KEM half");
  assert.equal(rt.classicAddress(b.tag), rt.classicAddress(a.tag), "on the same P-256 key");
  await assert.rejects(rt.decryptTicketWithLocalTag(toA), /encrypted for someone else/, "B cannot open A's yet");
  // B takes in A's backup (recovery's absorb): B keeps its address and gains A's ML-KEM half.
  await rt.importReceiveKeys({ current: null, previous: [backupA.current, ...backupA.previous] });
  assert.equal((await rt.getOrCreateReceiveIdentity()).tag, b.tag, "B keeps its address");
  assert.equal(await rt.decryptTicketWithLocalTag(toA), "gloam1.paid-on-a", "and opens what was paid to A's");
  const backupB = await rt.exportReceiveKeys();
  const heldB = new Set(rt.receiveKeyIds([backupB.current, ...backupB.previous], true));
  assert.ok(rt.receiveKeyIds([backupA.current, ...backupA.previous]).every((k) => heldB.has(k)), "B's backup holds every key A's did");
  assert.ok(rt.receiveKeyIds([preUpgrade.current]).every((k) => heldB.has(k)), "and the key from before the upgrade");
  const onShared = [backupB.current, ...backupB.previous].filter((k) => k?.publicSpkiB64 === backupA.current.publicSpkiB64);
  assert.equal(onShared.length, 2, "two ML-KEM halves on the shared P-256 key, and no P-256-only copy of it");
  assert.ok(onShared.every((k) => k?.mlkemSeed));
});

await test("post-quantum: a device that reads the backup before it upgrades takes the same ML-KEM half", async () => {
  pqOff();
  clearReceiveSlots();
  await rt.getOrCreateReceiveIdentity();
  const preUpgrade = JSON.parse(JSON.stringify(await rt.exportReceiveKeys()));
  pqOn();
  const a = await rt.getOrCreateReceiveIdentity();
  const backupA = JSON.parse(JSON.stringify(await rt.exportReceiveKeys()));
  for (const how of ["restore", "absorb"] as const) {
    clearReceiveSlots();
    pqOff();
    await rt.getOrCreateReceiveIdentity();
    await rt.importReceiveKeys(preUpgrade);
    await rt.importReceiveKeys(how === "restore" ? backupA : { current: null, previous: [backupA.current] });
    pqOn();
    assert.equal((await rt.getOrCreateReceiveIdentity()).tag, a.tag, `${how}: one post-quantum address for both devices`);
    const left = (await rt.exportReceiveKeys()).previous.filter((k) => k.publicSpkiB64 === backupA.current.publicSpkiB64);
    assert.equal(left.length, 0, `${how}: no second copy of the shared key left among the earlier ones`);
  }
});

await test("post-quantum off again: the address shows as gloamr1, and post-quantum payments still open", async () => {
  pqOn();
  clearReceiveSlots();
  const on = await rt.getOrCreateReceiveIdentity();
  const ticket = await rt.encryptTicketForTag("gloam1.still-opens", on.tag);
  pqOff();
  const off = await rt.getOrCreateReceiveIdentity();
  assert.equal(off.tag, rt.classicAddress(on.tag));
  assert.equal(await rt.decryptTicketWithLocalTag(ticket), "gloam1.still-opens");
  // A payment to somebody else's post-quantum address is not opened by mistake.
  const sdk = await import("@gloamtrade/sdk");
  const stranger = await sdk.generateReceiveKey();
  await assert.rejects(rt.decryptTicketWithLocalTag(await rt.encryptTicketForTag("x", stranger.tag)), /encrypted for someone else/);
  pqOff();
});

await test("addresses: both kinds are whole addresses, a cut or bent one is not", async () => {
  const sdk = await import("@gloamtrade/sdk");
  const k = await sdk.generateReceiveKey();
  assert.ok(rt.isValidReceiveTag(k.tag) && rt.isReceiveTag(k.tag));
  assert.ok(rt.isValidReceiveTag(rt.classicAddress(k.tag)!));
  assert.ok(!rt.isValidReceiveTag(k.tag.slice(0, -4)), "cut");
  assert.ok(rt.isReceiveTag("gloamr2.") && !rt.isValidReceiveTag("gloamr2."), "the prefix alone starts like one, and is not one");
  const point = rt.receiveTagPoint(k.tag)!;
  assert.equal(rt.receiveTagFromPoint(point.x, point.y), rt.classicAddress(k.tag), "a name's point gives the gloamr1 form");
  await assert.rejects(rt.encryptTicketForTag("x", k.tag.slice(0, -4)), /Not a whole Gloam address/);
});

console.log(`\n${passed} receive-key checks passed`);
