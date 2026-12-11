/**
 * Self-test: private swaps through the routers bound to the post-quantum vaults
 * (lib/vaultSwap VAULT_SWAP_PQ_*, lib/relay/server relayVaultSwap and stagedSpend), against a
 * fake chain whose nodes refuse a raw transaction over the chain's size limit, as Base
 * (131,072 bytes) and Robinhood Chain (95,000) do. The proofs are the real fixtures
 * (contracts/test/fixtures/pq).
 *
 *  - the switches: what ships is the address on all five mainnets with the flag off, and none
 *    on BNB Chain, whose router is not deployed yet;
 *    an address in VAULT_SWAP_PQ_LIVE that is the pinned one makes the relay know the router
 *    (refunds, exits), and NEXT_PUBLIC_PQ_SWAPS on as well sends new swaps through it; an
 *    unpinned address, or a network that never moved, leaves it off
 *  - stagedSpend: a swap through a post-quantum router is cut only inside its note's
 *    unshield proof, forward() names the router and fits; its refund needs no plan; a swap
 *    through an old router is never staged
 *  - the gas the relay pays at most counts each post-quantum proof the vault checks
 *  - Base: a swap goes as stageMany writes, then forward() to GloamProofStage; every raw
 *    transaction fits; forward() rebuilds the very call the dry run checked; the vault read
 *    is the post-quantum one
 *  - Base: its refund (placeholders and one shield proof) goes straight to the router
 *  - Base, with the flag off again: a waiting swap's exit through that router still goes
 *  - Robinhood Chain: a refund through the old router v2 reads the old vault, with Groth16
 *    proofs, as before the move; a new swap through it is refused (swap_router_old)
 *  - BNB Chain, switched on here as the deploy PR would: its own pools, WBNB, USDT and USDC at
 *    18 decimals, the checked-chain stops, and a swap call that fits in parts
 *
 * fetch is stubbed: nothing reaches any host. The relay key is a throwaway made here.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-pq-swap.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeFunctionData, encodeFunctionData, keccak256, pad, parseTransaction, size, toEventSelector, toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.CHAINALYSIS_API_KEY;
process.env.SCREENING_CHAINALYSIS_ORACLE = "0"; // no live Ethereum read: selftest-screening-oracle covers the oracle
delete process.env.NEXT_PUBLIC_PQ_SWAPS;
process.env.GLOAM_RELAYER_PRIVATE_KEY = generatePrivateKey();
process.env.NEXT_PUBLIC_PQ_VAULTS = "1";

const { PROOF_STAGE_ABI, PROOF_STAGE_ADDRESS, joinPlan, proofPartAddress, swapProofSpan, swapStagePlan } = await import("@gloamtrade/sdk");
const relay = await import("../src/lib/relay/server");
const { RelayError, relayVaultSwap, sendGasMost, stagedSpend } = relay;
const { getNetwork } = await import("../src/lib/networks");
const vs = await import("../src/lib/vaultSwap");
const {
  VAULT_SWAP_PQ_ADDRESS,
  VAULT_SWAP_PQ_LIVE,
  VAULT_SWAP_V2_ROUTER,
  BNB_SWAP_POOLS,
  DOLLARS,
  encodeRoute,
  liveSwapMainnets,
  pegGapBps,
  swapBufferBps,
  swapChecked,
  swapDeadlineSeconds,
  pqSwapsOn,
  refundAmountFor,
  routesBetween,
  swapPqLive,
  swapRouterFor,
  swapRoutersOn,
  swapsPausedForMove,
  vaultSwapAssets,
  vaultSwapRouter,
  vaultSwapV3Abi,
  vaultSwapAbi,
} = vs;

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// ---------------------------------------------------------------- fake chain

const SEL = {
  spent: toFunctionSelector("spent(bytes32)"),
  isKnownRoot: toFunctionSelector("isKnownRoot(bytes32)"),
  commitmentSeen: toFunctionSelector("commitmentSeen(bytes32)"),
  fee: toFunctionSelector("withdrawFeeBps()"),
  balanceOf: toFunctionSelector("balanceOf(address)"),
  limitsOn: toFunctionSelector("depositLimitsOn()"),
  stageMany: toFunctionSelector("stageMany(bytes[])"),
  forward: toFunctionSelector("forward(address,bytes,uint256,address[])"),
};
const UNSHIELDED = toEventSelector("Unshielded(bytes32,address,address,uint256)");
const word = (v: bigint | number | boolean) => `0x${BigInt(v).toString(16).padStart(64, "0")}`;
const Z32 = `0x${"00".repeat(32)}`;
const BLOCK = {
  number: "0x1", hash: `0x${"12".repeat(32)}`, parentHash: Z32, nonce: "0x0000000000000000", sha3Uncles: Z32, logsBloom: `0x${"00".repeat(256)}`,
  transactionsRoot: Z32, stateRoot: Z32, receiptsRoot: Z32, miner: `0x${"00".repeat(20)}`, difficulty: "0x0", totalDifficulty: "0x0", extraData: "0x",
  size: "0x1", gasLimit: "0x2625a00", gasUsed: "0x0", timestamp: "0x1", baseFeePerGas: "0x1", transactions: [], uncles: [],
};
const LIMIT: Record<number, number> = { 8453: 131_072, 4663: 95_000 };
const chain = {
  gasPrice: 1_000_000n,
  nonce: 0,
  written: new Set<string>(),
  dryRuns: [] as { to: string; data: Hex }[],
  /** nullifiers the vault has spent (lowercase) */
  spent: new Set<string>(),
  /** the eth_calls the relay made: where, and which function */
  reads: [] as { to: string; sel: string }[],
  /** receipts of transactions the test made up (an unshield that paid an escrow) */
  receipts: new Map<string, unknown>(),
};
type Sent = { to: string; data: Hex; raw: number; gas: bigint };
const sent: Sent[] = [];

