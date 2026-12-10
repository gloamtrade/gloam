/**
 * Self-test: the team inbox note (lib/teamMail), used for each bug report
 * Glim saves from the Telegram group now that the admin has no Bug reports tab.
 *
 *  - mail off (no RESEND_API_KEY): nothing is sent, false, no throw
 *  - mail on: one message to hello@gloam.trade from the updates sender, plain
 *    text, with the report's id as Resend's idempotency key so a retry never
 *    sends twice
 *  - the subject is one line (no newlines or control characters from the
 *    reporter's text) and short; the body has the text, the topic, the link
 *    and the Telegram user id
 *  - a refusal or no answer from Resend is false, never a throw
 *
 * Nothing reaches any host: fetch is a stub.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-team-mail.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { fileURLToPath } from "node:url";

const stubs: Record<string, string> = {
  "server-only": fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url)),
};
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolveFilename = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return stubs[req] ?? resolveFilename.call(this, req, ...rest);
};

process.env.GLOAM_PARTNERS_STORE = "memory";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.RESEND_API_KEY;
delete process.env.UPDATES_FROM;
delete process.env.UPDATES_REPLY_TO;

const { TEAM_INBOX, bugReportMail, mailBugReport, mailTeam } = await import("../src/lib/teamMail");
import type { BugReport } from "../src/lib/telegramBot/store";

let n = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  n++;
  console.log(`ok  ${name}`);
}

type Call = { url: string; headers: Record<string, string>; body: unknown };
function recorder(status = 200, json: unknown = { data: [{ id: "x" }] }) {
  const calls: Call[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, body: JSON.parse(String(init?.body ?? "null")) });
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, f };
}

const report: BugReport = {
  id: "1b7f3c2e-0000-4000-8000-000000000001",
  userId: 4242,
  username: "ada_l",
  firstName: "Ada",
  thread: "Testers",
  text: "Cash out stuck on 'Proving'\r\nSubject: spoofed\u0007 after I picked USDG on Base",
  link: "https://t.me/gloamtrade/1234",
  createdAt: Date.parse("2026-12-10T15:30:00Z"),
};

await test("mail off: nothing sent, false", async () => {
  const { calls, f } = recorder();
  assert.equal(await mailBugReport(report, { fetch: f }), false);
  assert.equal(await mailTeam("hi", "there", { fetch: f }), false);
  assert.equal(calls.length, 0);
});

await test("the subject is one short line; the body has everything", () => {
  const { subject, text } = bugReportMail(report);
  assert.ok(!/[\r\n\u0000-\u001f]/.test(subject), "no newline or control character in the subject");
  assert.ok(subject.startsWith("Bug report from Ada (@ada_l): Cash out stuck"), subject);
  assert.ok(subject.length <= 140, `${subject.length} characters`);
  assert.ok(text.includes(report.text), "the full text");
  assert.ok(text.includes("in Testers on Telegram"));
  assert.ok(text.includes("Message: https://t.me/gloamtrade/1234"));
  assert.ok(text.includes("Telegram user ID: 4242"));
  assert.ok(text.includes("Saved: 2026-12-10 15:30 UTC"));
  const dm = bugReportMail({ ...report, username: null, firstName: "", link: null, thread: "Direct message" });
  assert.ok(dm.subject.startsWith("Bug report from Someone: "), dm.subject);
  assert.ok(dm.text.includes("no link to it"));
});

process.env.RESEND_API_KEY = "re_test_key_for_selftest";

await test("mail on: one plain-text message to the team inbox, keyed by the report", async () => {
  const { calls, f } = recorder();
  assert.equal(await mailBugReport(report, { fetch: f }), true);
  assert.equal(calls.length, 1);
  const c = calls[0]!;
  assert.equal(c.url, "https://api.resend.com/emails/batch");
  assert.equal(c.headers["Idempotency-Key"], `gloam-bug/${report.id}`);
  const msgs = c.body as { from: string; to: string[]; subject: string; text: string; html?: string }[];
  assert.equal(msgs.length, 1);
  assert.equal(TEAM_INBOX, "hello@gloam.trade");
  assert.deepEqual(msgs[0]!.to, ["hello@gloam.trade"]);
  assert.equal(msgs[0]!.from, "Gloam <updates@gloam.trade>");
  assert.equal(msgs[0]!.html, undefined, "plain text only: the reporter's text is never HTML");
  assert.ok(msgs[0]!.text.includes(report.text));
});

await test("a refusal or no answer is false, never a throw", async () => {
  assert.equal(await mailBugReport(report, { fetch: recorder(401, { name: "validation_error", message: "bad key" }).f }), false);
  assert.equal(await mailBugReport(report, { fetch: recorder(500, {}).f }), false);
  const down = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  assert.equal(await mailBugReport(report, { fetch: down }), false);
});

delete process.env.RESEND_API_KEY;
console.log(`\nteam mail: ${n} passed`);
