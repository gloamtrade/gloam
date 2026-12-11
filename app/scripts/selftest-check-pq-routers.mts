/**
 * Self-test: the read-only check of the post-quantum swap routers on chain
 * (scripts/check-pq-routers-live.mts), offline.
 *
 *  - what each chain's router must read as comes from router-pq.json, the SDK's
 *    PQ_VAULTS and pq-plan.json, which agree, with a runtime code hash for every chain
 *  - the app and the SDK switch on the same routers
 *  - a router as pinned passes; missing code, other code, another vault, treasury, owner,
 *    venue or WETH, a pending handover, a Safe under 2 signatures and an owner on Tempo
 *    each fail
 *
 * The chain is a stand-in Reader, so nothing reaches any host.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-check-pq-routers.mts
 */
import assert from "node:assert/strict";
import { decodeFunctionData, encodeAbiParameters, keccak256, parseAbi, type Address, type Hex } from "viem";

globalThis.fetch = (async (url: unknown) => {
  throw new Error(`selftest-check-pq-routers: no network calls allowed (${String(url)})`);
}) as typeof fetch;

const check = await import("./check-pq-routers-live.mjs");
const { VAULT_SWAP_PQ_ADDRESS, VAULT_SWAP_PQ_LIVE } = await import("../src/lib/vaultSwap");
const sdk = await import("@gloamtrade/sdk");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  void name;
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const ABI = parseAbi([
  "function vault() view returns (address)",
  "function treasury() view returns (address)",
  "function owner() view returns (address)",
  "function pendingOwner() view returns (address)",
  "function poolManager() view returns (address)",
  "function weth() view returns (address)",
  "function dex() view returns (address)",
  "function getThreshold() view returns (uint256)",
]);

/** A chain that answers as `answers` says, per address and function. */
function chain(code: Record<string, Hex>, answers: Record<string, Partial<Record<string, Address | bigint>>>): import("./check-pq-routers-live.mjs").Reader {
  return {
    code: async (at) => code[at.toLowerCase()],
    call: async (at, data) => {
      const { functionName } = decodeFunctionData({ abi: ABI, data });
      const v = answers[at.toLowerCase()]?.[functionName];
      if (v === undefined) return null;
      return typeof v === "bigint" ? encodeAbiParameters([{ type: "uint256" }], [v]) : encodeAbiParameters([{ type: "address" }], [v]);
    },
  };
}

const CODE: Hex = "0x6080604052";
const SAFE_CODE: Hex = "0x60016002";
const ZERO = "0x0000000000000000000000000000000000000000" as Address;

await test("each pinned chain's expectations agree across router-pq.json, the SDK and the plan, with a runtime code hash", () => {
  for (const id of [4663, 4217, 8453, 1, 99901, 56]) {
    const e = check.expectedFor(id);
    assert.ok(same(e.address, VAULT_SWAP_PQ_ADDRESS[id]!), `${id}: the pinned address`);
    assert.ok(same(e.vault, sdk.PQ_VAULTS[id]!.pool!), `${id}: the SDK's post-quantum vault`);
    assert.match(e.runtimeCodeHash, /^0x[0-9a-f]{64}$/, `${id}: a runtime code hash`);
    assert.ok(same(e.treasury, "0xB3900ac9350903218e4c7597bAb0f008F01B30B8"), "the treasury");
  }
  assert.equal(check.expectedFor(4217).venue, "tempo");
  assert.equal(check.expectedFor(4217).owner, undefined, "Tempo: no owner");
  for (const id of [4663, 8453, 1, 56]) assert.ok(check.expectedFor(id).safe && same(check.expectedFor(id).owner!, check.OWNER_SAFE), `${id}: the Safe`);
  assert.ok(!check.expectedFor(99901).safe, "Elysium: the owner wallet");
  // BNB Chain: Uniswap v4 there, with WBNB
  const bnb = check.expectedFor(56);
  assert.equal(bnb.venue, "v4");
  assert.ok(same(bnb.poolManager!, "0x28e2Ea090877bF75740558f6BFB36A5ffeE9e9dF") && same(bnb.weth!, "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c"));
  assert.ok(check.PUBLIC_RPC[56], "a public RPC to read it from");
  assert.throws(() => check.expectedFor(5042), /no post-quantum router is pinned/);
});

