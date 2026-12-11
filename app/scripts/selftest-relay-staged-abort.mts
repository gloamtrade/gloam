/**
 * Self-test: a staged post-quantum send whose parts the relay wrote and paid for, and whose own
 * transaction never went out (review, 10 December 2026). Before the fix every hold was given
 * back, so the same note (or a fresh one) could be relayed into paid writes again and again
 * past the relay's hourly cap, with nothing counted. On Ethereum, against a fake chain:
 *
 *  - a swap whose forward() fails its second estimate (the price moved) after two writes: the
 *    hourly cap, the sender's share and revert share keep what the writes' receipts show, the
 *    swap gas budget their gas, the note one revert; a second try counts again, a third waits
 *    (note_wait) with nothing written
 *  - fresh notes from fresh IPs: refused once the hour's cap or swap gas budget is used, with
 *    no more paid than the cap
 *  - a swap whose deadline would pass while its parts go out: refused before anything is written
 *  - a swap whose forward() reverts on chain: the swap gas budget keeps the writes' gas with
 *    forward()'s (finding B)
 *  - a cash out to a recipient that takes the money at the dry run and refuses it once the
 *    parts are written: counted the same way, and the note waits after two
 *  - a write the node may have taken (it timed out): every hold stays, and the note counts it
 *  - a refund through the post-quantum router is weighed against that router's swap floor, so
 *    one worth less than a post-quantum swap's gas counts the gas it used (finding E)
 *  - a swap's two parts go out back to back, before either receipt is read, and forward() only
 *    once both landed; a second part the node refuses leaves the first waited for and counted;
 *    a first part that reverts while the second went out counts both
 *
 * fetch is stubbed: nothing reaches any host. The relay key is a throwaway made here.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-relay-staged-abort.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeFunctionData, keccak256, pad, parseEther, parseTransaction, size, toEventSelector, toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.CHAINALYSIS_API_KEY;
process.env.SCREENING_CHAINALYSIS_ORACLE = "0"; // no live Ethereum read: selftest-screening-oracle covers the oracle
delete process.env.GLOAM_RELAY_HOURLY_SPEND_1;
process.env.GLOAM_RELAYER_PRIVATE_KEY = generatePrivateKey();
process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
process.env.NEXT_PUBLIC_PQ_SWAPS = "1";

const { PROOF_STAGE_ABI, PROOF_STAGE_ADDRESS, proofPartAddress } = await import("@gloamtrade/sdk");
const relay = await import("../src/lib/relay/server");
const { RelayError, relayUnshield, relayVaultSwap, stagedLandMarginSeconds } = relay;
const { readRateLimit } = await import("../src/lib/mcpRemote/rateLimit");
const { getNetwork } = await import("../src/lib/networks");
const vs = await import("../src/lib/vaultSwap");
const { hourlySpendWei } = await import("../src/lib/relay/spendCap");
const { smallestSwapUsd } = await import("../src/lib/relay/swapFloor");
vs.VAULT_SWAP_PQ_LIVE[1] = vs.VAULT_SWAP_PQ_ADDRESS[1]!;

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

// ---------------------------------------------------------------- fake chain

const SEL = {
  spent: toFunctionSelector("spent(bytes32)"),
  isKnownRoot: toFunctionSelector("isKnownRoot(bytes32)"),
  commitmentSeen: toFunctionSelector("commitmentSeen(bytes32)"),
  fee: toFunctionSelector("withdrawFeeBps()"),
  balanceOf: toFunctionSelector("balanceOf(address)"),
  limitsOn: toFunctionSelector("depositLimitsOn()"),
  feed: toFunctionSelector("latestRoundData()"),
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
/** What one write burns, and forward(), as measured on an Ethereum fork (lib/relay/swapFloor). */
const WRITE_GAS = 10_800_000n;
const FORWARD_GAS = 14_400_000n;
/** What a call sent straight to the router burns (a refund). */
const DIRECT_GAS = 5_000_000n;
const chain = {
  gasPrice: 300_000_000n, // 0.3 gwei, under Ethereum's 3 gwei ceiling
  nonce: 0,
  written: new Set<string>(),
  /** forward()'s second estimate fails (the price moved, the recipient now refuses the money) */
  forwardFailsEstimate: true,
  /** forward() passes its estimate and reverts on chain */
  forwardLandsReverted: false,
  /** the node times out on the next write: it may have taken it */
  writeTimesOut: false,
  gasUsed: new Map<string, bigint>(),
  reverted: new Set<string>(),
  /** nullifiers the vault has spent (lowercase) */
  spent: new Set<string>(),
  /** receipts the test made up (an unshield that paid an escrow) */
  receipts: new Map<string, unknown>(),
  /** the node refuses the next write that is not the first of its swap (the relay ran out of gas meanwhile) */
  secondWriteRefused: false,
  /** the next write lands reverted */
  nextWriteReverts: false,
  /** what the relay asked the node, in order: a write sent, forward() sent, a receipt read */
  events: [] as string[],
  /** writes since the last forward() or reset */
  writesThisTry: 0,
};
const sent: { data: Hex }[] = [];
type RpcReq = { id: number; method: string; params?: unknown[] };
function answer(r: RpcReq): unknown {
  switch (r.method) {
    case "eth_chainId":
      return toHex(1);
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
      const tx = r.params?.[0] as { data?: string; input?: string };
      const data = (tx.data ?? tx.input ?? "0x") as Hex;
      if (data.startsWith(SEL.stageMany)) return toHex(WRITE_GAS);
      if (data.startsWith(SEL.forward)) {
        if (chain.forwardFailsEstimate) throw new Error("execution reverted");
        return toHex(FORWARD_GAS);
      }
      return toHex(14_000_000n); // the whole call, straight to the vault or the router: passes
    }
    case "eth_sendRawTransaction": {
      const raw = String(r.params?.[0]) as Hex;
      const tx = parseTransaction(raw);
      const hash = keccak256(raw).toLowerCase();
      if (tx.data!.startsWith(SEL.stageMany) && chain.writeTimesOut) {
        chain.writeTimesOut = false;
        throw new Error("request timed out");
      }
      if (tx.data!.startsWith(SEL.stageMany) && chain.secondWriteRefused && chain.writesThisTry === 1) {
        chain.secondWriteRefused = false;
        throw new Error("insufficient funds for gas * price + value");
      }
      sent.push({ data: tx.data! });
      if (tx.data!.startsWith(SEL.stageMany)) {
        chain.events.push(`write:${hash}`);
        chain.writesThisTry++;
        chain.gasUsed.set(hash, WRITE_GAS);
        if (chain.nextWriteReverts) {
          // a reverted write leaves nothing written
          chain.nextWriteReverts = false;
          chain.reverted.add(hash);
        } else {
          const parts = decodeFunctionData({ abi: PROOF_STAGE_ABI, data: tx.data! }).args[0] as readonly Hex[];
          for (const p of parts) chain.written.add(proofPartAddress(p).toLowerCase());
        }
      }
      if (tx.data!.startsWith(SEL.forward)) {
        chain.events.push("forward");
        chain.writesThisTry = 0;
        chain.gasUsed.set(hash, FORWARD_GAS);
        if (chain.forwardLandsReverted) chain.reverted.add(hash);
      }
      if (!chain.gasUsed.has(hash)) chain.gasUsed.set(hash, DIRECT_GAS);
      chain.nonce++;
      return hash;
    }
    case "eth_getTransactionReceipt": {
      const hash = String(r.params?.[0]).toLowerCase();
      chain.events.push(`receipt:${hash}`);
      const made = chain.receipts.get(hash);
      if (made) return made;
      return {
        transactionHash: hash, transactionIndex: "0x0", blockHash: BLOCK.hash, blockNumber: "0x1", from: `0x${"00".repeat(20)}`, to: PROOF_STAGE_ADDRESS,
        cumulativeGasUsed: "0x1", gasUsed: toHex(chain.gasUsed.get(hash) ?? 1n), effectiveGasPrice: toHex(chain.gasPrice), contractAddress: null, logs: [],
        logsBloom: BLOCK.logsBloom, status: chain.reverted.has(hash) ? "0x0" : "0x1", type: "0x2",
      };
    }
    case "eth_call": {
      const call = r.params?.[0] as { data?: string; input?: string };
      const data = (call?.data ?? call?.input ?? "") as string;
      const sel = data.slice(0, 10);
      if (sel === SEL.spent) return word(chain.spent.has(`0x${data.slice(10, 74)}`.toLowerCase()));
      if (sel === SEL.commitmentSeen) return word(false);
      if (sel === SEL.isKnownRoot) return word(true);
      if (sel === SEL.fee) return word(50);
      if (sel === SEL.limitsOn) return word(false);
      if (sel === SEL.balanceOf) return word(10n ** 30n);
      if (sel === SEL.feed) {
        const now = BigInt(Math.floor(Date.now() / 1000));
        return `0x${[1n, 3000n * 10n ** 8n, now, now, 1n].map((v) => v.toString(16).padStart(64, "0")).join("")}`;
      }
      throw new Error(`fake chain: eth_call ${sel}`);
    }
    default:
      throw new Error(`fake chain: ${r.method}`);
  }
}
globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body));
  const one = (r: RpcReq) => {
    try {
      return { jsonrpc: "2.0", id: r.id, result: answer(r) };
    } catch (e) {
      return { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: (e as Error).message } };
    }
  };
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

