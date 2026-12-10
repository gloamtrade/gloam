/**
 * Self-test: a network's figures count its old and its new vault together.
 *
 * Since 8-9 Dec 2026 every EVM mainnet has a post-quantum vault (lib/pqVaults):
 * `pool` is the new one and the old one is `legacyVault`, where notes not moved
 * yet still sit. The admin, /stats, /api/v1/stats, the MCP's gloam_vault_stats
 * (all lib/onchainMetrics) and /transparency (components/transparency/ledger,
 * read in the browser) must count both, and must not count a move (lib/vaultMove)
 * as new money: one transaction that unshields a note from the old vault to an
 * escrow and shields it into the new one, the router as `from`.
 *
 * Checks, against a stubbed chain and a stubbed Redis (no network):
 *  - Robinhood Chain mainnet, read through readNetwork as /admin reads it, with
 *    the old vault's state saved from before the switch (it goes on from there):
 *    deposits, private transfers, cash-outs and volume from both vaults; the
 *    move's two legs in none of them, nor in the recent rows or the days; the
 *    fee the old vault kept on the move in the fees earned; holdings and fees
 *    owed summed; a wallet in both vaults counted once; neither the router nor
 *    the escrow a wallet; payment messages counted once, though the old state
 *    counted some past the new vault's deploy; the old vault named beside `pool`
 *  - Robinhood Chain testnet (no new vault): read as before, its vault and
 *    message board only, no old vault, no move fields
 *  - mergedView: a move whose unshield was sent alone (an earlier transaction)
 *    still leaves both legs out, and a wallet's cash-out of another amount stays
 *  - sumHoldings and mergeFeeSettings: summed per asset, unknown when either
 *    vault's read failed, never half a sum
 *  - the transparency ledger for the same chain: both vaults read, counts and
 *    balances added up, the move left out of the counts and rows; mergeParts
 *    takes a sent-alone move's leg out off the cash-outs
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-vault-figures.mts
 */
import assert from "node:assert/strict";
import { encodeAbiParameters, encodeEventTopics, parseAbi, toFunctionSelector, type Address, type Hex } from "viem";

process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
process.env.UPSTASH_REDIS_REST_URL = "http://redis.selftest";
process.env.UPSTASH_REDIS_REST_TOKEN = "selftest";

const { getNetwork } = await import("../src/lib/networks");
const { withPqVault } = await import("../src/lib/pqVaults");

const rh = getNetwork("robinhood-mainnet");
const rht = getNetwork("robinhood");
assert.ok(rh.legacyVault && rh.moveRouter && rh.pool && rh.deployBlock != null && rh.payMemo, "Robinhood Chain mainnet moved to its new vault");
assert.equal(rht.legacyVault, null, "Robinhood Chain testnet has no new vault");

const lc = (a: string) => a.toLowerCase();
const NEW = lc(rh.pool) as Address;
const OLD = lc(rh.legacyVault.pool) as Address;
const ROUTER = lc(rh.moveRouter) as Address;
const MEMO = lc(rh.payMemo.address) as Address;
const X = rh.deployBlock; // the new vault's deploy
const HEAD = X + 10_000n;
const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168" as Address;
const A = "0x00000000000000000000000000000000000000a1" as Address; // a person, in both vaults
const B = "0x00000000000000000000000000000000000000b2" as Address; // a cash-out recipient
const ESCROW = "0x00000000000000000000000000000000000000e5" as Address;
const TREASURY = "0xb3900ac9350903218e4c7597bab0f008f01b30b8" as Address;
const T0 = Math.floor(Date.UTC(2026, 11, 9) / 1000); // block X's time; one second a block
const tsOf = (b: bigint) => T0 + Number(b - X);

// ------------------------------------------------------------------ the chain

const ABI = parseAbi([
  "event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)",
  "event Transferred(bytes32 indexed nullifier, bytes32[2] newCommitments)",
  "event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)",
  "event WithdrawFee(bytes32 indexed nullifier, address indexed asset, uint256 fee)",
  "event PaymentMemo(bytes32 indexed commitment, bytes memo)",
]);
const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const txh = (tag: string) => `0x${Buffer.from(tag).toString("hex").padEnd(64, "0")}` as Hex;
type L = { address: Address; block: bigint; tx: Hex; topics: Hex[]; data: Hex };
const logs: L[] = [];
let li = 0;
const add = (address: Address, block: bigint, tx: string, topics: readonly (Hex | Hex[] | null)[], data: Hex) =>
  logs.push({ address, block, tx: txh(tx), topics: topics as Hex[], data });
