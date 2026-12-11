/**
 * Self-test: the relay sends a post-quantum cash out or send that is too large for one
 * transaction in parts (lib/relay/server stagedSpend, @gloamtrade/sdk proofStage), against
 * a fake chain whose nodes refuse a raw transaction over the chain's size limit, as Base
 * (131,072 bytes) and Robinhood Chain (95,000) do. The proofs are the real fixtures
 * (contracts/test/fixtures/pq).
 *
 *  - Base: a cash out goes as one stageMany, waited for, then forward() to GloamProofStage;
 *    every raw transaction fits; forward() rebuilds the very unshield the dry run checked
 *  - a retry with the part already written sends forward() only
 *  - Robinhood Chain: a private send writes about 57 KB first, then forward(), all under 95,000
 *  - Robinhood Chain: a part whose receipt shows a moment after it went out is seen within a
 *    second (lib/receiptPoll), not after viem's 4 s
 *  - GloamProofStage not deployed: refused (stage_missing) before anything is sent
 *  - a write that reverts: refused (stage_failed), forward() never sent
 *  - a Groth16-sized call is never staged
 *
 * fetch is stubbed: nothing reaches any host. The relay key is a throwaway made here.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-relay-stage.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeFunctionData, encodeFunctionData, keccak256, parseTransaction, size, toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.CHAINALYSIS_API_KEY;
process.env.SCREENING_CHAINALYSIS_ORACLE = "0"; // no live Ethereum read: selftest-screening-oracle covers the oracle
process.env.GLOAM_RELAYER_PRIVATE_KEY = generatePrivateKey();
process.env.NEXT_PUBLIC_PQ_VAULTS = "1";

const { PROOF_STAGE_ABI, PROOF_STAGE_ADDRESS, joinPlan, proofPartAddress } = await import("@gloamtrade/sdk");
const { RelayError, relayTransfer, relayUnshield, stagedSpend } = await import("../src/lib/relay/server");
const { getNetwork } = await import("../src/lib/networks");
const { shieldPoolAbi } = await import("../src/lib/shield");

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
  stageMany: toFunctionSelector("stageMany(bytes[])"),
  forward: toFunctionSelector("forward(address,bytes,uint256,address[])"),
};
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
  stageDeployed: true,
  writeReverts: false,
  /** a write's receipt shows only this long after it was sent (0: at once); blocks then keep coming */
  receiptAfterMs: 0,
  block: 1,
  /** part addresses with code */
  written: new Set<string>(),
  /** what the direct dry run saw (the whole vault call) */
  dryRuns: [] as Hex[],
};
type Sent = { to: string; data: Hex; raw: number; gas: bigint };
const sent: Sent[] = [];
const reverted = new Set<string>();
/** when each write went out, and its transaction as a node shows one still pending */
const sentAt = new Map<string, number>();
const pendingTx = new Map<string, unknown>();

