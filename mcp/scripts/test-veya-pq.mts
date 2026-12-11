/**
 * VEYA on the post-quantum vaults. Robinhood Chain mainnet, the chain VEYA covers,
 * has moved to its post-quantum vault, where a payment's proof is too large for one
 * transaction: from the agent's wallet it goes out in parts through GloamProofStage
 * (the parts written first, then forward(), which hands the joined call to the vault),
 * and the relay does the same on its side. Driven through a real MCP client over an
 * in-memory transport, on a fake Robinhood Chain whose stage keeps the parts and whose
 * vaults follow the contracts' rules for transfer; proofs stubbed. A local stand-in
 * answers for VEYA's check and anchor: nothing reaches VEYA, and nothing is broadcast.
 *
 *   pnpm --filter @gloamtrade/mcp test
 *
 * Covers: VEYA is asked once, with the agreed fields and the payee's gloamr2 tag,
 * before anything is proved, written or sent, for x402 and MPP, from the wallet in
 * parts and through the relay; a refusal or no clear answer proves, writes and sends
 * nothing and leaves the note spendable; the leaf VEYA gets is for the post-quantum
 * vault and the forward() transaction, and the SDK's checkPaymentReceipt takes that
 * transaction as the payment; an old-vault payment on the moved network is checked the
 * same way, and its receipt reads the old vault's tree from that vault's deploy block.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { concatHex, decodeFunctionData, size, sliceHex, toHex, type Address, type Hex } from "viem";
import {
  IncrementalMerkleTreePoseidon,
  POOL_TRANSFER_ABI,
  PROOF_STAGE_ABI,
  PROOF_STAGE_ADDRESS,
  RECEIPT_PUBLIC_SIGNALS,
  buildGloamPaymentRequirements,
  checkPaymentReceipt,
  fieldToHex,
  hexToField,
  makeBoundNotePoseidon,
  paymentReceiptLeaf,
  pqVaultFor,
  proofPartAddress,
  verifyPaymentReceiptLeaf,
  type PaymentReceiptRecord,
  type ReceiptProver,
} from "@gloamtrade/sdk";
import { TRANSFERRED_TOPIC } from "@gloamtrade/mppx-gloam/core";
import type { ServerDeps } from "../src/server.js";
import type { Signer } from "../src/signer.js";
import type { ReceiptOutcome } from "../src/veyaReceipt.js";

// The networks are built from process.env when ../src loads: every moved network on its new vault.
process.env.GLOAM_PQ_VAULTS = "1";
const { createGloamServer } = await import("../src/server.js");
const { openNoteStore } = await import("../src/noteStore.js");
const { networkByKey } = await import("../src/networks.js");

type Env = Record<string, string | undefined>;
const lc = (h: string) => h.toLowerCase();
const RH = networkByKey("robinhood-mainnet");
const NEW_POOL = lc(pqVaultFor(4663)!.pool) as Address;
const OLD_POOL = lc(RH.legacyVault!.pool) as Address;
const STAGE = lc(PROOF_STAGE_ADDRESS) as Address;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const WALLET = "0x0000000000000000000000000000000000000abc";
const RESOURCE = "https://api.example.com/answer";
/** About the size of a post-quantum transfer proof: too large for one Robinhood Chain transaction (95,000 bytes). */
const PQ_PROOF_BYTES = 150_000;

// ── a local stand-in for VEYA's check and anchor ─────────────────────────────

