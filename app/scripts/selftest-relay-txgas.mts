/**
 * Self-test: the relay's gas limit never passes the chain's per-transaction cap
 * (lib/relay/txGasCap). Post-quantum proof checks cost millions of gas, and on
 * Ethereum, Base and BNB Chain a node refuses any transaction asking for more
 * than 2^24 (EIP-7825), whatever it would use.
 *
 *  - caps per chain as read on chain: 2^24 on Ethereum, Base, BNB Chain, Arc and
 *    the two Sepolias, 30M on Tempo, 32M on the Orbit chains, 2^24 for any other;
 *    the relay's own 25M ceiling under all of them
 *  - a padded estimate over the cap is cut to the cap, never below the estimate
 *  - end to end through relayTransfer and relayUnshield on a fake Base: a 12M
 *    estimate goes out at 15.6M, a 13M one at exactly 2^24, a 17M one is refused
 *    before anything is sent (code gas_cap), and on Robinhood Chain 20M goes out
 *    at the relay's 25M ceiling
 *
 * fetch is stubbed: the relay talks to an in-process fake chain, and the relay key
 * is a throwaway made here. Nothing reaches any host.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-relay-txgas.mts
 */
import assert from "node:assert/strict";
import { keccak256, parseTransaction, toFunctionSelector, toHex, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.CHAINALYSIS_API_KEY;
process.env.SCREENING_CHAINALYSIS_ORACLE = "0"; // no live Ethereum read: selftest-screening-oracle covers the oracle
process.env.GLOAM_RELAYER_PRIVATE_KEY = generatePrivateKey();

const { EIP7825_TX_GAS_CAP, RELAY_GAS_CEILING, chainTxGasCap, fitsTxGasCap, padGasFor, txGasCap } = await import(
  "../src/lib/relay/txGasCap"
);
const { RelayError, relayTransfer, relayUnshield } = await import("../src/lib/relay/server");
const { getNetwork } = await import("../src/lib/networks");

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
};
const word = (v: bigint | number | boolean) => `0x${BigInt(v).toString(16).padStart(64, "0")}`;
const Z32 = `0x${"00".repeat(32)}`;
const BLOCK = {
  number: "0x1", hash: `0x${"12".repeat(32)}`, parentHash: Z32, nonce: "0x0000000000000000", sha3Uncles: Z32, logsBloom: `0x${"00".repeat(256)}`,
  transactionsRoot: Z32, stateRoot: Z32, receiptsRoot: Z32, miner: `0x${"00".repeat(20)}`, difficulty: "0x0", totalDifficulty: "0x0", extraData: "0x",
  size: "0x1", gasLimit: "0x2625a00", gasUsed: "0x0", timestamp: "0x1", baseFeePerGas: "0x1", transactions: [], uncles: [],
};
const chain = { dryRunGas: 1_500_000n, gasPrice: 1_000_000n, nonce: 0 };
/** Each raw send's gas limit, in order. */
const sentGas: bigint[] = [];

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
    case "eth_estimateGas":
      return toHex(chain.dryRunGas);
    case "eth_sendRawTransaction": {
      const raw = String(r.params?.[0]) as Hex;
      sentGas.push(parseTransaction(raw).gas!);
      chain.nonce++;
      return keccak256(raw);
    }
    case "eth_getTransactionReceipt": {
      const hash = String(r.params?.[0]);
      return {
        transactionHash: hash, transactionIndex: "0x0", blockHash: BLOCK.hash, blockNumber: "0x1", from: `0x${"00".repeat(20)}`, to: `0x${"00".repeat(20)}`,
        cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: toHex(chain.gasPrice), contractAddress: null, logs: [],
        logsBloom: BLOCK.logsBloom, status: "0x1", type: "0x2",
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
  const chainId = url.includes("base") ? 8453 : url.includes("robinhood") ? 4663 : 1;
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
const proof = `0x${"11".repeat(256)}` as Hex;
const root = `0x${"22".repeat(32)}` as Hex;
let n = 0x500;
const h32 = (v: number) => `0x${v.toString(16).padStart(64, "0")}` as Hex;
const transferBody = () => {
  n += 2;
  return { proof, root, nullifier: h32(n), commitments: [h32(n + 0x10000), h32(n + 0x20000)] };
};
const settled = () => new Promise((r) => setTimeout(r, 60));
const gasCapRefused = (e: unknown) => e instanceof RelayError && e.code === "gas_cap";

// ---------------------------------------------------------------- caps

await test("caps per chain as read on chain, 2^24 for any other", () => {
  assert.equal(EIP7825_TX_GAS_CAP, 16_777_216n);
  for (const id of [1, 8453, 56, 5042, 84532, 11155111]) assert.equal(chainTxGasCap(id), 16_777_216n, `chain ${id}`);
  for (const id of [4217, 42431]) assert.equal(chainTxGasCap(id), 30_000_000n, `chain ${id}`);
  for (const id of [4663, 46630, 99901, 99801]) assert.equal(chainTxGasCap(id), 32_000_000n, `chain ${id}`);
  assert.equal(chainTxGasCap(424242), 16_777_216n, "an unknown chain gets the lowest cap");
});

await test("the relay's 25M ceiling sits under every chain's cap", () => {
  assert.equal(RELAY_GAS_CEILING, 25_000_000n);
  assert.equal(txGasCap(1), 16_777_216n);
  assert.equal(txGasCap(4217), 25_000_000n);
  assert.equal(txGasCap(4663), 25_000_000n);
});

await test("a padded estimate over the cap is cut to the cap, never below the estimate", () => {
  assert.equal(padGasFor(1, 1_000_000n), 1_300_000n);
  assert.equal(padGasFor(8453, 12_000_000n), 15_600_000n);
  assert.equal(padGasFor(8453, 13_000_000n), 16_777_216n);
  assert.equal(padGasFor(8453, 16_777_216n), 16_777_216n);
  assert.equal(padGasFor(4663, 13_000_000n), 16_900_000n, "an Orbit chain takes the full pad");
  for (const est of [1n, 9_000_000n, 12_905_550n, 16_777_216n]) assert.ok(padGasFor(56, est) >= est);
  assert.ok(fitsTxGasCap(8453, 16_777_216n));
  assert.ok(!fitsTxGasCap(8453, 16_777_217n));
  assert.ok(fitsTxGasCap(4663, 25_000_000n));
  assert.ok(!fitsTxGasCap(4663, 25_000_001n));
});

// ---------------------------------------------------------------- end to end

await test("Base: a 12M private send goes out at 15.6M", async () => {
  chain.dryRunGas = 12_000_000n;
  sentGas.length = 0;
  assert.equal(typeof (await relayTransfer(base, transferBody())), "string");
  await settled();
  assert.deepEqual(sentGas, [15_600_000n]);
});

await test("Base: a 13M private send goes out at exactly 2^24, not 16.9M", async () => {
  chain.dryRunGas = 13_000_000n;
  sentGas.length = 0;
  assert.equal(typeof (await relayTransfer(base, transferBody())), "string");
  await settled();
  assert.deepEqual(sentGas, [16_777_216n]);
});

await test("Base: a 17M private send is refused before anything is sent", async () => {
  chain.dryRunGas = 17_000_000n;
  sentGas.length = 0;
  await assert.rejects(relayTransfer(base, transferBody()), gasCapRefused);
  await settled();
  assert.deepEqual(sentGas, []);
});

await test("Base: a cash out over the cap is refused before anything is sent (its kind's limit or the cap)", async () => {
  chain.dryRunGas = 17_000_000n;
  sentGas.length = 0;
  n += 2;
  const body = { proof, root, nullifier: h32(n), asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", to: "0x00000000000000000000000000000000000a11ce", amount: "1000000" };
  await assert.rejects(relayUnshield(base, body), (e: unknown) => e instanceof RelayError && (e.code === "gas_cap" || e.code === "gas_most"));
  await settled();
  assert.deepEqual(sentGas, []);
});

await test("Robinhood Chain: a 20M private send goes out at the relay's 25M ceiling", async () => {
  chain.dryRunGas = 20_000_000n;
  sentGas.length = 0;
  assert.equal(typeof (await relayTransfer(rh, transferBody())), "string");
  await settled();
  assert.deepEqual(sentGas, [25_000_000n]);
});

console.log(`\n${passed} passed`);
process.exit(0);
