/**
 * The relay's move action (lib/relay/server relayMove) and old-vault routing,
 * against a fake chain, with a post-quantum vault set for Robinhood testnet
 * through the development table (NEXT_PUBLIC_PQ_VAULTS_DEV):
 *  - proof sizes by proof system: Groth16 stays at 2 KB, a post-quantum proof
 *    goes up to the SDK's limit, and neither passes the other's size
 *  - a move: new commitment unseen, amount exactly the router's arrivalFor,
 *    old note unspent at a known root; the router call carries the spend and the
 *    deposit unchanged
 *  - refused: a network that has not moved, a bigger new amount, a changed fee,
 *    a commitment already in, a spent note with nothing at its escrow, an opened
 *    escrow, a finish ("0x" proof) for a note that is not spent
 *  - a finish of a move whose unshield landed alone goes out when the escrow holds the money
 *  - a dry run's revert in plain words, the vaults' errors included (bubbled up
 *    through the router); a used escrow reads as already moved; an estimate
 *    above the chain's per-transaction cap is refused before anything is sent;
 *    the relay's gas room covers a post-quantum cash out as measured on forks
 *  - vaultNetwork / jobNetwork: the old vault by address, an unknown vault refused,
 *    a scheduled cash out saved before the move goes to the old vault
 * fetch is stubbed: nothing reaches any host.
 * Run: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-relay-move.mts
 */
import assert from "node:assert/strict";
import { decodeFunctionData, encodeErrorResult, parseTransaction, toFunctionSelector, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.CHAINALYSIS_API_KEY;
process.env.SCREENING_CHAINALYSIS_ORACLE = "0"; // no live Ethereum read: selftest-screening-oracle covers the oracle
process.env.GLOAM_RELAYER_PRIVATE_KEY = generatePrivateKey();
const NEW = "0x7777777777777777777777777777777777777777" as Address;
const ROUTER = "0x8888888888888888888888888888888888888888" as Address;
const ESCROW = "0x9999999999999999999999999999999999999999" as Address;
const USDG = "0x4444444444444444444444444444444444444444" as Address;
process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
process.env.NEXT_PUBLIC_PQ_VAULTS_DEV = JSON.stringify({ "46630": { pool: NEW, deployBlock: 5, router: ROUTER } });

const { PQ_PROOF_MAX_BYTES, VAULT_MOVE_ROUTER_ABI } = await import("@gloamtrade/sdk");
const { getNetwork } = await import("../src/lib/networks");
const { RelayError, asProof, jobNetwork, legacyNetwork, relayMove, sendGasMost, vaultNetwork } = await import("../src/lib/relay/server");

let n = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  n++;
  console.log(`ok  ${name}`);
}
const isRelayError = (code: string, message?: string) => (e: unknown) => {
  assert.ok(e instanceof RelayError, `expected a RelayError, got ${String(e)}`);
  assert.equal(e.code, code);
  if (message) assert.equal(e.message, message);
  return true;
};

const net = getNetwork("robinhood");
assert.equal(net.chainId, 46630);
assert.equal(net.pool, NEW, "the development table points Robinhood testnet at the new vault");
assert.ok(net.legacyVault && net.moveRouter === ROUTER && net.proofSystem === "pq", "with the old vault kept");
const OLD = net.legacyVault!.pool;

// ---------------------------------------------------------------- fake chain
const chain = {
  spent: false,
  known: true,
  seen: false,
  arrival: 995_000n,
  escrowHeld: 0n,
  escrowCode: "0x",
  /** What eth_estimateGas answers: a revert's data, or the gas. */
  revert: null as Hex | null,
  gas: 1_800_000n,
};
const sent: Hex[] = [];
const SEL = {
  spent: toFunctionSelector("spent(bytes32)"),
  isKnownRoot: toFunctionSelector("isKnownRoot(bytes32)"),
  commitmentSeen: toFunctionSelector("commitmentSeen(bytes32)"),
  arrivalFor: toFunctionSelector("arrivalFor(uint256)"),
  escrowFor: toFunctionSelector("escrowFor(bytes32,address,uint256,bytes32,uint256)"),
  balanceOf: toFunctionSelector("balanceOf(address)"),
};
const word = (v: bigint | boolean | string) =>
  "0x" + (typeof v === "string" ? v.slice(2).toLowerCase() : (typeof v === "boolean" ? (v ? 1n : 0n) : v).toString(16)).padStart(64, "0");