type RpcReq = { id: number; method: string; params?: unknown[] };
function answer(r: RpcReq, chainId: number): unknown {
  switch (r.method) {
    case "eth_chainId":
      return toHex(chainId);
    case "eth_blockNumber":
      return "0x1";
    case "eth_getBlockByNumber":
      return { ...BLOCK, baseFeePerGas: toHex(chain.gasPrice) };
    case "eth_getTransactionCount":
      return toHex(chain.nonce);
    case "eth_getTransactionByHash":
      return null;
    case "eth_maxPriorityFeePerGas":
      return "0x1";
    case "eth_gasPrice":
      return toHex(chain.gasPrice);
    case "eth_getBalance":
      return toHex(10n ** 21n);
    case "eth_getCode": {
      const a = String(r.params?.[0]).toLowerCase();
      if (a === PROOF_STAGE_ADDRESS.toLowerCase()) return "0x6080604052";
      return chain.written.has(a) ? "0x00ff" : "0x";
    }
    case "eth_estimateGas": {
      const tx = r.params?.[0] as { to?: string; data?: string; input?: string };
      const data = (tx.data ?? tx.input ?? "0x") as Hex;
      if (data.startsWith(SEL.stageMany)) return toHex(10_800_000n);
      if (data.startsWith(SEL.forward)) {
        const f = decodeFunctionData({ abi: PROOF_STAGE_ABI, data });
        for (const p of f.args[3] as readonly Address[]) if (!chain.written.has(p.toLowerCase())) throw new Error("execution reverted: NotStaged");
        return toHex(14_400_000n);
      }
      chain.dryRuns.push({ to: String(tx.to).toLowerCase(), data });
      // a Groth16 call (a few KB) costs under a million; a post-quantum one its proof checks
      return toHex(size(data) < 2_000 ? 125_000n : size(data) < 10_000 ? 900_000n : size(data) < 100_000 ? 6_000_000n : 14_000_000n);
    }
    case "eth_sendRawTransaction": {
      const raw = String(r.params?.[0]) as Hex;
      if (size(raw) > LIMIT[chainId]!) throw new Error(`oversized data: transaction size ${size(raw)}, limit ${LIMIT[chainId]}`);
      const tx = parseTransaction(raw);
      const hash = keccak256(raw);
      sent.push({ to: String(tx.to).toLowerCase(), data: tx.data!, raw: size(raw), gas: tx.gas! });
      if (tx.data!.startsWith(SEL.stageMany)) {
        const parts = decodeFunctionData({ abi: PROOF_STAGE_ABI, data: tx.data! }).args[0] as readonly Hex[];
        for (const p of parts) chain.written.add(proofPartAddress(p).toLowerCase());
      }
      chain.nonce++;
      return hash;
    }
    case "eth_getTransactionReceipt": {
      const hash = String(r.params?.[0]).toLowerCase();
      const made = chain.receipts.get(hash);
      if (made) return made;
      return {
        transactionHash: hash, transactionIndex: "0x0", blockHash: BLOCK.hash, blockNumber: "0x1", from: `0x${"00".repeat(20)}`, to: `0x${"00".repeat(20)}`,
        cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: toHex(chain.gasPrice), contractAddress: null, logs: [],
        logsBloom: BLOCK.logsBloom, status: "0x1", type: "0x2",
      };
    }
    case "eth_call": {
      const call = r.params?.[0] as { to?: string; data?: string; input?: string };
      const data = (call?.data ?? call?.input ?? "") as string;
      const sel = data.slice(0, 10);
      chain.reads.push({ to: String(call?.to).toLowerCase(), sel });
      if (sel === SEL.spent) return word(chain.spent.has(`0x${data.slice(10, 74)}`.toLowerCase()));
      if (sel === SEL.commitmentSeen) return word(false);
      if (sel === SEL.isKnownRoot) return word(true);
      if (sel === SEL.fee) return word(50);
      if (sel === SEL.limitsOn) return word(false);
      if (sel === SEL.balanceOf) return word(10n ** 30n);
      throw new Error(`fake chain: eth_call ${sel}`);
    }
    default:
      throw new Error(`fake chain: ${r.method}`);
  }
}
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const chainId = url.includes("robinhood") ? 4663 : 8453;
  const body = JSON.parse(String(init?.body));
  const one = (r: RpcReq) => {
    try {
      return { jsonrpc: "2.0", id: r.id, result: answer(r, chainId) };
    } catch (e) {
      return { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: (e as Error).message } };
    }
  };
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const base = getNetwork("base-mainnet");
const rh = getNetwork("robinhood-mainnet");
assert.equal(base.proofSystem, "pq", "Base points at its post-quantum vault in this test");
assert.equal(rh.proofSystem, "pq", "Robinhood Chain too");
const fixtures = new URL("../../contracts/test/fixtures/pq/", import.meta.url);
const unshieldProof = toHex(readFileSync(new URL("unshield.proof", fixtures)));
const shieldProof = toHex(readFileSync(new URL("shield.proof", fixtures)));
const UNUSED = `0x${"00".repeat(64)}` as Hex;
const UNUSED_ROOT = `0x${"00".repeat(32)}` as Hex;
const root = `0x${"22".repeat(32)}` as Hex;
const h32 = (v: number) => `0x${v.toString(16).padStart(64, "0")}` as Hex;
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address;
const BASE_USDT = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2" as Address;
const RH_USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const RH_GLOAM = "0xDcD885F5c60b3aD49F6D58718696417314e8724d" as Address;
const RH_V2 = VAULT_SWAP_V2_ROUTER[4663]!;
const settled = () => new Promise((r) => setTimeout(r, 60));
const reset = () => {
  sent.length = 0;
  chain.dryRuns.length = 0;
  chain.reads.length = 0;
};
const routeJson = (route: readonly { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address }[]) =>
  route.map((k) => ({ ...k }));
