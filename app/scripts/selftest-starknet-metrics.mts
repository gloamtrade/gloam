/**
 * Self-test: Starknet in /admin, counted like the other networks (lib/starknetPrivacy
 * metrics, metricsParse, metricsServer; the admin cards and tabs).
 *
 *  - The relay's real history as read on 2026-12-02 (fixtures): its own deploy,
 *    which is not Gloam activity, then four private accounts deployed and set
 *    up; nothing added, paid or cashed out, and no fees.
 *  - Each kind of relay transaction: an add with Gloam's fee inside the proof,
 *    a private payment (never an amount), a cash-out, a bring-in through Circle
 *    (the mint with its fee, then the add), a cash-out to another chain through
 *    Circle (the amount burned, no wallet, the burn fee taken off), a reverted
 *    one and one the relay did not pay the gas of, which count for nothing.
 *  - The figures: deposits are adds plus bring-ins, fees are what the relay was
 *    paid as charged, net in is put in less taken out, the windows and day rows.
 *  - withStarknet: the mainnet totals with Starknet in, fees included; Solana's
 *    totals unchanged.
 *  - Reading the relay: its STRK transfers listed from its first block, only
 *    new transactions fetched, one that could not be read waits for the next
 *    read, kept by hash, a long listing carried on with the node's page token
 *    (and from the block again when the node no longer knows it).
 *  - The page: Starknet's card, column, feed rows and ticks are wired, gated on
 *    Starknet on mainnet, and labelled for what they are.
 *
 * A fake Starknet and the in-process store: nothing reaches a host.
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-starknet-metrics.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { fileURLToPath } from "node:url";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};

const env = process.env as Record<string, string | undefined>;
env.NEXT_PUBLIC_STARKNET_ENABLED = "1";
env.NEXT_PUBLIC_STARKNET_NETWORK = "mainnet";
env.GLOAM_PARTNERS_STORE = "memory";
for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "GLOAM_STARKNET_RELAYER_SECRET", "GLOAM_STARKNET_RELAYER_ADDRESS", "NEXT_PUBLIC_STARKNET_POOL"]) delete env[k];
env.STARKNET_RPC_URL = "https://starknet.example.test";

const { hash, num } = await import("starknet");
const config = await import("../src/lib/starknetPrivacy/config");
const { STARKNET_CCTP } = await import("../src/lib/starknetPrivacy/cctp");
const parse = await import("../src/lib/starknetPrivacy/metricsParse");
const metrics = await import("../src/lib/starknetPrivacy/metrics");
const server = await import("../src/lib/starknetPrivacy/metricsServer");
const solana = await import("../src/lib/solanaRings/metrics");
const { resetMemoryKv, kv } = await import("../src/lib/partnersKv");
type RpcReceipt = import("../src/lib/starknetPrivacy/metricsParse").RpcReceipt;
type RpcEvent = import("../src/lib/starknetPrivacy/metricsParse").RpcEvent;
type SnEvent = import("../src/lib/starknetPrivacy/metrics").SnEvent;
type CombinedMetrics = import("../src/lib/onchainMetrics").CombinedMetrics;

let pass = 0;
const ok = (cond: unknown, what: string) => {
  assert.ok(cond, what);
  pass++;
  console.log(`  ok  ${what}`);
};

const hex = (v: bigint | number | string) => num.toHex(BigInt(v));
const rnd = () => hex(BigInt(`0x${Buffer.from(crypto.getRandomValues(new Uint8Array(31))).toString("hex")}`));
const RELAY = server.MAINNET_RELAYS[0]!;
const cfg = config.starknetConfig("mainnet");
const USDC = hex(cfg.tokens[0]!.address);
const POOL = hex(config.STARKNET_MAINNET_POOL);
const STRK = hex(config.STARKNET_STRK);
const UDC = hex(config.STARKNET_UDC);
const MINTER = hex(STARKNET_CCTP.mainnet.tokenMessengerMinter);
const SEQUENCER = "0x1176a1bd84444c89232ec27754698e5d2e7e1a7f1539f12027f28b23ec9f3d8";
const ctx = parse.mainnetParseContext([RELAY]);
const NOW = 1_796_230_000;
const DAY = 86_400;
const today = new Date(NOW * 1000).toISOString().slice(0, 10);
const daysBack = (n: number) => [...Array(n).keys()].map((i) => new Date((NOW - (n - 1 - i) * DAY) * 1000).toISOString().slice(0, 10));
const days = daysBack(14);
const revenueDays = daysBack(30);
const launchDays = daysBack(43);
const usdc = (whole: number) => BigInt(Math.round(whole * 1e6));

// ---------------------------------------------------------------- selectors and places

console.log("What is read");
{
  const S = parse.SN_SELECTORS;
  const sel = (n: string) => BigInt(hash.getSelectorFromName(n));
  ok(S.viewingKeySet === sel("ViewingKeySet") && S.deposit === sel("Deposit") && S.withdrawal === sel("Withdrawal") && S.noteUsed === sel("NoteUsed"), "the pool's own event names (privacy::events)");
  ok(S.transfer === 0x99cd8bde557814842a3121e8ddfd433a539b8c9f14bf31ebf108d12e6196e9n, "ERC20 Transfer, as STRK and USDC emit it");
  ok(S.depositForBurn === sel("DepositForBurn") && S.contractDeployed === sel("ContractDeployed"), "Circle's burn and the Universal Deployer's deploy");
  ok(ctx.pool === config.STARKNET_MAINNET_POOL && ctx.cctpMinter === STARKNET_CCTP.mainnet.tokenMessengerMinter && ctx.tokens.length === 1, "mainnet: the canonical pool, Circle's minter, USDC");
  ok(server.starknetRelays().join() === RELAY && server.MAINNET_FROM_BLOCK === 18_596_782, "the relay read from its first block, its own deploy");
}

// ---------------------------------------------------------------- the relay's real history

console.log("The relay's real history (read 2026-12-02)");
type Fixture = { block: number; ts: number; receipt: RpcReceipt };
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/starknet-relay-2026-12-02.json", import.meta.url), "utf8")) as Record<string, Fixture>;
const real: SnEvent[] = Object.entries(fixtures).map(([tx, f]) => parse.parseRelayReceipt(tx, f.receipt, { ts: f.ts, block: f.block }, ctx));
{
  const kinds = real.map((e) => e.k).join();
  ok(kinds === "other,deploy,open,deploy,open,deploy,open,deploy,open", "the relay's own deploy, then four accounts deployed and set up");
  const opened = real.filter((e) => e.k === "open").map((e) => e.acct);
  const deployed = real.filter((e) => e.k === "deploy").map((e) => e.acct);
  ok(opened.length === 4 && opened.join() === deployed.join() && opened[0]!.startsWith("0x7f20127b"), "each one set up is the account deployed just before it");
  ok(real.every((e) => !e.fee && !e.poolIn && !e.poolOut), "no fees and nothing in or out of the pool: opens are free, the pool's own STRK fee is not Gloam's");
  const sn = metrics.starknetFigures({ relays: [RELAY], pool: POOL, events: real, days, revenueDays, launchDays, lastBlock: 18_886_119, readMs: 0, error: null, nowSec: NOW });
  ok(sn.accountsOpened === 4 && sn.deposits === 0 && sn.transfers === 0 && sn.cashouts === 0, "four accounts opened; nothing added, paid or cashed out");
  ok(sn.netInUsd === 0 && sn.revenue.fees.all === 0 && sn.revenue.depositVolume.all === 0 && sn.depositors === 0, "$0 moved, $0 fees, no depositors");
  ok(sn.firstActivity === null && sn.recent.length === 4 && sn.recent.every((r) => r.kind === "opened" && r.title === "Account opened"), "the feed shows the four opens, no money activity yet");
}

// ---------------------------------------------------------------- each kind of transaction

console.log("Each kind of relay transaction");
const tr = (token: string, from: string, to: string, v: bigint): RpcEvent => ({ from_address: token, keys: [hex(parse.SN_SELECTORS.transfer), from, to], data: [hex(v), "0x0"] });
const poolEv = (sel: bigint, keys: string[], data: string[]): RpcEvent => ({ from_address: POOL, keys: [hex(sel), ...keys], data });
const dep = (acct: string, v: bigint) => [poolEv(parse.SN_SELECTORS.deposit, [acct, USDC], [hex(v)]), tr(USDC, acct, POOL, v)];
const wd = (to: string, v: bigint) => [poolEv(parse.SN_SELECTORS.withdrawal, [to, USDC], [rnd(), rnd(), hex(v)]), tr(USDC, POOL, to, v)];
const relayFee = (v = usdc(0.25)) => wd(RELAY, v);
function receipt(events: RpcEvent[], o: { payer?: string; status?: string } = {}): RpcReceipt {
  const gas = 3_000_000_000_000_000n;
  return { execution_status: o.status ?? "SUCCEEDED", actual_fee: { amount: hex(gas), unit: "FRI" }, events: [...events, tr(STRK, o.payer ?? RELAY, SEQUENCER, gas)] };
}
const A = rnd();
const B = rnd();
const W = rnd();
const O = rnd();
let block = 18_900_000;
const at = (hoursAgo: number) => ({ ts: NOW - hoursAgo * 3_600, block: block++ });
const txs: [string, RpcReceipt, { ts: number; block: number }][] = [
  ["0xa1", receipt([poolEv(parse.SN_SELECTORS.viewingKeySet, [A, rnd()], [rnd()])]), at(50)],
  ["0xa2", receipt([...dep(A, usdc(20)), ...relayFee()]), at(49)],
  ["0xa3", receipt([poolEv(parse.SN_SELECTORS.noteUsed, [rnd()], []), poolEv(BigInt(hash.getSelectorFromName("EncNoteCreated")), [rnd()], [rnd()]), ...relayFee()]), at(30)],
  ["0xa4", receipt([...wd(W, usdc(5)), ...relayFee()]), at(20)],
  [
    "0xa5",
    receipt([
      tr(USDC, "0x0", B, usdc(10)),
      { from_address: MINTER, keys: [hex(BigInt(hash.getSelectorFromName("MintAndWithdraw"))), B, USDC], data: [hex(usdc(10)), "0x0", "0x0", "0x0"] },
      tr(USDC, B, RELAY, usdc(0.25)),
    ]),
    at(10),
  ],
  ["0xa6", receipt([...dep(B, usdc(9.75)), ...relayFee()]), at(9)],
  [
    "0xa7",
    receipt([
      ...wd(O, usdc(3.5)),
      ...relayFee(),
      { from_address: UDC, keys: [hex(parse.SN_SELECTORS.contractDeployed)], data: [O, RELAY, "0x0", rnd(), "0x1", rnd()] },
      tr(USDC, O, MINTER, usdc(3)),
      { from_address: MINTER, keys: [hex(parse.SN_SELECTORS.depositForBurn), rnd()], data: [hex(usdc(3)), "0x0", rnd()] },
      tr(USDC, O, RELAY, usdc(0.5)),
    ]),
    at(5),
  ],
  ["0xa8", receipt([...dep(A, usdc(100))], { status: "REVERTED" }), at(4)],
  ["0xa9", receipt([...dep(A, usdc(100))], { payer: rnd() }), at(3)],
  ["0xaa", receipt([...dep(B, usdc(1)), ...relayFee()]), at(1)],
];
const ev = txs.map(([tx, r, t]) => parse.parseRelayReceipt(tx, r, t, ctx));
const byTx = (tx: string) => ev.find((e) => e.tx === tx)!;
{
  ok(byTx("0xa1").k === "open" && byTx("0xa1").acct === A && !byTx("0xa1").fee, "a setup is an account opened, free");
  const add = byTx("0xa2");
  ok(add.k === "add" && add.acct === A && add.t === USDC && add.v === "20000000", "an add: the private account, USDC and the amount the pool shows");
  ok(add.fee?.[0]?.v === "250000" && add.poolIn?.[0]?.v === "20000000" && add.poolOut?.[0]?.v === "250000", "with Gloam's fee inside the proof, paid to the relay out of the pool");
  const pay = byTx("0xa3");
  ok(pay.k === "pay" && pay.v === undefined && pay.w === undefined && pay.fee?.[0]?.v === "250000", "a private payment: no amount, no wallet, only the relay's fee");
  const out = byTx("0xa4");
  ok(out.k === "cashout" && out.w === W && out.v === "5000000" && !out.cctp && out.poolOut?.[0]?.v === "5250000", "a cash-out: the wallet paid and what it got; the fee is not part of it");
  const mint = byTx("0xa5");
  ok(mint.k === "mint" && mint.acct === B && mint.v === "10000000" && mint.fee?.[0]?.v === "250000" && !mint.poolIn, "Circle's mint into a private account, its fee paid from the money it brought");
  const burn = byTx("0xa7");
  ok(burn.k === "cashout" && burn.cctp === true && burn.w === undefined && burn.v === "3000000", "a cash-out through Circle: the amount burned, less Gloam's burn fee, and no wallet");
  ok(burn.fee?.[0]?.v === "750000" && burn.poolOut?.[0]?.v === "3750000", "its fees: the relay's inside the proof and the burn fee");
  ok(byTx("0xa8").k === "failed" && byTx("0xa9").k === "other", "a reverted one, and one the relay did not pay the gas of, are not Gloam's moves");
  ok(parse.parseRelayReceipt("0xbb", null, { ts: NOW, block: 1 }, ctx).k === "failed", "no receipt reads as failed, never as a move");
}

const sn = metrics.starknetFigures({ relays: [RELAY], pool: POOL, events: [...ev, ...real, ev[1]!], days, revenueDays, launchDays, lastBlock: block, readMs: 12, error: null, nowSec: NOW });
{
  ok(sn.accountsOpened === 5 && sn.adds === 2 && sn.bringIns === 1 && sn.deposits === 3, "five opened; two adds and a bring-in (the add right after Circle's mint); one listed twice counts once");
  ok(sn.recent.find((r) => r.tx === "0xa6")?.title === "Brought in" && sn.recent.find((r) => r.tx === "0xaa")?.title === "Added from a wallet", "only the add the mint was for is a bring-in");
  ok(sn.transfers === 1 && sn.cashouts === 2 && sn.cctpCashouts === 1, "one private payment, two cash-outs, one of them to another chain");
  ok(sn.depositors === 2 && sn.cashoutWallets === 1 && sn.activeWallets === 3, "depositors are private accounts; the one-time account through Circle is no one's wallet");
  ok(Math.abs(sn.revenue.depositVolume.all - 30.75) < 1e-9 && Math.abs(sn.revenue.cashoutVolume.all - 8) < 1e-9, "money in 30.75 USDC, out 8 USDC");
  ok(Math.abs(sn.revenue.fees.all - 2.25) < 1e-9 && sn.revenue.feeRows.length === 1 && sn.revenue.feeRows[0]!.count === 7, "fees as charged: 2.25 USDC over seven transactions");
  ok(Math.abs(sn.netInUsd - 20.75) < 1e-9, "net in: 30.75 put in, less 10 taken out (8 cashed out, 1.5 of fees inside the proofs, the 0.5 burn fee)");
  ok(sn.revenue.feeBps === null && sn.revenue.feeRecipient === RELAY && sn.revenue.owedUsd === 0, "a flat fee, paid to the relay at once, nothing waiting");
  ok(Math.abs(sn.revenue.fees.d1 - 1.75) < 1e-9 && Math.abs(sn.revenue.fees.d7 - 2.25) < 1e-9 && sn.revenue.txs.all === 6, "the windows (five fee-paying transactions in the last day), and six vault transactions");
  // NOW is 16:46 UTC: today holds the bring-in, the last add and the cash-out through Circle
  const row = sn.daily.find((d) => d.day === today)!;
  ok(row.deposits === 2 && row.cashouts === 1 && row.transfers === 0 && row.activeWallets === 1, "today's row: two deposits by one account, the cash-out through Circle with no wallet");
  ok(sn.daily.length === 14 && sn.sinceLaunch.length === 43 && sn.revenue.daily.length === 30, "rows line up with the EVM side's days");
  const sum = sn.revenue.daily.reduce((a, d) => a + d.feesUsd, 0);
  ok(Math.abs(sum - 2.25) < 1e-9, "every fee lands in a day");
  ok(sn.recent.every((r) => r.network === "starknet") && !sn.recent.some((r) => ["0xa5", "0xa8", "0xa9"].includes(r.tx)), "the feed has no mints, failures or others' transactions");
  ok(sn.recent.find((r) => r.tx === "0xa3")?.detail === "Private payment" && sn.recent.find((r) => r.tx === "0xa4")?.detail === "5 USDC", "a payment shows no amount; a cash-out shows its own");
  ok(sn.recent.find((r) => r.tx === "0xa7")?.title === "Cash-out to another chain" && sn.recent.find((r) => r.tx === "0xa7")?.wallet === null, "a cash-out through Circle says so, with no wallet");
  ok(sn.assets.length === 1 && sn.assets[0]!.added === "21" && sn.assets[0]!.broughtIn === "9.75" && sn.assets[0]!.cashedOut === "8" && sn.assets[0]!.fees === "2.25", "per asset, in whole units");
  ok(metrics.snDeposited(sn.assets[0]!) === "30.75", "added and brought in together");
  ok(metrics.snTxUrl("0xa1") === "https://voyager.online/tx/0xa1" && metrics.snAccountUrl(RELAY).startsWith("https://voyager.online/contract/"), "explorer links");
}

// ---------------------------------------------------------------- withStarknet

console.log("The mainnet totals with Starknet in");
{
  const W7 = (v: number) => ({ d1: v, d7: v, d30: v, all: v });
  const dayRow = (d: string, v: number) => ({ day: d, deposits: v, transfers: v, cashouts: v, trades: v, activeWallets: v });
  const agg: CombinedMetrics = {
    deposits: 10,
    transfers: 20,
    cashouts: 5,
    trades: 2,
    memos: 3,
    depositors: 7,
    activeWallets: 9,
    heldUsd: 1_000,
    unpriced: [],
    firstActivity: NOW - 30 * DAY,
    lastActivity: NOW - 3 * 3_600,
    daily: days.map((d) => dayRow(d, 1)),
    sinceLaunch: launchDays.map((d) => dayRow(d, 1)),
    revenue: {
      fees: W7(4),
      owedUsd: 1,
      depositVolume: W7(100),
      cashoutVolume: W7(50),
      txs: W7(37),
      users: W7(9),
      daily: revenueDays.map((d) => ({ day: d, feesUsd: 1, depositUsd: 10, cashoutUsd: 5, txs: 2, wallets: 1 })),
      unpriced: ["EURC"],
      atToday: [],
    },
  };
  const both = metrics.withStarknet(agg, sn);
  ok(both.deposits === 13 && both.transfers === 21 && both.cashouts === 7 && both.trades === 2 && both.memos === 3, "counts add up; Starknet has no swaps or payment messages");
  ok(both.depositors === 9 && both.activeWallets === 12 && both.heldUsd === 1_000, "wallets add up; held is left as it was");
  ok(both.lastActivity === sn.lastActivity && both.firstActivity === agg.firstActivity, "first and last activity across both");
  const r = both.revenue!;
  ok(Math.abs(r.fees.all - 6.25) < 1e-9 && Math.abs(r.depositVolume.all - 130.75) < 1e-9 && Math.abs(r.cashoutVolume.all - 58) < 1e-9, "fees, money in and out add Starknet's");
  ok(r.txs.all === 43 && r.users.all === 9 + sn.users.all && r.unpriced?.join() === "EURC" && r.owedUsd === 1, "transactions and users add up; what waits in the vaults is the vaults'");
  const fees = r.daily.reduce((a, d) => a + d.feesUsd, 0);
  ok(Math.abs(fees - (30 + 2.25)) < 1e-9, "every day's fees have Starknet's in them");
  ok(agg.revenue!.fees.all === 4 && agg.deposits === 10, "the EVM totals themselves are untouched");
  const sol = { deposits: 1, transfers: 0, cashouts: 0, depositors: 1, activeWallets: 1, firstActivity: NOW, lastActivity: NOW, daily: [], sinceLaunch: [], users: W7(1), revenue: { ...sn.revenue, fees: W7(0), daily: [] } };
  ok(solana.withSideNetwork(agg, sol).revenue!.fees.all === 4, "a network with no fees (Solana) leaves the fees as they were");
}

// ---------------------------------------------------------------- reading the relay

console.log("Reading the relay");
type Call = { method: string; params: Record<string, unknown> };
type Listed = { tx: string; block: number };
function fakeChain(list: Listed[], receipts: Map<string, RpcReceipt>) {
  const calls: Call[] = [];
  const failOnce = new Set<string>();
  const tokens = new Set<string>();
  const rpc = (async (method: string, params: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === "starknet_getEvents") {
      const f = params.filter as { from_block: { block_number: number }; address: string; keys: string[][]; chunk_size: number; continuation_token?: string };
      assert.equal(BigInt(f.address), BigInt(STRK));
      assert.equal(BigInt(f.keys[0]![0]!), parse.SN_SELECTORS.transfer);
      // two STRK Transfers per transaction from the relay (the pool's fee and the gas), as on chain
      const events = list.filter((x) => x.block >= f.from_block.block_number && BigInt(f.keys[1]![0]!) === BigInt(RELAY)).flatMap((x) => [x, x]);
      if (f.continuation_token && !tokens.has(f.continuation_token)) throw new Error("starknet_getEvents: error 33");
      const start = f.continuation_token ? Number(f.continuation_token.split(":")[1]) : 0;
      const page = events.slice(start, start + f.chunk_size);
      const next = start + f.chunk_size < events.length ? `${f.from_block.block_number}:${start + f.chunk_size}` : undefined;
      if (next) tokens.add(next);
      return { events: page.map((x) => ({ transaction_hash: x.tx, block_number: x.block })), ...(next ? { continuation_token: next } : {}) };
    }
    if (method === "starknet_getTransactionReceipt") {
      const h = hex(params.transaction_hash as string);
      if (failOnce.has(h)) {
        failOnce.delete(h);
        throw new Error("starknet_getTransactionReceipt: HTTP 429");
      }
      const r = receipts.get(h);
      return r ? { ...r, block_number: list.find((x) => x.tx === h)?.block } : null;
    }
    if (method === "starknet_getBlockWithTxHashes") return { timestamp: NOW - 100_000 + (params.block_id as { block_number: number }).block_number - 18_900_000 };
    throw new Error(`unexpected ${method}`);
  }) as import("../src/lib/starknetPrivacy/metricsServer").SnRpc;
  return { rpc, calls, failOnce, tokens };
}
const openReceipt = () => receipt([poolEv(parse.SN_SELECTORS.viewingKeySet, [rnd(), rnd()], [rnd()])]);
{
  resetMemoryKv();
  server.resetStarknetMetrics();
  const list: Listed[] = [];
  const receipts = new Map<string, RpcReceipt>();
  const addTx = (b: number) => {
    const h = rnd();
    list.push({ tx: h, block: b });
    receipts.set(h, openReceipt());
    return h;
  };
  for (let i = 0; i < 5; i++) addTx(18_900_000 + i);
  const chain = fakeChain(list, receipts);
  chain.failOnce.add(list[0]!.tx);
  const s1 = await server.scanRelay(chain.rpc, RELAY, ctx);
  const got1 = chain.calls.filter((c) => c.method === "starknet_getTransactionReceipt").length;
  const from1 = (chain.calls.find((c) => c.method === "starknet_getEvents")!.params.filter as { from_block: { block_number: number } }).from_block.block_number;
  ok(from1 === server.MAINNET_FROM_BLOCK, "the first read lists from the relay's first block");
  ok(got1 === 5 && s1.txs.size === 4 && s1.pending.length === 1 && s1.pending[0]!.tx === list[0]!.tx, "each transaction asked for once, listed twice or not; one that could not be read waits");
  ok(s1.from === 18_900_004 && s1.token === null, "the next read starts at the newest block listed");
  chain.calls.length = 0;
  const newer = addTx(18_900_010);
  const s2 = await server.scanRelay(chain.rpc, RELAY, ctx);
  const asked = chain.calls.filter((c) => c.method === "starknet_getTransactionReceipt").map((c) => hex(c.params.transaction_hash as string));
  const from2 = (chain.calls.find((c) => c.method === "starknet_getEvents")!.params.filter as { from_block: { block_number: number } }).from_block.block_number;
  ok(from2 === 18_900_004, "it lists only from where the last read finished");
  ok(asked.length === 2 && asked.includes(newer) && asked.includes(list[0]!.tx), "and fetches only the new one and the one that waited");
  ok([...s2.txs.values()].filter((e) => e.k === "open").length === 6 && s2.pending.length === 0, "six accounts opened, nothing waiting");

  server.resetStarknetMetrics();
  chain.calls.length = 0;
  const s3 = await server.scanRelay(chain.rpc, RELAY, ctx);
  ok(s3.txs.size === 6 && chain.calls.filter((c) => c.method === "starknet_getTransactionReceipt").length === 0, "a fresh instance starts from what was kept, fetching nothing again");
  const [h] = await kv([["HGETALL", `gloam:starknet:relay:v1:${RELAY}:tx`]]);
  ok(Array.isArray(h) && h.length === 12, "every transaction read is kept once, by hash");
}
{
  // a long history: five pages of a thousand events a read, carried on with the node's token
  resetMemoryKv();
  server.resetStarknetMetrics();
  const list: Listed[] = [...Array(2_600).keys()].map((i) => ({ tx: hex(0x1000 + i), block: 18_900_000 + i }));
  const receipts = new Map(list.map((x) => [x.tx, openReceipt()] as const));
  const chain = fakeChain(list, receipts);
  const a = await server.scanRelay(chain.rpc, RELAY, ctx);
  ok(a.token !== null && a.from === server.MAINNET_FROM_BLOCK && a.txs.size + a.pending.length === 2_500, "the first read lists 5,000 events (2,500 transactions) and keeps the node's token");
  const b = await server.scanRelay(chain.rpc, RELAY, ctx);
  ok(b.token === null && b.from === 18_902_599 && b.txs.size + b.pending.length === 2_600, "the next read carries on from it to the end");
  // a token the node no longer knows: listed again from the block instead
  resetMemoryKv();
  server.resetStarknetMetrics();
  const chain2 = fakeChain(list.slice(0, 10), receipts);
  await kv([["SET", `gloam:starknet:relay:v1:${RELAY}:cursor`, JSON.stringify({ from: 18_900_000, token: "18900000:999999", pending: [] })]]);
  const c = await server.scanRelay(chain2.rpc, RELAY, ctx);
  ok(c.token === null && c.txs.size === 10, "a stale token is dropped and the blocks listed again");
}

// ---------------------------------------------------------------- the read

console.log("The whole read");
{
  resetMemoryKv();
  server.resetStarknetMetrics();
  const realFetch = globalThis.fetch;
  const listed = Object.entries(fixtures).map(([tx, f]) => ({ tx: hex(tx), block: f.block }));
  const byHash = new Map(Object.entries(fixtures).map(([tx, f]) => [hex(tx), f] as const));
  const hosts = new Set<string>();
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    hosts.add(new URL(String(url)).host);
    const body = JSON.parse(String(init?.body)) as { method: string; params: Record<string, unknown> };
    let result: unknown = null;
    if (body.method === "starknet_getEvents") {
      const f = body.params.filter as { from_block: { block_number: number } };
      result = { events: listed.filter((x) => x.block >= f.from_block.block_number).map((x) => ({ transaction_hash: x.tx, block_number: x.block })) };
    } else if (body.method === "starknet_getTransactionReceipt") result = byHash.get(hex(body.params.transaction_hash as string))?.receipt ?? null;
    else if (body.method === "starknet_getBlockWithTxHashes") {
      const b = (body.params.block_id as { block_number: number }).block_number;
      result = { timestamp: [...byHash.values()].find((f) => f.block === b)?.ts ?? 0 };
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  }) as typeof fetch;
  try {
    const got = (await server.readStarknetMetrics(days, revenueDays, launchDays))!;
    ok(got.error === null && got.accountsOpened === 4 && got.deposits === 0 && got.transfers === 0 && got.cashouts === 0, "the real history: four accounts opened, nothing added, paid or cashed out");
    ok(got.netInUsd === 0 && got.revenue.fees.all === 0 && got.relays[0] === RELAY && got.lastBlock === 18_886_119, "$0 in, $0 fees, read to the relay's newest block");
    ok([...hosts].join() === "starknet.example.test", "read from the server's Starknet node only");
    globalThis.fetch = (async () => new Response("down", { status: 503 })) as typeof fetch;
    server.resetStarknetMetrics();
    const down = (await server.readStarknetMetrics(days, revenueDays, launchDays))!;
    ok(down.error?.startsWith("Could not read Starknet") && down.accountsOpened === 4, "the node down: it says so and shows what was kept, never throws");
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ---------------------------------------------------------------- the page

console.log("The page");
{
  const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
  const charts = src("components/admin/AdminCharts.tsx");
  const overview = src("components/admin/tabs/Overview.tsx");
  const revenue = src("components/admin/tabs/Revenue.tsx");
  const side = src("components/admin/side.ts");
  const streams = src("components/admin/streams.tsx");
  const data = src("components/admin/data.ts");
  const onchain = src("lib/onchainMetrics.ts");
  ok(/export const STARKNET_ADMIN_ON = STARKNET_ENABLED && STARKNET_NETWORK === "mainnet";/.test(src("lib/starknetPrivacy/metrics.ts")), "read only with Starknet on, on mainnet");
  ok(/const starknetRead = STARKNET_ADMIN_ON\s*\?/.test(onchain) && /\.\.\.\(starknet \? \{ starknet \} : \{\}\)/.test(onchain), "the snapshot reads it beside the vaults and Solana");
  ok(/withStarknet\(sol, starknet\)/.test(side) && /starknet\?\.recent/.test(side) && /withSolana\(evmAgg, solana\)/.test(side), "the mainnet totals and the feed have Starknet in, after Solana");
  ok(/<SolanaCard key="solana"[^\n]*\n\s*\.\.\.\(starknet \? \[<StarknetCard key="starknet"/.test(charts), "Starknet's card sits right after Solana's, as in the network menu");
  ok(/\["Net in", money\(sn\.netInUsd\)/.test(charts) && !/\["In the vault", money\(sn/.test(charts), "the card says Net in, never In the vault");
  ok(/\["Fees earned", money\(sn\.revenue\.fees\.all\)/.test(charts), "fees earned are the relay's, as charged");
  ok(/r\.network === "starknet"\) return \{ where: starknetName, txUrl: snTxUrl\(r\.tx\) \}/.test(charts), "a feed row links its Starknet transaction");
  ok(/starknet=\{sn\}/.test(overview) && /starknetNote\(sn\)/.test(overview) && /starknetName=\{sn\?\.label\}/.test(overview), "the overview has its card, its notes and its feed rows");
  ok(/<SideTicks key="starknet" net=\{sn\} \/>/.test(streams), "the vault activity card has a Starknet row");
  ok(/relay fees`/.test(revenue) && /rev\.fees\.all - snFees\.all/.test(revenue), "revenue names Starknet's relay fees on their own and keeps the cash-out row the vaults'");
  ok(/STARKNET_ADMIN_NAME/.test(data), "the chains Gloam runs on name Starknet");
  const files = [
    "lib/starknetPrivacy/metrics.ts",
    "lib/starknetPrivacy/metricsParse.ts",
    "lib/starknetPrivacy/metricsServer.ts",
    "components/admin/AdminCharts.tsx",
    "components/admin/tabs/Overview.tsx",
    "components/admin/tabs/Revenue.tsx",
    "components/admin/streams.tsx",
    "components/admin/side.ts",
  ];
  ok(files.every((f) => !src(f).includes("—")), "no em dashes in what this added");
  ok(!/sender is hidden|recipient is hidden|hides who/i.test(charts + overview + src("lib/starknetPrivacy/metrics.ts")), "never says Starknet hides the sender or the recipient");
}

console.log(`\nselftest-starknet-metrics: ${pass} checks passed`);