type Reply = { status?: number; body?: unknown; raw?: string };
const ALLOW = (checkId = "veya-check-0123456789abcdef"): Reply => ({ body: { decision: "allow", attestation: checkId } });
let checkReply: Reply = ALLOW();
/** Everything that happens, in order, across VEYA, the provers and the chain. */
let events: string[] = [];
const veyaSeen: { path: string; auth: string | undefined; body: string }[] = [];
const veyaServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const anchor = req.url?.startsWith("/v1/anchor") ?? false;
    events.push(anchor ? "anchor" : "veya");
    veyaSeen.push({ path: req.url ?? "", auth: req.headers.authorization, body });
    const reply: Reply = anchor
      ? { body: { status: "anchored", leaf: JSON.parse(body).leaf, tx_hash: `0x${"ab".repeat(32)}`, duplicate: false } }
      : checkReply;
    res.writeHead(reply.status ?? 200, { "content-type": "application/json" });
    res.end(reply.raw ?? JSON.stringify(reply.body ?? {}));
  });
});
const VEYA = await new Promise<string>((r) => veyaServer.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(veyaServer.address() as AddressInfo).port}`)));
after(() => {
  veyaServer.closeAllConnections();
  veyaServer.close();
});
const KEY = "veya_test_key_not_real";
const veyaOn: Env = { GLOAM_VEYA_KEY: KEY, GLOAM_VEYA_URL: `${VEYA}/v1/check`, GLOAM_VEYA_AGENT_ID: "agent-7f3a" };
const receiptsOn: Env = { ...veyaOn, GLOAM_VEYA_ANCHOR_URL: `${VEYA}/v1/anchor`, GLOAM_VEYA_ANCHOR_TIMEOUT_MS: "2000" };
const VEYA_FIELDS = ["agent_id", "amount", "asset", "chain_id", "payee", "resource_host"];

// ── a fake Robinhood Chain: two vaults, the proof stage, and a relay ─────────

type Log = { address: Address; topics: Hex[]; data: Hex };
function mockChain() {
  const vaults = new Map<string, { tree: IncrementalMerkleTreePoseidon; index: Map<string, number>; roots: Set<string>; spent: Set<string> }>();
  const vault = (pool: string) => {
    let v = vaults.get(lc(pool));
    if (!v) vaults.set(lc(pool), (v = { tree: new IncrementalMerkleTreePoseidon(), index: new Map(), roots: new Set(), spent: new Set() }));
    return v;
  };
  const insert = async (pool: string, c: Hex) => {
    const v = vault(pool);
    v.index.set(lc(c), await v.tree.insert(hexToField(c)));
    v.roots.add(lc(fieldToHex(v.tree.currentRoot)));
  };
  /** The vault's transfer: a known root, an unspent nullifier, new outputs; it emits Transferred. */
  const transfer = async (pool: string, args: readonly unknown[]): Promise<Log[] | null> => {
    const v = vault(pool);
    const [, root, nullifier, outs] = args as [Hex, Hex, Hex, readonly Hex[]];
    if (!v.roots.has(lc(root)) || v.spent.has(lc(nullifier)) || outs.some((c) => v.index.has(lc(c)))) return null;
    v.spent.add(lc(nullifier));
    for (const c of outs) await insert(pool, c);
    return [{ address: lc(pool) as Address, topics: [TRANSFERRED_TOPIC, lc(nullifier) as Hex], data: `0x${outs.map((c) => lc(c).slice(2)).join("")}` as Hex }];
  };
  /** Written parts, by address: 0x00 then the bytes, as GloamProofStage writes them. */
  const code = new Map<string, Hex>();
  const receipts = new Map<string, { status: "success" | "reverted"; to: Address; logs: Log[] }>();
  /** Each call that reached a vault: through forward(), straight from the wallet, or from the relay. */
  const reached: { via: "forward" | "wallet" | "relay"; hash: Hex; pool: string; proofBytes: number }[] = [];
  /** Each tree read: the vault and the block its walk would start from. */
  const treeReads: { pool: string; fromBlock: bigint }[] = [];
  let n = 0;
  const landed = (to: string, logs: Log[] | null) => {
    const hash = `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
    receipts.set(hash, { status: logs ? "success" : "reverted", to: lc(to) as Address, logs: logs ?? [] });
    return hash;
  };
  const receiptOf = (hash: Hex) => {
    const r = receipts.get(hash);
    if (!r) throw Object.assign(new Error(`Transaction receipt with hash "${hash}" could not be found.`), { name: "TransactionReceiptNotFoundError" });
    return { ...r, transactionHash: hash, from: WALLET, blockNumber: 1000n };
  };
  const publicClient = {
    getChainId: async () => 4663,
    getCode: async ({ address }: { address: Address }) => (lc(address) === STAGE ? ("0x6080" as Hex) : code.get(lc(address))),
    waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => receiptOf(hash),
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => receiptOf(hash),
    readContract: async ({ address, functionName, args }: { address: Address; functionName: string; args: [Hex] }) => {
      const v = vault(address);
      if (functionName === "isSpent") return v.spent.has(lc(args[0]));
      if (functionName === "isKnownRoot") return v.roots.has(lc(args[0]));
      throw new Error(`unexpected read ${functionName} on ${address}`);
    },
  };
  const walletClient = {
    // A call that fits one transaction goes straight to the vault.
    writeContract: async ({ address, functionName, args }: { address: Address; functionName: string; args: readonly unknown[] }) => {
      assert.equal(functionName, "transfer");
      events.push("send");
      const hash = landed(address, await transfer(address, args));
      reached.push({ via: "wallet", hash, pool: lc(address), proofBytes: size(args[0] as Hex) });
      return hash;
    },
    // GloamProofStage: stageMany writes parts; forward() joins them back in and calls the vault.
    sendTransaction: async ({ to, data }: { to: Address; data: Hex }) => {
      assert.equal(lc(to), STAGE, "only the proof stage is sent raw calldata");
      const call = decodeFunctionData({ abi: PROOF_STAGE_ABI, data });
      if (call.functionName === "stageMany") {
        events.push("write");
        for (const part of call.args[0]) code.set(lc(proofPartAddress(part)), concatHex(["0x00", part]));
        return landed(STAGE, []);
      }
      assert.equal(call.functionName, "forward");
      events.push("forward");
      const [target, cut, at, parts] = call.args as unknown as [Address, Hex, bigint, readonly Address[]];
      if (parts.some((p) => !code.has(lc(p)))) return landed(STAGE, null); // NotStaged
      const joined = concatHex([sliceHex(cut, 0, Number(at)), ...parts.map((p) => sliceHex(code.get(lc(p))!, 1)), sliceHex(cut, Number(at))]);
      const inner = decodeFunctionData({ abi: POOL_TRANSFER_ABI, data: joined });
      // The vault's Transferred log is the vault's own, in a transaction sent to the stage.
      const hash = landed(STAGE, await transfer(target, inner.args));
      reached.push({ via: "forward", hash, pool: lc(target), proofBytes: size(inner.args[0] as Hex) });
      return hash;
    },
  };
  /** A snapshot, like the real one: a tree read before a payment does not have it. */
  const syncTree = async (_c: unknown, params: { pool: string; fromBlock: bigint }) => {
    treeReads.push({ pool: lc(params.pool), fromBlock: params.fromBlock });
    const v = vault(params.pool);
    const seen = new Map(v.index);
    return { pathForCommitment: async (c: Hex) => (seen.has(lc(c)) ? v.tree.path(seen.get(lc(c))!) : null) };
  };
  /** The Gloam relay: it stages a post-quantum send on its side and returns the forward() transaction. */
  const relay = async (intent: { exec?: { poolAddress: string; fn: string; args: readonly unknown[] } }) => {
    events.push("relay");
    const exec = intent.exec!;
    assert.equal(exec.fn, "transfer");
    const hash = landed(STAGE, await transfer(exec.poolAddress, exec.args));
    reached.push({ via: "relay", hash, pool: lc(exec.poolAddress), proofBytes: size(exec.args[0] as Hex) });
    return hash;
  };
  return { publicClient, walletClient, syncTree, relay, insert, vault, code, reached, treeReads, receiptOf };
}
type Chain = ReturnType<typeof mockChain>;