await test("the app and the SDK switch on the same routers", () => {
  assert.deepEqual(check.liveChains(), Object.keys(VAULT_SWAP_PQ_LIVE).map(Number).filter((id) => VAULT_SWAP_PQ_LIVE[id]).sort((a, b) => a - b));
  for (const id of check.liveChains()) assert.ok(same(sdk.VAULT_SWAP_PQ_LIVE[id]!, VAULT_SWAP_PQ_LIVE[id]!), `${id}`);
  assert.deepEqual(check.liveChains(), [1, 56, 4217, 4663, 8453, 99901], "all six, as it ships (BNB Chain's since 11 December 2026)");
  const saved = sdk.VAULT_SWAP_PQ_LIVE[8453];
  sdk.VAULT_SWAP_PQ_LIVE[8453] = null;
  try {
    assert.throws(() => check.liveChains(), /VAULT_SWAP_PQ_LIVE\[8453\] differs/);
  } finally {
    sdk.VAULT_SWAP_PQ_LIVE[8453] = saved ?? null;
  }
});

/** Robinhood Chain's expectations with this test's code standing in for the reviewed build. */
const rh = { ...check.expectedFor(4663), runtimeCodeHash: keccak256(CODE) };
const tempo = { ...check.expectedFor(4217), runtimeCodeHash: keccak256(CODE) };
const good = (over: Partial<Record<string, Address | bigint>> = {}, safe: Partial<Record<string, Address | bigint>> = { getThreshold: 2n }) =>
  chain(
    { [rh.address.toLowerCase()]: CODE, [check.OWNER_SAFE.toLowerCase()]: SAFE_CODE },
    {
      [rh.address.toLowerCase()]: { vault: rh.vault, treasury: rh.treasury, owner: rh.owner!, pendingOwner: ZERO, poolManager: rh.poolManager!, weth: rh.weth!, ...over },
      [check.OWNER_SAFE.toLowerCase()]: safe,
    },
  );
const fails = (lines: { ok: boolean; what: string }[]) => lines.filter((l) => !l.ok).map((l) => l.what);

await test("a router as pinned passes every check", async () => {
  const lines = await check.checkRouter(rh, good());
  assert.deepEqual(fails(lines), []);
  assert.equal(lines.length, 8, "code, vault, treasury, owner, handover, PoolManager, WETH, Safe");
});

await test("no code, or other code, fails", async () => {
  assert.match(fails(await check.checkRouter(rh, chain({}, {})))[0]!, /no code .*not deployed yet/);
  assert.match(fails(await check.checkRouter({ ...rh, runtimeCodeHash: keccak256("0x00") }, good()))[0]!, /not the reviewed build/);
});

await test("another vault, treasury, owner, PoolManager or WETH fails, and so does a pending handover", async () => {
  const other = "0x000000000000000000000000000000000000bEEF" as Address;
  assert.match(fails(await check.checkRouter(rh, good({ vault: other })))[0]!, /bound to the post-quantum vault is 0x0+bEEF/i);
  assert.match(fails(await check.checkRouter(rh, good({ treasury: other })))[0]!, /treasury is/);
  assert.match(fails(await check.checkRouter(rh, good({ owner: other })))[0]!, /owner: the Gloam Owner Safe is/);
  assert.match(fails(await check.checkRouter(rh, good({ pendingOwner: other })))[0]!, /a handover is pending/);
  assert.match(fails(await check.checkRouter(rh, good({ poolManager: other })))[0]!, /PoolManager is/);
  assert.match(fails(await check.checkRouter(rh, good({ weth: other })))[0]!, /WETH is/);
  assert.match(fails(await check.checkRouter(rh, good({ vault: undefined })))[0]!, /unreadable/);
});

await test("the owner Safe must need 2 signatures or more, and have code", async () => {
  assert.match(fails(await check.checkRouter(rh, good({}, { getThreshold: 1n })))[0]!, /needs 1 signatures, under 2/);
  const noSafe = chain(
    { [rh.address.toLowerCase()]: CODE },
    { [rh.address.toLowerCase()]: { vault: rh.vault, treasury: rh.treasury, owner: rh.owner!, pendingOwner: ZERO, poolManager: rh.poolManager!, weth: rh.weth! } },
  );
  assert.match(fails(await check.checkRouter(rh, noSafe))[0]!, /has no code on this chain/);
});

await test("Tempo: its exchange and no owner", async () => {
  const at = tempo.address.toLowerCase();
  const t = (over: Partial<Record<string, Address | bigint>> = {}) =>
    chain({ [at]: CODE }, { [at]: { vault: tempo.vault, treasury: tempo.treasury, dex: tempo.dex!, ...over } });
  const lines = await check.checkRouter(tempo, t());
  assert.deepEqual(fails(lines), []);
  assert.ok(lines.some((l) => l.what === "no owner"));
  assert.match(fails(await check.checkRouter(tempo, t({ owner: check.OWNER_SAFE })))[0]!, /should have no owner/);
  assert.match(fails(await check.checkRouter(tempo, t({ dex: "0x000000000000000000000000000000000000bEEF" })))[0]!, /stablecoin exchange is/);
});

console.log(`selftest-check-pq-routers: ${passed} tests passed`);
