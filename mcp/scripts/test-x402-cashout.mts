/**
 * x402 scheme gloam-cashout over MCP: gloam_fetch_paid pays a gateway's
 * gloam-cashout price with a cash out of exactly the quoted USDG to its public
 * payTo, through the relay, and retries with X-PAYMENT. Driven through a real MCP
 * client over an in-memory transport, on a fake chain and relay; proofs stubbed.
 * The gateway checks each payment with the SDK's verifyGloamCashout.
 *
 * Robinhood Chain mainnet has moved to its post-quantum vault (the SDK's
 * PQ_VAULTS), so a note cashes out from the vault it sits in: an old-vault note
 * with Groth16 from the old vault, a new-vault note with the post-quantum proof
 * from the new one. A child process runs this file again with GLOAM_PQ_VAULTS=0:
 * the old vault only, as before the move.
 *
 * With VEYA on, it checks a cash out as it checks a private payment, before any note
 * moves, against a local stand-in for VEYA's endpoint (nothing reaches VEYA).
 *
 *   pnpm --filter @gloamtrade/mcp test
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { formatUnits, getAddress, keccak256, toHex, type Address, type Hex } from "viem";
import {
  GLOAM_CASHOUT_ASSET,
  GLOAM_CASHOUT_VAULT,
  GloamRelayError,
  IncrementalMerkleTreePoseidon,
  buildGloamPaymentRequirements,
  cashOutFee,
  cashoutGross,
  decodeGloamCashoutHeader,
  generateReceiveKey,
  hexToField,
  makeBoundNotePoseidon,
  pqVaultFor,
  verifyGloamCashout,
} from "@gloamtrade/sdk";
import type { ServerDeps } from "../src/server.js";
import type { Signer } from "../src/signer.js";
import type { StoredNote } from "../src/noteStore.js";

/** The child process: every network on its old vault (GLOAM_PQ_VAULTS=0). */
const OFF = process.env.GLOAM_TEST_CASHOUT_PQ === "off";
// The networks are built from process.env when ../src loads, so the switch is set first.
process.env.GLOAM_PQ_VAULTS = OFF ? "0" : "1";
const { createGloamServer } = await import("../src/server.js");
const { openNoteStore } = await import("../src/noteStore.js");
const { networkByKey } = await import("../src/networks.js");

type Env = Record<string, string | undefined>;
const lc = (h: string) => h.toLowerCase();
const POOL = "0x39e28cde55cab798874746ac52cb4b5cc99a0194" as Address;
/** Robinhood Chain mainnet's post-quantum vault, from the SDK. */
const NEW_POOL = lc(pqVaultFor(4663)!.pool) as Address;
const THIRD = "0x7777777777777777777777777777777777777777" as Address;
/** Each vault's cash-out fee: they can differ, and the paying vault's is the one that counts. */
const FEES: Record<string, number> = { [POOL]: 50, [NEW_POOL]: 40 };
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const SPLITTER = "0x5111111111111111111111111111111111111115" as Address;
const URL_ = "https://gateway.test/v1/tool";
const PRICE = 1_000_000n;
const G = cashoutGross(PRICE, 812, 50);
const QUOTE_ID = "qt_mcp_51d0";
const word = (a: string) => `0x${lc(a).slice(2).padStart(64, "0")}` as Hex;
const usdg = (wei: bigint) => `${formatUnits(wei, 6)} USDG`;
const UNSHIELDED = keccak256(toHex("Unshielded(bytes32,address,address,uint256)"));
const TRANSFER = keccak256(toHex("Transfer(address,address,uint256)"));

const cashoutEntry = (over: Record<string, unknown> = {}) => ({
  scheme: "gloam-cashout",
  network: "eip155:4663",
  asset: USDG,
  payTo: SPLITTER,
  amount: G.toString(),
  quoteId: QUOTE_ID,
  maxTimeoutSeconds: 120,
  ...over,
});
const exactEntry = { scheme: "exact", network: "eip155:4663", amount: "1000000", asset: USDG, payTo: SPLITTER, maxTimeoutSeconds: 60 };

