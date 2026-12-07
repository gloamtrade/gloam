/**
 * Self-test: what a claim link sheet shows and copies (lib/claimLink
 * claimShareTexts, used by PaymentTicketShare).
 *
 * A tester pressed copy on the "Sent privately" sheet and said it "copied
 * something else". The sheet now shows `code` and Copy code copies that same
 * string; Copy link, Share and the QR use `link`. This checks the two always
 * open the same payment, so nothing on the sheet copies a different one:
 *
 *  - a payment with a short link: the code is gloam3.<body> and the link is
 *    /c#<the same body>, and both claim to the very note that was sent
 *  - a payment with a 32-byte secret (no seed) is the same, just longer
 *  - a locked payment keeps its full code (it can't be short) and the long
 *    link, which carries that exact code; both open with the phrase
 *  - a code shown on another network than its own stays the full code with a
 *    long link, as before, and both still claim to the same note
 *  - the code is one line a phone can show and copy: no spaces or line breaks
 *  - the sheets' copy keeps the house rules: no em dash, no "happy to"
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-claim-share.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { noteCommitmentPoseidon, fieldToHex, seedToSecret } from "@gloamtrade/sdk";
import type { Address, Hex } from "viem";
import { buildNotePackage, decodeNotePackage, encodeNotePackage, encodeNotePackageEncrypted, type NotePackage } from "../src/lib/notePackage";
import { claimShareTexts, codeFromHash, shortCodeFor } from "../src/lib/claimLink";
import { getNetwork } from "../src/lib/networks";

let n = 0;
const ORIGIN = "https://www.gloam.trade";
const ASSET = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const NET = "robinhood-mainnet";

async function payment(opts: { seed?: Hex; secret?: Hex; amountWei: string; note?: string }): Promise<NotePackage> {
  const secret = opts.secret ?? (fieldToHex(seedToSecret(Uint8Array.from(opts.seed!.slice(2).match(/../g)!.map((b) => parseInt(b, 16))))) as Hex);
  const commitment = fieldToHex(await noteCommitmentPoseidon(BigInt(secret), BigInt(opts.amountWei), ASSET)) as Hex;
  return buildNotePackage({
    pool: getNetwork(NET).pool!,
    asset: ASSET,
    amountWei: opts.amountWei,
    secret,
    commitment,
    chainId: getNetwork(NET).chainId,
    note: opts.note,
    seed: opts.seed,
  });
}

async function sameNote(text: string, pack: NotePackage, label: string, phrase?: string) {
  const got = await decodeNotePackage(text, phrase);
  assert.equal(got.secret.toLowerCase(), pack.secret.toLowerCase(), `${label}: same secret`);
  assert.equal(got.commitment.toLowerCase(), pack.commitment.toLowerCase(), `${label}: same commitment`);
  assert.equal(got.amountWei, pack.amountWei, `${label}: same amount`);
  assert.equal(got.asset.toLowerCase(), pack.asset.toLowerCase(), `${label}: same token`);
  n += 4;
}

// ---------------------------------------------------------------- short (seed and 32-byte secret)

for (const [label, pack] of [
  ["a seed payment", await payment({ seed: `0x${"a7".repeat(16)}`, amountWei: "12500000", note: "Invoice 042" })],
  ["a 32-byte secret", await payment({ secret: fieldToHex(987654321987654321n) as Hex, amountWei: "12500000" })],
] as const) {
  const full = encodeNotePackage(pack);
  const t = claimShareTexts(full, NET, ORIGIN);
  assert.ok(t.code.startsWith("gloam3."), `${label}: the code shown is the short form (${t.code})`);
  assert.equal(t.code, shortCodeFor(full, NET), `${label}: the same short form Sent links copies`);
  const body = t.code.slice("gloam3.".length);
  assert.equal(t.link, `${ORIGIN}/c#${body}`, `${label}: the link carries the very body the code shows`);
  assert.ok(!/\s/.test(t.code), `${label}: one line, nothing to trim`);
  n += 4;
  await sameNote(t.code, pack, `${label}, the copied code`);
  await sameNote(t.link, pack, `${label}, the copied link`);
  await sameNote(full, pack, `${label}, the stored code`);
  // The stored code stays the long gloam1 form; the sheet shows (and copies) the short one.
  assert.notEqual(t.code, full, `${label}: the short form is shown, not the stored long code`);
  n++;
}

// ---------------------------------------------------------------- locked

{
  const pack = await payment({ seed: `0x${"3c".repeat(16)}`, amountWei: "5000000" });
  const locked = await encodeNotePackageEncrypted(pack, "coffee-tuesday");
  const t = claimShareTexts(locked, NET, ORIGIN);
  assert.equal(t.code, locked, "a locked code is shown and copied whole");
  assert.ok(t.link.startsWith(`${ORIGIN}/claim?net=${NET}#claim=`), "with the long link");
  assert.equal(codeFromHash(t.link.slice(t.link.indexOf("#"))), locked, "which carries that exact code");
  assert.ok(!/\s/.test(t.code), "one line");
  n += 4;
  await sameNote(t.code, pack, "locked, the copied code", "coffee-tuesday");
  await sameNote(t.link, pack, "locked, the copied link", "coffee-tuesday");
}

// ---------------------------------------------------------------- another network

{
  const pack = await payment({ seed: `0x${"5e".repeat(16)}`, amountWei: "7000000" });
  const full = encodeNotePackage(pack);
  const t = claimShareTexts(full, "tempo", ORIGIN);
  assert.equal(t.code, full, "shown on another network: the full code, as its link is long");
  assert.ok(t.link.includes("/claim?net=tempo#claim=gloam1="), "and the long link");
  n += 2;
  await sameNote(t.code, pack, "other network, the copied code");
  await sameNote(t.link, pack, "other network, the copied link");
}

// ---------------------------------------------------------------- copy rules on the sheets

for (const file of [
  "src/components/app/PaymentTicketShare.tsx",
  "src/components/app/SuccessModal.tsx",
  "src/components/app/SolanaLinks.tsx",
  "src/components/app/StarknetLinks.tsx",
  "src/lib/copyText.ts",
]) {
  const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  assert.ok(!src.includes("—"), `${file}: no em dash`);
  assert.ok(!/happy to/i.test(src), `${file}: never "happy to"`);
  n += 2;
}

console.log(`selftest-claim-share: ${n} assertions passed`);