const deadline = () => String(Math.floor(Date.now() / 1000) + 600);

/** The receipt of an unshield that paid `escrow`, emitted by `vault`. */
function paidReceipt(hash: Hex, vault: Address, nullifier: Hex, asset: Address, escrow: Address, amount: bigint) {
  chain.receipts.set(hash.toLowerCase(), {
    transactionHash: hash, transactionIndex: "0x0", blockHash: BLOCK.hash, blockNumber: "0x1", from: `0x${"00".repeat(20)}`, to: vault,
    cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: toHex(chain.gasPrice), contractAddress: null,
    logs: [
      {
        address: vault, topics: [UNSHIELDED, nullifier, pad(asset.toLowerCase() as Hex, { size: 32 }), pad(escrow.toLowerCase() as Hex, { size: 32 })],
        data: word(amount), blockHash: BLOCK.hash, blockNumber: "0x1", transactionHash: hash, transactionIndex: "0x0", logIndex: "0x0", removed: false,
      },
    ],
    logsBloom: BLOCK.logsBloom, status: "0x1", type: "0x2",
  });
}

// ---------------------------------------------------------------- switches

const SHIPPED_PQ = { ...VAULT_SWAP_PQ_LIVE };

await test("what ships: the addresses on all five mainnets, the flag off, so new swaps wait and refunds and exits are known", () => {
  for (const id of [4663, 4217, 8453, 1, 99901]) {
    assert.ok(same(VAULT_SWAP_PQ_LIVE[id] ?? "", VAULT_SWAP_PQ_ADDRESS[id]!), `the post-quantum router's address is in on ${id}`);
    assert.equal(swapPqLive(id), false, `no new swaps on ${id} while the flag is off`);
    const r = swapRouterFor(id, VAULT_SWAP_PQ_ADDRESS[id]);
    assert.ok(r?.pq && r.version === 3, `known by its address on ${id}, for refunds and exits`);
  }
  assert.equal(pqSwapsOn(), false);
  for (const id of [4663, 4217, 8453, 1, 99901, 56]) assert.equal(vaultSwapRouter(id), null, `no new swap on ${id}`);
  // BNB Chain: the address is pinned, the router is not deployed, so nothing knows it yet
  assert.ok(VAULT_SWAP_PQ_ADDRESS[56], "BNB Chain's router address is pinned");
  assert.equal(VAULT_SWAP_PQ_LIVE[56], null, "and not switched on");
  assert.equal(swapPqLive(56), false);
  assert.equal(swapRouterFor(56, VAULT_SWAP_PQ_ADDRESS[56]), null, "not known by its address either");
  assert.equal(swapRoutersOn(56).length, 0, "nothing on /verify");
  assert.equal(swapsPausedForMove(), true);
  // the old vault's routers stay known by address, for their refunds
  assert.equal(swapRouterFor(4663, RH_V2)?.version, 2);
});

await test("what ships, with NEXT_PUBLIC_PQ_SWAPS on: new swaps on all five go through their post-quantum routers", () => {
  process.env.NEXT_PUBLIC_PQ_SWAPS = "1";
  for (const id of [4663, 4217, 8453, 1, 99901]) {
    assert.equal(swapPqLive(id), true);
    assert.ok(same(vaultSwapRouter(id)!, VAULT_SWAP_PQ_ADDRESS[id]!), `new swaps on ${id} go through it`);
    assert.ok(swapRoutersOn(id)[0]!.pq, `listed first on ${id} for /verify`);
  }
  assert.equal(swapRouterFor(4217)?.venue, "tempo");
  for (const id of [4663, 8453, 1, 99901]) assert.equal(swapRouterFor(id)?.venue, "v4", `Uniswap v4 on ${id}`);
  assert.equal(liveSwapMainnets(), "Robinhood Chain, Tempo, Base, Ethereum and Elysium");
  assert.equal(swapsPausedForMove(), false);
  assert.equal(swapPqLive(56), false, "BNB Chain waits for its deploy, flag or not");
  assert.equal(vaultSwapRouter(56), null);
  delete process.env.NEXT_PUBLIC_PQ_SWAPS;
});

const NATIVE = "0x0000000000000000000000000000000000000000" as Address;
const BNB_USDT = "0x55d398326f99059fF775485246999027B3197955" as Address;
const BNB_USDC = "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d" as Address;

