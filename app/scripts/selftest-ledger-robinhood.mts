/**
 * Self-test: the transparency ledger (components/transparency/ledger.ts) reads
 * Robinhood Chain within its RPC's log limits.
 *
 * Robinhood Chain's RPC takes up to 10,000,000 blocks for a log query with one
 * value in each position, but only 100,000 when a position holds several
 * ("narrow the block range, or send one value per position"). The ledger read
 * the vault's four events in one position over 500,000-block spans, so every
 * span was refused and split in half again and again: 7 refusals and 8 reads per
 * span. Read live on 10 Dec 2026, the post-quantum vault's 1,464,844 blocks took
 * 48 reads, 21 of them refused; the first vault's 40,000,000 blocks, which the
 * ledger reads too since the move, would take about 1,200. Now
 * (ONE_VALUE_PER_POSITION) a vault is read there by its address alone,
 * 10,000,000 blocks at a time, and its logs decoded in the app.
 *
 *  - Robinhood Chain mainnet, 42,000,000 blocks (with the post-quantum vaults
 *    on, both vaults): no read refused, one read per 10,000,000 blocks of each
 *    vault, by address alone; deposits, transfers, cash outs and memos counted,
 *    the vault's other events (WithdrawFee, DepositLimitSet) and other
 *    contracts' logs not; the recent rows newest first, with the token and
 *    amount of each deposit and cash out
 *  - a refresh after the head moves reads only the new blocks and counts
 *    nothing twice
 *  - Robinhood Chain testnet: a span with more than 10,000 logs is refused for
 *    that and split, never for its width, and every event is counted, a trade
 *    (SealedSwapped) included
 *  - Tempo mainnet keeps the one query with the four events
 *
 * The chains are stand-ins with each RPC's rules, refusals in Robinhood Chain's
 * own words. Nothing reaches a network. A refresh waits out viem's 4 second
 * cache of the block number, so the run takes about 10 seconds.
 *
 * Run from app/ (the post-quantum vaults off, then on, as production runs):
 *   ../mcp/node_modules/.bin/tsx scripts/selftest-ledger-robinhood.mts
 *   NEXT_PUBLIC_PQ_VAULTS=1 ../mcp/node_modules/.bin/tsx scripts/selftest-ledger-robinhood.mts
 */
import assert from "node:assert/strict";
import {
  encodeAbiParameters,
  encodeEventTopics,
  parseAbiItem,
  parseEther,
  parseUnits,
  toEventSelector,
  zeroAddress,
  type AbiEvent,
  type Address,
  type Hex,
} from "viem";
import { getNetwork, type NetworkKey } from "../src/lib/networks";

// ------------------------------------------------------------------ events

const SHIELDED = parseAbiItem(
  "event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)"
);
const TRANSFERRED = parseAbiItem("event Transferred(bytes32 indexed nullifier, bytes32[2] newCommitments)");
const UNSHIELDED = parseAbiItem(
  "event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)"
);
const SEALED_SWAPPED = parseAbiItem(
  "event SealedSwapped(bytes32 indexed nullifier, address indexed assetIn, address indexed assetOut, bytes32 newCommitmentOut, bytes32 newCommitmentChange)"
);
const WITHDRAW_FEE = parseAbiItem("event WithdrawFee(bytes32 indexed nullifier, address indexed asset, uint256 fee)");
const DEPOSIT_LIMIT_SET = parseAbiItem("event DepositLimitSet(address indexed asset, uint128 perDeposit, uint128 total)");
const PAYMENT_MEMO = parseAbiItem("event PaymentMemo(bytes32 indexed tag, bytes data)");
const ERC20_TRANSFER = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
const POOL_TOPICS = [SHIELDED, TRANSFERRED, UNSHIELDED, SEALED_SWAPPED].map((e) => toEventSelector(e));

const hex = (n: bigint | number) => `0x${BigInt(n).toString(16)}` as Hex;
const word = (n: bigint | number) => `0x${BigInt(n).toString(16).padStart(64, "0")}` as Hex;
const wallet = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const lc = (a: string) => a.toLowerCase();

type RawLog = {
  address: Address;
  blockNumber: Hex;
  blockHash: Hex;
  logIndex: Hex;
  transactionIndex: Hex;
  transactionHash: Hex;
  removed: false;
  topics: Hex[];
  data: Hex;
};