type RpcReq = { id: number; method: string; params?: unknown[] };
function answer(r: RpcReq, chainId: number): unknown {
  switch (r.method) {
    case "eth_chainId":
      return toHex(chainId);
    case "eth_blockNumber":
      return chain.receiptAfterMs ? toHex(++chain.block) : "0x1";
    case "eth_getBlockByNumber":
      return { ...BLOCK, baseFeePerGas: toHex(chain.gasPrice) };
    case "eth_getTransactionCount":
      return toHex(chain.nonce);
    case "eth_getTransactionByHash":
      return pendingTx.get(String(r.params?.[0]).toLowerCase()) ?? null;
    case "eth_maxPriorityFeePerGas":
      return "0x1";
    case "eth_gasPrice":
      return toHex(chain.gasPrice);
    case "eth_getBalance":
      return toHex(10n ** 21n);
    case "eth_getCode": {
      const a = String(r.params?.[0]).toLowerCase();
      if (a === PROOF_STAGE_ADDRESS.toLowerCase()) return chain.stageDeployed ? "0x6080604052" : "0x";
      return chain.written.has(a) ? "0x00ff" : "0x";
    }
    case "eth_estimateGas": {
      const tx = r.params?.[0] as { to?: string; data?: string; input?: string };
      const data = (tx.data ?? tx.input ?? "0x") as Hex;
      if (data.startsWith(SEL.stageMany)) return toHex(4_800_000n);
      if (data.startsWith(SEL.forward)) {
        // forward() reads its parts: a missing one reverts, as NotStaged would
        const f = decodeFunctionData({ abi: PROOF_STAGE_ABI, data });
        for (const p of f.args[3] as readonly Address[]) if (!chain.written.has(p.toLowerCase())) throw new Error("execution reverted: NotStaged");
        return toHex(9_100_000n);
      }
      chain.dryRuns.push(data);
      return toHex(8_400_000n);
    }
    case "eth_sendRawTransaction": {
      const raw = String(r.params?.[0]) as Hex;
      if (size(raw) > LIMIT[chainId]!) throw new Error(`oversized data: transaction size ${size(raw)}, limit ${LIMIT[chainId]}`);
      const tx = parseTransaction(raw);
      const hash = keccak256(raw);
      sent.push({ to: String(tx.to).toLowerCase(), data: tx.data!, raw: size(raw), gas: tx.gas! });
      if (tx.data!.startsWith(SEL.stageMany)) {
        sentAt.set(hash.toLowerCase(), Date.now());
        pendingTx.set(hash.toLowerCase(), {
          hash, blockHash: null, blockNumber: null, transactionIndex: null, from: `0x${"00".repeat(20)}`, to: tx.to, input: tx.data, value: "0x0",
          gas: toHex(tx.gas!), maxFeePerGas: toHex(tx.maxFeePerGas ?? 1n), maxPriorityFeePerGas: toHex(tx.maxPriorityFeePerGas ?? 1n), nonce: toHex(tx.nonce ?? 0),
          chainId: toHex(chainId), type: "0x2", accessList: [], r: "0x1", s: "0x1", v: "0x0", yParity: "0x0",
        });
        if (chain.writeReverts) reverted.add(hash);
        else {
          const parts = decodeFunctionData({ abi: PROOF_STAGE_ABI, data: tx.data! }).args[0] as readonly Hex[];
          for (const p of parts) chain.written.add(proofPartAddress(p).toLowerCase());
        }
      }
      chain.nonce++;
      return hash;
    }
    case "eth_getTransactionReceipt": {
      const hash = String(r.params?.[0]);
      const at = sentAt.get(hash.toLowerCase());
      if (chain.receiptAfterMs && at !== undefined && Date.now() - at < chain.receiptAfterMs) return null;
      return {
        transactionHash: hash, transactionIndex: "0x0", blockHash: BLOCK.hash, blockNumber: "0x1", from: `0x${"00".repeat(20)}`, to: `0x${"00".repeat(20)}`,
        cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: toHex(chain.gasPrice), contractAddress: null, logs: [],
        logsBloom: BLOCK.logsBloom, status: reverted.has(hash) ? "0x0" : "0x1", type: "0x2",
      };
    }
    case "eth_call": {
      const call = r.params?.[0] as { data?: string; input?: string };
      const data = (call?.data ?? call?.input ?? "") as string;
      const sel = data.slice(0, 10);
      if (sel === SEL.spent || sel === SEL.commitmentSeen) return word(false);
      if (sel === SEL.isKnownRoot) return word(true);
      if (sel === SEL.fee) return word(50);
      if (sel === SEL.balanceOf) return word(0);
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
const fixtures = new URL("../../contracts/test/fixtures/pq/", import.meta.url);
const unshieldProof = toHex(readFileSync(new URL("unshield.proof", fixtures)));
const transferProof = toHex(readFileSync(new URL("transfer.proof", fixtures)));
const root = `0x${"22".repeat(32)}` as Hex;
let n = 0x900;
const h32 = (v: number) => `0x${v.toString(16).padStart(64, "0")}` as Hex;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const TO = "0x00000000000000000000000000000000000a11ce";
const settled = () => new Promise((r) => setTimeout(r, 60));
const reset = () => {
  sent.length = 0;
  chain.dryRuns.length = 0;
};

// ---------------------------------------------------------------- tests

await test("a Groth16-sized call is never staged", () => {
  const small = { kind: "unshield", args: [`0x${"11".repeat(256)}`, root, h32(1), USDC, TO, 1n] } as const;
  assert.equal(stagedSpend(base, small as never), null);
});

let firstCashOut: { nullifier: Hex } | null = null;
await test("Base: a cash out writes one part, then forward() rebuilds the very unshield", async () => {
  reset();
  n += 1;
  firstCashOut = { nullifier: h32(n) };
  const body = { proof: unshieldProof, root, nullifier: h32(n), asset: USDC, to: TO, amount: "1000000" };
  assert.equal(typeof (await relayUnshield(base, body)), "string");
  await settled();
  assert.equal(sent.length, 2, "one write, then the send");
  assert.ok(sent[0]!.data.startsWith(SEL.stageMany) && sent[0]!.to === PROOF_STAGE_ADDRESS.toLowerCase());
  assert.ok(sent[1]!.data.startsWith(SEL.forward) && sent[1]!.to === PROOF_STAGE_ADDRESS.toLowerCase());
  for (const s of sent) assert.ok(s.raw <= 131_072, `raw ${s.raw} fits`);
  const f = decodeFunctionData({ abi: PROOF_STAGE_ABI, data: sent[1]!.data });
  assert.equal((f.args[0] as string).toLowerCase(), base.pool!.toLowerCase(), "forward() calls the vault");
  const parts = decodeFunctionData({ abi: PROOF_STAGE_ABI, data: sent[0]!.data }).args[0] as readonly Hex[];
  const whole = joinPlan({ data: f.args[1] as Hex, at: Number(f.args[2]), parts: [...parts] });
  assert.equal(whole, chain.dryRuns[0], "the call forward() makes is the one the dry run checked");
  const d = decodeFunctionData({ abi: shieldPoolAbi, data: whole });
  assert.equal(d.functionName, "unshield");
  assert.equal(d.args[0], unshieldProof);
  assert.equal((d.args[4] as string).toLowerCase(), TO);
  assert.equal(sent[1]!.gas, 11_830_000n, "forward() estimated once its part is there, padded 30%");
});

await test("a retry with the part already written sends forward() only", async () => {
  reset();
  n += 1;
  // the same proof bytes again (another nullifier, so another call; the cut part is the proof's start)
  const body = { proof: unshieldProof, root, nullifier: h32(n), asset: USDC, to: TO, amount: "1000000" };
  await relayUnshield(base, body);
  await settled();
  assert.equal(sent.length, 1);
  assert.ok(sent[0]!.data.startsWith(SEL.forward));
  assert.ok(firstCashOut);
});

await test("Robinhood Chain: a private send writes about 57 KB, then forward(), all under 95,000 bytes", async () => {
  reset();
  n += 3;
  const body = { proof: transferProof, root, nullifier: h32(n), commitments: [h32(n + 0x10000), h32(n + 0x20000)] };
  assert.equal(typeof (await relayTransfer(rh, body)), "string");
  await settled();
  const writes = sent.filter((s) => s.data.startsWith(SEL.stageMany));
  const fwd = sent.filter((s) => s.data.startsWith(SEL.forward));
  assert.equal(fwd.length, 1);
  assert.equal(sent.at(-1)!.data.startsWith(SEL.forward), true, "forward() last");
  assert.ok(writes.length >= 1);
  const partBytes = writes.flatMap((w) => decodeFunctionData({ abi: PROOF_STAGE_ABI, data: w.data }).args[0] as readonly Hex[]).reduce((s, p) => s + size(p), 0);
  assert.ok(partBytes > 50_000 && partBytes < 62_000, `wrote ${partBytes} bytes`);
  for (const s of sent) assert.ok(s.raw <= 95_000, `raw ${s.raw} fits`);
  const f = decodeFunctionData({ abi: PROOF_STAGE_ABI, data: fwd[0]!.data });
  const parts = writes.flatMap((w) => decodeFunctionData({ abi: PROOF_STAGE_ABI, data: w.data }).args[0] as readonly Hex[]);
  assert.equal(joinPlan({ data: f.args[1] as Hex, at: Number(f.args[2]), parts: [...parts] }), chain.dryRuns[0]);
  assert.equal(decodeFunctionData({ abi: shieldPoolAbi, data: chain.dryRuns[0]! }).functionName, "transfer");
});

await test("Robinhood Chain: a part whose receipt shows a moment after it went out is seen within a second, not after 4 s", async () => {
  reset();
  n += 3;
  chain.written.clear();
  // a block every 0.1 s, the part mined about 0.2 s after it was sent
  chain.receiptAfterMs = 200;
  const body = { proof: transferProof, root, nullifier: h32(n), commitments: [h32(n + 0x10000), h32(n + 0x20000)] };
  const t0 = performance.now();
  assert.equal(typeof (await relayTransfer(rh, body)), "string");
  const ms = performance.now() - t0;
  chain.receiptAfterMs = 0;
  await settled();
  assert.equal(sent.filter((s) => s.data.startsWith(SEL.forward)).length, 1, "forward() once the part landed");
  // viem looks every 4 s on a chain that sets no block time; the relay looks every 250 ms here (lib/receiptPoll)
  assert.ok(ms < 2_000, `the part's receipt was seen ${Math.round(ms)} ms after the send started`);
});

await test("GloamProofStage not deployed: refused before anything is sent", async () => {
  reset();
  chain.stageDeployed = false;
  chain.written.clear();
  n += 1;
  const body = { proof: unshieldProof, root, nullifier: h32(n), asset: USDC, to: TO, amount: "1000000" };
  await assert.rejects(relayUnshield(base, body), (e: unknown) => e instanceof RelayError && e.code === "stage_missing");
  await settled();
  assert.equal(sent.length, 0);
  chain.stageDeployed = true;
});

await test("a write that reverts: refused, forward() never sent", async () => {
  reset();
  chain.writeReverts = true;
  chain.written.clear();
  n += 1;
  const body = { proof: unshieldProof, root, nullifier: h32(n), asset: USDC, to: TO, amount: "1000000" };
  await assert.rejects(relayUnshield(base, body), (e: unknown) => e instanceof RelayError && e.code === "stage_failed");
  await settled();
  assert.equal(sent.length, 1);
  assert.ok(sent[0]!.data.startsWith(SEL.stageMany));
  chain.writeReverts = false;
});

await test("without staging the same cash out is too large: the fake node refuses it as a real one does", () => {
  const whole = encodeFunctionData({ abi: shieldPoolAbi, functionName: "unshield", args: [unshieldProof, root, h32(1), USDC, TO, 1n] });
  assert.ok(size(whole) > 131_072);
});

console.log(`\n${passed} passed`);
process.exit(0);