await test("BNB Chain switched on: GloamVaultSwapV4c over its own five pools, WBNB, USDT, USDC and BNB", () => {
  process.env.NEXT_PUBLIC_PQ_SWAPS = "1";
  VAULT_SWAP_PQ_LIVE[56] = VAULT_SWAP_PQ_ADDRESS[56]!;
  try {
    assert.equal(swapPqLive(56), true);
    assert.ok(same(vaultSwapRouter(56)!, VAULT_SWAP_PQ_ADDRESS[56]!), "new swaps go through it");
    const r = swapRouterFor(56)!;
    assert.ok(r.pq && r.venue === "v4" && r.version === 3, "the post-quantum v4 router");
    assert.ok(same(r.weth!, "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c"), "WBNB");
    assert.ok(same(r.quoter!, "0x9F75dD27D6664c475B90e105573E550ff69437B0"), "Uniswap's V4Quoter there");
    assert.equal(r.pools, BNB_SWAP_POOLS);
    assert.equal(r.pools.length, 5);
    assert.ok(r.pools.every((k) => k.hooks === NATIVE), "hookless");
    assert.deepEqual(vaultSwapAssets(56).map((a) => a.toLowerCase()), [BNB_USDT, BNB_USDC, NATIVE].map((a) => a.toLowerCase()));
    assert.ok(swapRouterFor(56, VAULT_SWAP_PQ_ADDRESS[56])?.pq, "known by its address, for refunds and exits");
    assert.ok(swapRoutersOn(56)[0]!.pq, "listed for /verify");
    // BNB to USDT in one hop at either fee; USDC through USDT, never through a BNB / USDC pool
    assert.deepEqual(routesBetween(NATIVE, BNB_USDT, r).map((x) => x.length), [1, 1]);
    const toUsdc = routesBetween(NATIVE, BNB_USDC, r);
    assert.equal(toUsdc.length, 6, "two BNB / USDT pools times three USDT / USDC pools");
    assert.ok(toUsdc.every((x) => x.length === 2 && same(x[0]!.currency1, BNB_USDT)));
    assert.equal(routesBetween(BNB_USDT, BNB_USDC, r).length, 3);
    // BNB Chain is hidden in this build (NEXT_PUBLIC_BNB_ENABLED off), so the copy doesn't name it
    assert.ok(!liveSwapMainnets().includes("BNB Chain"));
  } finally {
    VAULT_SWAP_PQ_LIVE[56] = null;
    delete process.env.NEXT_PUBLIC_PQ_SWAPS;
  }
  assert.equal(swapRouterFor(56), null, "off again");
});

await test("BNB Chain: a checked chain, and its dollars are 18 decimals on both sides", () => {
  assert.equal(swapChecked(56), true, "impact, peg and value stops");
  assert.equal(swapDeadlineSeconds(56), 600, "ten minutes to land");
  assert.ok(DOLLARS.some((d) => same(d, BNB_USDT)) && DOLLARS.some((d) => same(d, BNB_USDC)));
  assert.equal(swapBufferBps(56, BNB_USDT, BNB_USDC), 10, "two dollars: the thin buffer");
  assert.equal(swapBufferBps(56, NATIVE, BNB_USDT), 50);
  // raw amounts, 18 decimals each: 1,000 USDT for 999 USDC is 10 bps off the peg
  assert.equal(pegGapBps(1_000n * 10n ** 18n, 999n * 10n ** 18n), 10);
  assert.equal(pegGapBps(1_000n * 10n ** 18n, 1_001n * 10n ** 18n), 0);
});

await test("BNB Chain: a swap call (real proofs) goes in parts within 131,072 bytes, two parts to a write", () => {
  const route = BNB_SWAP_POOLS.slice(0, 1);
  const call = encodeFunctionData({
    abi: vaultSwapV3Abi,
    functionName: "swap",
    args: [
      { proof: unshieldProof, root, nullifier: h32(0x901), asset: NATIVE, amount: 5n * 10n ** 15n },
      { proof: shieldProof, commitment: h32(0x902), asset: BNB_USDT, amount: 2n * 10n ** 18n },
      { proof: UNUSED, commitment: h32(0x903), asset: NATIVE, amount: refundAmountFor(5n * 10n ** 15n, 50) },
      encodeRoute(route),
      "0x00000000000000000000000000000000000000ee" as Address,
      1_800_000_000n,
    ],
  });
  const plan = swapStagePlan(56, VAULT_SWAP_PQ_ADDRESS[56]!, call)!;
  assert.ok(plan, "too large for one transaction");
  assert.ok(size(plan.forward) + 512 <= 131_072, "forward() fits");
  for (const w of plan.writes) {
    assert.ok(size(w.data) + 512 <= 131_072, "each write fits");
    assert.ok(w.parts.length <= 2, "two parts at most: about 10.8M gas, under the 16,777,216 cap");
  }
  assert.equal(joinPlan(plan), call);
  const span = swapProofSpan(call);
  assert.ok(plan.parts.reduce((t, p) => t + size(p), 0) <= span.len, "only proof bytes are written first");
});

// The checks below start from no address, as before the switch, and turn each one on themselves.
for (const id of Object.keys(SHIPPED_PQ).map(Number)) VAULT_SWAP_PQ_LIVE[id] = null;

await test("an address that is not the pinned one stays off", () => {
  process.env.NEXT_PUBLIC_PQ_SWAPS = "1";
  VAULT_SWAP_PQ_LIVE[4663] = "0x000000000000000000000000000000000000bEEF";
  assert.equal(swapPqLive(4663), false);
  assert.equal(vaultSwapRouter(4663), null);
  VAULT_SWAP_PQ_LIVE[4663] = null;
  delete process.env.NEXT_PUBLIC_PQ_SWAPS;
});