// ---------------------------------------------------------------- the swap, the cash out

const eth = getNetwork("ethereum-mainnet");
assert.equal(eth.proofSystem, "pq", "Ethereum points at its post-quantum vault in this test");
const router = vs.swapRouterFor(1)!;
assert.ok(router.pq, "new swaps go through the post-quantum router");
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as Address;
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7" as Address;
const route = vs.routesBetween(USDC, USDT, router)[0]!;
const fixtures = new URL("../../contracts/test/fixtures/pq/", import.meta.url);
const unshieldProof = toHex(readFileSync(new URL("unshield.proof", fixtures)));
const shieldProof = toHex(readFileSync(new URL("shield.proof", fixtures)));
const h32 = (v: number) => `0x${v.toString(16).padStart(64, "0")}` as Hex;
/** A fresh proof of the same size each try (post-quantum proofs are randomised): new parts to write. */
const freshProof = () => toHex(Uint8Array.from({ length: size(unshieldProof) }, () => Math.floor(Math.random() * 256)));
const SWAP_IN = 10_000_000_000n; // 10,000 USDC: over the swap floor at 0.3 gwei
let n = 0x1000;
const swapBody = (nullifier: Hex, deadlineIn = 600) => {
  n += 2;
  return {
    router: router.address,
    spend: { proof: freshProof(), root: h32(0x22), nullifier, asset: USDC, amount: String(SWAP_IN) },
    deposit: { proof: shieldProof, commitment: h32(n), asset: USDT, amount: "9900000000" },
    refund: { proof: `0x${"00".repeat(64)}`, commitment: h32(n + 1), asset: USDC, amount: String(vs.refundAmountFor(SWAP_IN, 50)) },
    route: route.map((k) => ({ ...k })),
    exitKey: "0x00000000000000000000000000000000000000ee",
    deadline: String(Math.floor(Date.now() / 1000) + deadlineIn),
  };
};
/** A cash out to a contract that took the money at the dry run and refuses it once the parts are written. */
const cashOutBody = (nullifier: Hex) => ({
  proof: freshProof(), root: h32(0x22), nullifier, asset: USDC, to: "0x00000000000000000000000000000000000b0b0b", amount: "1000",
});

