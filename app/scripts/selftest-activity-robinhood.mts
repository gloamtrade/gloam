/**
 * Self-test: the Public activity card reads Robinhood Chain mainnet within the
 * chain's log limits, and a network that moved to a new vault keeps the
 * wallet's history from before the move.
 *
 * On 10 Dec 2026 the card on Robinhood Chain said "Could not read your history
 * from Robinhood Chain" on every try. Its RPC takes millions of blocks for a
 * query with one value in each position, but only 100,000 when a position holds
 * several ("narrow the block range, or send one value per position"), and the
 * card read the vault's three events in one query over a 4,000,000-block span.
 * The refusal split that span in half again and again, one read after another
 * (63 to 127 reads for one span), so nothing came back before the card's time
 * limit. Now (lib/walletActivity) each token, each vault and each event is its
 * own query there, narrowed to the wallet, and nothing is refused. A refusal
 * whose block numbers held "429" (133429067) was read as a rate limit, waited
 * and failed instead of splitting (lib/logRange); now only 429 as a word is one.
 *
 * With the post-quantum vaults on (lib/pqVaults), the network's deployBlock is
 * the new vault's, and the list stopped there: transfers from before the move
 * were gone and the card called the list complete. The list now reaches back to
 * the old vault's deploy block, and reads the old vault's ETH deposits and cash
 * outs too. The BNB Chain proxy (lib/rpcProxyServer) takes a log read of the old
 * vault, which that read sends it for older blocks.
 *
 * The chain is a stand-in with Robinhood Chain's rules: a query with several
 * values in one position over more than 100,000 blocks is refused with the
 * chain's own message, any query over 10,000,000 blocks too, and each read takes
 * 60 ms. Nothing reaches a network.
 *
 * Run from app/ (the post-quantum vaults on, then off):
 *   ../mcp/node_modules/.bin/tsx scripts/selftest-activity-robinhood.mts
 *   GLOAM_SELFTEST_PQ=off ../mcp/node_modules/.bin/tsx scripts/selftest-activity-robinhood.mts
 */
import assert from "node:assert/strict";
import "./browser-shim.mjs";
import { parseEther, parseUnits, zeroAddress, type Address, type Hex } from "viem";

const PQ = process.env.GLOAM_SELFTEST_PQ !== "off";
process.env.NEXT_PUBLIC_PQ_VAULTS = PQ ? "1" : "0";
// BNB Chain on, for the proxy check at the end
process.env.NEXT_PUBLIC_BNB_ENABLED = "1";
process.env.NEXT_PUBLIC_BNB_LIVE_SINCE = "19 November 2026";

globalThis.fetch = (async (url: unknown) => {
  throw new Error(`selftest-activity-robinhood: no network calls allowed (${String(url)})`);
}) as typeof fetch;

const { getNetwork } = await import("../src/lib/networks");
const { pqTable } = await import("../src/lib/pqVaults");
const { shieldTokensFor } = await import("../src/lib/tokens");
const { activityFloor, activityHeadLag, activityVaults, readWalletActivity, widenWalletActivity } = await import("../src/lib/walletActivity");

let checks = 0;
const ok = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  checks++;
};

const KEY = "robinhood-mainnet" as const;
const NET = getNetwork(KEY);
ok(NET.chainId === 4663 && NET.pool && NET.deployBlock != null, "Robinhood Chain mainnet has a vault");
const NEW = NET.pool! as Address;
const OLD = (NET.legacyVault?.pool ?? NET.pool!) as Address;
const OLD_DEPLOY = NET.legacyVault?.deployBlock ?? NET.deployBlock!;
if (PQ) {
  ok(NET.legacyVault && lc(NEW) !== lc(OLD) && NET.deployBlock! > OLD_DEPLOY, "with the switch on, the network moved: a new vault, the old one kept");
} else {
  ok(!NET.legacyVault, "with the switch off, one vault");
}
ok(activityFloor(NET) === OLD_DEPLOY, "the list reaches back to the first vault's deploy block");
ok(
  activityVaults(NET).map(lc).join() === [...new Set([lc(NEW), lc(OLD)])].join(),
  "the card reads the ETH deposits and cash outs of the network's vault and the one it moved from"
);

function lc(a: string) {
  return a.toLowerCase();
}
const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const wallet = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const ME = wallet(0xbeef);
const SOMEONE = wallet(0xdead);

// The stand-in makes 864,000 blocks a day (block n at second n / 10), about Robinhood Chain's pace.
const DAY = 864_000n;
// the head two days after the new vault went live, as on 10 Dec 2026 (the same head with the switch off)
const MOVED_AT = BigInt(pqTable()[NET.chainId]!.deployBlock!);
const HEAD = MOVED_AT + 2n * DAY;
const TOP = HEAD - activityHeadLag(NET.chainId);
const WINDOW_START = TOP - 7n * DAY + 1n;
ok(WINDOW_START < MOVED_AT && WINDOW_START > OLD_DEPLOY, "the first week reaches past the move, not to the first vault");

