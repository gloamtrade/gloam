/**
 * Short claim and request links (src/shortLink): a seed makes the secret the
 * transfer witness proves, every network and token round-trips to the same note,
 * the commitment worked out again is the one on chain, a payment with a 32-byte
 * secret still gets a short link, request links read back exactly, and a link
 * cut or changed on the way is refused. The app's own cross-checks run in
 * app/scripts/selftest-short-links.
 *
 * Run after build:  node test/shortLink.selftest.mjs
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { keccak256 } from "viem";

// Elysium: the config as committed, then again in a child with placeholder
// values put in before the SDK loads (the same way test/elysium.selftest does).
const MODE = process.env.GLOAM_SELFTEST_SHORTLINK ?? "committed";
const ELY = { chainId: 99901, pool: "0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194", usdc: "0x00000000000000000000000000000000000E1a5c" };
const ELY_TEST = { chainId: 99801, pool: "0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194", usdc: "0x7D29d8047B905000459c0E80c34a26CeedcB47b2" };
const elysium = await import("../dist/elysium.js");
if (MODE === "filled") {
  Object.assign(elysium.ELYSIUM_MAINNET, {
    chainId: ELY.chainId,
    rpcUrl: "https://rpc.elysium.example",
    explorerUrl: "https://explorer.elysium.example",
    usdc: ELY.usdc,
    usdcDecimals: 6,
    pool: ELY.pool,
    deployBlock: 1_234n,
  });
  Object.assign(elysium.ELYSIUM_TESTNET, { pool: ELY_TEST.pool, deployBlock: 5_678n });
}
const {
  SHORT_LINK_WHERE,
  buildPaymentRequestLink,
  buildShortPaymentRequestLink,
  buildTransferWitness,
  decodeNotePackage,
  decodeShortClaim,
  decodeShortRequest,
  encodeNotePackage,
  encodeShortClaim,
  encodeShortRequest,
  fieldToHex,
  fromBase62,
  generateReceiveKey,
  gloamNetworks,
  noteCommitmentPoseidon,
  parsePaymentRequestLink,
  randomNoteSeed,
  readShortClaim,
  seedToSecret,
  shortClaimLink,
  toBase62,
  NATIVE_ASSET,
} = await import("../dist/index.js");

let n = 0;
const bytesOf = (h) => Uint8Array.from(h.slice(2).match(/../g).map((b) => parseInt(b, 16)));

// base62 round trip
for (const b of [Uint8Array.of(1), Uint8Array.of(0x1f, 0, 0, 7), crypto.getRandomValues(new Uint8Array(40)).map((x, i) => (i ? x : x | 1))]) {
  assert.deepEqual(fromBase62(toBase62(b)), b);
  assert.match(toBase62(b), /^[0-9A-Za-z]+$/);
  n += 2;
}

// a fixed vector, so app and SDK (and any later version) agree on the seed -> secret map
assert.equal(
  fieldToHex(seedToSecret(new Uint8Array(16))),
  fieldToHex(BigInt(`0x${"0".repeat(64)}`) | (BigInt((await import("viem")).keccak256(new Uint8Array([...new TextEncoder().encode("gloam/note-seed/v1"), ...new Uint8Array(16)]))) & ((1n << 248n) - 1n)))
);
n++;

// seed -> witness -> commitment -> short link -> same note
const { seed } = randomNoteSeed();
const w = await buildTransferWitness({
  secretHex: fieldToHex(42n),
  amountIn: 10_000_000n,
  amountPay: 2_500_000n,
  asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  path: { root: 0n, leaf: 0n, pathElements: [], pathIndices: [] },
  paySeed: seed,
});
assert.equal(BigInt(w.paymentNote.secret), seedToSecret(bytesOf(seed)));
const body = encodeShortClaim({ ...w.paymentNote, pool: "0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194", chainId: 4663 });
const back = await decodeShortClaim(body);
assert.equal(back.commitment, w.paymentNote.commitment, "the commitment worked out is the one on chain");
assert.equal(back.secret, w.paymentNote.secret);
assert.equal(back.seed, seed);
assert.ok(shortClaimLink(body).length <= 55, shortClaimLink(body));
// the gloam1 package keeps the seed both ways
assert.equal(decodeNotePackage(encodeNotePackage({ ...w.paymentNote, pool: "0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194", chainId: 4663 })).seed, seed);
n += 6;

// every network and token, seed and 32-byte secret forms
const NO_IDS_YET = new Set([56]);
// Single places with no id yet: native HYPE on Elysium mainnet (listed in the SDK from 0.14.1) and CLOAK there
// (listed after 0.15.0).
const NO_ID_PLACES = new Set([`99901:${NATIVE_ASSET.toLowerCase()}`, "99901:0x5ded55d1b995088658fd9cd7c4df7d7005a8d877"]);
for (const net of gloamNetworks()) {
  for (const [i, asset] of net.assets.entries()) {
    const hasId = SHORT_LINK_WHERE.some((x) => x.chainId === net.chainId && x.pool.toLowerCase() === net.pool.toLowerCase() && x.asset.toLowerCase() === asset.address.toLowerCase());
    // BNB Chain has no table ids yet (DEPLOY-BNB.md), nor do Elysium's HYPE and CLOAK: their links are written
    // out in full (id 0) and must still read back below. Ids are forever, so they are given in a later
    // release, once.
    if (NO_IDS_YET.has(net.chainId) || NO_ID_PLACES.has(`${net.chainId}:${asset.address.toLowerCase()}`)) assert.ok(!hasId, `${net.key} ${asset.symbol}: no id yet, written out in full`);
    else assert.ok(hasId, `${net.key} ${asset.symbol} has an id`);
    for (const useSeed of [true, false]) {
      const s = useSeed ? randomNoteSeed() : { seed: undefined, secret: BigInt(`0x${(i + 1).toString(16).repeat(62)}`) };
      const amount = (10n ** BigInt(asset.decimals) * BigInt(i + 3)).toString();
      const commitment = fieldToHex(await noteCommitmentPoseidon(s.secret, BigInt(amount), asset.address));
      const p = { pool: net.pool, asset: asset.address, amountWei: amount, secret: fieldToHex(s.secret), chainId: net.chainId, seed: s.seed, note: i ? "agent-42" : undefined };
      const d = await decodeShortClaim(encodeShortClaim(p));
      assert.equal(d.commitment, commitment, `${net.key} ${asset.symbol}`);
      assert.equal(d.amountWei, amount);
      assert.equal(d.chainId, net.chainId);
      assert.equal(d.note, p.note);
      n += 4;
    }
    n++;
  }
}

// damage is refused
assert.throws(() => readShortClaim(body.slice(0, -1)), /cut off or damaged/);
assert.throws(() => readShortClaim(body.slice(1)), /cut off or damaged/);
n += 2;

// requests: the short link reads back as the long one does
// A short link carries the P-256 point only, so a classic tag is what it shortens.
const { tag } = await generateReceiveKey({ postQuantum: false });
{
  // A post-quantum tag has its ML-KEM key in it too (1.7k characters): the long link it is, so nothing is dropped.
  const pq = await generateReceiveKey();
  const net = gloamNetworks()[0];
  const params = { payTo: pq.tag, network: net, asset: net.assets[0].address, amount: "1" };
  const link = buildShortPaymentRequestLink(params);
  assert.equal(link, buildPaymentRequestLink(params), "a gloamr2 request keeps its long link");
  assert.equal(parsePaymentRequestLink(link).payTo, pq.tag);
  n += 2;
}
for (const net of gloamNetworks()) {
  for (const asset of net.assets) {
    const params = { payTo: tag, network: net, asset: asset.address, amount: asset.decimals >= 2 ? "12.5" : "7", note: "Invoice 042", name: "Robin" };
    const short = buildShortPaymentRequestLink(params);
    assert.match(short, /^https:\/\/gloam\.trade\/r#[0-9A-Za-z]+$/);
    assert.deepEqual(parsePaymentRequestLink(short), parsePaymentRequestLink(buildPaymentRequestLink(params)), `${net.key} ${asset.symbol}`);
    n += 2;
  }
}

// Elysium is id 45 (mainnet USDC), 46 (testnet USDC) and 47 (mainnet KNTQ), at the end of the table;
// each reserved until its network's values are in.
const KNTQ = "0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0";
assert.equal(SHORT_LINK_WHERE.length, 47, "44 places, then Elysium mainnet's USDC as 45, its testnet's as 46 and mainnet KNTQ as 47");
{
  const usdg = encodeShortClaim({ pool: "0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194", asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", amountWei: "1000000", secret: fieldToHex(seedToSecret(new Uint8Array(16).fill(7))), seed: `0x${"07".repeat(16)}`, chainId: 4663 });
  const raw = fromBase62(usdg);
  assert.equal(raw[1], 1, "Robinhood Chain USDG is id 1");
  // The same record, naming id 45, with its check made again.
  const withId = (id) => {
    const body = raw.slice(0, -1);
    body[1] = id;
    const check = Uint8Array.from(keccak256(body).slice(2, 4).match(/../g).map((b) => parseInt(b, 16)));
    return toBase62(new Uint8Array([...body, ...check]));
  };
  const link45 = withId(45);
  const link46 = withId(46);
  const link47 = withId(47);
  // As committed, Elysium mainnet's values are in and its testnet's pool is not, so each id is
  // checked against whatever src/elysium.ts holds; the "filled" child puts placeholders in both.
  const ely = elysium.elysiumMainnetConfig();
  const elyTest = elysium.elysiumTestnetConfig();
  const reserved = { chainId: 0, pool: "0x0000000000000000000000000000000000000000", asset: "0x0000000000000000000000000000000000000000" };
  if (ely) {
    const w = SHORT_LINK_WHERE[44];
    assert.equal(w.chainId, ely.chainId, "id 45 is Elysium");
    assert.equal(w.pool, ely.pool);
    assert.equal(w.asset.toLowerCase(), ely.usdc.toLowerCase(), "id 45 is Elysium's USDC");
    const back = readShortClaim(link45);
    assert.equal(back.chainId, ely.chainId);
    assert.equal(back.asset.toLowerCase(), ely.usdc.toLowerCase(), "id 45 reads as Elysium's USDC");
    assert.ok(gloamNetworks().some((x) => x.key === "elysium-mainnet"), "Elysium was in the round trips above");
    if (MODE === "filled") assert.equal(ely.pool, ELY.pool, "the placeholder values were used");
    n += 5;
    // id 47: KNTQ in the same vault, and a KNTQ claim there is written with it
    const k = SHORT_LINK_WHERE[46];
    assert.deepEqual({ chainId: k.chainId, pool: k.pool, asset: k.asset.toLowerCase() }, { chainId: ely.chainId, pool: ely.pool, asset: KNTQ.toLowerCase() }, "id 47 is Elysium's KNTQ");
    const kBack = readShortClaim(link47);
    assert.equal(kBack.chainId, ely.chainId);
    assert.equal(kBack.pool, ely.pool);
    assert.equal(kBack.asset.toLowerCase(), KNTQ.toLowerCase(), "id 47 reads as KNTQ");
    const kntqSecret = fieldToHex(seedToSecret(new Uint8Array(16).fill(9)));
    const kntqClaim = { pool: ely.pool, asset: KNTQ, amountWei: "25000000000000000000", secret: kntqSecret, seed: `0x${"09".repeat(16)}`, chainId: ely.chainId };
    const kBody = encodeShortClaim(kntqClaim);
    assert.equal(fromBase62(kBody)[1], 47, "a KNTQ claim on Elysium is written with id 47");
    const kDecoded = await decodeShortClaim(kBody);
    assert.equal(kDecoded.commitment, fieldToHex(await noteCommitmentPoseidon(seedToSecret(new Uint8Array(16).fill(9)), 25_000_000_000_000_000_000n, KNTQ)), "and opens to the same note");
    // a KNTQ request on Elysium (18 decimals) is written with id 47 too and reads back the same
    const kReq = encodeShortRequest({ to: tag, chainId: ely.chainId, asset: KNTQ, decimals: 18, amount: "12.5", note: "Invoice 042" });
    assert.equal(fromBase62(kReq)[2], 47, "a KNTQ request on Elysium is written with id 47");
    assert.deepEqual(
      decodeShortRequest(kReq, (c, a) => (c === ely.chainId && a.toLowerCase() === KNTQ.toLowerCase() ? 18 : null)),
      { to: tag, chainId: ely.chainId, asset: k.asset, amount: "12.5", note: "Invoice 042" },
      "KNTQ request"
    );
    n += 9;
  } else {
    assert.deepEqual({ ...SHORT_LINK_WHERE[44] }, reserved, "id 45 is reserved");
    assert.deepEqual({ ...SHORT_LINK_WHERE[46] }, reserved, "id 47 is reserved");
    assert.throws(() => readShortClaim(link45), /cut off or damaged/, "a reserved id is refused");
    assert.throws(() => readShortClaim(link47), /cut off or damaged/, "id 47 too");
    assert.ok(!gloamNetworks().some((x) => x.key === "elysium-mainnet"), "no Elysium network");
    // A link to the reserved place's chain 0 is never given id 45.
    const zero = encodeShortClaim({ pool: "0x0000000000000000000000000000000000000000", asset: "0x0000000000000000000000000000000000000000", amountWei: "1", secret: fieldToHex(5n), chainId: 0 });
    assert.ok(zero === null || fromBase62(zero)[1] !== 45, "chain 0 never reads as id 45");
    n += 6;
  }
  if (elyTest) {
    const t = SHORT_LINK_WHERE[45];
    assert.equal(t.chainId, ELY_TEST.chainId, "id 46 is Elysium testnet");
    assert.equal(t.asset.toLowerCase(), ELY_TEST.usdc.toLowerCase(), "id 46 is its test USDC");
    assert.equal(readShortClaim(link46).chainId, ELY_TEST.chainId, "id 46 reads as Elysium testnet");
    assert.ok(gloamNetworks().some((x) => x.key === "elysium"), "Elysium testnet was in the round trips above");
    n += 4;
  } else {
    assert.deepEqual({ ...SHORT_LINK_WHERE[45] }, reserved, "id 46 is reserved");
    assert.throws(() => readShortClaim(link46), /cut off or damaged/, "id 46 too");
    n += 2;
  }
  if (MODE === "filled") assert.ok(ely && elyTest, "the filled run has both");
}

if (MODE === "committed") {
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...process.env, GLOAM_SELFTEST_SHORTLINK: "filled" }, encoding: "utf8" });
  if (child.status !== 0) {
    console.error(child.stdout, child.stderr);
    assert.fail("the filled run failed");
  }
  process.stdout.write(child.stdout);
  n++;
}
console.log(`shortLink selftest (${MODE}): ${n} checks passed`);