const hour = (owner: string, bucket: string) => readRateLimit(owner, bucket, Date.now(), 3600);
/** The relay's holds count in gwei, rounded up per send (lib/relay/server holdSpend). */
const gweiOf = (wei: bigint) => Number(wei / 1_000_000_000n) + 1;
const writesOf = (from: number) => sent.slice(from).filter((s) => s.data.startsWith(SEL.stageMany)).length;
const forwardsOf = (from: number) => sent.slice(from).filter((s) => s.data.startsWith(SEL.forward)).length;
const settled = () => new Promise((r) => setTimeout(r, 120));
const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as InstanceType<typeof RelayError>);
/** What the relay paid for writes in these tests, in wei. */
let paidWei = 0n;

// ---------------------------------------------------------------- tests

await test("a swap whose forward() fails after two paid writes counts them; a third try on the note waits", async () => {
  const ip = "203.0.113.7";
  const nullifier = h32(0xbad);
  const perTry = 2n * WRITE_GAS * chain.gasPrice;
  for (let i = 1; i <= 2; i++) {
    const before = sent.length;
    const err = await refusal(relayVaultSwap(eth, swapBody(nullifier), ip));
    assert.ok(err instanceof RelayError && err.code === "check_failed", `try ${i}: forward() failed its estimate (${err?.code})`);
    assert.equal(writesOf(before), 2, "two writes paid by the relay");
    assert.equal(forwardsOf(before), 0, "forward() never sent");
    paidWei += perTry;
    assert.equal(await hour("chain:1", "relay-spend"), i * gweiOf(perTry), "the hourly cap keeps what the writes cost");
    assert.equal(await hour(ip, "relay-spend-sender-1"), i * gweiOf(perTry), "so does the sender's share");
    assert.equal(await hour(ip, "relay-spend-revert-1"), i * gweiOf(perTry), "and the sender's revert share");
    assert.equal(await hour("chain:1", "relay-swap-gas"), i * Number(2n * WRITE_GAS), "the swap gas budget keeps the writes' gas");
    assert.equal(await hour(nullifier, "relay-note-reverts"), i, "the note counts a revert");
    assert.equal(await hour("chain:1", "relay-net"), i, "one send's slot");
  }
  const before = sent.length;
  const err = await refusal(relayVaultSwap(eth, swapBody(nullifier), ip));
  assert.ok(err instanceof RelayError && err.code === "note_wait", `a third try waits (${err?.code})`);
  assert.equal(sent.length, before, "nothing written");
});