let txs = 0;
/** One log of `event` from `address` at `block`, encoded as a node returns it. */
function emit(address: Address, event: AbiEvent, args: Record<string, unknown>, block: bigint, logIndex = 0, tx?: Hex): RawLog {
  const plain = event.inputs.filter((i) => !i.indexed);
  return {
    address,
    blockNumber: hex(block),
    blockHash: word(block),
    logIndex: hex(logIndex),
    transactionIndex: "0x0",
    transactionHash: tx ?? word(++txs + 0xab000),
    removed: false,
    topics: encodeEventTopics({ abi: [event], args } as never) as Hex[],
    data: encodeAbiParameters(plain, plain.map((i) => args[i.name!])),
  };
}

// ------------------------------------------------------------------ the stand-in chains

type Read = { chainId: number; address: string; span: bigint; addressOnly: boolean; topic0: string[]; refused: string | null };
type Chain = { head: bigint; logs: RawLog[]; rules: "robinhood" | "tempo" };
const chains = new Map<number, Chain>();
const reads: Read[] = [];
const URLS: Record<string, number> = {
  "https://rpc.mainnet.chain.robinhood.com": 4663,
  "https://rpc.testnet.chain.robinhood.com": 46630,
  "https://rpc.tempo.xyz": 4217,
};

type Filter = { address?: Address | Address[]; topics?: (Hex | Hex[] | null)[]; fromBlock: Hex; toBlock: Hex };

/** The chain's answer to one eth_getLogs, or its refusal in its own words. */
function getLogs(chainId: number, chain: Chain, f: Filter): { result: RawLog[] } | { error: { code: number; message: string } } {
  const from = BigInt(f.fromBlock);
  const to = BigInt(f.toBlock);
  const span = to - from + 1n;
  const addrs = (Array.isArray(f.address) ? f.address : f.address ? [f.address] : []).map(lc);
  const topics = f.topics ?? [];
  const several = addrs.length > 1 || topics.some((t) => Array.isArray(t) && t.length > 1);
  const read: Read = {
    chainId,
    address: addrs.join(),
    span,
    addressOnly: topics.every((t) => t === null),
    topic0: (Array.isArray(topics[0]) ? topics[0] : topics[0] ? [topics[0]] : []).map(lc),
    refused: null,
  };
  reads.push(read);
  const refuse = (code: number, message: string) => {
    read.refused = message;
    return { error: { code, message } };
  };
  if (chain.rules === "robinhood") {
    const most = several ? 100_000n : 10_000_000n;
    if (span > most) {
      return refuse(
        -32602,
        `query spans ${span} blocks (${from} to ${to}), but only ${most} are allowed for this request; narrow the block range${several ? ", or send one value per position" : ""}`
      );
    }
  } else if (span > 100_000n) {
    return refuse(-32602, `query exceeds max block range 100000`);
  }
  const matched = chain.logs.filter((l) => {
    const b = BigInt(l.blockNumber);
    if (b < from || b > to) return false;
    if (addrs.length && !addrs.includes(lc(l.address))) return false;
    return topics.every((t, i) => t === null || (Array.isArray(t) ? t : [t]).some((one) => lc(one) === lc(l.topics[i] ?? "")));
  });
  if (chain.rules === "robinhood" && matched.length > 10_000) return refuse(-32000, "logs matched by query exceeds limit of 10000");
  return { result: matched };
}