const shield = (vault: Address, block: bigint, tx: string, from: Address, amount: bigint) =>
  add(vault, block, tx, encodeEventTopics({ abi: ABI, eventName: "Shielded", args: { commitment: word(++li), asset: USDG, from } }), encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [amount, BigInt(li)]));
const unshield = (vault: Address, block: bigint, tx: string, to: Address, amount: bigint, fee: bigint) => {
  const nullifier = word(++li);
  add(vault, block, tx, encodeEventTopics({ abi: ABI, eventName: "WithdrawFee", args: { nullifier, asset: USDG } }), encodeAbiParameters([{ type: "uint256" }], [fee]));
  add(vault, block, tx, encodeEventTopics({ abi: ABI, eventName: "Unshielded", args: { nullifier, asset: USDG, to } }), encodeAbiParameters([{ type: "uint256" }], [amount]));
};
const transfer = (vault: Address, block: bigint, tx: string) =>
  add(vault, block, tx, encodeEventTopics({ abi: ABI, eventName: "Transferred", args: { nullifier: word(++li) } }), encodeAbiParameters([{ type: "bytes32[2]" }], [[word(1), word(2)]]));
const memo = (block: bigint, tx: string) =>
  add(MEMO, block, tx, encodeEventTopics({ abi: ABI, eventName: "PaymentMemo", args: { commitment: word(++li) } }), encodeAbiParameters([{ type: "bytes" }], ["0x1234"]));

const usdg = (n: number) => BigInt(Math.round(n * 1e6));
// The old vault: A deposits before the new vault exists; a payment message then.
shield(OLD, X - 5000n, "o-dep-a", A, usdg(100));
memo(X - 100n, "m1");
// Between the new vault's deploy and the app's switch, the old scan (prod) still read the board.
memo(X + 50n, "m2");
// After the switch: B is paid out of the old vault, a private payment there.
unshield(OLD, X + 100n, "o-out-b", B, usdg(40), usdg(0.2));
transfer(OLD, X + 150n, "o-transfer");
// The move: out of the old vault to its escrow (fee kept), into the new vault by the router.
unshield(OLD, X + 200n, "move-1", ESCROW, usdg(50), usdg(0.25));
shield(NEW, X + 200n, "move-1", ROUTER, usdg(49.75));
// The new vault: A again (one person), a private payment, a message.
shield(NEW, X + 300n, "n-dep-a", A, usdg(10));
transfer(NEW, X + 400n, "n-transfer");
memo(X + 500n, "m3");

// Robinhood Chain testnet, no new vault: one deposit and a cash-out by C.
const TPOOL = lc(rht.pool!) as Address;
const TMEMO = lc(rht.payMemo!.address) as Address;
const TUSDG = "0x7e955252e15c84f5768b83c41a71f9eba181802f" as Address;
const C = "0x00000000000000000000000000000000000000c3" as Address;
const TB = rht.deployBlock! + 100n;
add(TPOOL, TB, "t-dep", encodeEventTopics({ abi: ABI, eventName: "Shielded", args: { commitment: word(++li), asset: TUSDG, from: C } }), encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [usdg(5), 1n]));
add(TPOOL, TB + 10n, "t-out", encodeEventTopics({ abi: ABI, eventName: "Unshielded", args: { nullifier: word(++li), asset: TUSDG, to: C } }), encodeAbiParameters([{ type: "uint256" }], [usdg(2)]));

const balances = new Map<string, bigint>([
  [`${USDG}:${OLD}`, usdg(60)], // 100 - 40 - 50 + left by earlier activity: whatever the chain says
  [`${USDG}:${NEW}`, usdg(59.75)],
  [`${TUSDG}:${TPOOL}`, usdg(3)],
]);
const owed = new Map<string, bigint>([[`${USDG}:${OLD}`, usdg(0.45)]]);

const SEL = {
  balanceOf: toFunctionSelector("balanceOf(address)"),
  withdrawFeeBps: toFunctionSelector("withdrawFeeBps()"),
  feeRecipient: toFunctionSelector("feeRecipient()"),
  feesOwed: toFunctionSelector("feesOwed(address)"),
};
const argAddr = (data: string) => lc(`0x${data.slice(-40)}`);
const hex = (n: bigint | number) => `0x${n.toString(16)}`;