await test("fresh notes from fresh IPs: refused once the hour is used, never past the cap", async () => {
  const cap = hourlySpendWei(1)!;
  let refused: InstanceType<typeof RelayError> | null = null;
  for (let i = 0; i < 20 && !refused; i++) {
    const before = sent.length;
    const err = await refusal(relayVaultSwap(eth, swapBody(h32(0xc000 + i)), `198.51.100.${i + 1}`));
    assert.ok(err instanceof RelayError);
    paidWei += BigInt(writesOf(before)) * WRITE_GAS * chain.gasPrice;
    if (err.code === "spend_cap" || err.code === "swaps_paused") refused = err;
    else assert.equal(err.code, "check_failed");
  }
  assert.ok(refused, "the loop is stopped by the relay's own limits");
  assert.equal(await hour("chain:1", "relay-spend"), gweiOf(2n * WRITE_GAS * chain.gasPrice) * Number(paidWei / (2n * WRITE_GAS * chain.gasPrice)));
  assert.ok(paidWei <= cap, `paid ${paidWei} wei for writes, the hour's cap is ${cap}`);
});

// room in the hour's cap for the rest (the counts above stay)
process.env.GLOAM_RELAY_HOURLY_SPEND_1 = "10";

await test("a swap whose deadline could pass while its parts go out: refused before anything is written", async () => {
  assert.equal(stagedLandMarginSeconds(2), 60 + 2 * 120);
  const before = sent.length;
  // past the relay's 60-second margin, short of the time two writes may take
  const err = await refusal(relayVaultSwap(eth, swapBody(h32(0xd00), 120), "192.0.2.10"));
  assert.ok(err instanceof RelayError && err.code === "SwapExpired", `refused (${err?.code})`);
  assert.equal(sent.length, before, "nothing written");
  assert.equal(await hour(h32(0xd00), "relay-note-reverts"), 0, "nothing paid, nothing counted");
});

await test("a swap whose forward() reverts on chain: the swap gas budget keeps the writes with forward() (finding B)", async () => {
  chain.forwardFailsEstimate = false;
  chain.forwardLandsReverted = true;
  const kept = await hour("chain:1", "relay-swap-gas");
  const before = sent.length;
  assert.equal(typeof (await relayVaultSwap(eth, swapBody(h32(0xe00)), "192.0.2.11")), "string");
  await settled();
  assert.equal(writesOf(before), 2);
  assert.equal(forwardsOf(before), 1);
  assert.equal((await hour("chain:1", "relay-swap-gas")) - kept, Number(2n * WRITE_GAS + FORWARD_GAS), "all the gas the swap burned");
  assert.equal(await hour(h32(0xe00), "relay-note-reverts"), 1);
  chain.forwardLandsReverted = false;
  chain.forwardFailsEstimate = true;
});

await test("a cash out whose recipient refuses the money once the parts are written: counted, and the note waits after two", async () => {
  const ip = "192.0.2.20";
  const nullifier = h32(0xf00);
  const spendBefore = await hour("chain:1", "relay-spend");
  let writes = 0;
  for (let i = 1; i <= 2; i++) {
    const before = sent.length;
    const err = await refusal(relayUnshield(eth, cashOutBody(nullifier), ip));
    assert.ok(err instanceof RelayError && err.code === "check_failed", `try ${i}: forward() failed its estimate (${err?.code})`);
    assert.ok(writesOf(before) >= 1, "the relay wrote parts");
    assert.equal(forwardsOf(before), 0);
    writes += writesOf(before);
    const paid = BigInt(writes) * WRITE_GAS * chain.gasPrice;
    assert.equal(await hour(nullifier, "relay-note-reverts"), i, "the note counts a revert");
    assert.ok((await hour(ip, "relay-spend-revert-1")) >= gweiOf(paid) - i, "the sender's revert share keeps the writes");
    assert.ok((await hour("chain:1", "relay-spend")) - spendBefore >= gweiOf(paid) - i, "the hourly cap keeps the writes");
  }
  const before = sent.length;
  const err = await refusal(relayUnshield(eth, cashOutBody(nullifier), ip));
  assert.ok(err instanceof RelayError && err.code === "note_wait", `a third try waits (${err?.code})`);
  assert.equal(sent.length, before, "nothing written");
});

