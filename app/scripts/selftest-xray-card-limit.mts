/**
 * The X-ray share card reads a wallet's balances on the same public node as the
 * lookup, so it counts against the lookup's shared minute too. Before, the card
 * had only its own 120 per IP a minute and no shared limit, so a few addresses
 * fetching cards could keep reading wallets after the lookup said "busy".
 *
 * Run from app/: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-xray-card-limit.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

const limits = await import("../src/lib/xray/readLimit");

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const now = Date.UTC(2026, 11, 8, 0, 0, 30);

await test("a card read stops once the shared minute is used up", async () => {
  for (let i = 0; i < limits.XRAY_READS_PER_MIN; i++) {
    assert.equal((await limits.sharedXrayRead(now)).allowed, true, `read ${i + 1} fits`);
  }
  assert.equal(await limits.cardMayRead("203.0.113.7", now), false);
  assert.equal((await limits.sharedXrayRead(now)).allowed, false, "and so does a lookup");
});

await test("the next minute starts fresh", async () => {
  assert.equal(await limits.cardMayRead("203.0.113.7", now + 60_000), true);
});

await test("one address still gets at most its own card limit", async () => {
  const later = now + 120_000;
  let ok = 0;
  for (let i = 0; i < limits.CARDS_PER_IP_PER_MIN + 5; i++) if (await limits.cardMayRead("198.51.100.4", later)) ok++;
  assert.equal(ok, limits.CARDS_PER_IP_PER_MIN);
});

await test("the card and the lookup both go through the shared limit", () => {
  const card = readFileSync(new URL("../src/app/xray/[address]/opengraph-image.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/api/xray/route.ts", import.meta.url), "utf8");
  assert.match(card, /cardMayRead\(/);
  assert.match(route, /sharedXrayRead\(/);
  assert.doesNotMatch(card, /x-forwarded-for/, "the card reads the IP the way every route does");
});

console.log(`selftest-xray-card-limit: ${passed} passed`);