const getLogsAddresses = new Set<string>();
const callTargets = new Set<string>();
const redis = new Map<string, string>();

type Rpc = { id: number; method: string; params: unknown[] };
const rpc = (q: Rpc) => {
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: q.id, result });
  const fail = (message: string) => ({ jsonrpc: "2.0", id: q.id, error: { code: 3, message } });
  switch (q.method) {
    case "eth_blockNumber":
      return ok(hex(HEAD));
    case "eth_getLogs": {
      const f = q.params[0] as { address: string; fromBlock: string; toBlock: string; topics?: (string | string[] | null)[] };
      const address = lc(f.address);
      getLogsAddresses.add(address);
      const from = BigInt(f.fromBlock);
      const to = BigInt(f.toBlock);
      const t0 = f.topics?.[0];
      const want = t0 == null ? null : new Set((Array.isArray(t0) ? t0 : [t0]).map(lc));
      return ok(
        logs
          .map((l, i) => ({ l, i }))
          .filter(({ l }) => l.address === address && l.block >= from && l.block <= to && (!want || want.has(lc(l.topics[0]!))))
          .map(({ l, i }) => ({
            address: l.address,
            blockNumber: hex(l.block),
            blockHash: word(Number(l.block)),
            logIndex: hex(i),
            transactionIndex: "0x0",
            transactionHash: l.tx,
            removed: false,
            topics: l.topics,
            data: l.data,
          }))
      );
    }
    case "eth_call": {
      const c = q.params[0] as { to: string; data: string };
      const to = lc(c.to);
      callTargets.add(to);
      const sel = c.data.slice(0, 10);
      if (sel === SEL.balanceOf) return ok(word(Number(balances.get(`${to}:${argAddr(c.data)}`) ?? 0n)));
      if (sel === SEL.withdrawFeeBps) return ok(word(50));
      if (sel === SEL.feeRecipient) return ok(`0x${TREASURY.slice(2).padStart(64, "0")}`);
      if (sel === SEL.feesOwed) return ok(word(Number(owed.get(`${argAddr(c.data)}:${to}`) ?? 0n)));
      return fail("execution reverted");
    }
    case "eth_getBalance":
      return ok("0x0");
    case "eth_getBlockByNumber": {
      const b = BigInt((q.params as string[])[0]!);
      return ok({
        number: hex(b),
        timestamp: hex(tsOf(b)),
        hash: word(Number(b)),
        parentHash: word(0),
        transactions: [],
        logsBloom: `0x${"0".repeat(512)}`,
        gasLimit: "0x0",
        gasUsed: "0x0",
        baseFeePerGas: "0x0",
        miner: `0x${"0".repeat(40)}`,
        extraData: "0x",
        difficulty: "0x0",
        size: "0x0",
        nonce: "0x0000000000000000",
        stateRoot: word(0),
        receiptsRoot: word(0),
        transactionsRoot: word(0),
        sha3Uncles: word(0),
        uncles: [],
        mixHash: word(0),
      });
    }
    default:
      return { jsonrpc: "2.0", id: q.id, error: { code: -32601, message: `not stubbed: ${q.method}` } };
  }
};

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  if (url.startsWith("http://redis.selftest")) {
    const cmd = JSON.parse(String(init?.body)) as string[];
    if (cmd[0] === "GET") return json({ result: redis.get(cmd[1]!) ?? null });
    if (cmd[0] === "SET") {
      redis.set(cmd[1]!, cmd[2]!);
      return json({ result: "OK" });
    }
    return json({ result: null });
  }
  if (!init?.body) return new Response("no", { status: 404 });
  const body = JSON.parse(String(init.body)) as Rpc | Rpc[];
  return json(Array.isArray(body) ? body.map(rpc) : rpc(body));
}) as typeof fetch;

const om = await import("../src/lib/onchainMetrics");
const { readNetwork, mergedView, sumHoldings, mergeFeeSettings, counted } = om;
type ChainEvent = import("../src/lib/onchainMetrics").ChainEvent;
type ScanState = import("../src/lib/onchainMetrics").ScanState;
type Prices = import("../src/lib/onchainMetrics").Prices;
const prices: Prices = { at: Date.now(), ethUsd: 3000, marks: new Map(), stocks: "unpriced" };
const days = Array.from({ length: 14 }, (_, i) => new Date((T0 + (i - 12) * 86_400) * 1000).toISOString().slice(0, 10));

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