const tokens = shieldTokensFor(NET.chainId);
const USDG = tokens.find((t) => t.symbol === "USDG")!;
const GLOAM = tokens.find((t) => t.symbol === "GLOAM")!;
ok(USDG && GLOAM && tokens.length > 1, "Robinhood Chain lists several tokens");

type FakeLog = { event: string; address: Address; blockNumber: bigint; transactionHash: Hex; logIndex: number; args: Record<string, unknown> };
const NULLIFIER = `0x${"ab".repeat(32)}` as Hex;
const back = (blocks: bigint) => HEAD - blocks;
const LOGS: FakeLog[] = [
  // half a day ago: 0.05 ETH cashed out of the new vault to the wallet, the vault keeping its fee
  { event: "Unshielded", address: NEW, blockNumber: back(DAY / 2n), transactionHash: tx(1), logIndex: 4, args: { nullifier: NULLIFIER, asset: zeroAddress, to: ME, amount: parseEther("0.05") } },
  { event: "WithdrawFee", address: NEW, blockNumber: back(DAY / 2n), transactionHash: tx(1), logIndex: 5, args: { nullifier: NULLIFIER, asset: zeroAddress, fee: parseEther("0.00025") } },
  // a day ago: 10 USDG sent
  { event: "Transfer", address: USDG.address as Address, blockNumber: back(DAY), transactionHash: tx(2), logIndex: 0, args: { from: ME, to: SOMEONE, value: parseUnits("10", 6) } },
  // someone else's ETH deposit: not this wallet's
  { event: "Shielded", address: NEW, blockNumber: back(DAY + 5n), transactionHash: tx(3), logIndex: 1, args: { commitment: tx(30), asset: zeroAddress, amount: parseEther("7"), leafIndex: 9n, from: SOMEONE } },
  // three days ago, before the move: 0.1 ETH added to the old vault
  { event: "Shielded", address: OLD, blockNumber: back(3n * DAY), transactionHash: tx(4), logIndex: 2, args: { commitment: tx(40), asset: zeroAddress, amount: parseEther("0.1"), leafIndex: 3n, from: ME } },
  // four days ago, before the move: 25 USDG received
  { event: "Transfer", address: USDG.address as Address, blockNumber: back(4n * DAY), transactionHash: tx(5), logIndex: 0, args: { from: SOMEONE, to: ME, value: parseUnits("25", 6) } },
  // ten days ago, outside the first week: 1,000 GLOAM received (Show older)
  { event: "Transfer", address: GLOAM.address as Address, blockNumber: back(10n * DAY), transactionHash: tx(6), logIndex: 0, args: { from: SOMEONE, to: ME, value: parseUnits("1000", 18) } },
];

type Q = { address: Address | Address[]; event?: { name: string }; events?: readonly { name: string }[]; args?: Record<string, unknown>; fromBlock: bigint; toBlock: bigint };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const refusals: string[] = [];
let reads = 0;

/** Robinhood Chain's limits, in its own words. */
function refuse(q: Q): string | null {
  const span = q.toBlock - q.fromBlock + 1n;
  const several =
    (Array.isArray(q.address) && q.address.length > 1) ||
    (q.events?.length ?? 1) > 1 ||
    Object.values(q.args ?? {}).some((v) => Array.isArray(v) && v.length > 1);
  const most = several ? 100_000n : 10_000_000n;
  if (span <= most) return null;
  return `query spans ${span} blocks (${q.fromBlock} to ${q.toBlock}), but only ${most} are allowed for this request; narrow the block range${several ? ", or send one value per position" : ""}`;
}

const client = {
  getBlockNumber: async () => HEAD,
  getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ number: blockNumber, timestamp: blockNumber / 10n }),
  getLogs: async (q: Q) => {
    reads++;
    await sleep(60);
    const refused = refuse(q);
    if (refused) {
      refusals.push(refused);
      throw new Error(refused);
    }
    const addrs = (Array.isArray(q.address) ? q.address : [q.address]).map(lc);
    const names = q.events ? q.events.map((e) => e.name) : [q.event!.name];
    return LOGS.filter(
      (l) =>
        names.includes(l.event) &&
        addrs.includes(lc(l.address)) &&
        l.blockNumber >= q.fromBlock &&
        l.blockNumber <= q.toBlock &&
        Object.entries(q.args ?? {}).every(([k, v]) =>
          (Array.isArray(v) ? v : [v]).some((one) => lc(String(l.args[k])) === lc(String(one)))
        )
    ).map((l) => ({ ...l, eventName: l.event }));
  },
} as never;

// ------------------------------------------------------------------ the first read