/** A fake Robinhood Chain with each vault's own tree, spent nullifiers and fee, and a relay that applies sends to the vault they name. */
function setup(opts: { unshield?: "lands" | "unclear" } = {}) {
  const vaults = new Map<string, { tree: IncrementalMerkleTreePoseidon; index: Map<string, number> }>();
  const vault = (pool: string) => {
    let v = vaults.get(lc(pool));
    if (!v) vaults.set(lc(pool), (v = { tree: new IncrementalMerkleTreePoseidon(), index: new Map() }));
    return v;
  };
  const spent = new Set<string>(); // "<vault>:<nullifier>"
  const receipts = new Map<string, { status: "success" | "reverted"; blockNumber: bigint; logs: { address: string; topics: Hex[]; data: Hex }[] }>();
  let n = 0;
  const hash = () => `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
  const insert = async (pool: string, c: Hex) => {
    const v = vault(pool);
    v.index.set(lc(c), await v.tree.insert(hexToField(c)));
  };
  /** Every read: which vault, which call. */
  const reads: { address: string; fn: string }[] = [];
  const client = {
    getChainId: async () => 4663,
    getBlockNumber: async () => 1000n,
    getBlock: async () => ({ number: 1000n, timestamp: BigInt(Math.floor(Date.now() / 1000)) }),
    getTransactionReceipt: async ({ hash: h }: { hash: Hex }) => receipts.get(h) ?? null,
    waitForTransactionReceipt: async ({ hash: h }: { hash: Hex }) => receipts.get(h) ?? { status: "reverted", blockNumber: 1000n, logs: [] },
    readContract: async ({ address, functionName, args }: { address: string; functionName: string; args?: readonly unknown[] }) => {
      reads.push({ address: lc(address), fn: functionName });
      if (functionName === "isSpent") return spent.has(`${lc(address)}:${lc(args![0] as string)}`);
      if (functionName === "withdrawFeeBps" && FEES[lc(address)] !== undefined) return FEES[lc(address)];
      throw new Error(`unexpected read ${functionName} on ${address}`);
    },
  };
  /** Each send through the relay, with the vault it names. */
  const relayed: { fn: string; args: readonly unknown[]; pool: string; hash?: Hex }[] = [];
  /** Each proof asked for: the circuit, and the vault and proof system of the network it was asked for. */
  const proofs: { circuit: string; pool: string | undefined; system: string | undefined }[] = [];
  const proverFor = (circuit: string) => async (net?: { pool: string; proofSystem: string }) => {
    proofs.push({ circuit, pool: net && lc(net.pool), system: net?.proofSystem });
    return async () => ({ proofBytes: `0x${(net?.proofSystem === "pq" ? "5a" : "ab").repeat(256)}` as Hex });
  };
  const deps: Partial<ServerDeps> = {
    signer: () => null,
    publicClient: () => client as unknown as Signer["publicClient"],
    shieldProver: proverFor("shield") as unknown as ServerDeps["shieldProver"],
    transferProver: proverFor("transfer") as unknown as ServerDeps["transferProver"],
    unshieldProver: proverFor("unshield") as unknown as ServerDeps["unshieldProver"],
    syncTree: (async (_c: unknown, params: { pool: string }) => ({
      pathForCommitment: async (c: Hex) => {
        const v = vault(params.pool);
        return v.index.has(lc(c)) ? v.tree.path(v.index.get(lc(c))!) : null;
      },
    })) as unknown as ServerDeps["syncTree"],
    relay: async (intent) => {
      const exec = intent.exec!;
      const pool = lc(exec.poolAddress);
      const sent = { fn: exec.fn, args: exec.args, pool } as (typeof relayed)[number];
      relayed.push(sent);
      if (exec.fn === "unshield" && opts.unshield === "unclear") throw new GloamRelayError("No answer from the relay.", "maybe_sent");
      const h = (sent.hash = hash());
      spent.add(`${pool}:${lc(exec.args[2] as string)}`);
      if (exec.fn === "transfer") {
        for (const c of exec.args[3] as readonly Hex[]) await insert(pool, c);
        receipts.set(h, { status: "success", blockNumber: 1000n, logs: [] });
      } else {
        // the vault emits Unshielded and sends what is left after its fee
        const [, , nullifier, asset, to, amount] = exec.args as [Hex, Hex, Hex, Address, Address, bigint];
        const arrives = amount - cashOutFee(amount, FEES[pool] ?? 0);
        receipts.set(h, {
          status: "success",
          blockNumber: 1000n,
          logs: [
            { address: pool, topics: [UNSHIELDED, nullifier, word(asset), word(to)], data: toHex(amount, { size: 32 }) },
            { address: asset, topics: [TRANSFER, word(pool), word(to)], data: toHex(arrives, { size: 32 }) },
          ],
        });
      }
      return h;
    },
  };
  const dir = mkdtempSync(join(tmpdir(), "gloam-x402-cashout-"));
  const env: Env = {
    GLOAM_AGENT_ID: "payer",
    GLOAM_NOTE_KEY: "c4".repeat(32),
    GLOAM_NOTE_STORE: join(dir, "notes.json"),
    GLOAM_SPEND_LOG: join(dir, "log.json"),
    GLOAM_LIMIT_ASSETS: "USDG",
    GLOAM_LIMIT_NETWORK: "robinhood-mainnet",
    GLOAM_LIMIT_MAX_PER_PAYMENT: "1000",
    GLOAM_LIMIT_MAX_PER_DAY: "5000",
    GLOAM_LIMIT_RECIPIENTS: "any",
    GLOAM_LIMIT_TOOLS: "pay",
  };
  /** A shielded USDG note of this server's, in `pool` (the old vault unless named). */
  const keep = async (amount: bigint, pool: Address = POOL) => {
    const note = await makeBoundNotePoseidon(amount, USDG);
    await insert(pool, note.commitment as Hex);
    return openNoteStore(env).add({
      network: "robinhood-mainnet",
      chainId: 4663,
      pool,
      asset: USDG,
      symbol: "USDG",
      decimals: 6,
      amountWei: amount.toString(),
      secret: note.secret as Hex,
      commitment: note.commitment as Hex,
      nullifier: note.nullifier as Hex,
      status: "unspent",
      origin: "shield",
      createdTx: null,
    });
  };
  return { deps, env, relayed, proofs, reads, keep, client };
}

/**
 * A gateway: 402 listing `accepts` in PAYMENT-REQUIRED (and `body` as the body), 200 for a
 * gloam-cashout header whose cash out the SDK's verifyGloamCashout accepts on `chain`.
 */
function gateway(accepts: unknown[], body: unknown = {}, chain?: ReturnType<typeof setup>["client"]) {
  const presented: string[] = [];
  const verdicts: Awaited<ReturnType<typeof verifyGloamCashout>>[] = [];
  const issuedAt = Math.floor(Date.now() / 1000) - 5;
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const req = new Request(url, init);
    const h = req.headers.get("x-payment");
    if (h) {
      presented.push(h);
      const p = decodeGloamCashoutHeader(h);
      const v = chain
        ? await verifyGloamCashout({ txHash: p.txHash, quote: { payTo: SPLITTER, gross: G, price: PRICE, issuedAt, windowSec: 600 }, client: chain as never })
        : null;
      if (v) verdicts.push(v);
      if (p.quoteId === QUOTE_ID && (!v || v.ok)) return new Response(JSON.stringify({ result: "served" }), { status: 200 });
    }
    const pr = Buffer.from(JSON.stringify({ x402Version: 2, resource: { url }, accepts })).toString("base64");
    return new Response(JSON.stringify(body), { status: 402, headers: { "PAYMENT-REQUIRED": pr, "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, presented, verdicts };
}

async function connect(deps: Partial<ServerDeps>) {
  const server = createGloamServer(deps);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "gloam-x402-cashout-test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const raw = (r.content as { type: string; text: string }[])[0]!.text;
    return { json: JSON.parse(raw) as Record<string, any>, raw };
  };
}

test("gloam_fetch_paid pays a gloam-cashout price: a split, then exactly G to payTo, then the retry; the same quote is never paid twice", async () => {
  const t = setup();
  const gw = gateway([exactEntry, cashoutEntry()], {}, t.client);
  const note = await t.keep(10_000_000n);
  const call = await connect({ ...t.deps, env: t.env, fetch: gw.fetchImpl });
  const { json: r, raw } = await call("gloam_fetch_paid", { url: URL_, maxAmount: 1.1 });
  assert.equal(r.status, "ok", raw);
  assert.equal(r.body, JSON.stringify({ result: "served" }));
  assert.equal(r.scheme, "gloam-cashout");
  assert.deepEqual(t.relayed.map((x) => x.fn), ["transfer", "unshield"], "split privately, then the cash out");
  // A note in the old vault: on a moved network it still splits and cashes out there, with Groth16.
  assert.deepEqual(t.relayed.map((x) => x.pool), [POOL, POOL], "both from the old vault the note is in");
  assert.deepEqual(t.proofs.map((p) => [p.circuit, p.pool, p.system]), [["transfer", POOL, "groth16"], ["unshield", POOL, "groth16"]], "Groth16 for the old vault");
  assert.ok(gw.verdicts[0]?.ok, "the gateway's check passes");
  assert.deepEqual(r.fee, { bps: 50, amount: usdg(cashOutFee(G, 50)), note: "Kept by the vault." }, "the old vault's fee");
  assert.ok(t.reads.filter((x) => x.fn === "isSpent" || x.fn === "withdrawFeeBps").every((x) => x.address === POOL), "every read on the old vault");
  const [, , , asset, to, amount] = t.relayed[1]!.args as [Hex, Hex, Hex, Address, Address, bigint];
  assert.equal(lc(asset), lc(USDG));
  assert.equal(lc(to), lc(SPLITTER));
  assert.equal(BigInt(amount), G);
  assert.equal(gw.presented.length, 1);
  assert.deepEqual(decodeGloamCashoutHeader(gw.presented[0]!), { scheme: "gloam-cashout", txHash: r.hash, quoteId: QUOTE_ID });
  assert.equal(r.submittedBy, "gloam-relay (agent wallet hidden)");
  assert.match(r.privacy, /cash out is public/);
  assert.ok(!raw.includes(note.secret.slice(2)), "no secret in the answer");
  const left = openNoteStore(t.env).list().filter((n) => n.status === "unspent").map((n) => [n.amountWei, n.pool]);
  assert.deepEqual(left, [[(10_000_000n - G).toString(), POOL]], "the change stays private, in the old vault");

  // The same quote again (a call whose answer was lost): presented again, nothing new paid.
  const again = await call("gloam_fetch_paid", { url: URL_, maxAmount: 1.1 });
  assert.equal(again.json.status, "ok", again.raw);
  assert.equal(again.json.reused, true);
  assert.equal(t.relayed.length, 2, "never paid twice");
  assert.equal(gw.presented[1], gw.presented[0]);
});

test("refused before any note moves: no maxAmount, over it, wrong network, no quote id, a vault that is not Gloam's", async () => {
  for (const [over, args, code] of [
    [{}, {}, "no_max_amount"],
    [{}, { maxAmount: 1.0 }, "over_max_amount"],
    [{ network: "eip155:8453" }, { maxAmount: 2 }, "wrong_network"],
    [{ quoteId: undefined }, { maxAmount: 2 }, "no_quote_id"],
    [{ vault: THIRD }, { maxAmount: 2 }, "wrong_vault"],
  ] as [Record<string, unknown>, Record<string, unknown>, string][]) {
    const t = setup();
    await t.keep(10_000_000n);
    const call = await connect({ ...t.deps, env: t.env, fetch: gateway([cashoutEntry(over)]).fetchImpl });
    const { json: r, raw } = await call("gloam_fetch_paid", { url: URL_, ...args });
    assert.equal(r.code, code, raw);
    assert.equal(t.relayed.length, 0);
  }
});

test("both schemes offered: gloam-private by default, gloam-cashout when preferred", async () => {
  const tag = (await generateReceiveKey()).tag;
  const priv = buildGloamPaymentRequirements({ amountWei: 1_000_000n, asset: USDG, assetSymbol: "USDG", payTo: tag, resource: URL_, network: 4663, poolAddress: POOL });
  const t = setup();
  await t.keep(10_000_000n);
  const call = await connect({ ...t.deps, env: t.env, fetch: gateway([cashoutEntry()], { accepts: [priv] }).fetchImpl });
  const def = await call("gloam_fetch_paid", { url: URL_, maxAmount: 2 });
  assert.equal(def.json.status, "no_signer", def.raw);
  assert.equal(t.relayed.length, 0, "the private scheme was chosen (it needs a signer here)");
  const pick = await call("gloam_fetch_paid", { url: URL_, maxAmount: 2, prefer: "gloam-cashout" });
  assert.equal(pick.json.status, "ok", pick.raw);
  assert.equal(pick.json.scheme, "gloam-cashout");
});

test("a cash out whose answer was lost is never sent again: the next call says it is in progress", async () => {
  const t = setup({ unshield: "unclear" });
  await t.keep(G);
  const call = await connect({ ...t.deps, env: t.env, fetch: gateway([cashoutEntry()]).fetchImpl });
  const first = await call("gloam_fetch_paid", { url: URL_, maxAmount: 2 });
  assert.equal(first.json.status, "error", first.raw);
  assert.match(first.json.check, /never paid twice/);
  assert.deepEqual(t.relayed.map((x) => x.fn), ["unshield"], "a note of exactly G needs no split");
  const second = await call("gloam_fetch_paid", { url: URL_, maxAmount: 2 });
  assert.equal(second.json.status, "payment_in_progress", second.raw);
  assert.equal(t.relayed.length, 1);
});

test("a note in the new vault pays from the new vault, with the post-quantum proof", { skip: OFF }, async () => {
  const moved = networkByKey("robinhood-mainnet");
  assert.equal(lc(moved.pool), NEW_POOL, "Robinhood Chain mainnet is on its new vault");
  assert.equal(lc(moved.legacyVault!.pool), POOL, "with the old vault kept for its notes");
  const t = setup();
  const gw = gateway([cashoutEntry()], {}, t.client);
  const note = await t.keep(10_000_000n, NEW_POOL);
  const call = await connect({ ...t.deps, env: t.env, fetch: gw.fetchImpl });
  const { json: r, raw } = await call("gloam_fetch_paid", { url: URL_, maxAmount: 1.1 });
  assert.equal(r.status, "ok", raw);
  assert.deepEqual(t.relayed.map((x) => [x.fn, x.pool]), [["transfer", NEW_POOL], ["unshield", NEW_POOL]], "split and cashed out in the new vault");
  assert.deepEqual(t.proofs.map((p) => [p.circuit, p.pool, p.system]), [["transfer", NEW_POOL, "pq"], ["unshield", NEW_POOL, "pq"]], "post-quantum proofs");
  const [, , , asset, to, amount] = t.relayed[1]!.args as [Hex, Hex, Hex, Address, Address, bigint];
  assert.deepEqual([lc(asset), lc(to), BigInt(amount)], [lc(USDG), lc(SPLITTER), G], "exactly G of USDG to payTo");
  assert.ok(gw.verdicts[0]?.ok && gw.verdicts[0].received === G - cashOutFee(G, 40), "the gateway's check takes a cash out from the new vault");
  assert.equal(r.fee.bps, 40, "the fee is the paying vault's");
  assert.equal(r.payeeReceives, usdg(G - cashOutFee(G, 40)));
  assert.ok(t.reads.filter((x) => x.fn === "isSpent" || x.fn === "withdrawFeeBps").every((x) => x.address === NEW_POOL), "every read on the new vault");
  assert.deepEqual(decodeGloamCashoutHeader(gw.presented[0]!), { scheme: "gloam-cashout", txHash: r.hash, quoteId: QUOTE_ID });
  assert.ok(!raw.includes(note.secret.slice(2)), "no secret in the answer");
  const left = openNoteStore(t.env).list().filter((n) => n.status === "unspent").map((n) => [n.amountWei, lc(n.pool)]);
  assert.deepEqual(left, [[(10_000_000n - G).toString(), NEW_POOL]], "the change stays in the new vault");
});

test("a cash out from a third address is never taken by the gateway", { skip: OFF }, async () => {
  const t = setup();
  await t.keep(G);
  // a relay that sends the unshield as if from another contract: same shape, wrong emitter
  const relay = t.deps.relay!;
  const forged: Partial<ServerDeps> = {
    ...t.deps,
    relay: async (intent, o) => relay({ ...intent, exec: { ...intent.exec!, poolAddress: THIRD } } as typeof intent, o),
  };
  const gw = gateway([cashoutEntry()], {}, t.client);
  const call = await connect({ ...forged, env: t.env, fetch: gw.fetchImpl });
  const { json: r, raw } = await call("gloam_fetch_paid", { url: URL_, maxAmount: 2 });
  assert.equal(r.status, "error", raw);
  assert.equal(gw.presented.length, 0, "the payer does not take it for its own cash out, so nothing is presented");
  const hash = t.relayed[0]!.hash!;
  assert.equal(lc((await t.client.getTransactionReceipt({ hash }))!.logs[0]!.address), THIRD, "the log came from the third address");
  const v = await verifyGloamCashout({ txHash: hash, quote: { payTo: SPLITTER, gross: G, price: PRICE, issuedAt: 0, windowSec: 2 ** 31 }, client: t.client as never });
  assert.equal(v.code, "not_vault", "the gateway refuses it");
});

test("a quote that names a vault is paid only from a note in that vault", { skip: OFF }, async () => {
  {
    const t = setup();
    await t.keep(G); // an exact note, but in the old vault
    await t.keep(10_000_000n, NEW_POOL);
    const gw = gateway([cashoutEntry({ vault: pqVaultFor(4663)!.pool })], {}, t.client);
    const call = await connect({ ...t.deps, env: t.env, fetch: gw.fetchImpl });
    const { json: r, raw } = await call("gloam_fetch_paid", { url: URL_, maxAmount: 2 });
    assert.equal(r.status, "ok", raw);
    assert.deepEqual(t.relayed.map((x) => [x.fn, x.pool]), [["transfer", NEW_POOL], ["unshield", NEW_POOL]], "the new vault's note, split, not the old vault's exact one");
  }
  {
    const t = setup();
    await t.keep(10_000_000n, NEW_POOL);
    const call = await connect({ ...t.deps, env: t.env, fetch: gateway([cashoutEntry({ vault: GLOAM_CASHOUT_VAULT })]).fetchImpl });
    const { json: r, raw } = await call("gloam_fetch_paid", { url: URL_, maxAmount: 2 });
    assert.equal(r.status, "error", raw);
    assert.match(r.error, /No single private USDG note in the vault the quote names/);
    assert.equal(t.relayed.length, 0, "nothing moved");
  }
});

// ── VEYA on a cash out ────────────────────────────────────────────────────────

/** A local stand-in for VEYA's check and anchor (one origin, by path). Nothing reaches VEYA. */
type VeyaReply = { status?: number; body?: unknown; raw?: string };
let veyaReply: VeyaReply = { body: { decision: "allow" } };
/** What VEYA got, and how many sends had gone to the relay when it was asked. */
const veyaSeen: { path: string; auth: string | undefined; body: string; relayedBefore: number }[] = [];
let relayedNow: () => number = () => 0;
const veyaServer = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    veyaSeen.push({ path: req.url ?? "", auth: req.headers.authorization, body, relayedBefore: relayedNow() });
    res.writeHead(veyaReply.status ?? 200, { "content-type": "application/json" });
    res.end(veyaReply.raw ?? JSON.stringify(veyaReply.body ?? {}));
  });
});
const VEYA = await new Promise<string>((r) => veyaServer.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(veyaServer.address() as AddressInfo).port}`)));
after(() => {
  veyaServer.closeAllConnections();
  veyaServer.close();
});
const VEYA_KEY = "veya_test_key_not_real";
const veyaOn: Env = { GLOAM_VEYA_KEY: VEYA_KEY, GLOAM_VEYA_URL: `${VEYA}/v1/check`, GLOAM_VEYA_AGENT_ID: "agent-7f3a" };
const veyaAnswers = (reply: VeyaReply, t: ReturnType<typeof setup>) => {
  veyaReply = reply;
  veyaSeen.length = 0;
  relayedNow = () => t.relayed.length;
};