await test("a write the node may have taken: every hold stays, and the note counts it", async () => {
  const ip = "192.0.2.30";
  const nullifier = h32(0xf10);
  const spendBefore = await hour("chain:1", "relay-spend");
  chain.writeTimesOut = true;
  const before = sent.length;
  const err = await refusal(relayUnshield(eth, cashOutBody(nullifier), ip));
  assert.ok(err instanceof RelayError && err.code === "rpc", `refused (${err?.code})`);
  assert.equal(writesOf(before), 0, "no write the relay saw land");
  assert.equal(forwardsOf(before), 0, "forward() never sent");
  // the whole hold (the writes' and forward()'s gas limits at the fee offered) stays counted
  assert.ok((await hour("chain:1", "relay-spend")) - spendBefore > gweiOf(WRITE_GAS * chain.gasPrice), "the hold stays");
  assert.ok((await hour(ip, "relay-spend-revert-1")) > 0, "against the sender's revert share too");
  assert.equal(await hour(nullifier, "relay-note-reverts"), 1, "the note counts it");
});

await test("a refund through the post-quantum router is weighed against that router's swap floor (finding E)", async () => {
  // 1,000 USDC: over a Groth16 swap's floor at 0.3 gwei, under a post-quantum one's
  const amount = 1_000_000_000n;
  const floor = { gasPriceWei: chain.gasPrice, ethUsd: 3000, feeBps: 50, hops: 1 };
  assert.ok(smallestSwapUsd(floor) < 1000 && smallestSwapUsd({ ...floor, pq: true }) > 1000, "between the two floors");
  const nullifier = h32(0xf20);
  chain.spent.add(nullifier.toLowerCase());
  const refundAmount = vs.refundAmountFor(amount, 50);
  const key = {
    nullifier, amountIn: amount, outCommitment: h32(0xf21), assetOut: USDT, amountOut: 990_000_000n, refundCommitment: h32(0xf22), refundAmount,
    routeHash: keccak256(vs.encodeRoute(route)), exitKey: "0x00000000000000000000000000000000000000ee" as Address, deadline: 1_800_000_000n,
  };
  const escrow = vs.escrowAddress(router.address, USDC, key);
  const unshieldTx = h32(0xf2f);
  chain.receipts.set(unshieldTx.toLowerCase(), {
    transactionHash: unshieldTx, transactionIndex: "0x0", blockHash: BLOCK.hash, blockNumber: "0x1", from: `0x${"00".repeat(20)}`, to: eth.pool,
    cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: toHex(chain.gasPrice), contractAddress: null,
    logs: [
      {
        address: eth.pool, topics: [UNSHIELDED, nullifier, pad(USDC.toLowerCase() as Hex, { size: 32 }), pad(escrow.toLowerCase() as Hex, { size: 32 })],
        data: word(amount), blockHash: BLOCK.hash, blockNumber: "0x1", transactionHash: unshieldTx, transactionIndex: "0x0", logIndex: "0x0", removed: false,
      },
    ],
    logsBloom: BLOCK.logsBloom, status: "0x1", type: "0x2",
  });
  const UNUSED = `0x${"00".repeat(64)}` as Hex;
  const waiting = await hour("chain:1", "relay-waiting-gas");
  const before = sent.length;
  const hash = await relayVaultSwap(
    eth,
    {
      router: router.address,
      spend: { proof: UNUSED, root: `0x${"00".repeat(32)}`, nullifier, asset: USDC, amount: String(amount) },
      deposit: { proof: UNUSED, commitment: key.outCommitment, asset: USDT, amount: String(key.amountOut) },
      refund: { proof: shieldProof, commitment: key.refundCommitment, asset: USDC, amount: String(refundAmount) },
      route: route.map((k) => ({ ...k })),
      exitKey: key.exitKey,
      deadline: String(key.deadline),
      unshieldTx,
    },
    "192.0.2.40"
  );
  assert.equal(typeof hash, "string");
  await settled();
  assert.equal(sent.length - before, 1, "the refund went in one transaction");
  assert.equal((await hour("chain:1", "relay-waiting-gas")) - waiting, Number(DIRECT_GAS), "a refund under the post-quantum floor counts the gas it used");
});

