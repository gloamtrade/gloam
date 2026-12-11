/**
 * Self-test: a partner's Transactions CSV, what the Gloam relay sent with its keys
 * (lib/partnerSent, GET /api/partners/export?type=relay).
 *
 *  - the relay notes every payment, cash out and swap it sends with a key (lib/partnerRelay),
 *    with the vault it went to, and a note that fails never fails the send
 *  - each row's status, block, vault and fee come from its receipt: the fee is the
 *    vault's own WithdrawFee log in the cash out's asset, on the network's new vault or
 *    the old one a move left behind; a payment pays none and shows no token or amount
 *  - a receipt not found leaves the row pending, and is read again next time; one read
 *    is kept and never read again
 *  - reverted sends are left out unless asked for
 *  - one partner, one tier, one range: another partner's sends, testnet sends and sends
 *    outside the month never show
 *  - sends from before the ledger come from the partner's counted activity sent with a
 *    key; a link's or a deposit never does, and nothing shows twice
 *  - the file: one row per transaction, exact amounts in whole tokens
 *  - the range a download asks for (month, from and to, this month by default)
 *  - the routes: the partner's own rows only, a session needed; the admin file is one partner's
 *
 * The partner store is the in-process one and every receipt is a fake: nothing reaches any host.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-partner-sent.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { encodeAbiParameters, encodeEventTopics, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const stubs: Record<string, string> = {
  "server-only": fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url)),
  "next/headers": fileURLToPath(new URL("./next-headers-stub.cjs", import.meta.url)),
};
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolveFilename = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return stubs[req] ?? resolveFilename.call(this, req, ...rest);
};

process.env.GLOAM_PARTNERS_STORE = "memory";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.GLOAM_API_KEY_PEPPER;
delete process.env.GLOAM_PARTNER_SESSION_SECRET;
const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "test";
env.ADMIN_ACCESS_CODE = "a-long-random-admin-code-for-the-sent-selftest";

const { resetMemoryKv } = await import("../src/lib/partnersKv");
const P = await import("../src/lib/partners");
const S = await import("../src/lib/partnerSent");
const { VAULT_EVENTS } = await import("../src/lib/partnerVerify");
const { relayForPartner, partnerRelayDeps } = await import("../src/lib/partnerRelay");
const { getNetwork } = await import("../src/lib/networks");
const { createSession, SESSION_COOKIE } = await import("../src/lib/partnersAuth");
const { createAdminSession, ADMIN_COOKIE } = await import("../src/lib/adminAuth");
const { GET: exportGet } = await import("../src/app/api/partners/export/route");
const { GET: adminExportGet } = await import("../src/app/api/partners/admin/export/route");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

resetMemoryKv();

const RH = getNetwork("robinhood-mainnet");
const RH_TEST = getNetwork("robinhood");
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const NEW_VAULT = (RH.pool ?? "0x39e28cde55cab798874746ac52cb4b5cc99a0194").toLowerCase();
const OLD_VAULT = "0x1111111111111111111111111111111111111111";
const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const DEC_1 = Date.UTC(2026, 11, 1);
const at = (day: number, hour = 12) => Date.UTC(2026, 11, day, hour);
const wallet = () => privateKeyToAccount(generatePrivateKey()).address;

const ev = (name: string) => VAULT_EVENTS.find((e) => e.name === name)!;
function withdrawFee(vault: string, nullifier: Hex, asset: Address, fee: bigint) {
  return {
    address: vault,
    topics: encodeEventTopics({ abi: [ev("WithdrawFee")], eventName: "WithdrawFee", args: { nullifier, asset } }) as string[],
    data: encodeAbiParameters([{ type: "uint256" }], [fee]),
  };
}
function unshielded(vault: string, nullifier: Hex, asset: Address, amount: bigint) {
  const e = ev("Unshielded");
  const indexed = e.inputs.filter((i) => "indexed" in i && i.indexed).map((i) => i.name);
  const args: Record<string, unknown> = { nullifier, asset, to: "0x2222222222222222222222222222222222222222", amount };
  return {
    address: vault,
    topics: encodeEventTopics({ abi: [e], eventName: "Unshielded", args: Object.fromEntries(indexed.map((n) => [n, args[n]])) as never }) as string[],
    data: encodeAbiParameters(
      e.inputs.filter((i) => !("indexed" in i && i.indexed)),
      e.inputs.filter((i) => !("indexed" in i && i.indexed)).map((i) => args[i.name]) as never
    ),
  };
}
const transferred = (vault: string) => ({ address: vault, topics: [`0x${"ab".repeat(32)}`], data: "0x" });

type Receipt = import("../src/lib/partnerSent").SentReceipt;
function chain(receipts: Record<string, Receipt | null>) {
  const asked: string[] = [];
  const deps: import("../src/lib/partnerSent").SentDeps = {
    receipt: async (_chainId, hash) => {
      asked.push(hash);
      return receipts[hash.toLowerCase()] ?? null;
    },
    vaults: (chainId) => (chainId === RH.chainId ? [NEW_VAULT, OLD_VAULT] : []),
    now: () => Date.now(),
  };
  return { deps, asked, receipts };
}

const base = { chainId: RH.chainId, network: RH.key, keyId: "key_1" } as const;
const acme = await P.upsertPartner(wallet(), { name: "Acme Test" });
const other = await P.upsertPartner(wallet(), { name: "Other Test" });

// December on mainnet: a cash out from the old vault, a payment, a swap, one that reverted, one not mined yet
await S.noteSent(acme.id, { ...base, ts: at(2), vault: OLD_VAULT, action: "cash_out", txHash: H(1), asset: USDG.toLowerCase(), amount: "1234567890" });
await S.noteSent(acme.id, { ...base, ts: at(3), vault: NEW_VAULT, action: "payment", txHash: H(2), asset: null, amount: null });
await S.noteSent(acme.id, { ...base, ts: at(4), vault: NEW_VAULT, action: "swap", txHash: H(3), asset: USDG.toLowerCase(), amount: "50000000" });
await S.noteSent(acme.id, { ...base, ts: at(5), vault: NEW_VAULT, action: "cash_out", txHash: H(4), asset: USDG.toLowerCase(), amount: "1000000" });
await S.noteSent(acme.id, { ...base, ts: at(6), vault: NEW_VAULT, action: "cash_out", txHash: H(5), asset: USDG.toLowerCase(), amount: "2000000" });
// outside December, on testnet, and another partner's
await S.noteSent(acme.id, { ...base, ts: Date.UTC(2026, 10, 30, 23, 59), vault: NEW_VAULT, action: "payment", txHash: H(6), asset: null, amount: null });
await S.noteSent(acme.id, { ...base, ts: Date.UTC(2027, 0, 1, 0, 0), vault: NEW_VAULT, action: "payment", txHash: H(7), asset: null, amount: null });
await S.noteSent(acme.id, { chainId: RH_TEST.chainId, network: RH_TEST.key, keyId: "key_1", ts: at(7), vault: null, action: "payment", txHash: H(8), asset: null, amount: null });
await S.noteSent(other.id, { ...base, ts: at(8), vault: NEW_VAULT, action: "payment", txHash: H(9), asset: null, amount: null });

const receipts: Record<string, Receipt | null> = {
  [H(1)]: { status: "success", blockNumber: 94_300_001n, logs: [unshielded(OLD_VAULT, H(101), USDG, 1_234_567_890n), withdrawFee(OLD_VAULT, H(101), USDG, 6_172_839n)] },
  [H(2)]: { status: "success", blockNumber: 94_300_002n, logs: [transferred(NEW_VAULT)] },
  [H(3)]: { status: "success", blockNumber: 94_300_003n, logs: [unshielded(NEW_VAULT, H(103), USDG, 50_000_000n), withdrawFee(NEW_VAULT, H(103), USDG, 125_000n)] },
  [H(4)]: { status: "reverted", blockNumber: 94_300_004n, logs: [] },
  // H(5): not mined yet
};
const dec = { from: DEC_1, to: Date.UTC(2027, 0, 1), tier: "mainnet" as const };

await test("each row's status, block, vault and fee come from its receipt", async () => {
  const c = chain(receipts);
  const { lines, pending } = await S.sentLines(acme.id, dec, c.deps);
  assert.deepEqual(
    lines.map((l) => [l.txHash, l.action, l.status, l.block, l.vault, l.fee]),
    [
      [H(1), "cash_out", "landed", "94300001", OLD_VAULT, "6172839"],
      [H(2), "payment", "landed", "94300002", NEW_VAULT, "0"],
      [H(3), "swap", "landed", "94300003", NEW_VAULT, "125000"],
      [H(5), "cash_out", "pending", null, NEW_VAULT, null],
    ]
  );
  assert.equal(pending, 1);
  assert.equal(lines[0]!.symbol, "USDG");
  assert.equal(lines[1]!.asset, null, "a payment's token stays private");
  assert.equal(lines[1]!.amount, null, "and its amount");
});

await test("a receipt read once is kept; one not found is read again", async () => {
  const c = chain({ ...receipts, [H(5)]: { status: "success", blockNumber: 94_300_005n, logs: [unshielded(NEW_VAULT, H(105), USDG, 2_000_000n), withdrawFee(NEW_VAULT, H(105), USDG, 5_000n)] } });
  const { lines, pending } = await S.sentLines(acme.id, dec, c.deps);
  assert.deepEqual(c.asked, [H(5)], "only the one not read before");
  assert.equal(pending, 0);
  assert.equal(lines.find((l) => l.txHash === H(5))?.fee, "5000");
  const again = chain({});
  await S.sentLines(acme.id, dec, again.deps);
  assert.deepEqual(again.asked, [], "nothing read twice");
});

await test("reverted sends only when asked for", async () => {
  const c = chain({});
  const plain = await S.sentLines(acme.id, dec, c.deps);
  assert.equal(plain.lines.some((l) => l.txHash === H(4)), false);
  const all = await S.sentLines(acme.id, { ...dec, reverted: true }, c.deps);
  const r = all.lines.find((l) => l.txHash === H(4))!;
  assert.equal(r.status, "reverted");
  assert.equal(r.block, "94300004");
  assert.equal(r.fee, null, "a reverted send charged no fee");
});

await test("one partner, one tier, one month", async () => {
  const c = chain({});
  const mine = (await S.sentLines(acme.id, { ...dec, reverted: true }, c.deps)).lines.map((l) => l.txHash);
  for (const h of [H(6), H(7), H(8), H(9)]) assert.equal(mine.includes(h), false, h);
  const testnet = (await S.sentLines(acme.id, { ...dec, tier: "testnet" }, c.deps)).lines.map((l) => l.txHash);
  assert.deepEqual(testnet, [H(8)]);
  const nov = (await S.sentLines(acme.id, { from: Date.UTC(2026, 10, 1), to: DEC_1, tier: "mainnet" }, c.deps)).lines.map((l) => l.txHash);
  assert.deepEqual(nov, [H(6)]);
  const theirs = (await S.sentLines(other.id, dec, c.deps)).lines.map((l) => l.txHash);
  assert.deepEqual(theirs, [H(9)]);
});

await test("sends from before the ledger come from counted activity sent with a key, once", async () => {
  const early = await P.upsertPartner(wallet(), { name: "Early Test" });
  const now = Date.now();
  await P.recordActivity({ partner: early, keyId: "key_e", network: RH, kind: "cash_out", txHash: H(20), edge: { asset: USDG, amount: 3_000_000n }, now });
  await P.recordActivity({ partner: early, keyId: "key_e", network: RH, kind: "private_payment", txHash: H(21), now });
  await P.recordActivity({ partner: early, keyId: "key_e", network: RH, kind: "deposit", txHash: H(22), edge: { asset: USDG, amount: 1n }, now });
  await P.recordActivity({ partner: early, keyId: null, network: RH, kind: "cash_out", txHash: H(23), edge: { asset: USDG, amount: 1n }, source: "link", linkCode: "abc", now });
  // H(21) also in the ledger: shown once, as the ledger has it
  await S.noteSent(early.id, { ...base, ts: now, vault: NEW_VAULT, action: "payment", txHash: H(21), asset: null, amount: null });
  const c = chain({ [H(20)]: { status: "success", blockNumber: 5n, logs: [unshielded(NEW_VAULT, H(120), USDG, 3_000_000n), withdrawFee(NEW_VAULT, H(120), USDG, 7_500n)] } });
  const month = S.sentRange(new URLSearchParams(), now);
  assert.ok(month.ok);
  const { lines } = await S.sentLines(early.id, { from: month.from, to: month.to, tier: "mainnet" }, c.deps);
  assert.deepEqual(lines.map((l) => [l.txHash, l.action]).sort(), [[H(20), "cash_out"], [H(21), "payment"]]);
  const co = lines.find((l) => l.txHash === H(20))!;
  assert.equal(co.vault, NEW_VAULT, "the vault read from its logs");
  assert.equal(co.fee, "7500");
  assert.equal(co.amount, "3000000");
  assert.equal(lines.find((l) => l.txHash === H(21))!.vault, NEW_VAULT);
});

await test("the file: one row per transaction, exact amounts in whole tokens", async () => {
  const c = chain({});
  const { lines } = await S.sentLines(acme.id, { ...dec, reverted: true }, c.deps);
  const csv = S.sentCsv(lines).trim().split("\r\n");
  assert.equal(csv[0], "Date (UTC),Network,Chain id,Vault,Action,Transaction,Block,Token,Token address,Amount,Vault fee,Status");
  assert.equal(csv.length, 1 + 5);
  assert.equal(csv[1], `2026-12-02 12:00:00,${P.partnerNet(RH.key).name},${RH.chainId},${OLD_VAULT},Cash out,${H(1)},94300001,USDG,${USDG.toLowerCase()},1234.56789,6.172839,Landed`);
  assert.equal(csv[2], `2026-12-03 12:00:00,${P.partnerNet(RH.key).name},${RH.chainId},${NEW_VAULT},Payment,${H(2)},94300002,,,,0,Landed`);
  assert.match(csv[4]!, /,Cash out,.*,94300004,USDG,.*,1,,Reverted$/);
  assert.equal(new Set(csv.slice(1).map((r) => r.split(",")[5])).size, 5, "each hash once");
});

await test("the range a download asks for", () => {
  const now = Date.UTC(2026, 11, 11, 9);
  const r = (q: string) => S.sentRange(new URLSearchParams(q), now);
  assert.deepEqual(r(""), { ok: true, from: DEC_1, to: Date.UTC(2027, 0, 1), label: "2026-12" });
  assert.deepEqual(r("month=2026-02"), { ok: true, from: Date.UTC(2026, 1, 1), to: Date.UTC(2026, 2, 1), label: "2026-02" });
  assert.deepEqual(r("from=2026-12-01&to=2026-12-15"), { ok: true, from: DEC_1, to: Date.UTC(2026, 11, 16), label: "2026-12-01-to-2026-12-15" });
  for (const q of ["month=2026-13", "month=26-12", "from=2026-12-01", "from=2026-12-10&to=2026-12-01", "from=2026-02-30&to=2026-03-01", "from=2025-01-01&to=2026-12-31", "month=2026-12&from=2026-12-01&to=2026-12-02"]) {
    assert.equal(r(q).ok, false, q);
  }
  assert.deepEqual(S.monthsIn(Date.UTC(2026, 10, 15), Date.UTC(2027, 1, 1)), ["2026-11", "2026-12", "2027-01"]);
});

// ---------------------------------------------------------------- the relay notes its sends

await test("the relay notes each payment, cash out and swap it sends with a key; a failed note never fails the send", async () => {
  const p = await P.upsertPartner(wallet(), { name: "Relay Test" });
  let n = 500;
  const deps = {
    ...partnerRelayDeps,
    relayTransfer: async () => H(++n),
    relayUnshield: async () => H(++n),
    relayMemo: async () => H(++n),
    relayVaultSwap: async () => H(++n),
    relayVaultSwapExit: async () => H(++n),
    isSpent: async () => false,
    vaultFeeBps: async () => 25,
  };
  await relayForPartner({ net: RH, body: { chainId: RH.chainId, action: "transfer" }, partner: p, keyId: "key_r" }, deps);
  await relayForPartner({ net: RH, body: { chainId: RH.chainId, action: "unshield", asset: USDG, amount: "9000000" }, partner: p, keyId: "key_r" }, deps);
  await relayForPartner({ net: RH, body: { chainId: RH.chainId, action: "memo" }, partner: p, keyId: "key_r" }, deps);
  await relayForPartner({ net: RH, body: { chainId: RH.chainId, action: "swapExit" }, partner: p, keyId: "key_r" }, deps);
  const broken = await relayForPartner(
    { net: RH, body: { chainId: RH.chainId, action: "transfer" }, partner: p, keyId: "key_r" },
    { ...deps, note: async () => { throw new Error("kv down"); } }
  );
  assert.ok(broken.hash, "sent all the same");
  const now = S.sentRange(new URLSearchParams());
  assert.ok(now.ok);
  const { lines } = await S.sentLines(p.id, { from: now.from, to: now.to, tier: "mainnet" }, chain({}).deps);
  assert.deepEqual(
    lines.map((l) => [l.action, l.vault, l.asset, l.amount, l.keyId]),
    [
      ["payment", RH.pool!.toLowerCase(), null, null, "key_r"],
      ["cash_out", RH.pool!.toLowerCase(), USDG.toLowerCase(), "9000000", "key_r"],
      ["swap_exit", null, null, null, "key_r"],
      // the send whose note failed still shows, from its count (its vault comes from its receipt once read)
      ["payment", null, null, null, "key_r"],
    ],
    "a message is not a transaction of money"
  );
});

// ---------------------------------------------------------------- routes

const HOST = "localhost:3121";
const ORIGIN = `http://${HOST}`;
const jar = globalThis as { __testCookies?: Record<string, string> };
function req(path: string, cookie?: string) {
  const headers: Record<string, string> = { "x-forwarded-host": HOST, "x-forwarded-for": "198.51.100.40" };
  if (cookie) headers.cookie = cookie;
  return new Request(`${ORIGIN}${path}`, { headers });
}
const sessionOf = (owner: Address) => `${SESSION_COOKIE}=${encodeURIComponent(createSession(owner, HOST)!)}`;

await test("the download is the signed-in partner's own, for its month and tier", async () => {
  // every December row of Acme's is read already, so the route reads no receipt
  await S.sentLines(acme.id, { ...dec, reverted: true }, chain({ [H(5)]: receipts[H(5)] ?? null }).deps);
  const res = await exportGet(req("/api/partners/export?type=relay&month=2026-12", sessionOf(acme.owner as Address)) as never);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /text\/csv/);
  assert.match(res.headers.get("content-disposition")!, /gloam-partner-mainnet-transactions-2026-12\.csv/);
  assert.equal(res.headers.get("x-gloam-pending"), "0");
  const body = await res.text();
  for (const h of [H(1), H(2), H(3), H(5)]) assert.ok(body.includes(h), h);
  for (const h of [H(4), H(6), H(7), H(8), H(9)]) assert.equal(body.includes(h), false, h);
  const withReverted = await (await exportGet(req("/api/partners/export?type=relay&month=2026-12&reverted=1", sessionOf(acme.owner as Address)) as never)).text();
  assert.ok(withReverted.includes(H(4)));

  const theirs = await (await exportGet(req("/api/partners/export?type=relay&month=2026-11", sessionOf(other.owner as Address)) as never)).text();
  assert.equal(theirs.trim().split("\r\n").length, 1, "only the header: none of Acme's");
  assert.equal((await exportGet(req("/api/partners/export?type=relay&month=2026-12") as never)).status, 401);
  const bad = await exportGet(req("/api/partners/export?type=relay&month=2026-13", sessionOf(acme.owner as Address)) as never);
  assert.equal(bad.status, 400);
});

await test("an admin's file is one partner's", async () => {
  jar.__testCookies = { [ADMIN_COOKIE]: createAdminSession()! };
  const all = await adminExportGet(req("/api/partners/admin/export?id=all&type=relay&month=2026-12") as never);
  assert.equal(all.status, 400);
  const one = await adminExportGet(req(`/api/partners/admin/export?id=${acme.id}&type=relay&month=2026-12`) as never);
  assert.equal(one.status, 200);
  assert.ok((await one.text()).includes(H(1)));
  jar.__testCookies = {};
  assert.equal((await adminExportGet(req(`/api/partners/admin/export?id=${acme.id}&type=relay&month=2026-12`) as never)).status, 401);
});

console.log(`\n${passed} passed`);