await test("the address alone: refunds and exits through it are known, new swaps still wait for the flag", () => {
  VAULT_SWAP_PQ_LIVE[4663] = VAULT_SWAP_PQ_ADDRESS[4663]!;
  assert.equal(vaultSwapRouter(4663), null);
  assert.equal(swapRouterFor(4663), null);
  const r = swapRouterFor(4663, VAULT_SWAP_PQ_ADDRESS[4663]);
  assert.ok(r?.pq && r.version === 3, "known by its address");
  assert.ok(swapRoutersOn(4663)[0]!.pq, "listed first for /verify");
});

await test("the flag on as well: new swaps go through the post-quantum router", () => {
  for (const on of ["1", "true", "on", "yes", " YES "]) {
    process.env.NEXT_PUBLIC_PQ_SWAPS = on;
    assert.equal(pqSwapsOn(), true, on);
  }
  process.env.NEXT_PUBLIC_PQ_SWAPS = "1";
  assert.ok(same(vaultSwapRouter(4663)!, VAULT_SWAP_PQ_ADDRESS[4663]!));
  assert.ok(swapRouterFor(4663)?.pq);
  assert.equal(liveSwapMainnets(), "Robinhood Chain");
  assert.equal(swapsPausedForMove(), false);
  assert.ok(vaultSwapAssets(4663).includes("0x0000000000000000000000000000000000000000"), "its assets are v3's, native ETH included");
  // the old routers stay known, on the old vault, not post-quantum
  assert.equal(swapRouterFor(4663, RH_V2)?.pq, undefined);
  // Base too, which had no router before
  VAULT_SWAP_PQ_LIVE[8453] = VAULT_SWAP_PQ_ADDRESS[8453]!;
  assert.ok(swapRouterFor(8453)?.pq && swapRouterFor(8453)!.venue === "v4");
  assert.equal(liveSwapMainnets(), "Robinhood Chain and Base");
});

await test("a network that never moved: the post-quantum router is unknown whatever the switches say", async () => {
  process.env.NEXT_PUBLIC_PQ_VAULTS = "0";
  assert.equal(swapPqLive(4663), false);
  assert.ok(same(vaultSwapRouter(4663)!, RH_V2), "new swaps go through the old vault's router, as before the move");
  assert.equal(swapRouterFor(4663, VAULT_SWAP_PQ_ADDRESS[4663]), null);
  assert.equal(swapRouterFor(8453), null);
  process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
});

// ---------------------------------------------------------------- staging and gas

const baseRouter = () => swapRouterFor(8453, VAULT_SWAP_PQ_ADDRESS[8453])!;
const baseRoute = () => routesBetween(BASE_USDC, BASE_USDT, baseRouter())[0]!;
function baseSwapCall(spendProof: Hex, depositProof: Hex, refundProof: Hex, nullifier: Hex, r: Hex = root) {
  return {
    kind: "swapV3" as const,
    router: VAULT_SWAP_PQ_ADDRESS[8453]!,
    args: [
      { proof: spendProof, root: r, nullifier, asset: BASE_USDC, amount: 100_000_000n },
      { proof: depositProof, commitment: h32(0xd1), asset: BASE_USDT, amount: 99_000_000n },
      { proof: refundProof, commitment: h32(0xd2), asset: BASE_USDC, amount: 99_000_000n },
      "0x" as Hex,
      "0x00000000000000000000000000000000000000ee" as Address,
      1_800_000_000n,
    ],
  } as const;
}

await test("stagedSpend: a swap is cut only inside its unshield proof; its refund and old routers' swaps are not staged", () => {
  const call = baseSwapCall(unshieldProof, shieldProof, UNUSED, h32(1));
  const plan = stagedSpend(base, call as never);
  assert.ok(plan, "a swap through the post-quantum router is staged");
  assert.ok(same(plan.target, VAULT_SWAP_PQ_ADDRESS[8453]!), "forward() calls the router");
  const span = swapProofSpan(plan.call);
  assert.equal(plan.at, span.at);
  assert.ok(plan.parts.reduce((t, p) => t + size(p), 0) <= span.len, "the written parts are unshield proof bytes alone");
  assert.ok(size(plan.forward) + 512 <= 131_072);
  assert.equal(joinPlan(plan), plan.call);
  const refund = baseSwapCall(UNUSED, UNUSED, shieldProof, h32(1), UNUSED_ROOT);
  assert.equal(stagedSpend(base, refund as never), null, "a refund fits one transaction");
  const old = { ...call, router: RH_V2 };
  assert.equal(stagedSpend(rh, old as never), null, "an old router's swap is never staged");
});

await test("the gas the relay pays at most counts each post-quantum check", () => {
  assert.equal(sendGasMost(8453, "swapV3", 2), 2_600_000n + 32_000_000n);
  assert.equal(sendGasMost(8453, "swapV3", 1), 2_600_000n + 16_000_000n);
  assert.equal(sendGasMost(4663, "swapV3", 2), (2_600_000n + 32_000_000n) * 4n, "Robinhood Chain's room times four");
  assert.equal(sendGasMost(8453, "swapV3"), 2_600_000n, "an old router's swap: no post-quantum check");
});

