/**
 * Self-test: staying open on Starknet (lib/starknetPrivacy/keep and the
 * provider in components/app/StarknetAccount). One sealed record per wallet,
 * so a switch back or a wallet that locks itself reopens with no prompt; each
 * reopen seals it again; only signing out forgets them all.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-starknet-keep.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as keep from "../src/lib/starknetPrivacy/keep";

let pass = 0;
const ok = (cond: boolean, name: string) => {
  assert.ok(cond, name);
  pass++;
  console.log(`ok  ${name}`);
};

function idb() {
  const m = new Map<string, unknown>();
  return { map: m, get: async (id: string) => m.get(id), put: async (id: string, v: unknown) => void m.set(id, v), del: async (id: string) => void m.delete(id) };
}

const A = "0x76b7e410a227c888abd2bdc24ee32e094b0fd4d8";
const B = "0x1111111111111111111111111111111111111111";
const now = Date.UTC(2026, 11, 3, 12);
const DAY = 86_400_000;

{
  const db = idb();
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const other = crypto.getRandomValues(new Uint8Array(32));
  // A checksummed address is the same wallet.
  await keep.keepStarknetAccount(db, { network: "mainnet", owner: "0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8", index: 0, seed, now });
  const back = await keep.keptStarknetAccount(db, { network: "mainnet", owner: A, index: 0, now: now + 60_000 });
  ok(back !== null && Buffer.from(back).equals(Buffer.from(seed)), "the kept seed comes back for the same wallet");
  const key = db.map.get(`wrap:mainnet:${A}:0`) as CryptoKey;
  ok(key instanceof CryptoKey && key.extractable === false, "sealed under a non-extractable key");
  ok(keep.KEEP_DAYS >= 30, "kept for a month");

  await keep.keepStarknetAccount(db, { network: "mainnet", owner: B, index: 0, seed: other, now });
  const a = await keep.keptStarknetAccount(db, { network: "mainnet", owner: A, index: 0, now });
  const b = await keep.keptStarknetAccount(db, { network: "mainnet", owner: B, index: 0, now });
  ok(a !== null && Buffer.from(a).equals(Buffer.from(seed)) && b !== null && Buffer.from(b).equals(Buffer.from(other)), "two wallets keep their own accounts: switching back asks for nothing");
  ok((await keep.keptStarknetAccount(db, { network: "sepolia", owner: A, index: 0, now })) === null, "another network gets nothing");
  ok((await keep.keptStarknetAccount(db, { network: "mainnet", owner: A, index: 0, now })) !== null, "and reading it there removes nothing");

  await keep.keepStarknetAccount(db, { network: "mainnet", owner: A, index: 0, seed, now: now + 25 * DAY });
  ok((await keep.keptStarknetAccount(db, { network: "mainnet", owner: A, index: 0, now: now + keep.KEEP_DAYS * DAY + 1 })) !== null, "sealed again on a reopen, it lasts from the last open");
  ok((await keep.keptStarknetAccount(db, { network: "mainnet", owner: B, index: 0, now: now + keep.KEEP_DAYS * DAY + 1 })) === null, "one not opened for KEEP_DAYS ends");
  ok(!db.map.has(`account:mainnet:${B}:0`), "and is removed with its key");

  await keep.forgetStarknetAccount(db, { network: "mainnet", owner: A, index: 0 });
  ok((await keep.keptStarknetAccount(db, { network: "mainnet", owner: A, index: 0, now })) === null, "forgetting one wallet's account");
  await keep.keepStarknetAccount(db, { network: "mainnet", owner: A, index: 0, seed, now });
  await keep.keepStarknetAccount(db, { network: "mainnet", owner: B, index: 0, seed: other, now });
  await keep.forgetStarknetAccount(db);
  ok(db.map.size === 0, "signing out removes every kept account");

  // The single record from before still opens for its own wallet.
  await keep.keepStarknetAccount(db, { network: "mainnet", owner: A, index: 0, seed, now });
  db.map.set("account", db.map.get(`account:mainnet:${A}:0`));
  db.map.set("wrap", db.map.get(`wrap:mainnet:${A}:0`));
  for (const k of [`account:mainnet:${A}:0`, `wrap:mainnet:${A}:0`, "slots"]) db.map.delete(k);
  const old = await keep.keptStarknetAccount(db, { network: "mainnet", owner: A, index: 0, now });
  ok(old !== null && Buffer.from(old).equals(Buffer.from(seed)), "an old single record still opens for its wallet");
  await keep.forgetStarknetAccount(db);
  ok(db.map.size === 0, "and signing out removes it too");

  await assert.rejects(keep.keepStarknetAccount(db, { network: "mainnet", owner: "not a wallet", index: 0, seed, now }));
  pass++;
}

{
  const provider = readFileSync(new URL("../src/components/app/StarknetAccount.tsx", import.meta.url), "utf8");
  const code = provider.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  ok(!/wasConnected/.test(code), "a wallet that locks itself (no address for a moment) forgets nothing");
  ok(/onForgetClaim\(\(\) => \{\s*kept\.clear\(\);/.test(code) && /forgetStarknetAccount\(db\)\.catch/.test(code), "signing out (forgetClaim) forgets every kept account");
  ok(/kept\.set\(owner, opened\);\s*setSession\(opened\);\s*const session = opened;\s*const still = /.test(code), "a kept account opens at once, and is checked behind it");
  ok(/stillOpen\(token\)\.catch\(\(\) => true\)/.test(code), "a node that can't answer never closes it");
  ok(/void keepStarknetAccount\(db, \{ \.\.\.slot, seed: again \}\)/.test(code), "each reopen seals it again");
}

console.log(`\nselftest-starknet-keep: ${pass} checks passed`);