/** The provers: the network's own proof system, a post-quantum proof the size of a real one. */
const proofSystems: string[] = [];
const transferProver = async (net?: { proofSystem: string }) => async () => {
  events.push("prove");
  proofSystems.push(net?.proofSystem ?? "none");
  return { proofBytes: net?.proofSystem === "pq" ? toHex(randomBytes(PQ_PROOF_BYTES)) : (`0x${"ab".repeat(256)}` as Hex) };
};
/** Stands in for the receipt circuit: the signals a real proof of this input carries. */
const receiptProver: ReceiptProver = async (input) => {
  events.push("receipt");
  return { proof: { pi_a: ["1"], protocol: "stub" }, publicSignals: RECEIPT_PUBLIC_SIGNALS.map((k) => input[k] as string) };
};

const receiptWork = new Map<string, Promise<ReceiptOutcome>>();
function deps(chain: Chain, env: Env): Partial<ServerDeps> {
  return {
    env,
    signer: (net) => ({ account: { address: WALLET }, network: net, walletClient: chain.walletClient, publicClient: chain.publicClient }) as unknown as Signer,
    publicClient: () => chain.publicClient as unknown as Signer["publicClient"],
    transferProver: transferProver as unknown as ServerDeps["transferProver"],
    receiptProver: async () => receiptProver,
    syncTree: chain.syncTree as unknown as ServerDeps["syncTree"],
    relay: chain.relay as unknown as ServerDeps["relay"],
    receiptWork: (note, work) => void receiptWork.set(note, work),
  };
}