// ---------------------------------------------------------------- the relay end to end

await test("Base: a swap writes its parts, then forward() rebuilds the very call the dry run checked", async () => {
  reset();
  const route = baseRoute();
  const nullifier = h32(0x501);
  const body = {
    router: VAULT_SWAP_PQ_ADDRESS[8453],
    spend: { proof: unshieldProof, root, nullifier, asset: BASE_USDC, amount: "100000000" },
    deposit: { proof: shieldProof, commitment: h32(0x502), asset: BASE_USDT, amount: "99000000" },
    refund: { proof: UNUSED, commitment: h32(0x503), asset: BASE_USDC, amount: String(refundAmountFor(100_000_000n, 50)) },
    route: routeJson(route),
    exitKey: "0x00000000000000000000000000000000000000ee",
    deadline: deadline(),
  };
  assert.equal(typeof (await relayVaultSwap(base, body)), "string");
  await settled();
  const writes = sent.filter((s) => s.data.startsWith(SEL.stageMany));
  const fwd = sent.filter((s) => s.data.startsWith(SEL.forward));
  assert.equal(writes.length, 2, "four parts, two to a write");
  assert.equal(fwd.length, 1);
  assert.ok(sent.at(-1)!.data.startsWith(SEL.forward), "forward() last");
  for (const s of sent) {
    assert.ok(s.raw <= 131_072, `raw ${s.raw} fits`);
    assert.equal(s.to, PROOF_STAGE_ADDRESS.toLowerCase(), "every transaction goes to GloamProofStage");
  }
  const f = decodeFunctionData({ abi: PROOF_STAGE_ABI, data: fwd[0]!.data });
  assert.ok(same(f.args[0] as string, VAULT_SWAP_PQ_ADDRESS[8453]!), "forward() calls the post-quantum router");
  const parts = writes.flatMap((w) => decodeFunctionData({ abi: PROOF_STAGE_ABI, data: w.data }).args[0] as readonly Hex[]);
  const whole = joinPlan({ data: f.args[1] as Hex, at: Number(f.args[2]), parts: [...parts] });
  assert.equal(chain.dryRuns.length, 1);
  assert.equal(chain.dryRuns[0]!.to, VAULT_SWAP_PQ_ADDRESS[8453]!.toLowerCase(), "the dry run called the router");
  assert.equal(whole, chain.dryRuns[0]!.data, "the call forward() makes is the one the dry run checked");
  const d = decodeFunctionData({ abi: vaultSwapV3Abi, data: whole });
  assert.equal(d.functionName, "swap");
  const [sp, dp, rp] = d.args as unknown as [{ proof: Hex }, { proof: Hex }, { proof: Hex }];
  assert.equal(sp.proof, unshieldProof);
  assert.equal(dp.proof, shieldProof);
  assert.equal(rp.proof, UNUSED, "the refund proof rides as a placeholder");
  // every vault read went to the post-quantum vault
  const vaultReads = chain.reads.filter((x) => ([SEL.spent, SEL.isKnownRoot, SEL.commitmentSeen, SEL.fee] as string[]).includes(x.sel));
  assert.ok(vaultReads.length >= 4);
  for (const x of vaultReads) assert.equal(x.to, base.pool!.toLowerCase(), "the post-quantum vault");
});

await test("Base: the swap's refund goes straight to the router, in one transaction", async () => {
  reset();
  const route = baseRoute();
  const nullifier = h32(0x601);
  chain.spent.add(nullifier.toLowerCase());
  const amount = 100_000_000n;
  const refundAmount = refundAmountFor(amount, 50);
  const key = {
    nullifier,
    amountIn: amount,
    outCommitment: h32(0x602),
    assetOut: BASE_USDT,
    amountOut: 99_000_000n,
    refundCommitment: h32(0x603),
    refundAmount,
    routeHash: keccak256(vs.encodeRoute(route)),
    exitKey: "0x00000000000000000000000000000000000000ee" as Address,
    deadline: 1_800_000_000n,
  };
  const escrow = vs.escrowAddress(VAULT_SWAP_PQ_ADDRESS[8453]!, BASE_USDC, key);
  const tx = h32(0x6666);
  paidReceipt(tx, base.pool!, nullifier, BASE_USDC, escrow, amount);
  const body = {
    router: VAULT_SWAP_PQ_ADDRESS[8453],
    spend: { proof: UNUSED, root: UNUSED_ROOT, nullifier, asset: BASE_USDC, amount: String(amount) },
    deposit: { proof: UNUSED, commitment: key.outCommitment, asset: BASE_USDT, amount: "99000000" },
    refund: { proof: shieldProof, commitment: key.refundCommitment, asset: BASE_USDC, amount: String(refundAmount) },
    route: routeJson(route),
    exitKey: key.exitKey,
    deadline: "1800000000",
    unshieldTx: tx,
  };
  assert.equal(typeof (await relayVaultSwap(base, body)), "string");
  await settled();
  assert.equal(sent.length, 1, "no parts: the refund fits one transaction");
  assert.ok(same(sent[0]!.to, VAULT_SWAP_PQ_ADDRESS[8453]!), "sent to the router");
  assert.ok(sent[0]!.raw <= 131_072 && sent[0]!.raw < 70_000, `raw ${sent[0]!.raw}`);
  assert.equal(decodeFunctionData({ abi: vaultSwapV3Abi, data: sent[0]!.data }).functionName, "swap");
});