// The old vault's state as prod saved it before the switch: read to block X+60
// (the switch), the deposit by A, and the board read to there too (two messages,
// one of them after the new vault's deploy, which the new vault's state counts).
const oldEvent: ChainEvent = { k: "deposit", b: Number(X - 5000n), i: 0, ts: tsOf(X - 5000n), tx: txh("o-dep-a"), w: lc(A), a: USDG, v: String(usdg(100)) };
const oldStart = tsOf(rh.legacyVault.deployBlock);
redis.set(
  `gloam:onchain:state:v1:robinhood-mainnet:${OLD}`,
  JSON.stringify({ v: 1, pool: OLD, scannedTo: Number(X + 60n), memoScannedTo: Number(X + 60n), memos: 2, startTs: oldStart, events: [oldEvent], fee: 1, collected: {}, sw: 1 } satisfies ScanState)
);

// ------------------------------------------------------------------ the server's figures

await test("Robinhood Chain mainnet: both vaults counted together, the move left out", async () => {
  const read = await readNetwork(rh, days, days);
  const m = read.metrics(prices);
  assert.equal(m.pool, NEW, "pool is the vault in use");
  assert.equal(m.legacyPool, OLD, "the old vault is named beside it");
  assert.equal(m.error, null);
  assert.equal(m.moves, 1, "one move");
  assert.equal(m.deposits, 2, "A's two deposits, one per vault; the move's leg in is no deposit");
  assert.equal(m.cashouts, 1, "B's cash-out; the move's leg out is no cash-out");
  assert.equal(m.transfers, 2, "a private payment in each vault");
  assert.equal(m.trades, 0, "a move is no trade");
  assert.equal(m.depositors, 1, "A counts once across both vaults");
  assert.equal(m.cashoutWallets, 1);
  assert.equal(m.activeWallets, 2, "A and B; neither the router nor the escrow");
  assert.ok(!m.topDepositors.some((d) => d.address === ROUTER), "the router is not a depositor");
  assert.ok(!m.recent.some((r) => r.tx === txh("move-1")), "the move is in no recent row");
  assert.equal(m.recent.length, 5);
  const depRow = m.recent.find((r) => r.tx === txh("o-dep-a"));
  assert.ok(depRow && depRow.asset === "USDG" && depRow.usd === 100, "a deposit row names its asset and its dollars");
  assert.ok(m.recent.filter((r) => r.kind === "transfer").every((r) => r.asset === undefined && r.usd === undefined), "a private payment row carries neither");
  assert.equal(m.memos, 3, "three payment messages, each once");
  assert.equal(m.vaultSince, oldStart, "open since the old vault");
  assert.equal(m.firstActivity, tsOf(X - 5000n));
  assert.equal(m.lastActivity, tsOf(X + 400n), "the move is not the last activity");
  const held = m.assets.find((x) => x.asset === USDG)!;
  assert.equal(held.held, "119.75", "both vaults' USDG");
  assert.equal(m.heldUsd, 119.75);
  assert.equal(held.deposited, "110", "deposited: 100 + 10, not the 49.75 moved");
  assert.equal(held.depositCount, 2);
  assert.equal(held.cashedOut, "40", "cashed out: 40, not the 50 moved");
  assert.equal(held.cashoutCount, 1);
  const rev = m.revenue!;
  assert.equal(rev.depositVolume.all, 110);
  assert.equal(rev.cashoutVolume.all, 40);
  assert.equal(rev.txs.all, 5, "two deposits, two payments, a cash-out");
  assert.ok(Math.abs(rev.fees.all - 0.45) < 1e-9, "fees: 0.20 on B's cash-out and 0.25 the old vault kept on the move");
  assert.equal(rev.feeBps, 50);
  assert.equal(rev.feeRecipient, TREASURY);
  const fee = rev.feeRows.find((r) => r.asset === USDG)!;
  assert.equal(fee.count, 2);
  assert.equal(fee.owed, "0.45", "owed: both vaults together");
  assert.ok(Math.abs(rev.owedUsd - 0.45) < 1e-9);
  const dayMoved = rev.daily.reduce((a, d) => a + d.depositUsd + d.cashoutUsd, 0);
  assert.equal(dayMoved, 150, "the days add up to the volume, the move in none");
  const dayTxs = m.daily.reduce((a, d) => a + d.deposits + d.transfers + d.cashouts + d.trades, 0);
  assert.equal(dayTxs, 5);
  // the people count keeps a place per vault: each vault's own wallets, no leg of the move
  assert.deepEqual(
    read.vaults.map((v) => [v.pool, v.events.filter((e) => e.w).map((e) => e.w)]),
    [
      [NEW, [lc(A)]],
      [OLD, [lc(A), lc(B)]],
    ]
  );
  assert.ok(getLogsAddresses.has(OLD) && getLogsAddresses.has(NEW) && getLogsAddresses.has(MEMO));
});