// the tests below run two hours on: the ones above used this hour's swap gas budget
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + 2 * 3600_000;

await test("a swap's two parts go out back to back, before either receipt is read, then forward() once both landed", async () => {
  chain.forwardFailsEstimate = false;
  chain.events.length = 0;
  chain.writesThisTry = 0;
  const before = sent.length;
  assert.equal(typeof (await relayVaultSwap(eth, swapBody(h32(0xf30)), "192.0.2.50")), "string");
  await settled();
  assert.equal(writesOf(before), 2);
  assert.equal(forwardsOf(before), 1);
  const writes = chain.events.filter((e) => e.startsWith("write:")).map((e) => e.slice(6));
  assert.equal(writes.length, 2);
  const firstReceipt = chain.events.findIndex((e) => writes.some((w) => e === `receipt:${w}`));
  assert.ok(firstReceipt > chain.events.indexOf(`write:${writes[1]}`), "both parts sent before any of their receipts is read");
  for (const w of writes) {
    assert.ok(chain.events.indexOf(`receipt:${w}`) < chain.events.indexOf("forward"), "forward() only once every part's receipt showed");
  }
  chain.forwardFailsEstimate = true;
});

await test("a second part the node refuses: the first is waited for and counted, forward() never sent", async () => {
  const ip = "192.0.2.51";
  const nullifier = h32(0xf40);
  const spendBefore = await hour("chain:1", "relay-spend");
  const gasBefore = await hour("chain:1", "relay-swap-gas");
  chain.events.length = 0;
  chain.writesThisTry = 0;
  chain.secondWriteRefused = true;
  const before = sent.length;
  const err = await refusal(relayVaultSwap(eth, swapBody(nullifier), ip));
  assert.ok(err instanceof RelayError && err.code === "relay_empty", `the second part's refusal is what is said (${err?.code})`);
  assert.equal(writesOf(before), 1, "one part went out");
  assert.equal(forwardsOf(before), 0, "forward() never sent");
  const [first] = chain.events.filter((e) => e.startsWith("write:")).map((e) => e.slice(6));
  assert.ok(chain.events.includes(`receipt:${first}`), "its receipt was read before the relay answered");
  assert.equal((await hour("chain:1", "relay-spend")) - spendBefore, gweiOf(WRITE_GAS * chain.gasPrice), "the hourly cap keeps what it cost");
  assert.equal((await hour("chain:1", "relay-swap-gas")) - gasBefore, Number(WRITE_GAS), "the swap gas budget its gas");
  assert.equal(await hour(nullifier, "relay-note-reverts"), 1, "the note counts a revert");
});

await test("a first part that reverts while the second went out: refused, both counted, forward() never sent", async () => {
  const ip = "192.0.2.52";
  const nullifier = h32(0xf50);
  const spendBefore = await hour("chain:1", "relay-spend");
  const gasBefore = await hour("chain:1", "relay-swap-gas");
  chain.writesThisTry = 0;
  chain.nextWriteReverts = true;
  const before = sent.length;
  const err = await refusal(relayVaultSwap(eth, swapBody(nullifier), ip));
  assert.ok(err instanceof RelayError && err.code === "stage_failed", `refused (${err?.code})`);
  assert.equal(writesOf(before), 2, "both parts went out before the revert showed");
  assert.equal(forwardsOf(before), 0, "forward() never sent");
  assert.equal((await hour("chain:1", "relay-spend")) - spendBefore, gweiOf(2n * WRITE_GAS * chain.gasPrice), "the hourly cap keeps both");
  assert.equal((await hour("chain:1", "relay-swap-gas")) - gasBefore, Number(2n * WRITE_GAS), "so does the swap gas budget");
  assert.equal(await hour(nullifier, "relay-note-reverts"), 1, "the note counts a revert");
});

Date.now = realNow;
vs.VAULT_SWAP_PQ_LIVE[1] = null;
delete process.env.GLOAM_RELAY_HOURLY_SPEND_1;
console.log(`\n${passed} passed (the relay paid ${Number(paidWei) / 1e18} ETH for writes in the first two, under the cap ${Number(parseEther("0.05")) / 1e18})`);
process.exit(0);