/** A refund through Base's post-quantum router whose swap money waits at its escrow. */
function waitingRefund(n: number) {
  const route = baseRoute();
  const nullifier = h32(n);
  chain.spent.add(nullifier.toLowerCase());
  const amount = 100_000_000n;
  const refundAmount = refundAmountFor(amount, 50);
  const key = {
    nullifier,
    amountIn: amount,
    outCommitment: h32(n + 1),
    assetOut: BASE_USDT,
    amountOut: 99_000_000n,
    refundCommitment: h32(n + 2),
    refundAmount,
    routeHash: keccak256(vs.encodeRoute(route)),
    exitKey: "0x00000000000000000000000000000000000000ee" as Address,
    deadline: 1_800_000_000n,
  };
  const escrow = vs.escrowAddress(VAULT_SWAP_PQ_ADDRESS[8453]!, BASE_USDC, key);
  const tx = h32(n + 0xff);
  paidReceipt(tx, base.pool!, nullifier, BASE_USDC, escrow, amount);
  return {
    router: VAULT_SWAP_PQ_ADDRESS[8453],
    spend: { proof: UNUSED, root: UNUSED_ROOT, nullifier, asset: BASE_USDC, amount: String(amount) },
    deposit: { proof: UNUSED, commitment: key.outCommitment, asset: BASE_USDT, amount: "99000000" },
    refund: { proof: shieldProof, commitment: key.refundCommitment, asset: BASE_USDC, amount: String(refundAmount) },
    route: routeJson(route),
    exitKey: key.exitKey,
    deadline: "1800000000",
    unshieldTx: tx,
  };
}
const junkOf = (bytes: number, step: number) => toHex(Uint8Array.from({ length: bytes }, (_, i) => (i * step + 1) & 0xff));

await test("Base: a refund's unused proofs must be the 64-byte placeholder, so the relay never writes or sends junk", async () => {
  // 256 KB in the spend proof the router never reads on a refund would be written in parts first
  for (const [what, body] of [
    ["a 256 KB spend proof", (b: ReturnType<typeof waitingRefund>) => ({ ...b, spend: { ...b.spend, proof: junkOf(256 * 1024, 7) } })],
    ["a 60 KB new-note proof", (b: ReturnType<typeof waitingRefund>) => ({ ...b, deposit: { ...b.deposit, proof: junkOf(60 * 1024, 11) } })],
    ["a longer run of zeros", (b: ReturnType<typeof waitingRefund>) => ({ ...b, spend: { ...b.spend, proof: `0x${"00".repeat(4096)}` as Hex } })],
  ] as const) {
    reset();
    const n = 0x900 + what.length * 0x10;
    await assert.rejects(relayVaultSwap(base, body(waitingRefund(n))), (e: unknown) => e instanceof RelayError && /Invalid proof/.test(e.message), what);
    assert.equal(sent.length, 0, `${what}: nothing written or sent`);
    assert.equal(chain.dryRuns.length, 0, `${what}: refused before the dry run`);
  }
});

await test("Base: a refund that would need writing in parts is refused: only its refund note's proof goes, in one transaction", async () => {
  reset();
  const b = waitingRefund(0x940);
  await assert.rejects(
    relayVaultSwap(base, { ...b, refund: { ...b.refund, proof: `${shieldProof}${junkOf(120 * 1024, 3).slice(2)}` as Hex } }),
    (e: unknown) => e instanceof RelayError && e.code === "too_large"
  );
  assert.equal(sent.length, 0, "nothing written or sent");
  assert.equal(chain.dryRuns.length, 0, "refused before the dry run");
});

await test("Base: a new swap's refund proof must be the placeholder: junk there would add paid writes", async () => {
  reset();
  const route = baseRoute();
  await assert.rejects(
    relayVaultSwap(base, {
      router: VAULT_SWAP_PQ_ADDRESS[8453],
      spend: { proof: unshieldProof, root, nullifier: h32(0x960), asset: BASE_USDC, amount: "100000000" },
      deposit: { proof: shieldProof, commitment: h32(0x961), asset: BASE_USDT, amount: "99000000" },
      refund: { proof: junkOf(60 * 1024, 13), commitment: h32(0x962), asset: BASE_USDC, amount: String(refundAmountFor(100_000_000n, 50)) },
      route: routeJson(route),
      exitKey: "0x00000000000000000000000000000000000000ee",
      deadline: deadline(),
    }),
    (e: unknown) => e instanceof RelayError && /Invalid refund note/.test(e.message)
  );
  assert.equal(sent.length, 0, "nothing written or sent");
});

