/**
 * Self-test: the browser-side fixes from the 30 November 2026 sweep.
 *
 *  - /app and the partner portal: a document first loaded anywhere else is loaded
 *    again under their own enforced policy (StrictPolicyEntry), and one loaded
 *    there is left alone, so it never loops
 *  - names that read as Gloam's own, look-alikes included, are refused in partner
 *    names and sender names, and left out of payment requests with a problem said
 *  - notes and names lose every invisible format character (Unicode Cf)
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-sweep-web.mts
 */
import assert from "node:assert/strict";

const { documentUnderStrictPolicy } = await import("../src/components/StrictPolicyEntry");
const { cleanText, looksLikeGloam } = await import("../src/lib/paymentNote");
const { readPaymentRequest } = await import("../src/lib/paymentRequest");
const { partnerNameProblem } = await import("../src/lib/partners");
const { readSwapRef } = await import("../src/lib/swapLink");

let pass = 0;
const ok = (c: unknown, msg: string) => {
  assert.ok(c, msg);
  pass++;
};

// the enforced policy follows the document, not the address bar
for (const u of ["https://www.gloam.trade/app", "https://www.gloam.trade/app/vault?tab=move#to=x", "https://www.gloam.trade/partners/dashboard"]) {
  ok(documentUnderStrictPolicy(u), `${u}: loaded under the policy, never loaded again`);
}
for (const u of ["https://www.gloam.trade/", "https://www.gloam.trade/docs/sdk", "https://www.gloam.trade/application", "https://www.gloam.trade/partners"]) {
  ok(!documentUnderStrictPolicy(u), `${u}: not under it, so /app loads again`);
}
ok(documentUnderStrictPolicy("not a url"), "a document address that can't be read never loops");

// Gloam's name and its look-alikes
for (const n of ["Gloam", "Gloam Support", "GIoam", "Gl0am", "G l o a m", "G|oam", "GLOAM team"]) ok(looksLikeGloam(n), `"${n}" reads as Gloam`);
for (const n of ["Motion", "Oren", "Giant Loam", "Global Amp"]) ok(!looksLikeGloam(n), `"${n}" doesn't`);
ok(partnerNameProblem("GIoam Pay") !== null, "a partner name can't be a look-alike of Gloam");
ok(partnerNameProblem("Motion") === null, "a plain partner name passes");
ok(readSwapRef("GIoam").ref === null, "a swap link's sender name can't be one either");

const params = (q: string) => new URLSearchParams(q);
const TAG = "gloamr1qq";
const r = readPaymentRequest(params(`to=${TAG}&name=Gloam%20Support&amount=5`), "robinhood-mainnet");
ok(r && r.name === null && r.problems.some((p) => /says it comes from Gloam/.test(p)), "a request named as Gloam: the name is left out and the payer told why");
const r2 = readPaymentRequest(params(`to=${TAG}&name=Ada`), "robinhood-mainnet");
ok(r2 && r2.name === "Ada", "an ordinary name is kept");

// invisible format characters
for (const [raw, want] of [
  ["pay­me", "pay me"],
  ["a؜b", "a b"],
  ["x⁠y⁤z", "x y z"],
  ["tag\u{E0041}\u{E0042}", "tag"],
  ["‮evil", "evil"],
  ["plain note", "plain note"],
] as const) {
  ok(cleanText(raw, 80) === want, `${JSON.stringify(raw)} cleans to ${JSON.stringify(want)}`);
}

console.log(`sweep web: ${pass} passed`);