type Rpc = { id: number; method: string; params: unknown[] };
globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const chainId = URLS[String(url).replace(/\/$/, "")];
  if (!chainId) throw new Error(`selftest-ledger-robinhood: no network calls allowed (${String(url)})`);
  const chain = chains.get(chainId)!;
  const body = JSON.parse(String(init?.body)) as Rpc | Rpc[];
  await new Promise((r) => setTimeout(r, 20));
  const one = (q: Rpc) => {
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id: q.id, result });
    switch (q.method) {
      case "eth_chainId":
        return ok(hex(chainId));
      case "eth_blockNumber":
        return ok(hex(chain.head));
      case "eth_getLogs":
        return { jsonrpc: "2.0", id: q.id, ...getLogs(chainId, chain, q.params[0] as Filter) };
      case "eth_call":
        return ok(word(0));
      case "eth_getBalance":
        return ok("0x0");
      case "eth_getBlockByNumber": {
        const n = BigInt(q.params[0] as Hex);
        return ok({
          number: hex(n),
          timestamp: hex(1_760_000_000n + n / 10n),
          hash: word(n),
          parentHash: word(n - 1n),
          transactions: [],
          logsBloom: `0x${"0".repeat(512)}`,
          gasLimit: "0x0",
          gasUsed: "0x0",
          baseFeePerGas: "0x0",
          miner: zeroAddress,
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
    }
    return { jsonrpc: "2.0", id: q.id, error: { code: -32601, message: `not stubbed: ${q.method}` } };
  };
  const out = Array.isArray(body) ? body.map(one) : one(body);
  return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const { loadLedger } = await import("../src/components/transparency/ledger");

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

/** viem keeps the block number for 4 seconds; a new head needs a fresh read. */
const newHead = async (chain: Chain, h: bigint) => {
  await new Promise((r) => setTimeout(r, 4_200));
  chain.head = h;
};

const vaultReads = (chainId: number, vault: string) => reads.filter((r) => r.chainId === chainId && r.address === lc(vault));
const refusedFor = (chainId: number) => reads.filter((r) => r.chainId === chainId && r.refused);
const describe = (rs: Read[]) => rs.map((r) => `${r.span} blocks: "${r.refused}"`).join("; ");

const ME = wallet(0xbeef);
const SOMEONE = wallet(0xdead);
const LAG = 20n;

// ------------------------------------------------------------------ Robinhood Chain mainnet

const RH = getNetwork("robinhood-mainnet");
assert.ok(RH.chainId === 4663 && RH.pool && RH.deployBlock != null && RH.payMemo, "Robinhood Chain mainnet has a vault and a memo board");
// With the post-quantum vaults on, the network's vault is the new one, and the
// ledger reads the first one too, from its own deploy block (mergeParts).
const OLD = RH.legacyVault ?? null;
const POOL = RH.pool;
const POOL_FROM = RH.deployBlock;
const FIRST = OLD?.deployBlock ?? POOL_FROM;
const VAULTS: [Address, bigint][] = OLD ? [[POOL, POOL_FROM], [OLD.pool, OLD.deployBlock]] : [[POOL, POOL_FROM]];
/** The vault that was in use at a block. */
const vaultAt = (block: bigint) => (OLD && block < POOL_FROM ? OLD.pool : POOL);
const MEMO = RH.payMemo.address;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const SPAN = 10_000_000n;
const at = (b: bigint) => FIRST + b;
// 42,000,001 blocks from the first vault's deploy block: past the move, where there was one
let tip = at(42_000_000n);
assert.ok(!OLD || (POOL_FROM > FIRST && POOL_FROM < tip), "the move falls inside the blocks read");
const rh: Chain = { head: tip + LAG, rules: "robinhood", logs: [] };
chains.set(4663, rh);
const NULLIFIER = word(0x5eed);
const cashoutTx = word(0xca5e);
rh.logs.push(
  // the owner setting a deposit limit: a vault event the ledger does not count
  emit(vaultAt(at(5n)), DEPOSIT_LIMIT_SET, { asset: USDG, perDeposit: 50_000n * 10n ** 6n, total: 2_500_000n * 10n ** 6n }, at(5n)),
  // 25 USDG added
  emit(vaultAt(at(10n)), SHIELDED, { commitment: word(1), asset: USDG, amount: parseUnits("25", 6), leafIndex: 0n, from: ME }, at(10n), 1),
  // USDG moving between wallets: another contract's log
  emit(USDG, ERC20_TRANSFER, { from: ME, to: SOMEONE, value: parseUnits("3", 6) }, at(11n)),
  // a private transfer, in the second span
  emit(vaultAt(at(12_000_000n)), TRANSFERRED, { nullifier: word(2), newCommitments: [word(3), word(4)] }, at(12_000_000n), 2),
  // 0.05 ETH cashed out, with its fee event in the same transaction
  emit(vaultAt(at(24_000_000n)), UNSHIELDED, { nullifier: NULLIFIER, asset: zeroAddress, to: SOMEONE, amount: parseEther("0.05") }, at(24_000_000n), 3, cashoutTx),
  emit(vaultAt(at(24_000_000n)), WITHDRAW_FEE, { nullifier: NULLIFIER, asset: zeroAddress, fee: parseEther("0.00025") }, at(24_000_000n), 4, cashoutTx),
  // 0.1 ETH added, in the third span
  emit(vaultAt(at(24_500_000n)), SHIELDED, { commitment: word(5), asset: zeroAddress, amount: parseEther("0.1"), leafIndex: 1n, from: SOMEONE }, at(24_500_000n)),
  // a payment message on the memo board
  emit(MEMO, PAYMENT_MEMO, { tag: word(6), data: "0x1234" }, at(20_000_000n)),
  // a private transfer near the head (in the new vault, where there is one)
  emit(vaultAt(at(41_500_000n)), TRANSFERRED, { nullifier: word(7), newCommitments: [word(8), word(9)] }, at(41_500_000n))
);

await test(`Robinhood Chain mainnet${OLD ? ", both vaults" : ""}: every read is by address alone, 10,000,000 blocks at most, none refused`, async () => {
  const l = await loadLedger("robinhood-mainnet", { force: true });
  const refused = refusedFor(4663);
  assert.equal(refused.length, 0, `no read is one Robinhood Chain refuses (refused ${refused.length}: ${describe(refused.slice(0, 2))})`);
  for (const [vault, from] of VAULTS) {
    const made = vaultReads(4663, vault);
    const want = (tip - from + SPAN) / SPAN;
    assert.equal(BigInt(made.length), want, `${tip - from + 1n} blocks of ${vault} are ${want} reads (made ${made.length})`);
    assert.ok(made.every((r) => r.addressOnly), "each vault read carries its address alone");
    assert.ok(made.every((r) => r.span <= SPAN), "no read is wider than the node takes");
  }
  assert.ok(vaultReads(4663, MEMO).every((r) => r.addressOnly), "the memo board is read by its address alone too");

  assert.deepEqual(
    l.counts,
    { deposits: 2, transfers: 2, cashouts: 1, trades: 0, memos: 1 },
    "the vault's four events and the memo counted; the fee, the deposit limit and other contracts' logs not"
  );
  assert.equal(BigInt(l.scannedTo), tip, "read to the head, less the lag");
  assert.equal(l.incomplete, undefined, "nothing left to read");
  assert.deepEqual(
    l.recent.map((e) => [e.kind, e.block, e.asset ? lc(e.asset) : null, e.amount ?? null]),
    [
      ["transfer", String(at(41_500_000n)), null, null],
      ["deposit", String(at(24_500_000n)), zeroAddress, parseEther("0.1").toString()],
      ["cashout", String(at(24_000_000n)), zeroAddress, parseEther("0.05").toString()],
      ["transfer", String(at(12_000_000n)), null, null],
      ["deposit", String(at(10n)), lc(USDG), parseUnits("25", 6).toString()],
    ],
    "the recent rows, newest first, with each deposit's and cash out's token and amount"
  );
  assert.equal(l.recent[2]!.tx, cashoutTx);
  assert.ok(l.recent.every((e) => e.ts > 0), "each row has its time");
});

await test("a refresh reads only the new blocks and counts nothing twice", async () => {
  reads.length = 0;
  const last = tip;
  rh.logs.push(emit(POOL, TRANSFERRED, { nullifier: word(10), newCommitments: [word(11), word(12)] }, at(43_000_000n)));
  tip = at(45_000_000n);
  await newHead(rh, tip + LAG);
  const l = await loadLedger("robinhood-mainnet", { force: true });
  assert.equal(refusedFor(4663).length, 0, "nothing refused");
  for (const [vault] of VAULTS) {
    const made = vaultReads(4663, vault);
    assert.equal(made.length, 1, `the 3,000,000 new blocks are one read of ${vault}`);
    assert.equal(made[0]!.span, tip - last, "from where the last pass stopped to the head");
  }
  assert.deepEqual(l.counts, { deposits: 2, transfers: 3, cashouts: 1, trades: 0, memos: 1 }, "only the new transfer added");
  assert.equal(l.recent[0]!.block, String(at(43_000_000n)));
  assert.equal(l.recent.length, 6);
});

// ------------------------------------------------------------------ Robinhood Chain testnet

const TN = getNetwork("robinhood");
assert.ok(TN.chainId === 46630 && TN.pool && TN.deployBlock != null, "Robinhood Chain testnet has a vault");
assert.ok(!TN.legacyVault, "one vault on the testnet");
const TN_VAULT = TN.pool;
const TD = TN.deployBlock;
const tn: Chain = { head: TD + 12_000_000n + LAG, rules: "robinhood", logs: [] };
chains.set(46630, tn);
const BUSY = 10_050;
for (let i = 0; i < BUSY; i++) {
  // 10,050 private transfers in the first 2,000,000 blocks: more than one read may match
  tn.logs.push(emit(TN_VAULT, TRANSFERRED, { nullifier: word(0x100000 + i), newCommitments: [word(i), word(i + 1)] }, TD + 1n + BigInt(i) * 199n));
}
tn.logs.push(
  emit(TN_VAULT, SHIELDED, { commitment: word(0xa1), asset: zeroAddress, amount: parseEther("1"), leafIndex: 0n, from: ME }, TD + 3_000_000n),
  emit(TN_VAULT, SEALED_SWAPPED, { nullifier: word(0xa2), assetIn: zeroAddress, assetOut: wallet(0x5701), newCommitmentOut: word(0xa3), newCommitmentChange: word(0xa4) }, TD + 11_000_000n),
  emit(TN_VAULT, UNSHIELDED, { nullifier: word(0xa5), asset: zeroAddress, to: ME, amount: parseEther("0.5") }, TD + 11_500_000n)
);

await test("Robinhood Chain testnet: a span with more than 10,000 logs splits, never for its width, and every event is counted", async () => {
  const l = await loadLedger("robinhood", { force: true });
  const refused = refusedFor(46630);
  assert.ok(refused.length > 0, "the busy span is refused for its logs");
  assert.ok(
    refused.every((r) => r.refused === "logs matched by query exceeds limit of 10000"),
    `refused only for the number of logs, never for the span (${describe(refused)})`
  );
  assert.ok(vaultReads(46630, TN_VAULT).every((r) => r.addressOnly), "each vault read carries its address alone");
  assert.deepEqual(
    l.counts,
    { deposits: 1, transfers: BUSY, cashouts: 1, trades: 1, memos: 0 },
    "every transfer counted once, and the trade"
  );
  assert.equal(BigInt(l.scannedTo), TD + 12_000_000n);
  assert.equal(l.incomplete, undefined);
  assert.deepEqual(
    l.recent.slice(0, 3).map((e) => e.kind),
    ["cashout", "trade", "deposit"],
    "the newest rows first"
  );
});

// ------------------------------------------------------------------ another chain

const TEMPO = getNetwork("tempo-mainnet" as NetworkKey);
assert.ok(TEMPO.chainId === 4217 && TEMPO.pool && TEMPO.deployBlock != null, "Tempo mainnet has a vault");
const TEMPO_POOL = TEMPO.pool;
const TEMPO_VAULTS = [TEMPO_POOL, ...(TEMPO.legacyVault ? [TEMPO.legacyVault.pool] : [])].map(lc);
const tempo: Chain = { head: TEMPO.deployBlock + 250_000n + 2n, rules: "tempo", logs: [] };
chains.set(4217, tempo);
tempo.logs.push(
  emit(TEMPO.pool, SHIELDED, { commitment: word(0xb1), asset: wallet(0x20c0), amount: 5_000_000n, leafIndex: 0n, from: ME }, TEMPO.deployBlock + 100n)
);

await test("Tempo mainnet keeps the one query with the vault's four events", async () => {
  const l = await loadLedger("tempo-mainnet" as NetworkKey, { force: true });
  assert.equal(refusedFor(4217).length, 0, "nothing refused");
  assert.equal(vaultReads(4217, TEMPO_POOL).length, 3, "250,001 blocks in 100,000-block reads");
  const four = POOL_TOPICS.map(lc).sort().join();
  const made = reads.filter((r) => r.chainId === 4217 && TEMPO_VAULTS.includes(r.address));
  assert.ok(
    made.length >= 3 && made.every((r) => !r.addressOnly && [...r.topic0].sort().join() === four),
    "each vault read names the four events in one position"
  );
  assert.equal(l.counts.deposits, 1);
});

console.log(`ledger-robinhood: ${passed} passed`);