await test("the old vault goes on from its saved state, and stops counting messages at the new vault's deploy", async () => {
  const saved = JSON.parse(redis.get(`gloam:onchain:state:v1:robinhood-mainnet:${OLD}`)!) as ScanState;
  assert.equal(saved.scannedTo, Number(HEAD), "read on to the head");
  assert.equal(saved.memoScannedTo, Number(X - 1n), "messages up to the block before the new vault");
  assert.equal(saved.memos, 1, "the message after the new vault's deploy came off");
  assert.equal(saved.events.length, 4, "the saved deposit, then B's cash-out, a payment and the move's leg out, stored as read");
  const fresh = JSON.parse(redis.get(`gloam:onchain:state:v1:robinhood-mainnet:${NEW}`)!) as ScanState;
  assert.equal(fresh.memos, 2, "the new vault's state counts the messages from its deploy");
  assert.ok(fresh.events.some((e) => e.k === "deposit" && e.w === ROUTER), "stored as read; the view leaves it out");
});

await test("a network with no old vault reads its vault and board only, as before", async () => {
  getLogsAddresses.clear();
  callTargets.clear();
  const read = await readNetwork(rht, days, days);
  const m = read.metrics(prices);
  assert.deepEqual([...getLogsAddresses].sort(), [TMEMO, TPOOL].sort(), "no other address read");
  assert.ok(!callTargets.has(OLD) && !callTargets.has(NEW), "no other vault's balance or fee read");
  assert.equal(m.legacyPool, undefined);
  assert.equal(m.moves, undefined);
  assert.equal(lc(m.pool), TPOOL);
  assert.equal(m.deposits, 1);
  assert.equal(m.cashouts, 1);
  assert.equal(m.depositors, 1);
  assert.equal(m.activeWallets, 1);
  assert.equal(m.heldUsd, 3);
  assert.deepEqual(read.vaults.map((v) => lc(v.pool)), [TPOOL]);
  // the same as counting its one saved state the way it always was
  const saved = JSON.parse(redis.get(`gloam:onchain:state:v1:robinhood:${TPOOL}`)!) as ScanState;
  assert.deepEqual(read.state, counted(rht, saved));
  assert.equal(withPqVault(rht).legacyVault, null);
});

// ------------------------------------------------------------------ merging, pure

const ev = (e: Partial<ChainEvent> & Pick<ChainEvent, "k" | "b">): ChainEvent => ({ i: 0, ts: tsOf(BigInt(e.b)), tx: `0x${e.b}`, ...e });
const state = (pool: string, events: ChainEvent[], extra: Partial<ScanState> = {}): ScanState => ({
  v: 1,
  pool,
  scannedTo: Number(HEAD),
  memoScannedTo: 0,
  memos: 0,
  startTs: 0,
  events,
  fee: 1,
  sw: 1,
  ...extra,
});

await test("a move whose unshield was sent alone still leaves both legs out; another cash-out stays", () => {
  const b0 = Number(X);
  const old = state(OLD, [
    ev({ k: "cashout", b: b0 + 10, tx: "0xw", w: lc(B), a: USDG, v: String(usdg(200)), f: String(usdg(1)) }),
    ev({ k: "cashout", b: b0 + 20, tx: "0xalone", w: lc(ESCROW), a: USDG, v: String(usdg(100)), f: String(usdg(0.5)) }),
  ]);
  const cur = state(NEW, [ev({ k: "deposit", b: b0 + 30, tx: "0xfinish", w: ROUTER, a: USDG, v: String(usdg(99.5)) })]);
  const { view, moves } = mergedView({ testnet: false }, cur, old, ROUTER);
  assert.equal(moves, 1);
  assert.deepEqual(view.events.map((e) => e.tx), ["0xw"], "only the wallet's cash-out");
  assert.deepEqual(view.moveFees?.map((e) => e.f), [String(usdg(0.5))], "the move's fee stays earned");
});

