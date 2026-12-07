/**
 * Self-test: Gloam names in the app (lib/gloamNames, lib/receiveTag, lib/payRecipient).
 *
 * "@duke" in Pay is a name to look up; a name record turns back into the exact
 * Gloam address it was made from; a bad or empty record never becomes an
 * address. With GloamNamesPQ's ML-KEM key a name pays the gloamr2 address, and
 * a bad key falls back to gloamr1. Nothing here reads a chain or moves money.
 *
 * Run from app/:  pnpm dlx tsx scripts/selftest-gloam-names.mts
 */
import assert from "node:assert/strict";
import { zeroAddress, type Address, type Hex } from "viem";
import {
  isBlockedName,
  isValidName,
  lookupNameRecord,
  nameExpired,
  nameFromClaimInput,
  nameFromPayInput,
  nameProblem,
  nameStillPays,
  namesReader,
  readNameRecord,
  type NameReader,
} from "../src/lib/gloamNames";
import { generateReceiveKey } from "@gloamtrade/sdk";
import {
  RECEIVE_TAG_PREFIX,
  classicAddress,
  isPostQuantumAddress,
  isValidReceiveTag,
  pqReceiveTagFromKeys,
  receiveTagFromPoint,
  receiveTagMlkemKey,
  receiveTagPoint,
} from "../src/lib/receiveTag";
import { waitForNameClaim } from "../src/lib/nameClaim";
import { classifyPayRecipient } from "../src/lib/payRecipient";

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

async function freshTag(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  return RECEIVE_TAG_PREFIX + Buffer.from(spki).toString("base64url");
}

const HOLDER = "0x1111111111111111111111111111111111111111" as Address;

await test("name shape matches the registry's rules", () => {
  for (const ok of ["duke", "abc", "duke_01", "a_long_name_here_20c"]) assert.equal(isValidName(ok), true, ok);
  for (const bad of ["ab", "Duke", "du-ke", "du.ke", "du ke", "", "a_name_that_is_way_too_long", "dukё"]) {
    assert.equal(isValidName(bad), false, bad);
  }
});

await test("Pay reads only @name as a name", () => {
  assert.equal(nameFromPayInput("@duke"), "duke");
  assert.equal(nameFromPayInput("  @Duke  "), "duke");
  assert.equal(nameFromPayInput("duke"), null);
  assert.equal(nameFromPayInput("@du"), null);
  assert.equal(nameFromPayInput("@du-ke"), null);
  assert.equal(nameFromPayInput("@"), null);
  assert.deepEqual(classifyPayRecipient("@duke"), { kind: "name", name: "duke" });
  assert.equal(classifyPayRecipient("duke").kind, "other");
  assert.equal(classifyPayRecipient("@du").kind, "other");
  assert.equal(classifyPayRecipient("vitalik.eth").kind, "ens");
  assert.equal(classifyPayRecipient("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045").kind, "address");
});

await test("picking a name: @ and case are forgiven, problems are named", () => {
  assert.equal(nameFromClaimInput(" @Duke "), "duke");
  assert.equal(nameProblem(""), null);
  assert.equal(nameProblem("duke"), null);
  assert.match(nameProblem("du") ?? "", /at least 3/);
  assert.match(nameProblem("a".repeat(21)) ?? "", /at most 20/);
  assert.match(nameProblem("du-ke") ?? "", /letters, numbers and underscores/);
});

await test("a Gloam address survives the trip through the registry", async () => {
  for (let i = 0; i < 20; i++) {
    const tag = await freshTag();
    assert.equal(isValidReceiveTag(tag), true);
    const point = receiveTagPoint(tag);
    assert.ok(point);
    assert.match(point.x, /^0x[0-9a-f]{64}$/);
    assert.equal(receiveTagFromPoint(point.x, point.y), tag);
  }
});

await test("a point off the curve, or a broken one, never becomes an address", async () => {
  const point = receiveTagPoint(await freshTag())!;
  const otherY = receiveTagPoint(await freshTag())!.y;
  assert.equal(receiveTagFromPoint(point.x, otherY), null);
  assert.equal(receiveTagFromPoint(`0x${"00".repeat(32)}`, `0x${"00".repeat(32)}`), null);
  assert.equal(receiveTagFromPoint("0x1234", point.y), null);
  assert.equal(receiveTagPoint("gloamr1.invalid"), null);
  assert.equal(receiveTagPoint("not an address"), null);
});

await test("reading a record: found, empty, bad key, failed read", async () => {
  const tag = await freshTag();
  const { x, y } = receiveTagPoint(tag)!;
  const reader =
    (holder: Address, kx: Hex, ky: Hex, expires: bigint): NameReader =>
    async () =>
      [holder, kx, ky, expires] as const;

  const found = await readNameRecord("duke", reader(HOLDER, x, y, 2_000_000_000n));
  assert.deepEqual(found, { name: "duke", tag, classicTag: tag, holder: HOLDER, expires: 2_000_000_000 });

  const zero = `0x${"00".repeat(32)}` as Hex;
  assert.equal(await readNameRecord("duke", reader(zeroAddress, zero, zero, 0n)), null);
  const otherY = receiveTagPoint(await freshTag())!.y;
  assert.equal(await readNameRecord("duke", reader(HOLDER, x, otherY, 2_000_000_000n)), null);
  assert.equal(
    await readNameRecord("duke", async () => {
      throw new Error("rpc down");
    }),
    null
  );
  let asked = false;
  assert.equal(
    await readNameRecord("Du", async () => {
      asked = true;
      return [HOLDER, x, y, 1n] as const;
    }),
    null
  );
  assert.equal(asked, false, "an invalid name is never sent to the chain");
});

