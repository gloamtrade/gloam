/**
 * Breakdown counters (lib/tractionStore) stay small whatever /api/collect is
 * sent. Anyone can post events, so a field like kind or source must not grow
 * a new counter for every made-up value: before this, 60 posts a minute from
 * one address added up to 1,200 new Redis hash fields a minute, never trimmed.
 *
 * Run from app/: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-traction-dims.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

const { recordTractionEvent, readTractionSummary } = await import("../src/lib/tractionStore");
const { NETWORK_KEYS, getNetwork } = await import("../src/lib/networks");
const { TRACK_EVENTS } = await import("../src/lib/trackEvents");

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const word = () => randomBytes(6).toString("hex");
const ev = (t: string, meta: Record<string, unknown>) => ({ t, path: "/app", ref: null, meta, ts: Date.now(), ua: null });

const net = NETWORK_KEYS[0]!;
const chain = getNetwork(net).chainId;

await test("made-up values do not grow the breakdown without end", async () => {
  for (let i = 0; i < 6_000; i++) {
    await recordTractionEvent(
      ev(i < 3_000 ? "proof_created" : TRACK_EVENTS[i % TRACK_EVENTS.length]!, {
        kind: word(),
        reason: word(),
        source: word(),
        token: word(),
        network: word(),
        chainId: 1_000_000 + i,
        relay: word(),
        mainnet: i % 2 === 0,
      }),
    );
  }
  const { dims } = await readTractionSummary();
  const n = Object.keys(dims).length;
  // the cap plus an "other" per event and field, each also kept per side (mainnet, testnet)
  const most = 3 * (1_000 + TRACK_EVENTS.length * 6);
  assert.ok(n <= most, `breakdown grew to ${n} counters from 6,000 events`);
});

await test("real values still count after a flood", async () => {
  await recordTractionEvent(ev("proof_created", { kind: "funds", network: net, chainId: chain, mainnet: true }));
  const { dims } = await readTractionSummary();
  assert.equal(dims[`proof_created|network=${net}`], 1);
  assert.equal(dims[`proof_created|chainId=${chain}`], 1);
  assert.ok((dims["proof_created|kind=other"] ?? 0) > 0, "values past the cap count as other");
});

await test("a value cannot carry its own field into the key", async () => {
  await recordTractionEvent(ev("bridge_arrived", { source: "x|network=robinhood-mainnet", token: "a=b", kind: "c:d" }));
  const { dims } = await readTractionSummary();
  for (const k of Object.keys(dims)) {
    assert.equal(k.split("|").length, 2, `key ${k} has more than one field`);
    assert.equal(k.split("|")[1]!.split("=").length, 2, `key ${k} has more than one value`);
  }
});

await test("booleans stay booleans", async () => {
  await recordTractionEvent(ev("verify_page_view", { hasProof: true }));
  await recordTractionEvent(ev("verify_page_view", { hasProof: "maybe" }));
  const { dims } = await readTractionSummary();
  assert.equal(dims["verify_page_view|hasProof=true"], 1);
  assert.equal(dims["verify_page_view|hasProof=maybe"], undefined);
});

console.log(`selftest-traction-dims: ${passed} passed`);
