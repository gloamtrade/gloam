/**
 * The paid tester spots are the oldest applications, read by their place in
 * the list (lib/testers). The list used to keep only the newest 5,000, so a
 * flood of applications trimmed the real paid testers off its end and the
 * oldest flood entries took their places in the admin list and its CSV.
 * Now a full list takes no more, and the paid spots stay who they were.
 *
 * Run from app/: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-testers-paid.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { fileURLToPath } from "node:url";

// the admin check the route imports is server-only; stub that marker as the other route tests do
const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};

const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "test";
env.GLOAM_PARTNERS_STORE = "memory";
delete env.UPSTASH_REDIS_REST_URL;
delete env.UPSTASH_REDIS_REST_TOKEN;
delete env.GLOAM_TESTERS_CAP;

const testers = await import("../src/lib/testers");

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const addr = (i: number) => `0x${i.toString(16).padStart(40, "0")}`;
const apply = (i: number) =>
  testers.saveTesterApplication(testers.parseTesterInput({ name: `t${i}`, telegram: `tester${i}`, address: addr(i + 1), network: "both" }));

const cap = testers.testersCap();

await test("a flood cannot push the paid testers out of the list", async () => {
  for (let i = 0; i < cap; i++) assert.equal((await apply(i)).application.paid, true, `applicant ${i} is paid`);
  let refused = 0;
  for (let i = cap; i < 5_200; i++) {
    try {
      await apply(i);
    } catch (e) {
      if (!(e instanceof testers.TestersFullError)) throw e;
      refused++;
    }
  }
  const paid = (await testers.listTesterApplications()).filter((a) => a.paid).map((a) => a.address.toLowerCase());
  const first = Array.from({ length: cap }, (_, i) => addr(i + 1));
  assert.deepEqual(paid.sort(), first.sort(), "the paid spots are still the first applicants");
  assert.ok(refused > 0, "a full list takes no more");
});

await test("someone already on the list still gets their application back", async () => {
  const again = await apply(0);
  assert.equal(again.duplicate, true);
  assert.equal(again.application.paid, true);
});

await test("the form only takes applications from Gloam's own pages", async () => {
  const route = await import("../src/app/api/testers/route");
  const body = JSON.stringify({ name: "x", telegram: "crosssite", address: addr(90_001), network: "both" });
  const send = (headers: Record<string, string>) =>
    route.POST(new Request("https://www.gloam.trade/api/testers", { method: "POST", headers: { "x-forwarded-for": "203.0.113.77", ...headers }, body }));
  // a page elsewhere can post a plain-text form that reads as JSON, with each visitor's own IP
  const cross = await send({ "content-type": "text/plain", "sec-fetch-site": "cross-site" });
  assert.equal(cross.status, 403);
  const own = await send({ "content-type": "application/json", "sec-fetch-site": "same-origin" });
  assert.equal(own.status, 409, "Gloam's own form gets through to the list (full here)");
});

console.log(`selftest-testers-paid: ${passed} passed`);