async function connect(d: Partial<ServerDeps>) {
  const server = createGloamServer(d);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "gloam-veya-pq-test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return JSON.parse((r.content as { type: string; text: string }[])[0]!.text) as Record<string, any>;
  };
}

function party(name: string, dir: string, over: Env = {}): Env {
  return {
    GLOAM_AGENT_ID: name,
    GLOAM_AGENT_PRIVATE_KEY: `0x${(name === "payer" ? "11" : "22").repeat(32)}`,
    GLOAM_NOTE_STORE: join(dir, `${name}-notes.json`),
    GLOAM_SPEND_LOG: join(dir, `${name}-log.json`),
    GLOAM_LIMIT_ASSETS: "USDG",
    GLOAM_LIMIT_NETWORK: "robinhood-mainnet",
    GLOAM_LIMIT_MAX_PER_PAYMENT: "10",
    GLOAM_LIMIT_MAX_PER_DAY: "50",
    GLOAM_LIMIT_RECIPIENTS: "any",
    GLOAM_LIMIT_TOOLS: "pay",
    ...over,
  };
}

/** A payer holding a 5 USDG note in `pool`, a payee that prices in USDG on Robinhood Chain mainnet, and a fresh chain. */
async function setup(payerOver: Env, pool: Address = NEW_POOL) {
  events = [];
  veyaSeen.length = 0;
  proofSystems.length = 0;
  const dir = mkdtempSync(join(tmpdir(), "gloam-veya-pq-"));
  const chain = mockChain();
  const S = await connect(deps(chain, party("payee", dir, { GLOAM_LIMITS: "off" })));
  const payerEnv = party("payer", dir, payerOver);
  const P = await connect(deps(chain, payerEnv));
  const note = await makeBoundNotePoseidon(5_000_000n, USDG);
  await chain.insert(pool, note.commitment as Hex);
  const kept = openNoteStore(payerEnv).add({
    network: "robinhood-mainnet",
    chainId: 4663,
    pool,
    asset: USDG,
    symbol: "USDG",
    decimals: 6,
    amountWei: "5000000",
    secret: note.secret as Hex,
    commitment: note.commitment as Hex,
    nullifier: note.nullifier as Hex,
    status: "unspent",
    origin: "shield",
    createdTx: null,
  });
  const priced = await S("gloam_payment_requirements", { amount: 1, decimals: 6, assetSymbol: "USDG", asset: USDG, resource: RESOURCE, network: "robinhood-mainnet" });
  return { chain, P, S, payerEnv, note: kept, priced };
}

const checkBody = () => {
  const checks = veyaSeen.filter((x) => x.path === "/v1/check");
  assert.equal(checks.length, 1, "VEYA is asked once");
  assert.equal(checks[0]!.auth, `Bearer ${KEY}`);
  return JSON.parse(checks[0]!.body) as Record<string, unknown>;
};

async function receiptOf(paid: Record<string, any>): Promise<ReceiptOutcome> {
  assert.equal(paid.veya?.receipt?.status, "pending", JSON.stringify(paid.veya));
  const work = receiptWork.get(paid.veya.receipt.note);
  assert.ok(work, "the receipt work started");
  return work!;
}

/** What the SDK's end-to-end check says of a record, check by check. */
async function checked(record: PaymentReceiptRecord, chain: Chain) {
  const r = await checkPaymentReceipt(record, { client: chain.publicClient as never });
  return Object.fromEntries(r.checks.map((c) => [c.id, c.state]));
}

/** Every check that can pass without the real receipt proof (its own test is test-veya-proof.mts). */
const ALL_BUT_SNARK = { leaf: "pass", fields: "pass", context: "pass", vault: "pass", snark: "skipped", chain: "pass", root: "pass", payment: "pass" };

// ── the tests ────────────────────────────────────────────────────────────────

test("Robinhood Chain mainnet pays from its post-quantum vault, and a payee hands out a gloamr2 tag", async () => {
  assert.equal(lc(RH.pool), NEW_POOL);
  assert.equal(RH.proofSystem, "pq");
  assert.ok(RH.legacyVault, "the old vault is kept for its notes");
  const s = await setup(veyaOn);
  assert.equal(lc(s.priced.requirements.poolAddress), NEW_POOL);
  assert.match(String(s.priced.requirements.payTo), /^gloamr2\./);
  assert.ok(s.priced.mpp?.wwwAuthenticate, "priced in MPP too");
});