test("VEYA checks a gloam-cashout payment before any note moves, from either vault: the agreed fields, with the public payee", { skip: OFF }, async () => {
  // Off: no key, no call.
  {
    const t = setup();
    veyaAnswers({ body: { decision: "refuse" } }, t);
    await t.keep(10_000_000n);
    const call = await connect({ ...t.deps, env: t.env, fetch: gateway([cashoutEntry()], {}, t.client).fetchImpl });
    const { json: r, raw } = await call("gloam_fetch_paid", { url: URL_, maxAmount: 1.1 });
    assert.equal(r.status, "ok", raw);
    assert.equal(r.veya, undefined);
    assert.equal(veyaSeen.length, 0, "VEYA off asks nothing");
  }
  for (const pool of [POOL, NEW_POOL]) {
    const t = setup();
    veyaAnswers({ body: { decision: "allow", attestation: "veya-check-0123456789abcdef" } }, t);
    await t.keep(10_000_000n, pool);
    const gw = gateway([cashoutEntry()], {}, t.client);
    const call = await connect({ ...t.deps, env: { ...t.env, ...veyaOn }, fetch: gw.fetchImpl });
    const { json: r, raw } = await call("gloam_fetch_paid", { url: URL_, maxAmount: 1.1 });
    assert.equal(r.status, "ok", raw);
    assert.deepEqual(r.veya, { decision: "allow", checkId: "veya-check-0123456789abcdef" });
    assert.equal(veyaSeen.length, 1, pool);
    assert.equal(veyaSeen[0]!.path, "/v1/check");
    assert.equal(veyaSeen[0]!.auth, `Bearer ${VEYA_KEY}`);
    assert.equal(veyaSeen[0]!.relayedBefore, 0, "asked before the split and the cash out");
    // The cash out's own payee is public: VEYA gets it as the chain will show it, and the amount that leaves the vault.
    assert.deepEqual(JSON.parse(veyaSeen[0]!.body), {
      agent_id: "agent-7f3a",
      chain_id: 4663,
      asset: GLOAM_CASHOUT_ASSET,
      amount: G.toString(),
      payee: getAddress(SPLITTER),
      resource_host: null,
    });
    assert.ok(!veyaSeen[0]!.body.includes("gateway.test") && !veyaSeen[0]!.body.includes(QUOTE_ID), "nothing about the resource or the quote");
    assert.deepEqual(t.relayed.map((x) => [x.fn, x.pool]), [["transfer", pool], ["unshield", pool]], "split and cashed out in the note's vault");
    assert.ok(gw.verdicts[0]?.ok, "the gateway's check passes");
    // The same quote again: presented again, and VEYA is not asked about a payment already made.
    const again = await call("gloam_fetch_paid", { url: URL_, maxAmount: 1.1 });
    assert.equal(again.json.reused, true, again.raw);
    assert.equal(veyaSeen.length, 1);
    assert.equal(t.relayed.length, 2);
  }
});