const Z32 = "0x" + "00".repeat(32);
const TX_HASH = ("0x" + "ab".repeat(32)) as Hex;
const BLOCK = {
  number: "0x1", hash: "0x" + "12".repeat(32), parentHash: Z32, nonce: "0x0000000000000000", sha3Uncles: Z32,
  logsBloom: "0x" + "00".repeat(256), transactionsRoot: Z32, stateRoot: Z32, receiptsRoot: Z32, miner: "0x" + "00".repeat(20),
  difficulty: "0x0", totalDifficulty: "0x0", extraData: "0x", size: "0x1", gasLimit: "0x1c9c380", gasUsed: "0x0", timestamp: "0x1",
  baseFeePerGas: "0x1", transactions: [], uncles: [],
};
type RpcReq = { id: number; method: string; params?: unknown[] };
function answer(r: RpcReq): { result?: unknown; error?: { code: number; message: string; data?: string } } {
  switch (r.method) {
    case "eth_chainId":
      return { result: toHex(net.chainId) };
    case "eth_blockNumber":
      return { result: "0x1" };
    case "eth_getBlockByNumber":
      return { result: BLOCK };
    case "eth_getTransactionCount":
      return { result: "0x0" };
    case "eth_maxPriorityFeePerGas":
    case "eth_gasPrice":
      return { result: "0x1" };
    case "eth_estimateGas":
      return chain.revert ? { error: { code: 3, message: "execution reverted", data: chain.revert } } : { result: toHex(chain.gas) };
    case "eth_getBalance": {
      const who = String(r.params?.[0]).toLowerCase();
      return { result: toHex(who === ESCROW.toLowerCase() ? chain.escrowHeld : 10n ** 20n) };
    }
    case "eth_getCode":
      return { result: String(r.params?.[0]).toLowerCase() === ESCROW.toLowerCase() ? chain.escrowCode : "0x" };
    case "eth_call": {
      const p = r.params?.[0] as { to?: string; data?: string; input?: string };
      const data = String(p?.data ?? p?.input);
      const to = String(p?.to).toLowerCase();
      const sel = data.slice(0, 10);
      if (sel === SEL.spent && to === OLD.toLowerCase()) return { result: word(chain.spent) };
      if (sel === SEL.isKnownRoot && to === OLD.toLowerCase()) return { result: word(chain.known) };
      if (sel === SEL.commitmentSeen && to === NEW.toLowerCase()) return { result: word(chain.seen) };
      if (sel === SEL.arrivalFor && to === ROUTER.toLowerCase()) return { result: word(chain.arrival) };
      if (sel === SEL.escrowFor && to === ROUTER.toLowerCase()) return { result: word(ESCROW) };
      if (sel === SEL.balanceOf && to === USDG.toLowerCase()) return { result: word(chain.escrowHeld) };
      return { error: { code: -32000, message: `fake chain: unknown call ${sel} to ${to}` } };
    }
    case "eth_getTransactionByHash":
      return { result: null };
    case "eth_getTransactionReceipt":
      return { result: null };
    case "eth_sendRawTransaction":
      sent.push(String(r.params?.[0]) as Hex);
      return { result: TX_HASH };
    default:
      return { error: { code: -32601, message: `fake chain: ${r.method} not handled` } };
  }
}
globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body)) as RpcReq | RpcReq[];
  const out = Array.isArray(body) ? body.map((r) => ({ jsonrpc: "2.0", id: r.id, ...answer(r) })) : { jsonrpc: "2.0", id: body.id, ...answer(body) };
  return new Response(JSON.stringify(out), { status: 200, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;

let k = 0;
const h32 = () => `0x${(++k).toString(16).padStart(64, "0")}` as Hex;
const GROTH = ("0x" + "22".repeat(256)) as Hex;
const PQ = ("0x" + "33".repeat(160 * 1024)) as Hex;
function body(over: Record<string, unknown> = {}) {
  return {
    unshieldProof: GROTH,
    root: h32(),
    nullifier: h32(),
    asset: USDG,
    amount: "1000000",
    newCommitment: h32(),
    newAmount: "995000",
    shieldProof: PQ,
    ...over,
  };
}
function reset() {
  Object.assign(chain, { spent: false, known: true, seen: false, arrival: 995_000n, escrowHeld: 0n, escrowCode: "0x", revert: null, gas: 1_800_000n });
}

// ---------------------------------------------------------------- proof sizes
await test("Groth16 proofs stay capped at 2 KB", () => {
  assert.equal(asProof(GROTH), GROTH);
  assert.throws(() => asProof("0x" + "22".repeat(2049)), isRelayError("bad_request", "Invalid proof."));
  assert.throws(() => asProof(PQ), isRelayError("bad_request", "Invalid proof."));
});
await test("a post-quantum proof goes up to the SDK's limit, no further", () => {
  assert.equal(asProof(PQ, "pq"), PQ);
  assert.equal(asProof("0x" + "44".repeat(PQ_PROOF_MAX_BYTES), "pq").length, 2 + PQ_PROOF_MAX_BYTES * 2);
  assert.throws(() => asProof("0x" + "44".repeat(PQ_PROOF_MAX_BYTES + 1), "pq"), isRelayError("bad_request", "Invalid proof."));
  assert.throws(() => asProof("0x" + "4", "pq"), isRelayError("bad_request", "Invalid proof."));
  assert.throws(() => asProof("0x" + "zz".repeat(100), "pq"), isRelayError("bad_request", "Invalid proof."));
});

// ---------------------------------------------------------------- moves
await test("a move goes out as the router's migrate, spend and deposit unchanged", async () => {
  reset();
  const b = body();
  const hash = await relayMove(net, b);
  assert.equal(hash, TX_HASH);
  const tx = parseTransaction(sent[sent.length - 1]!);
  assert.equal(tx.to?.toLowerCase(), ROUTER.toLowerCase(), "sent to the router");
  const call = decodeFunctionData({ abi: VAULT_MOVE_ROUTER_ABI, data: tx.data! });
  assert.equal(call.functionName, "migrate");
  const [s, d] = call.args as readonly [{ proof: Hex; root: Hex; nullifier: Hex; asset: Address; amount: bigint }, { proof: Hex; commitment: Hex; amount: bigint }];
  assert.deepEqual([s.proof, s.root, s.nullifier, s.asset.toLowerCase(), s.amount], [GROTH, b.root, b.nullifier, USDG.toLowerCase(), 1_000_000n]);
  assert.deepEqual([d.proof.length, d.commitment, d.amount], [PQ.length, b.newCommitment, 995_000n]);
});
await test("refused on a network that has not moved", async () => {
  await assert.rejects(relayMove(getNetwork("tempo"), body()), isRelayError("move_off"));
});
await test("refused: a new amount above the old one", async () => {
  await assert.rejects(relayMove(net, body({ newAmount: "1000001" })), isRelayError("bad_request", "Invalid amount."));
});
await test("refused: a shield proof checked as Groth16 size, or an unshield as post-quantum size", async () => {
  await assert.rejects(relayMove(net, body({ shieldProof: "0x" + "33".repeat(PQ_PROOF_MAX_BYTES + 1) })), isRelayError("bad_request", "Invalid proof."));
  await assert.rejects(relayMove(net, body({ unshieldProof: PQ })), isRelayError("bad_request", "Invalid proof."));
});
await test("refused: the fee changed (what arrives is not the new note's amount)", async () => {
  reset();
  chain.arrival = 990_000n;
  const before = sent.length;
  await assert.rejects(relayMove(net, body()), isRelayError("fee_changed"));
  assert.equal(sent.length, before, "nothing sent");
});
await test("refused: the new note is already in the new vault", async () => {
  reset();
  chain.seen = true;
  await assert.rejects(relayMove(net, body()), isRelayError("DuplicateCommitment"));
});
await test("refused: an unknown root on the old vault", async () => {
  reset();
  chain.known = false;
  await assert.rejects(relayMove(net, body()), isRelayError("UnknownRoot"));
});
await test("refused: a spent note with nothing waiting at its escrow", async () => {
  reset();
  chain.spent = true;
  await assert.rejects(relayMove(net, body()), isRelayError("AlreadySpent"));
  await assert.rejects(relayMove(net, body({ unshieldProof: "0x" })), isRelayError("AlreadySpent"));
});
await test("refused: an escrow already opened", async () => {
  reset();
  chain.spent = true;
  chain.escrowHeld = 995_000n;
  chain.escrowCode = "0xfe";
  await assert.rejects(relayMove(net, body({ unshieldProof: "0x" })), isRelayError("AlreadySpent"));
});
await test("refused: a finish with no proof for a note that is not spent", async () => {
  reset();
  await assert.rejects(relayMove(net, body({ unshieldProof: "0x" })), isRelayError("bad_request", "Invalid proof."));
});
await test("a finish goes out when the unshield landed alone and the escrow holds the money", async () => {
  reset();
  chain.spent = true;
  chain.escrowHeld = 995_000n;
  const b = body({ unshieldProof: "0x" });
  assert.equal(await relayMove(net, b), TX_HASH);
  const call = decodeFunctionData({ abi: VAULT_MOVE_ROUTER_ABI, data: parseTransaction(sent[sent.length - 1]!).data! });
  const [s, d] = call.args as readonly [{ proof: Hex; nullifier: Hex }, { commitment: Hex }];
  assert.deepEqual([s.proof, s.nullifier, d.commitment], ["0x", b.nullifier, b.newCommitment]);
});
await test("a second copy of a move in flight is refused", async () => {
  reset();
  const b = body();
  await relayMove(net, b);
  await assert.rejects(relayMove(net, { ...b, newCommitment: h32() }), isRelayError("in_flight"));
});

// ---------------------------------------------------------------- dry-run reverts
const errorAbi = (name: string, inputs: { name: string; type: string }[] = []) => [{ type: "error", name, inputs }] as const;
const revertData = (name: string, args?: readonly unknown[], inputs?: { name: string; type: string }[]) =>
  encodeErrorResult({ abi: errorAbi(name, inputs), errorName: name, args } as Parameters<typeof encodeErrorResult>[0]);
await test("a vault's revert, bubbled up through the router, reads in plain words; nothing is sent", async () => {
  const before = sent.length;
  for (const [name, message] of [
    ["OverDepositLimit", "The vault is not taking that much of this asset right now. Swap a smaller amount."],
    ["InvalidProof", "The payment proof did not check out. Refresh and try again."],
    ["UnknownRoot", "Your view of the vault is out of date. Refresh and try again."],
  ] as const) {
    reset();
    chain.revert = revertData(name);
    await assert.rejects(relayMove(net, body()), isRelayError(name, message));
  }
  assert.equal(sent.length, before, "nothing sent");
});
await test("the router's own reverts: a used escrow reads as already moved, the others in plain words", async () => {
  reset();
  chain.revert = revertData("EscrowUsed");
  await assert.rejects(relayMove(net, body()), isRelayError("DuplicateCommitment", "This balance is already in the new vault."));
  reset();
  chain.revert = revertData("EscrowNotOpened");
  await assert.rejects(relayMove(net, body()), isRelayError("EscrowNotOpened", "The token refused this move, so nothing moved. Try again later."));
  reset();
  chain.revert = revertData("ShortArrival", [990_000n, 995_000n], [{ name: "arrived", type: "uint256" }, { name: "wanted", type: "uint256" }]);
  await assert.rejects(relayMove(net, body()), isRelayError("ShortArrival", "The old vault's fee changed. Refresh and try again."));
});
await test("an estimate above the chain's per-transaction cap is refused before anything is sent", async () => {
  reset();
  chain.gas = 26_000_000n;
  const before = sent.length;
  await assert.rejects(relayMove(net, body()), isRelayError("gas_cap"));
  assert.equal(sent.length, before, "nothing sent");
  reset();
  chain.gas = 9_000_000n;
  assert.equal(await relayMove(net, body()), TX_HASH, "a move of a few million gas still goes");
});
await test("the relay pays for a post-quantum cash out as measured on a fork (8.9M now, 15.3M with earlier verifiers), a Groth16 one as before", () => {
  assert.ok(sendGasMost(46630, "unshield")! >= 15_297_614n, "moved: the hash-based check fits");
  assert.equal(sendGasMost(46630, "move"), 48_000_000n, "a move: 12M, with Orbit room (the chain's cap still applies)");
  assert.equal(sendGasMost(11155111, "unshield"), 1_200_000n, "a chain that has not moved");
});

// ---------------------------------------------------------------- which vault
await test("vaultNetwork: the new vault, the old one by address, nothing else", () => {
  assert.equal(vaultNetwork(net, undefined), net);
  assert.equal(vaultNetwork(net, NEW), net);
  const old = vaultNetwork(net, OLD);
  assert.deepEqual([old.pool, old.proofSystem, old.legacyVault, old.moveRouter], [OLD, "groth16", null, null]);
  assert.throws(() => vaultNetwork(net, ESCROW), isRelayError("network"));
  assert.throws(() => legacyNetwork(getNetwork("tempo")), isRelayError("network"));
});
await test("jobNetwork: a scheduled cash out saved before the move goes to the old vault", () => {
  assert.equal(jobNetwork(net, {}).pool, OLD);
  assert.equal(jobNetwork(net, { pool: NEW }).pool, NEW);
  assert.equal(jobNetwork(net, { pool: OLD }).pool, OLD);
  assert.equal(jobNetwork(getNetwork("tempo"), {}).pool, getNetwork("tempo").pool);
});

console.log(`relay move: ${n} passed`);
process.exit(0);