for (const protocol of ["x402", "mpp"] as const) {
  test(`${protocol} from the wallet, in parts: VEYA first with the agreed fields, then the proof, the writes and forward(); the leaf is forward()'s`, async () => {
    checkReply = ALLOW();
    const s = await setup(receiptsOn);
    const requirements = protocol === "x402" ? s.priced.encoded : s.priced.mpp.wwwAuthenticate;
    const paid = await s.P("gloam_execute_private_pay", { requirements });
    assert.equal(paid.status, "paid", JSON.stringify(paid));
    if (protocol === "mpp") {
      assert.equal(paid.protocol, "mpp");
      assert.match(paid.authorization, /^Payment /);
    }
    const receipt = await receiptOf(paid);
    assert.equal(receipt.status, "anchored", JSON.stringify(receipt));

    // The order: VEYA, the post-quantum proof, the parts, forward(), then the receipt and its anchor.
    const fwd = events.indexOf("forward");
    assert.deepEqual(events.slice(0, 2), ["veya", "prove"], events.join(","));
    assert.ok(fwd > 2 && events.slice(2, fwd).every((e) => e === "write"), `written first: ${events.join(",")}`);
    assert.deepEqual(events.slice(fwd), ["forward", "receipt", "anchor"]);
    assert.deepEqual(proofSystems, ["pq"]);

    // VEYA got the agreed fields and no others: the payee is the gloamr2 tag the price names.
    const body = checkBody();
    assert.deepEqual(Object.keys(body).sort(), VEYA_FIELDS);
    assert.deepEqual(body, {
      agent_id: "agent-7f3a",
      chain_id: 4663,
      asset: s.priced.requirements.asset,
      amount: "1000000",
      payee: s.priced.requirements.payTo,
      resource_host: null,
    });
    assert.match(String(body.payee), /^gloamr2\./);

    // The vault got the whole proof through forward(), in a transaction sent to the stage.
    assert.equal(s.chain.reached.length, 1);
    const sent = s.chain.reached[0]!;
    assert.deepEqual([sent.via, sent.pool, sent.proofBytes], ["forward", NEW_POOL, PQ_PROOF_BYTES]);
    assert.equal(paid.hash, sent.hash, "the payment's hash is forward()'s");
    assert.equal(s.chain.receiptOf(sent.hash).to, STAGE);
    assert.ok(s.chain.code.size > 0, "parts were written");

    // The receipt: the post-quantum vault and forward()'s transaction, read from the new vault's tree.
    const note = openNoteStore(s.payerEnv).list().find((n) => n.origin === "payment")!;
    const record = note.receipt!.record!;
    assert.equal(lc(record.pool), NEW_POOL);
    assert.equal(record.chainId, 4663);
    assert.equal(record.txHash, sent.hash);
    assert.equal(record.commitment, note.commitment);
    assert.equal(receipt.leaf, paymentReceiptLeaf(record));
    assert.ok(verifyPaymentReceiptLeaf(receipt.leaf!, record));
    assert.deepEqual(s.chain.treeReads.at(-1), { pool: NEW_POOL, fromBlock: RH.deployBlock }, "the receipt read the new vault's tree");
    const anchors = veyaSeen.filter((x) => x.path === "/v1/anchor");
    assert.deepEqual(anchors.map((a) => JSON.parse(a.body)), [{ leaf: receipt.leaf, agent_id: "agent-7f3a" }]);
    // Anyone holding the record finds the payment in forward()'s transaction, from the vault.
    assert.deepEqual(await checked(record, s.chain), ALL_BUT_SNARK);
  });
}

test("through the relay: VEYA first, then the proof and the relay; the leaf is the transaction the relay sent", async () => {
  checkReply = ALLOW();
  const s = await setup({ ...receiptsOn, GLOAM_RELAY_URL: "https://relay.test/api/relay" });
  const paid = await s.P("gloam_execute_private_pay", { requirements: s.priced.encoded });
  assert.equal(paid.status, "paid", JSON.stringify(paid));
  const receipt = await receiptOf(paid);
  assert.equal(receipt.status, "anchored", JSON.stringify(receipt));
  assert.deepEqual(events, ["veya", "prove", "relay", "receipt", "anchor"]);
  assert.equal(checkBody().chain_id, 4663);
  assert.equal(s.chain.code.size, 0, "the wallet wrote nothing: the relay stages on its side");
  const sent = s.chain.reached[0]!;
  assert.deepEqual([sent.via, sent.pool, sent.proofBytes], ["relay", NEW_POOL, PQ_PROOF_BYTES]);
  const record = openNoteStore(s.payerEnv).list().find((n) => n.origin === "payment")!.receipt!.record!;
  assert.equal(record.txHash, paid.hash);
  assert.equal(record.txHash, sent.hash);
  assert.deepEqual(await checked(record, s.chain), ALL_BUT_SNARK);
});

