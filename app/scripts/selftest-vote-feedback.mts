/**
 * Self-test: holder feedback after voting.
 *
 *  - Notes: HTML and control characters stripped; only a wallet with weight
 *    in an open vote can send; signed with EIP-712 by that wallet; the clock,
 *    length and category checked; a note sent twice is kept once; three per
 *    wallet per day; the route limits each IP
 *  - Notes are never readable from a public route
 *
 * Uses the in-process store. Nothing is sent to any chain.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-vote-feedback.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

process.env.GLOAM_PARTNERS_STORE = "memory";
process.env.GLOAM_VOTE_NO_ENS = "1";
process.env.GLOAM_VOTE_NO_CHAIN = "1";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
const stubs: Record<string, string> = {
  "server-only": fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url)),
  "next/headers": fileURLToPath(new URL("./next-headers-stub.cjs", import.meta.url)),
};
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return stubs[req] ?? resolve.call(this, req, ...rest);
};

const core = await import("../src/lib/vote/core");
const { submitFeedback, listFeedback, FEEDBACK_PER_WALLET_PER_DAY } = await import("../src/lib/vote/feedback");
const { VoteError } = await import("../src/lib/vote/submit");
const { resetMemoryKv } = await import("../src/lib/partnersKv");
const { VOTES } = await import("../src/lib/vote/config");

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  resetMemoryKv();
  (globalThis as { __gloamMcpRate?: Map<string, unknown> }).__gloamMcpRate?.clear();
  (globalThis as { __testCookies?: Record<string, string> }).__testCookies = {};
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
async function rejects(p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof VoteError, `expected ${code}, got ${String(e)}`);
    assert.equal((e as InstanceType<typeof VoteError>).code, code);
    return;
  }
  assert.fail(`expected ${code}, but it went through`);
}

const holder = privateKeyToAccount(generatePrivateKey());
const stranger = privateKeyToAccount(generatePrivateKey());
const NOW = Date.parse("2026-10-30T12:00:00Z");
const nowSec = Math.floor(NOW / 1000);
const weight = (a: string) => (a.toLowerCase() === holder.address.toLowerCase() ? 10n ** 18n : 0n);
const ctx = { now: NOW, weight };

async function note(account: typeof holder, message: string, category = "Idea", timestamp = nowSec) {
  const typed = core.feedbackTypedData({ category, message, author: account.address, timestamp });
  const signature = await account.signTypedData(typed);
  return { author: account.address, category, message, timestamp, signature };
}

await test("notes are cleaned: no tags, no control or direction characters, capped", () => {
  assert.equal(core.cleanFeedback("<b>Hi</b> <script>alert(1)</script> there"), "Hi alert(1) there");
  assert.equal(core.cleanFeedback("a\u0000b‮c​d"), "abcd");
  assert.equal(core.cleanFeedback("  one\n\n\n\ntwo  "), "one\n\ntwo");
  assert.equal(core.cleanFeedback("x".repeat(5000)).length, core.FEEDBACK_MAX);
  assert.equal(core.cleanFeedback("1 < 2 > 0"), "1 2 0", "a comparison is not a tag");
  assert.equal(core.cleanFeedback("<img src=x onerror=alert(1)>hi<!-- c -->"), "hi");
});

await test("a holder's signed note is kept, privately", async () => {
  const sent = await submitFeedback(await note(holder, "Please add Arbitrum.\nAnd a dark mode toggle in the app.", "Feature"), ctx);
  assert.equal(sent.author, holder.address);
  const all = await listFeedback();
  assert.equal(all.length, 1);
  assert.equal(all[0]!.message, "Please add Arbitrum.\nAnd a dark mode toggle in the app.");
  assert.equal(all[0]!.category, "Feature");
});

await test("only a wallet with weight in an open vote can send, and only its own signature counts", async () => {
  await rejects(submitFeedback(await note(stranger, "hello there"), ctx), "not_holder");
  // the stranger signs, but claims the holder wrote it
  const forged = await note(stranger, "hello there");
  await rejects(submitFeedback({ ...forged, author: holder.address }, ctx), "bad_signature");
  // the holder signs one text, the request carries another
  const real = await note(holder, "original words");
  await rejects(submitFeedback({ ...real, message: "changed words" }, ctx), "bad_signature");
  await rejects(submitFeedback({ ...real, category: "Bug" }, ctx), "bad_signature");
  // with the real registry: no vote of the real config is open at a time long after they close
  await rejects(submitFeedback(await note(holder, "late note", "Idea", Math.floor(Date.parse("2030-01-01T00:00:00Z") / 1000)), { now: Date.parse("2030-01-01T00:00:00Z") }), "not_holder");
  assert.equal((await listFeedback()).length, 0);
});

await test("a wallet that adds its chain to the signed domain can send a note, as it can vote", async () => {
  const message = "from a wallet that signs with its chain id";
  const typed = core.feedbackTypedData({ category: "Idea", message, author: holder.address, timestamp: nowSec });
  const signature = await holder.signTypedData({ ...typed, domain: { ...typed.domain, chainId: 56 } });
  const sent = await submitFeedback({ author: holder.address, category: "Idea", message, timestamp: nowSec, signature }, ctx);
  assert.equal(sent.author, holder.address);
});

await test("bad input is refused", async () => {
  const ok = await note(holder, "fine note");
  await rejects(submitFeedback({ ...ok, author: "0x12" }, ctx), "bad_author");
  await rejects(submitFeedback({ ...ok, category: "Spam" }, ctx), "bad_category");
  await rejects(submitFeedback(await note(holder, "<b>bold</b>"), ctx), "unclean");
  await rejects(submitFeedback(await note(holder, "ok"), ctx), "too_short");
  await rejects(submitFeedback({ ...ok, message: "x".repeat(3000) }, ctx), "bad_message");
  await rejects(submitFeedback(await note(holder, "old note", "Idea", nowSec - 3600), ctx), "stale");
  await rejects(submitFeedback({ ...ok, signature: "0x1234" }, ctx), "bad_signature");
});

await test("a note sent twice is kept once, and a wallet sends at most three a day", async () => {
  const one = await note(holder, "first note");
  await submitFeedback(one, ctx);
  await rejects(submitFeedback(one, ctx), "duplicate");
  for (let i = 2; i <= FEEDBACK_PER_WALLET_PER_DAY; i++) await submitFeedback(await note(holder, `note number ${i}`), ctx);
  await rejects(submitFeedback(await note(holder, "one too many"), ctx), "wallet_limit");
  assert.equal((await listFeedback()).length, FEEDBACK_PER_WALLET_PER_DAY);
  // the next day the wallet can write again
  const tomorrow = NOW + 86_400_000;
  await submitFeedback(await note(holder, "a new day", "Idea", Math.floor(tomorrow / 1000)), { now: tomorrow, weight });
});

const feedbackRoute = await import("../src/app/api/vote/feedback/route");

await test("the feedback route limits each IP and has no public read", async () => {
  let last = 0;
  for (let i = 0; i < 7; i++) {
    last = (await feedbackRoute.POST(new Request("http://localhost/api/vote/feedback", { method: "POST", body: "{}", headers: { "x-forwarded-for": "198.51.100.4" } }))).status;
  }
  assert.equal(last, 429);
  assert.equal("GET" in feedbackRoute, false, "notes are never served from a public route");
  // a non-holder through the real route (no open vote holds this random wallet)
  const r = await feedbackRoute.POST(new Request("http://localhost/api/vote/feedback", { method: "POST", body: JSON.stringify(await note(stranger, "hello there", "Idea", Math.floor(Date.now() / 1000))), headers: { "x-forwarded-for": "198.51.100.5" } }));
  assert.equal(r.status, 403);
});

console.log(`\n${passed} passed`);