await test("expiry is judged against the time given", () => {
  assert.equal(nameExpired({ expires: 100 }, 99), false);
  assert.equal(nameExpired({ expires: 100 }, 100), false);
  assert.equal(nameExpired({ expires: 100 }, 101), true);
});

await test("team, staff and brand names are blocked, with their disguises", async () => {
  for (const n of [
    "gloam", "gloamtrade", "gloam_support", "xgloamx", "gl0am", "glim",
    "support", "supp0rt", "support1", "s_u_p_p_o_r_t", "support_team", "help", "h3lp",
    "official", "0ff1c1al", "official_okx", "adminbob", "4dmin", "airdrop2026", "refunds",
    "okx", "robinhood", "usdg", "treasury",
  ]) {
    assert.equal(isBlockedName(n), true, n);
    assert.match(nameProblem(n) ?? "", /isn't available/, n);
  }
  for (const n of ["duke", "alice", "badminton", "glimmer", "teamrocket", "helper", "basel", "ama_99", "sam"]) {
    assert.equal(isBlockedName(n), false, n);
    assert.equal(nameProblem(n), null, n);
  }
  let asked = false;
  const record = await readNameRecord("support", async () => {
    asked = true;
    return ["0x00000000000000000000000000000000000000aa" as Address, "0x01" as Hex, "0x02" as Hex, 1n];
  });
  assert.equal(record, null, "a blocked name never resolves, even if someone registered it on chain");
  assert.equal(asked, false, "a blocked name is never looked up");
});

await test("blocklist catches lookalike letters, staff words anywhere and brand parts", () => {
  for (const n of [
    "gloarn", "glooam", "the_support_desk", "realsupport_bot", "x_admin_x", "okx_wallet", "binance_team",
    "coinbase_help", "help_center", "suport", "securlty", "adrnin", "vvallet", "mod_jane",
  ]) {
    assert.equal(isBlockedName(n), true, n);
  }
  for (const n of ["bernard", "emily", "lily", "olivia", "cadmium", "dream_team", "base_god", "mood", "maryam", "vivian"]) {
    assert.equal(isBlockedName(n), false, n);
  }
});

await test("a failed read is told apart from an empty record", async () => {
  const empty: NameReader = async () => [zeroAddress, "0x00" as Hex, "0x00" as Hex, 0n];
  assert.equal(await lookupNameRecord("amara", empty), null);
  assert.equal(
    await lookupNameRecord("amara", async () => {
      throw new Error("socket hang up");
    }),
    "failed",
    "a dropped connection never reads as 'nobody has it'"
  );
  assert.equal(
    await readNameRecord("amara", async () => {
      throw new Error("socket hang up");
    }),
    null
  );
});

await test("a post-quantum address survives the trip through GloamNamesPQ", async () => {
  for (let i = 0; i < 5; i++) {
    const { tag } = await generateReceiveKey();
    assert.equal(isPostQuantumAddress(tag), true);
    const point = receiveTagPoint(tag)!;
    const key = receiveTagMlkemKey(tag);
    assert.ok(key);
    assert.equal(key.length, 2 + 1184 * 2);
    assert.equal(pqReceiveTagFromKeys(point.x, point.y, key), tag);
  }
  const classic = await freshTag();
  assert.equal(receiveTagMlkemKey(classic), null, "a gloamr1 address has no ML-KEM key");
  assert.equal(receiveTagMlkemKey("gloamr2.broken"), null);
});

await test("a name with an ML-KEM key pays gloamr2; a bad or empty key pays gloamr1", async () => {
  const { tag: pqTag } = await generateReceiveKey();
  const classic = classicAddress(pqTag)!;
  const { x, y } = receiveTagPoint(pqTag)!;
  const key = receiveTagMlkemKey(pqTag)!;
  const reader =
    (k: Hex): NameReader =>
    async () =>
      [HOLDER, x, y, 2_000_000_000n, k] as const;

  const pq = await readNameRecord("duke", reader(key));
  assert.deepEqual(pq, { name: "duke", tag: pqTag, classicTag: classic, holder: HOLDER, expires: 2_000_000_000 });

  // no key added yet: the contract answers "0x"
  const none = await readNameRecord("duke", reader("0x"));
  assert.equal(none?.tag, classic);
  assert.equal(none?.classicTag, classic);

  // a key that fails the FIPS 203 check (a coefficient at 0xFFF) never becomes an address
  const bad = (`0xffff${key.slice(6)}`) as Hex;
  assert.equal(pqReceiveTagFromKeys(x, y, bad), null);
  assert.equal((await readNameRecord("duke", reader(bad)))?.tag, classic);
  // wrong length, same
  assert.equal((await readNameRecord("duke", reader(key.slice(0, -2) as Hex)))?.tag, classic);

  // another key's ML-KEM half on this P-256 key still makes a whole address: the holder's word, as the P-256 key is
  const other = receiveTagMlkemKey((await generateReceiveKey()).tag)!;
  const mixed = await readNameRecord("duke", reader(other));
  assert.notEqual(mixed?.tag, pqTag);
  assert.equal(mixed?.classicTag, classic);
});

await test("a name read again before sealing: the same key pays, a new key or a new post-quantum half stops it", async () => {
  const { tag: pqTag } = await generateReceiveKey();
  const classic = classicAddress(pqTag)!;
  const other = (await generateReceiveKey()).tag;
  const otherHalf = pqReceiveTagFromKeys(receiveTagPoint(pqTag)!.x, receiveTagPoint(pqTag)!.y, receiveTagMlkemKey(other)!)!;
  // unchanged
  assert.equal(nameStillPays(pqTag, { tag: pqTag, classicTag: classic }), pqTag);
  assert.equal(nameStillPays(classic, { tag: classic, classicTag: classic }), classic);
  // the post-quantum read failed this time (or worked only this time): the same person, paid at the fresh form
  assert.equal(nameStillPays(pqTag, { tag: classic, classicTag: classic }), classic);
  assert.equal(nameStillPays(classic, { tag: pqTag, classicTag: classic }), pqTag);
  // the holder set a new post-quantum half on the same key: a change
  assert.equal(nameStillPays(pqTag, { tag: otherHalf, classicTag: classic }), null);
  // the name points at another key now
  assert.equal(nameStillPays(pqTag, { tag: other, classicTag: classicAddress(other)! }), null);
  assert.equal(nameStillPays(classic, { tag: classicAddress(other)!, classicTag: classicAddress(other)! }), null);
});

await test("right before sealing to gloamr2, a dropped GloamNamesPQ read fails the lookup, never answers gloamr1", async () => {
  const { tag: pqTag } = await generateReceiveKey();
  const classic = classicAddress(pqTag)!;
  const { x, y } = receiveTagPoint(pqTag)!;
  const key = receiveTagMlkemKey(pqTag)!;
  let registryReads = 0;
  const registry: NameReader = async () => {
    registryReads++;
    return [HOLDER, x, y, 2_000_000_000n] as const;
  };
  const down: NameReader = async () => {
    throw new Error("rpc dropped");
  };
  const up = (k: Hex): NameReader => async () => [HOLDER, x, y, 2_000_000_000n, k] as const;

  // for the Pay box the registry still answers: the same person's gloamr1
  const loose = await lookupNameRecord("duke", namesReader(down, registry));
  assert.ok(loose && loose !== "failed");
  assert.equal(loose.tag, classic);
  assert.equal(registryReads, 1);
  // right before sealing to gloamr2 it fails, so nothing is sealed classically
  const strict = await lookupNameRecord("duke", namesReader(down, registry, { strict: true }));
  assert.equal(strict, "failed");
  assert.equal(registryReads, 1, "the registry is not read in its place");
  // a strict read that works gives gloamr2 as before
  const ok = await lookupNameRecord("duke", namesReader(up(key), registry, { strict: true }));
  assert.ok(ok && ok !== "failed");
  assert.equal(ok.tag, pqTag);
  assert.equal(nameStillPays(pqTag, ok), pqTag);
  // and a holder who cleared the ML-KEM key on purpose (a read that works, no key) still answers gloamr1
  const cleared = await lookupNameRecord("duke", namesReader(up("0x"), registry, { strict: true }));
  assert.ok(cleared && cleared !== "failed");
  assert.equal(cleared.tag, classic);
  // no GloamNamesPQ configured: the registry answers, strict or not
  const plain = await lookupNameRecord("duke", namesReader(null, registry, { strict: true }));
  assert.ok(plain && plain !== "failed");
  assert.equal(plain.tag, classic);
});

await test("a private claim counts as landed when the name pays either form of the key", async () => {
  const { tag: pqTag } = await generateReceiveKey();
  const classic = classicAddress(pqTag)!;
  const noSleep = { waitMs: 0, everyMs: 1, sleep: async () => {} };
  assert.equal(await waitForNameClaim(async () => ({ tag: classic }), "duke", classic, noSleep), true);
  assert.equal(await waitForNameClaim(async () => ({ tag: pqTag }), "duke", classic, noSleep), true);
  assert.equal(await waitForNameClaim(async () => ({ tag: await freshTag() }), "duke", classic, noSleep), false);
  assert.equal(await waitForNameClaim(async () => null, "duke", classic, noSleep), false);
  assert.equal(await waitForNameClaim(async () => ({ tag: "gloamr1.x" }), "duke", "gloamr1.y", noSleep), false);
});

console.log(`\n${passed} passed`);