test("a refusal, no clear answer or a bad setting proves, writes and sends nothing, and the note stays spendable", async () => {
  const cases: [string, Reply, Env, string][] = [
    ["refuse", { body: { decision: "refuse", reason: "budget_exceeded" } }, veyaOn, "refuse"],
    ["HTTP 500", { status: 500, body: { decision: "allow" } }, veyaOn, "unchecked"],
    ["unreadable", { raw: "<html>" }, veyaOn, "unchecked"],
    ["allow without an id, receipts on", { body: { decision: "allow" } }, receiptsOn, "unchecked"],
    ["no agent id", ALLOW(), { GLOAM_VEYA_KEY: KEY, GLOAM_VEYA_URL: `${VEYA}/v1/check` }, "unchecked"],
  ];
  for (const [name, reply, on, decision] of cases) {
    checkReply = reply;
    for (const relayed of [false, true]) {
      const s = await setup({ ...on, ...(relayed ? { GLOAM_RELAY_URL: "https://relay.test/api/relay" } : {}) });
      const paid = await s.P("gloam_execute_private_pay", { requirements: s.priced.encoded });
      const what = `${name}${relayed ? ", relay" : ""}`;
      assert.equal(paid.status, "refused", `${what}: ${JSON.stringify(paid)}`);
      assert.equal(paid.code, "veya_refused", what);
      assert.equal(paid.veya.decision, decision, what);
      assert.deepEqual(events.filter((e) => e !== "veya"), [], `${what}: nothing proved, written or sent`);
      assert.equal(s.chain.reached.length, 0, what);
      assert.equal(s.chain.code.size, 0, what);
      const notes = openNoteStore(s.payerEnv).list();
      assert.deepEqual(notes.map((n) => [n.handle, n.status]), [[s.note.handle, "unspent"]], `${what}: the note is untouched`);
      const log = (await s.P("gloam_get_spending_report", {})).recentPayments.filter((x: { tool: string }) => x.tool === "pay");
      assert.deepEqual(log.map((x: { status: string }) => x.status), ["failed"], `${what}: the spend is settled as failed`);
    }
  }
});

test("an old-vault price on the moved network: VEYA is asked the same way, and the receipt reads the old vault from its own deploy block", async () => {
  checkReply = ALLOW();
  const s = await setup(receiptsOn, OLD_POOL);
  // The payee's own tag, priced in the old vault.
  const old = buildGloamPaymentRequirements({
    amountWei: 1_000_000n,
    asset: USDG,
    assetSymbol: "USDG",
    payTo: String(s.priced.requirements.payTo),
    resource: RESOURCE,
    network: 4663,
    poolAddress: OLD_POOL,
  });
  const paid = await s.P("gloam_execute_private_pay", { requirements: JSON.stringify(old) });
  assert.equal(paid.status, "paid", JSON.stringify(paid));
  const receipt = await receiptOf(paid);
  assert.equal(receipt.status, "anchored", JSON.stringify(receipt));
  assert.deepEqual(events, ["veya", "prove", "send", "receipt", "anchor"], "a Groth16 proof fits one transaction");
  assert.deepEqual(proofSystems, ["groth16"]);
  assert.deepEqual(checkBody(), { agent_id: "agent-7f3a", chain_id: 4663, asset: old.asset, amount: "1000000", payee: old.payTo, resource_host: null });
  assert.deepEqual(s.chain.reached.map((r) => [r.via, r.pool]), [["wallet", OLD_POOL]]);
  // Every tree read, the payment's and the receipt's, is the old vault's, from the old vault's deploy block.
  assert.ok(s.chain.treeReads.length >= 2);
  for (const read of s.chain.treeReads) assert.deepEqual(read, { pool: OLD_POOL, fromBlock: RH.legacyVault!.deployBlock });
  const record = openNoteStore(s.payerEnv).list().find((n) => n.origin === "payment")!.receipt!.record!;
  assert.equal(lc(record.pool), OLD_POOL);
  assert.equal(record.txHash, paid.hash);
  assert.deepEqual(await checked(record, s.chain), ALL_BUT_SNARK);
});
