/**
 * Self-test: private launches and buys on Montra (lib/montra). The launch hash, the
 * buy hash, the escrow and the exit digest are the ones GloamMontraLauncher gives
 * (read with `cast call` from the compiled launcher on an Elysium fork: fixed vectors
 * below), the plain launch checks refuse what the launcher refuses, a request or a
 * backup is read back field by field, and Montra's launch menu is read safely.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-montra.mts
 */
import assert from "node:assert/strict";
import { zeroAddress, type Address, type Hex } from "viem";
import {
  MONTRA_HOLDERS,
  NO_PERMIT,
  canExitMontra,
  isMontraVaultAsset,
  launchFromJson,
  launchToJson,
  montraBuyHash,
  montraBuyJsonOf,
  montraEscrowAddress,
  montraExitAccount,
  montraExitDigest,
  montraInfoOf,
  montraLaunchHash,
  montraLaunchJsonOf,
  montraLaunchProblem,
  montraRefundAmount,
  montraRowsFrom,
  pickMontraRow,
  type MontraBuy,
  type MontraLaunchParams,
} from "../src/lib/montra";

let passed = 0;
const ok = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
};

// GloamMontraLauncher deployed by the anvil default account (nonce 0) on an Elysium fork.
const LAUNCHER: Address = "0x851356ae760d987E095750cCeb3bC6014560891C";
const TO: Address = "0x00000000000000000000000000000000000000bb";

const launch: MontraLaunchParams = {
  name: "Quiet Launch",
  symbol: "QUIET",
  metadataURI: "ipfs://abc",
  profile: { logo: "ipfs://img", description: "desc", socials: { telegram: "t", twitter: "x", discord: "", website: "https://q.xyz", extra: "" } },
  configId: 3n,
  supply: 0n,
  salt: `0x${"11".repeat(32)}`,
  feeRecipients: ["0x00000000000000000000000000000000000000aa", MONTRA_HOLDERS],
  feeShares: [6000, 4000],
  firstBuyAmount: 500000000000000000n,
  firstBuyMinOut: 0n,
  permit: { ...NO_PERMIT },
};

const buy: MontraBuy = {
  key: {
    currency0: zeroAddress,
    currency1: "0x00000000000000000000000000000000000000cc",
    fee: 8388608,
    tickSpacing: 200,
    hooks: "0x00000000000000000000000000000000000000dd",
  },
  zeroForOne: true,
  minAmountOut: 12345n,
  to: TO,
  keep: 10000000000000000n,
  router: "0xc6E9a8E1a99023B67067B8A3605403b8d7B3A157",
};

await ok("the launch hash matches the compiled launcher's launchHash", () => {
  assert.equal(montraLaunchHash(launch, TO), "0x6c6f1f53d5bfc424b68395c6347ef782208c894e735b0216803ac040eb4be3ea");
});

await ok("the buy hash matches the compiled launcher's buyHash", () => {
  assert.equal(montraBuyHash(buy), "0x9957cbe007b3be3f34a2cc9189d777afd95e81c485bd8e1ff60baae04fe647b8");
});

await ok("the escrow matches the compiled launcher's escrowFor", () => {
  const got = montraEscrowAddress(LAUNCHER, zeroAddress, {
    nullifier: `0x${"22".repeat(32)}`,
    amount: 1000000000000000000n,
    actionHash: `0x${"33".repeat(32)}`,
    refundCommitment: `0x${"44".repeat(32)}`,
    refundAmount: 990000000000000000n,
    exitKey: "0x00000000000000000000000000000000000000ff",
    deadline: 1800000000n,
  });
  assert.equal(got, "0x16DB19ecf28AbF55BD0556E13e3c46751476ced9");
});

await ok("the exit digest matches the compiled launcher's", () => {
  assert.equal(
    montraExitDigest(99901, LAUNCHER, "0x00000000000000000000000000000000000000aa", TO),
    "0xe85b6b36807631e27177432bc59a4bab941da24186ae0eaad53b954c95d5e295"
  );
});

await ok("the exit key comes from the refund secret, the same every time", () => {
  const secret: Hex = `0x${"5a".repeat(32)}`;
  assert.equal(montraExitAccount(secret).address, montraExitAccount(secret).address);
  assert.notEqual(montraExitAccount(secret).address, montraExitAccount(`0x${"5b".repeat(32)}`).address);
});

await ok("the refund note is the note less 1%", () => {
  assert.equal(montraRefundAmount(1000000000000000000n), 990000000000000000n);
});