test("a VEYA refusal, no clear answer or a bad setting stops a gloam-cashout before any note moves", { skip: OFF }, async () => {
  const cases: [string, VeyaReply, Env, string][] = [
    ["refuse", { body: { decision: "refuse", reason: "budget_exceeded" } }, veyaOn, "refuse"],
    ["HTTP 500", { status: 500, body: { decision: "allow" } }, veyaOn, "unchecked"],
    ["unreadable", { raw: "<html>" }, veyaOn, "unchecked"],
    ["no URL", { body: { decision: "allow" } }, { GLOAM_VEYA_KEY: VEYA_KEY, GLOAM_VEYA_AGENT_ID: "agent-7f3a" }, "unchecked"],
  ];
  for (const [name, reply, on, decision] of cases) {
    const t = setup();
    veyaAnswers(reply, t);
    const note = await t.keep(10_000_000n, NEW_POOL);
    const gw = gateway([cashoutEntry()], {}, t.client);
    const call = await connect({ ...t.deps, env: { ...t.env, ...on }, fetch: gw.fetchImpl });
    const { json: r, raw } = await call("gloam_fetch_paid", { url: URL_, maxAmount: 1.1 });
    assert.equal(r.status, "refused", `${name}: ${raw}`);
    assert.equal(r.code, "veya_refused", name);
    assert.equal(r.veya.decision, decision, name);
    assert.match(r.message, /Not paying\.$/, name);
    assert.equal(t.relayed.length, 0, `${name}: nothing sent`);
    assert.equal(t.proofs.length, 0, `${name}: nothing proved`);
    assert.equal(gw.presented.length, 0, `${name}: nothing presented`);
    const left = openNoteStore(t.env).list();
    assert.deepEqual(left.map((n) => [n.handle, n.status, n.cashOutKey ?? null]), [[note.handle, "unspent", null]], `${name}: the note is untouched`);
    const log = (await call("gloam_get_spending_report", {})).json.recentPayments.filter((x: { tool: string }) => x.tool === "pay");
    assert.deepEqual(log.map((x: { status: string }) => x.status), ["failed"], `${name}: the spend is settled as failed`);
    // With VEYA allowing, the same quote pays: the refusal held nothing back.
    veyaAnswers({ body: { decision: "allow" } }, t);
    const paid = await (await connect({ ...t.deps, env: { ...t.env, ...veyaOn }, fetch: gw.fetchImpl }))("gloam_fetch_paid", { url: URL_, maxAmount: 1.1 });
    assert.equal(paid.json.status, "ok", `${name}: ${paid.raw}`);
  }
});