await test("a wallet that deposited into both vaults is one depositor; the router never is", () => {
  const old = state(OLD, [ev({ k: "deposit", b: Number(X) - 10, w: lc(A), a: USDG, v: "1" })]);
  const cur = state(NEW, [ev({ k: "deposit", b: Number(X) + 10, w: lc(A), a: USDG, v: "1" }), ev({ k: "deposit", b: Number(X) + 20, w: ROUTER, a: USDG, v: "1" })]);
  const { view } = mergedView({ testnet: true }, cur, old, ROUTER);
  assert.equal(view.events.length, 2);
  assert.equal(new Set(view.events.map((e) => e.w)).size, 1);
  assert.equal(view.events.filter((e) => e.o).length, 1, "the old vault's event is marked as its");
});

await test("holdings and fees owed: summed per asset, unknown where either read failed", () => {
  assert.deepEqual(sumHoldings([{ asset: "a", raw: 2n }, { asset: "b", raw: null }], [{ asset: "a", raw: 3n }, { asset: "b", raw: 1n }]), [
    { asset: "a", raw: 5n },
    { asset: "b", raw: null },
  ]);
  assert.equal(sumHoldings([{ asset: "a", raw: 2n }], null), null, "a failed read is not a zero");
  const s = mergeFeeSettings({ bps: 50, recipient: TREASURY, owed: new Map([["a", 1n], ["b", 2n]]) }, { bps: 40, recipient: null, owed: new Map([["a", 3n], ["b", null]]) });
  assert.equal(s?.bps, 50, "the rate is the vault in use");
  assert.equal(s?.recipient, TREASURY);
  assert.deepEqual([...s!.owed], [["a", 4n], ["b", null]]);
  assert.equal(mergeFeeSettings(null, null), null, "a testnet has none");
});

// ------------------------------------------------------------------ /transparency

const { loadLedger, mergeParts } = await import("../src/components/transparency/ledger");

await test("the transparency ledger reads both vaults and leaves the move out", async () => {
  getLogsAddresses.clear();
  const l = await loadLedger("robinhood-mainnet", { force: true });
  assert.equal(lc(l.pool), NEW);
  assert.equal(lc(l.legacyPool!), OLD);
  assert.equal(l.moves, 1);
  assert.deepEqual(l.counts, { deposits: 2, transfers: 2, cashouts: 1, trades: 0, memos: 3 });
  assert.ok(!l.recent.some((e) => e.tx === txh("move-1")), "no row for the move");
  assert.equal(l.fromBlock, String(rh.legacyVault!.deployBlock), "counted from the old vault's deploy");
  const u = l.holdings.find((h) => h.address && lc(h.address) === USDG)!;
  assert.equal(u.raw, String(usdg(119.75)), "both vaults' balance");
  assert.ok(getLogsAddresses.has(OLD) && getLogsAddresses.has(NEW) && getLogsAddresses.has(MEMO));
});

await test("mergeParts: a move whose unshield landed alone comes off the cash-outs", () => {
  const part = (pool: string, counts: Partial<Record<"deposits" | "transfers" | "cashouts" | "trades" | "memos", number>>, extra = {}) => ({
    network: "robinhood-mainnet" as const,
    pool: pool as Address,
    memo: null,
    fromBlock: "1",
    scannedTo: "1000",
    startTs: 0,
    counts: { deposits: 0, transfers: 0, cashouts: 0, trades: 0, memos: 0, ...counts },
    recent: [],
    holdings: [],
    checkedAt: 0,
    tookMs: 0,
    blocksRead: "0",
    ...extra,
  });
  const cur = part(NEW, { deposits: 1 }, { moveIns: [{ tx: "0xboth", block: "500" }, { tx: "0xfinish", block: "700" }, { tx: "0xlater", block: "2000" }] });
  const old = part(OLD, { cashouts: 3 }, { moveOuts: ["0xboth"] });
  const m = mergeParts(cur, old);
  assert.equal(m.counts.cashouts, 2, "the unshield sent alone before 0xfinish was a cash-out; 0xlater is past the old read");
  assert.equal(m.counts.deposits, 1);
  assert.equal(m.moves, 3);
});

console.log(`vault figures: ${passed} passed`);