await ok("the launch checks pass a good launch and refuse a bad one", () => {
  assert.equal(montraLaunchProblem(launch, TO), null);
  assert.ok(montraLaunchProblem({ ...launch, name: "" }, TO));
  assert.ok(montraLaunchProblem({ ...launch, name: "x".repeat(49) }, TO));
  assert.ok(montraLaunchProblem({ ...launch, symbol: "X".repeat(13) }, TO));
  assert.ok(montraLaunchProblem({ ...launch, feeShares: [6000, 3999] }, TO));
  assert.ok(montraLaunchProblem({ ...launch, feeRecipients: [zeroAddress, MONTRA_HOLDERS] }, TO));
  assert.ok(montraLaunchProblem({ ...launch, supply: 1n }, TO));
  assert.ok(montraLaunchProblem({ ...launch, permit: { ...NO_PERMIT, v: 27 } }, TO));
  assert.ok(montraLaunchProblem(launch, MONTRA_HOLDERS));
  assert.ok(montraLaunchProblem(launch, zeroAddress));
});

await ok("a launch survives the note store and the relay body", () => {
  const json = launchToJson(launch, TO);
  const back = montraLaunchJsonOf(JSON.parse(JSON.stringify(json)));
  assert.ok(back);
  const { p, to } = launchFromJson(back);
  assert.equal(to, TO);
  assert.equal(montraLaunchHash(p, to), montraLaunchHash(launch, TO));
  assert.equal(montraLaunchJsonOf({ ...json, name: "x".repeat(49) }), undefined);
  assert.equal(montraLaunchJsonOf({ ...json, salt: "0x11" }), undefined);
  assert.equal(montraLaunchJsonOf({ ...json, feeRecipients: [] , feeShares: [] }), undefined);
  assert.equal(montraLaunchJsonOf({ ...json, configId: "-1" }), undefined);
  assert.equal(montraLaunchJsonOf(null), undefined);
});

await ok("a refund's info is read back with exactly one of launch or buy", () => {
  const base = { launcher: LAUNCHER, asset: zeroAddress, amount: "1000", exitKey: "0x00000000000000000000000000000000000000ff", deadline: "1800000000" };
  assert.ok(montraInfoOf({ ...base, launch: launchToJson(launch, TO) }));
  assert.equal(montraInfoOf({ ...base }), undefined);
  assert.equal(montraInfoOf({ ...base, launch: launchToJson(launch, TO), buy: {} }), undefined);
  assert.equal(montraBuyJsonOf({}), undefined);
  assert.equal(montraInfoOf({ ...base, asset: "0x00000000000000000000000000000000000000cc", launch: launchToJson(launch, TO) }), undefined);
});

await ok("only HYPE and KNTQ pay", () => {
  assert.ok(isMontraVaultAsset(zeroAddress));
  assert.ok(isMontraVaultAsset("0xE45A355D9E9CAD2AD85F2D03E3EE3102A036ACF0"));
  assert.ok(!isMontraVaultAsset("0xb47c000000000000000000000000000000000b65"));
});

await ok("Montra's menu: HYPE rows that are on, the lowest id per tier and window", () => {
  const rows = montraRowsFrom({
    configs: [
      { id: 7, enabled: true, quote: zeroAddress, totalFeePips: 10000, earlyBuyFeeWindow: 60, openingUsd: 3000 },
      { id: 2, enabled: true, quote: zeroAddress, totalFeePips: 10000, earlyBuyFeeWindow: 60 },
      { id: 3, enabled: false, quote: zeroAddress, totalFeePips: 20000, earlyBuyFeeWindow: 0 },
      { id: 4, enabled: true, quote: "0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0", totalFeePips: 10000, earlyBuyFeeWindow: 0 },
      { id: "5", enabled: true, quote: zeroAddress, totalFeePips: 10000, earlyBuyFeeWindow: 0 },
      null,
    ],
  });
  assert.deepEqual(rows.map((r) => r.id), [7, 2]);
  assert.equal(pickMontraRow(rows, 10000, 60)?.id, 2);
  assert.equal(pickMontraRow(rows, 10000, 0), null);
  assert.deepEqual(montraRowsFrom({}), []);
  assert.deepEqual(montraRowsFrom(null), []);
});

await ok("the exit shows only for a stuck launch or buy", () => {
  const stuck = { montra: { exitKey: "0x00000000000000000000000000000000000000ff" as Address }, sweptFrom: {}, sweepPending: true, refundHeld: "blocked" as const };
  assert.ok(canExitMontra(stuck));
  assert.ok(!canExitMontra({ ...stuck, montra: undefined }));
});

console.log(`\n${passed} passed`);