test("with VEYA receipts on, a gloam-cashout is refused before VEYA is asked: a cash out has no receipt", { skip: OFF }, async () => {
  const t = setup();
  veyaAnswers({ body: { decision: "allow", attestation: "veya-check-0123456789abcdef" } }, t);
  const note = await t.keep(10_000_000n, NEW_POOL);
  const gw = gateway([cashoutEntry()], {}, t.client);
  const call = await connect({ ...t.deps, env: { ...t.env, ...veyaOn, GLOAM_VEYA_ANCHOR_URL: `${VEYA}/v1/anchor` }, fetch: gw.fetchImpl });
  const { json: r, raw } = await call("gloam_fetch_paid", { url: URL_, maxAmount: 1.1 });
  assert.equal(r.status, "refused", raw);
  assert.equal(r.code, "veya_refused");
  assert.deepEqual(r.veya, { decision: "unchecked", reason: null });
  assert.match(r.message, /receipts are on .* can't have one/);
  assert.equal(veyaSeen.length, 0, "VEYA is not asked, so its budget does not count it");
  assert.equal(t.relayed.length, 0);
  assert.equal(t.proofs.length, 0);
  assert.equal(openNoteStore(t.env).get(note.handle)?.status, "unspent");
});

test("GLOAM_PQ_VAULTS=0: the old vault only, as before the move (child process)", { skip: OFF }, () => {
  const child = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], {
    env: { ...process.env, GLOAM_TEST_CASHOUT_PQ: "off", NODE_TEST_CONTEXT: undefined },
    encoding: "utf8",
  });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  // the four tests above that run in both modes, and the one for the switch off
  assert.match(child.stdout, /\bpass 5\b/, child.stdout);
  assert.match(child.stdout, /\bfail 0\b/, child.stdout);
});

// The child process only.
if (OFF) test("with the switch off, a note in the new vault is never spent, and the network keeps its old vault", async () => {
  const n = networkByKey("robinhood-mainnet");
  assert.equal(lc(n.pool), POOL);
  assert.equal(n.legacyVault, null);
  assert.equal(n.proofSystem, "groth16");
  const t = setup();
  await t.keep(10_000_000n, NEW_POOL);
  const call = await connect({ ...t.deps, env: t.env, fetch: gateway([cashoutEntry()]).fetchImpl });
  const { json: r, raw } = await call("gloam_fetch_paid", { url: URL_, maxAmount: 2 });
  assert.equal(r.status, "error", raw);
  assert.match(r.error, /No single private USDG note on Robinhood Chain holds/);
  // a quote that names the new vault is refused, as every vault but the old one was before the move
  const named = await (await connect({ ...t.deps, env: t.env, fetch: gateway([cashoutEntry({ vault: pqVaultFor(4663)!.pool })]).fetchImpl }))("gloam_fetch_paid", { url: URL_, maxAmount: 2 });
  assert.equal(named.json.code, "wrong_vault", named.raw);
  assert.equal(t.relayed.length, 0, "nothing moved");
  assert.equal(t.proofs.length, 0, "nothing proved");
});