await test("Base, with new swaps off again: a waiting swap's exit through the post-quantum router still goes", async () => {
  reset();
  delete process.env.NEXT_PUBLIC_PQ_SWAPS;
  assert.equal(vaultSwapRouter(8453), null, "no new swaps");
  const route = baseRoute();
  const nullifier = h32(0x801);
  chain.spent.add(nullifier.toLowerCase());
  const amount = 100_000_000n;
  const key = {
    nullifier,
    amountIn: amount,
    outCommitment: h32(0x802),
    assetOut: BASE_USDT,
    amountOut: 99_000_000n,
    refundCommitment: h32(0x803),
    refundAmount: refundAmountFor(amount, 50),
    routeHash: keccak256(vs.encodeRoute(route)),
    exitKey: "0x00000000000000000000000000000000000000ee" as Address,
    deadline: 1_800_000_000n,
  };
  const escrow = vs.escrowAddress(VAULT_SWAP_PQ_ADDRESS[8453]!, BASE_USDC, key);
  const tx = h32(0x8888);
  paidReceipt(tx, base.pool!, nullifier, BASE_USDC, escrow, amount);
  const body = {
    router: VAULT_SWAP_PQ_ADDRESS[8453],
    asset: BASE_USDC,
    to: "0x00000000000000000000000000000000000b0b00",
    signature: `0x${"1b".repeat(65)}`,
    key: Object.fromEntries(Object.entries(key).map(([k, v]) => [k, typeof v === "bigint" ? String(v) : v])),
    unshieldTx: tx,
  };
  assert.equal(typeof (await relay.relayVaultSwapExit(base, body)), "string");
  await settled();
  assert.equal(sent.length, 1);
  assert.ok(same(sent[0]!.to, VAULT_SWAP_PQ_ADDRESS[8453]!), "sent to the post-quantum router");
  assert.equal(decodeFunctionData({ abi: vaultSwapV3Abi, data: sent[0]!.data }).functionName, "exit");
  const spentReads = chain.reads.filter((x) => x.sel === SEL.spent);
  assert.ok(spentReads.length >= 1 && spentReads.every((x) => x.to === base.pool!.toLowerCase()), "the post-quantum vault's nullifier read");
  process.env.NEXT_PUBLIC_PQ_SWAPS = "1";
});

await test("Robinhood Chain: a refund through the old router v2 reads the old vault, with Groth16 proofs", async () => {
  reset();
  const v2 = swapRouterFor(4663, RH_V2)!;
  const route = routesBetween(RH_USDG, RH_GLOAM, v2)[0]!;
  const nullifier = h32(0x701);
  chain.spent.add(nullifier.toLowerCase());
  const amount = 100_000_000n;
  const refundAmount = refundAmountFor(amount);
  const key = {
    nullifier,
    amountIn: amount,
    outCommitment: h32(0x702),
    assetOut: RH_GLOAM,
    amountOut: 5n * 10n ** 20n,
    refundCommitment: h32(0x703),
    refundAmount,
    routeHash: keccak256(vs.encodeRoute(route)),
  };
  const escrow = vs.escrowAddress(RH_V2, RH_USDG, key);
  const old = rh.legacyVault!.pool;
  const tx = h32(0x7777);
  paidReceipt(tx, old, nullifier, RH_USDG, escrow, amount);
  const groth16 = `0x${"ab".repeat(256)}` as Hex;
  const body = {
    router: RH_V2,
    spend: { proof: UNUSED, root: UNUSED_ROOT, nullifier, asset: RH_USDG, amount: String(amount) },
    deposit: { proof: UNUSED, commitment: key.outCommitment, asset: RH_GLOAM, amount: String(key.amountOut) },
    refund: { proof: groth16, commitment: key.refundCommitment, asset: RH_USDG, amount: String(refundAmount) },
    route: routeJson(route),
    unshieldTx: tx,
  };
  assert.equal(typeof (await relayVaultSwap(rh, body)), "string");
  await settled();
  assert.equal(sent.length, 1);
  assert.ok(same(sent[0]!.to, RH_V2), "sent to the old router");
  assert.equal(decodeFunctionData({ abi: vaultSwapAbi, data: sent[0]!.data }).functionName, "swap");
  const vaultReads = chain.reads.filter((x) => ([SEL.spent, SEL.commitmentSeen] as string[]).includes(x.sel));
  assert.ok(vaultReads.length >= 2);
  for (const x of vaultReads) assert.equal(x.to, old.toLowerCase(), "the old vault, which this router is bound to");
  // a post-quantum-sized refund proof is refused for it before anything is sent
  reset();
  await assert.rejects(
    relayVaultSwap(rh, { ...body, refund: { ...body.refund, proof: shieldProof } }),
    (e: unknown) => e instanceof RelayError && /Invalid proof/.test(e.message)
  );
  assert.equal(sent.length, 0);
  // a new swap (its note unspent) through the old router is refused: new swaps there are over
  reset();
  await assert.rejects(
    relayVaultSwap(rh, {
      ...body,
      spend: { proof: groth16, root, nullifier: h32(0x7ff), asset: RH_USDG, amount: String(amount) },
      deposit: { ...body.deposit, proof: groth16 },
      refund: { ...body.refund, commitment: h32(0x7fe) },
      unshieldTx: undefined,
    }),
    (e: unknown) => e instanceof RelayError && e.code === "swap_router_old"
  );
  assert.equal(sent.length, 0);
});

await test("a post-quantum router on a network whose vault the relay has not moved is unknown", async () => {
  reset();
  process.env.NEXT_PUBLIC_PQ_VAULTS = "0";
  await assert.rejects(
    relayVaultSwap(getNetwork("base-mainnet"), { router: VAULT_SWAP_PQ_ADDRESS[8453], spend: {}, deposit: {}, refund: {} }),
    (e: unknown) => e instanceof RelayError && (e.code === "swap_router" || e.code === "no_swap")
  );
  process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
  assert.equal(sent.length, 0);
});

VAULT_SWAP_PQ_LIVE[8453] = null;
Object.assign(VAULT_SWAP_PQ_LIVE, SHIPPED_PQ);
delete process.env.NEXT_PUBLIC_PQ_SWAPS;
console.log(`\n${passed} passed`);
process.exit(0);