const PASS_MS = 3_000;
const t0 = Date.now();
let first: Awaited<ReturnType<typeof readWalletActivity>>;
try {
  first = await readWalletActivity(KEY, ME, client, { passMs: PASS_MS });
} catch (e) {
  assert.fail(
    `the first read failed (${(e as Error).message}) after ${Date.now() - t0} ms, ${reads} reads, ${refusals.length} refused by the chain` +
      (refusals[0] ? `: "${refusals[0]}"` : "")
  );
}
ok(refusals.length === 0, `no read is one Robinhood Chain refuses (refused: ${refusals.length}${refusals[0] ? `, first: "${refusals[0]}"` : ""})`);
ok(first.scope && !first.scope.reading && !first.scope.stalled && first.scope.progress === 1, "the whole week is read within the card's time limit");
ok(first.scope?.days === 7 && first.scope.complete === false, "a week back is not everything: the list offers Show older, never says it is complete");

const row = (t: (typeof first.txs)[number]) => [t.token?.symbol, t.valueWei, lc(t.from) === lc(ME) ? "out" : "in", lc(t.from) === lc(ME) ? lc(t.to) : lc(t.from)];
assert.deepEqual(
  first.txs.map(row),
  [
    ["ETH", parseEther("0.04975").toString(), "in", lc(NEW)], // cashed out of the new vault, net of the fee
    ["USDG", parseUnits("10", 6).toString(), "out", lc(SOMEONE)],
    ["ETH", parseEther("0.1").toString(), "out", lc(OLD)], // added to the old vault, before the move
    ["USDG", parseUnits("25", 6).toString(), "in", lc(SOMEONE)], // received before the move
  ],
  "the week's activity, newest first, from before and after the move"
);
checks++;
ok(!first.txs.some((t) => t.valueWei === parseEther("7").toString()), "another wallet's deposit is not this wallet's activity");

// ------------------------------------------------------------------ Show older

ok(widenWalletActivity(KEY, ME), "Show older reaches another week back");
refusals.length = 0;
const older = await readWalletActivity(KEY, ME, client, { passMs: PASS_MS });
ok(refusals.length === 0, "Show older reads within the chain's limits too");
ok(older.txs[older.txs.length - 1]?.token?.symbol === "GLOAM" && older.txs.length === first.txs.length + 1, "the older week adds the GLOAM received ten days ago");
ok(older.scope?.days === 14 && older.scope.complete === false && !older.scope.reading, "two weeks read, still not everything");

// ------------------------------------------------------------------ a refusal is not a rate limit

// Robinhood Chain's refusal names its blocks, and "429" inside one (133429067) read as
// a rate limit: the span was not split but asked again twice, after 1.5 s and 3 s, then failed.
{
  const { getLogsSafe, isRangeError, isRateLimit } = await import("../src/lib/logRange");
  const named = new Error("query spans 107999 blocks (133321069 to 133429067), but only 100000 are allowed for this request; narrow the block range, or send one value per position");
  ok(!isRateLimit(named) && isRangeError(named), "a range refusal that names block 133429067 is a range error, not a rate limit");
  ok(isRateLimit(new Error("HTTP request failed. Status: 429")) && isRateLimit(new Error("Too Many Requests")) && isRateLimit({ status: 429 }), "a real rate limit still is one");
  const asked: [bigint, bigint][] = [];
  const t = Date.now();
  const got = await getLogsSafe(
    async (a, b) => {
      asked.push([a, b]);
      if (b - a + 1n > 100_000n) throw new Error(`query spans ${b - a + 1n} blocks (${a} to ${b}), but only 100000 are allowed for this request; narrow the block range`);
      return [a];
    },
    133_321_069n,
    133_429_067n
  );
  ok(got.length === 2 && asked.length === 3 && Date.now() - t < 1_000, "getLogsSafe splits that refusal at once, no waits");
}

// ------------------------------------------------------------------ the BNB Chain proxy

if (PQ) {
  const bnb = getNetwork("bnb-mainnet");
  ok(bnb.legacyVault && bnb.pool, "BNB Chain moved to a new vault too");
  const { checkCall } = await import("../src/lib/rpcProxyServer");
  const hex = (n: bigint) => `0x${n.toString(16)}`;
  const from = bnb.deployBlock!;
  const read = (address: string | string[]) =>
    checkCall({ jsonrpc: "2.0", id: 1, method: "eth_getLogs", params: [{ address, fromBlock: hex(from), toBlock: hex(from + bnb.logRange - 1n) }] }, bnb);
  const refusedBy = (r: ReturnType<typeof read>) => ("reply" in r ? (r.reply.error?.message ?? "refused") : null);
  ok(refusedBy(read([bnb.pool!, bnb.legacyVault!.pool])) === null, "proxy: the vault and the one it moved from, in one log read (a wallet's ETH and BNB history)");
  ok(refusedBy(read(bnb.legacyVault!.pool)) === null, "proxy: the old vault alone");
  ok(/only the Gloam vault/.test(refusedBy(read([bnb.pool!, `0x${"12".repeat(20)}`])) ?? ""), "proxy: any other contract is still refused");
}

console.log(`selftest-activity-robinhood (post-quantum vaults ${PQ ? "on" : "off"}): ${checks} checks passed`);
