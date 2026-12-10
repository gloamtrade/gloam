/**
 * Self-test: the networks the partner dashboard offers, and partner counts on
 * every vault a network serves.
 *
 *  - the dashboard's fee addresses: one field per chain people can pick, from the
 *    app's own network list (lib/partnerNetworks partnerFeeChains over
 *    SHOWN_NETWORK_KEYS), so Elysium, BNB Chain and Arc show while their switches
 *    are on and the testnets only while NEXT_PUBLIC_SHOW_TESTNETS is; no
 *    hard-coded list left in the dashboard, the fee math or the server check
 *  - the dashboard's Save keeps the fee addresses (the account route passed them
 *    on: before, it dropped them, so no fee address ever saved from the dashboard)
 *  - the server takes an address on every chain and network the dashboard lists
 *    (fee addresses by chain or network key, payout addresses by network key),
 *    names the chain in its errors, and the fee is added on Elysium from an
 *    address kept under "elysium"; the admin list names the same chains
 *  - two vaults (NEXT_PUBLIC_PQ_VAULTS on, as production runs it): each EVM
 *    mainnet that moved serves its new vault and its old one; a cash out or a
 *    payment from either is read and counted, a move between them never; a link's
 *    relay binding holds for the old vault; the on-chain match reads both vaults
 *    with a cursor each; the partner relay sends to the vault the request names
 *    and refuses any other; a fee paid from the old vault counts as charged; a
 *    move into the new vault is never a reported deposit
 *
 * Run it with the switches in each state (CI does):
 *   ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-partner-networks.mts
 *   NEXT_PUBLIC_BNB_ENABLED=1 NEXT_PUBLIC_BNB_POOL=… NEXT_PUBLIC_SHOW_TESTNETS=1 … (same)
 *   NEXT_PUBLIC_ELYSIUM_ENABLED=0 … (same)
 *
 * The partner store is the in-process one and every chain read is a fake: nothing
 * reaches any host.
 */
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, type Address, type Hex } from "viem";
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
const env = process.env as Record<string, string | undefined>;
env.NODE_ENV = "test";
env.GLOAM_PARTNER_SESSION_SECRET = "s".repeat(48);
// the new vaults on, as production runs them (read when the network list loads)
env.NEXT_PUBLIC_PQ_VAULTS = "1";
delete env.NEXT_PUBLIC_PQ_VAULTS_DEV;

const N = await import("../src/lib/networks");
const PN = await import("../src/lib/partnerNetworks");
const FM = await import("../src/lib/partnerFeeMath");
const P = await import("../src/lib/partners");
const L = await import("../src/lib/partnerLinks");
const A = await import("../src/lib/partnerAttribution");
const B = await import("../src/lib/partnerBackfill");
const AD = await import("../src/lib/partnerAddresses");
const R = await import("../src/lib/partnerRelay");
const F = await import("../src/lib/partnerFees");
const { depositIn } = await import("../src/lib/partnerDeposits");
const { VAULT_EVENTS } = await import("../src/lib/partnerVerify");
const { vaultsOf, everyMoveRouter } = await import("../src/lib/pqVaults");
const { relayPoolAbi, RelayError } = await import("../src/lib/relay/server");
const { resetMemoryKv } = await import("../src/lib/partnersKv");
const { SHOW_TESTNETS } = await import("../src/lib/showTestnets");
const { ELYSIUM } = await import("../src/lib/elysium");
const { BNB } = await import("../src/lib/bnb");
const { ARC } = await import("../src/lib/arc");
const { PQ_VAULTS } = await import("@gloamtrade/sdk");
const { createSession, SESSION_COOKIE } = await import("../src/lib/partnersAuth");
const { PUT: accountPut } = await import("../src/app/api/partners/account/route");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

resetMemoryKv();
const src = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), "utf8");
const wallet = () => privateKeyToAccount(generatePrivateKey()).address;
/** A real Gloam address: gloamr1. and a P-256 public key (as selftest-partner-fees makes one). */
async function gloamAddress(): Promise<string> {
  const pair = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const spki = Buffer.from(await webcrypto.subtle.exportKey("spki", pair.publicKey));
  return `gloamr1.${spki.toString("base64url")}`;
}
const TAG = await gloamAddress();

// ---------------------------------------------------------------- the dashboard's chains

const chains = PN.partnerFeeChains();
const families = chains.map((c) => c.key);

await test("fee addresses: one field per chain people can pick, in the app's own order", () => {
  const want: string[] = [];
  for (const k of N.SHOWN_NETWORK_KEYS) {
    const f = N.getNetwork(k).family;
    if (!want.includes(f)) want.push(f);
  }
  assert.deepEqual(families, want);
  for (const f of ["robinhood", "base", "tempo", "ethereum"]) assert.ok(families.includes(f as never), `${f} listed`);
  assert.equal(families.includes("elysium"), ELYSIUM !== null, "Elysium listed exactly while it is on");
  assert.equal(families.includes("bnb"), BNB !== null, "BNB Chain listed exactly while it is on");
  assert.equal(families.includes("arc"), ARC !== null, "Arc listed exactly while it is on");
  for (const c of chains) {
    assert.ok(c.networks.length > 0);
    for (const k of c.networks) {
      const n = N.getNetwork(k);
      assert.equal(n.family, c.key);
      assert.ok(n.pool, `${k} has a vault`);
      assert.equal(c.label, n.label, "the chain's own name");
      assert.ok(SHOW_TESTNETS || !n.testnet, `${k}: no testnet while the testnets are hidden`);
    }
  }
  if (ELYSIUM) assert.equal(chains.find((c) => c.key === "elysium")!.label, "Elysium");
  if (BNB) assert.equal(chains.find((c) => c.key === "bnb")!.label, "BNB Chain");
});

await test("fee addresses: the testnets show beside their mainnet only while NEXT_PUBLIC_SHOW_TESTNETS is on", () => {
  const all = PN.partnerFeeChains(N.NETWORK_KEYS);
  const rh = all.find((c) => c.key === "robinhood")!;
  assert.deepEqual(rh.networks, ["robinhood-mainnet", "robinhood"], "one Robinhood Chain field covers its mainnet and testnet");
  assert.equal(chains.find((c) => c.key === "robinhood")!.networks.includes("robinhood"), SHOW_TESTNETS);
});

await test("no hard-coded chain list: the dashboard, the fee math and the server read the network registry", () => {
  const panel = src("app/partners/dashboard/SettingsPanel.tsx");
  assert.match(panel, /partnerFeeChains\(\)/);
  assert.doesNotMatch(panel, /\["robinhood",\s*"tempo"/);
  assert.doesNotMatch(src("lib/partnerFeeMath.ts"), /FEE_CHAINS\s*=/);
  const server = src("lib/partners.ts");
  assert.match(server, /isPartnerFeeKey\(key\)/);
  assert.doesNotMatch(server, /FEE_CHAINS/);
  assert.match(src("components/admin/tabs/Partners.tsx"), /feeChainsSet\(p\.feeTo\)/);
});

await test("the server takes a fee address on every chain and network the dashboard lists, and a payout address on every network", () => {
  for (const c of chains) {
    assert.deepEqual(P.validateFeeTo({ [c.key]: TAG }), { [c.key]: TAG }, c.key);
    for (const k of c.networks) {
      assert.deepEqual(P.validateFeeTo({ [k]: TAG }), { [k]: TAG }, k);
      const w = wallet();
      assert.deepEqual(P.validatePayout({ [k]: w.toLowerCase() }), { [k]: w }, `${k} payout`);
    }
  }
  // the hidden testnets too: the server serves them, only the menus leave them out
  for (const k of N.NETWORK_KEYS) assert.ok(PN.isPartnerFeeKey(k), k);
  assert.throws(() => P.validateFeeTo({ mars: TAG }), /Unknown network "mars"/);
  assert.throws(() => P.validateFeeTo({ solana: TAG }), /Unknown network/);
  if (ELYSIUM) assert.throws(() => P.validateFeeTo({ elysium: "gloamr1.broken" }), /The Elysium fee address must be a Gloam address/);
  if (BNB) assert.throws(() => P.validateFeeTo({ bnb: "0x1234" }), /The BNB Chain fee address must be a Gloam address/);
  else assert.throws(() => P.validateFeeTo({ bnb: TAG }), /Unknown network "bnb"/, "a chain that is off is not taken");
});

await test("the dashboard's Save keeps a fee address on every chain it lists, and clears one left empty", async () => {
  const HOST = "gloam.trade";
  const owner = wallet();
  const cookie = `${SESSION_COOKIE}=${encodeURIComponent(createSession(owner, HOST)!)}`;
  const put = async (body: unknown) => {
    const res = await accountPut(
      new Request(`https://${HOST}/api/partners/account`, {
        method: "PUT",
        headers: { "content-type": "application/json", origin: `https://${HOST}`, "x-forwarded-host": HOST, cookie },
        body: JSON.stringify(body),
      }) as never
    );
    return (await res.json()) as { ok: boolean; data?: { partner: { feeTo: Record<string, string> } }; error?: { message: string } };
  };
  // what SettingsPanel sends: every listed chain, filled in or empty
  const all = Object.fromEntries(chains.map((c) => [c.key, TAG]));
  const made = await put({ name: "Route Shop", website: "", fees: { privatePaymentCents: 5, cashoutBps: 0, depositBps: 0 }, feeTo: all });
  assert.ok(made.ok, made.error?.message);
  assert.deepEqual(made.data!.partner.feeTo, all, "kept, on every chain listed (Elysium included while it is on)");
  const first = chains[0]!.key;
  const cleared = await put({ feeTo: { ...all, [first]: "" } });
  assert.ok(cleared.ok);
  assert.equal(cleared.data!.partner.feeTo[first], undefined, "an emptied field clears that chain");
  const bad = await put({ feeTo: { [first]: "0x1234" } });
  assert.equal(bad.ok, false);
  assert.match(bad.error!.message, new RegExp(`The ${chains[0]!.label} fee address must be a Gloam address`));
});

await test("an Elysium fee address is kept, shown and used for flows on Elysium", async () => {
  if (!ELYSIUM) return;
  const owner = wallet();
  const p = await P.upsertPartner(owner, { name: "Cloak", feeTo: { elysium: TAG }, fees: { privatePaymentCents: 5, cashoutBps: 25, depositBps: 0 } });
  assert.deepEqual(P.partnerView(p).feeTo, { elysium: TAG });
  const ely = N.getNetwork("elysium-mainnet");
  assert.equal(FM.feeAddressFor(p.feeTo, ely), TAG);
  assert.equal(FM.feeAddressFor(p.feeTo, N.getNetwork("robinhood-mainnet")), null, "only on Elysium");
  const fee = FM.linkFee({ name: "Cloak", fees: p.fees, feeTo: p.feeTo! }, "cash_out", ely, { decimals: 6, stable: true }, 1_000_000_000n);
  assert.ok(fee && fee.to === TAG && fee.amount === 2_500_000n);
  // a later save of the other chains keeps it
  const again = await P.upsertPartner(owner, { feeTo: { robinhood: TAG } });
  assert.deepEqual(again.feeTo, { elysium: TAG, robinhood: TAG });
  assert.deepEqual(PN.feeChainsSet(again.feeTo), ["Robinhood Chain", "Elysium"].filter((l) => chains.some((c) => c.label === l)));
});

await test("the admin list names the chains a partner's fees arrive on, a hidden one by its network", () => {
  assert.deepEqual(PN.feeChainsSet({}), []);
  assert.deepEqual(PN.feeChainsSet({ "base-mainnet": TAG, tempo: "" }), ["Base"]);
  assert.deepEqual(PN.feeChainsSet({ ethereum: TAG, robinhood: TAG }), ["Robinhood Chain", "Ethereum"], "in the list's order");
  if (!SHOW_TESTNETS) assert.deepEqual(PN.feeChainsSet({ robinhood: TAG, "tempo": TAG, base: TAG }, PN.partnerFeeChains(["robinhood-mainnet"])), ["Robinhood Chain", "Tempo", "Base"]);
});

// ---------------------------------------------------------------- two vaults

const RH = N.getNetwork("robinhood-mainnet");
const OLD = RH.legacyVault!.pool;
const NEW = RH.pool!;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const RELAYER = "0xb1E994586E62994648a0b866BF33F2EDd942512e";
const SHOP_ADDR = "0x00000000000000000000000000000000005a0f01" as Address;

await test("two vaults: every EVM mainnet with a new vault serves it and its old one", () => {
  const moved = AD.addressChains().filter((n) => PQ_VAULTS[n.chainId]?.pool);
  assert.ok(moved.length >= 4, "Robinhood Chain, Base, Tempo and Ethereum at least");
  for (const n of moved) {
    const v = vaultsOf(n);
    assert.equal(v.length, 2, n.key);
    assert.equal(v[0]!.pool.toLowerCase(), PQ_VAULTS[n.chainId]!.pool!.toLowerCase());
    assert.equal(v[0]!.legacy, false);
    assert.equal(v[1]!.legacy, true);
    assert.equal(v[1]!.pool, n.legacyVault!.pool);
    assert.ok(v[1]!.deployBlock < v[0]!.deployBlock, "the old vault is older");
  }
  if (ELYSIUM) assert.ok(moved.some((n) => n.key === "elysium-mainnet"));
});

const H = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
function log(address: string, eventName: "Shielded" | "Transferred" | "Unshielded" | "WithdrawFee", args: Record<string, unknown>) {
  const ev = VAULT_EVENTS.find((e) => e.name === eventName)!;
  const topics = encodeEventTopics({ abi: [ev], eventName, args } as never) as string[];
  const plain = ev.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(plain as never, plain.map((i) => args[i.name]) as never);
  return { address, topics, data };
}
const cashOutLogs = (vault: string, nullifier: Hex, amount: bigint, to: Address = SHOP_ADDR) => [
  log(vault, "Unshielded", { nullifier, asset: USDG, to, amount }),
  log(vault, "WithdrawFee", { nullifier, asset: USDG, fee: amount / 200n }),
];
const paymentLogs = (vault: string, nullifier: Hex) => [log(vault, "Transferred", { nullifier, newCommitments: [H(0xc1), H(0xc2)] })];
const unshieldInput = (nullifier: Hex, amount: bigint, to: Address = SHOP_ADDR) =>
  encodeFunctionData({ abi: relayPoolAbi, functionName: "unshield", args: [`0x${"ab".repeat(64)}`, H(0x700), nullifier, USDG, to, amount] });

await test("two vaults: a cash out or a payment from either vault is read; a move between them is not", () => {
  const old = A.classify(RH, cashOutLogs(OLD, H(1), 40_000_000n));
  assert.ok(old.ok && old.kind === "cash_out" && old.amount === 40_000_000n && old.vaultFee === 200_000n && old.to?.toLowerCase() === SHOP_ADDR, "the old vault's cash out");
  const cur = A.classify(RH, cashOutLogs(NEW, H(2), 10_000_000n));
  assert.ok(cur.ok && cur.kind === "cash_out" && cur.amount === 10_000_000n, "the new vault's cash out");
  const pay = A.classify(RH, paymentLogs(OLD, H(3)));
  assert.ok(pay.ok && pay.kind === "private_payment", "a payment from the old vault");
  // a move: out of the old vault to its escrow, in to the new one from the move router
  const router = PQ_VAULTS[RH.chainId]!.router!;
  const move = [...cashOutLogs(OLD, H(4), 5_000_000n, "0x00000000000000000000000000000000000e5c00"), log(NEW, "Shielded", { commitment: H(0xd1), asset: USDG, amount: 5_000_000n, leafIndex: 7n, from: router })];
  assert.deepEqual(A.classify(RH, move), { ok: false, reason: "mixed" });
  assert.deepEqual(A.classify(RH, [{ address: SHOP_ADDR, topics: cashOutLogs(OLD, H(5), 1n)[0]!.topics, data: cashOutLogs(OLD, H(5), 1n)[0]!.data }]), { ok: false, reason: "not_vault" });
  assert.equal(A.classify(N.getNetwork("tempo-mainnet"), cashOutLogs(N.getNetwork("tempo-mainnet").legacyVault!.pool, H(6), 1_000n)).ok, true, "Tempo's old vault too");
});

await test("two vaults: a payment's identity names the vault it was sent to", () => {
  const input = unshieldInput(H(9), 1_000_000n);
  const viaOld = A.spendIdOf(RH, { to: OLD, input });
  const viaNew = A.spendIdOf(RH, { to: NEW, input });
  assert.ok(viaOld && viaNew);
  assert.equal(viaOld.nullifier, H(9));
  assert.notEqual(viaOld.id, viaNew.id);
  assert.equal(A.spendIdOf(RH, { to: SHOP_ADDR, input }), null, "a call to anything else is not a payment");
});

const shop = await P.upsertPartner(wallet(), { name: "Old Vault Shop" });
const code = (await L.issueLinkCode({ partnerId: shop.id, label: "Pay page", by: "partner" })).code;

await test("two vaults: a link's cash out from the old vault, sent by the relay, counts to its link", async () => {
  const hash = H(0xa001);
  const nullifier = H(0xb001);
  const input = unshieldInput(nullifier, 25_000_000n, wallet());
  const blockSec = Math.floor(Date.now() / 1000) - 60;
  // the relay route's beforeBroadcast hook, with the call it sends to the old vault (lib/relay/server vaultNetwork)
  const bound = await A.bindRelaySpend({ net: RH, tx: { to: OLD, data: input }, code, flow: "pay", at: (blockSec - 5) * 1000 });
  assert.ok(bound?.wrote, "bound to the payment, not refused for its vault");
  const receiptLogs = cashOutLogs(OLD, nullifier, 25_000_000n, "0x00000000000000000000000000000000000c0ffe");
  const deps: import("../src/lib/partnerAttribution").AttributionDeps = {
    receipt: async () => ({ status: "success", blockNumber: 200_000_000n, logs: receiptLogs }),
    blockTime: async () => blockSec,
    tx: async () => ({ from: RELAYER, to: OLD, input }),
    relaySigners: () => [RELAYER.toLowerCase()],
    record: P.recordActivity,
    now: () => Date.now(),
  };
  const r = await A.settleLinkTx({ chainId: RH.chainId, txHash: hash }, deps);
  assert.equal(r.kind, "cash_out");
  assert.equal(r.record.linkBind, "relay");
  assert.equal(r.record.amount, "25000000");
  assert.equal(await P.attributedTo(RH.chainId, hash), shop.id);
});

await test("two vaults: the on-chain match reads both vaults, each from its own deploy block with its own cursor", async () => {
  await AD.setPartnerAddresses(shop.id, [{ chainId: RH.chainId, address: SHOP_ADDR }], "add");
  await AD.verifyPartnerAddresses(shop.id, [{ chainId: RH.chainId, address: SHOP_ADDR, signature: `0x${"aa".repeat(65)}` }], async () => true);
  const oldTx = H(0xa101);
  const newTx = H(0xa102);
  const blocks = { old: RH.legacyVault!.deployBlock + 5n, cur: RH.deployBlock! + 5n };
  const receipts = new Map<string, { block: bigint; logs: ReturnType<typeof cashOutLogs> }>([
    [oldTx, { block: blocks.old, logs: cashOutLogs(OLD, H(0xb101), 30_000_000n) }],
    [newTx, { block: blocks.cur, logs: cashOutLogs(NEW, H(0xb102), 20_000_000n) }],
  ]);
  const cursors = new Map<string, bigint>();
  const read: string[] = [];
  const deps: import("../src/lib/partnerBackfill").BackfillDeps = {
    ...B.backfillDeps,
    head: async (net) => net.deployBlock! + 10n,
    unshielded: async (net, from, to) => {
      read.push(net.pool!.toLowerCase());
      const mine = net.pool!.toLowerCase() === OLD.toLowerCase() ? oldTx : net.pool!.toLowerCase() === NEW.toLowerCase() ? newTx : null;
      const r = mine ? receipts.get(mine)! : null;
      if (!r || r.block < from || r.block > to) return [];
      const l = r.logs[0]!;
      return [{ txHash: mine!, blockNumber: r.block, nullifier: l.topics[1] as Hex, asset: USDG, to: SHOP_ADDR, amount: mine === oldTx ? 30_000_000n : 20_000_000n }];
    },
    receipt: async (_net, h) => {
      const r = receipts.get(h);
      return r ? { status: "success", blockNumber: r.block, logs: r.logs } : null;
    },
    blockTime: async () => Math.floor(Date.now() / 1000) - 3600,
    readCursor: async (c, vault) => cursors.get(`${c}:${vault.toLowerCase()}`) ?? null,
    writeCursor: async (c, b, vault) => void cursors.set(`${c}:${vault.toLowerCase()}`, b),
    now: () => Date.now(),
  };
  const r = await B.runBackfill({ dryRun: false, from: "deploy", book: await AD.addressBook(), budgetMs: 60_000, chains: [RH.chainId] }, deps);
  assert.equal(r.chains.length, 2, "one scan per vault");
  const scanOld = r.chains.find((c) => c.oldVault)!;
  const scanNew = r.chains.find((c) => !c.oldVault)!;
  assert.equal(scanOld.vault, OLD);
  assert.equal(scanNew.vault, NEW);
  assert.equal(scanOld.from, RH.legacyVault!.deployBlock.toString());
  assert.equal(scanNew.from, RH.deployBlock!.toString());
  assert.ok(scanOld.done && scanNew.done && !scanOld.error && !scanNew.error);
  assert.deepEqual([...new Set(read)].sort(), [OLD.toLowerCase(), NEW.toLowerCase()].sort());
  const by = (h: Hex) => r.matches.find((m) => m.txHash === h)!;
  assert.equal(by(oldTx).result, "recorded", "the old vault's cash out to the shop's address");
  assert.equal(by(newTx).result, "recorded", "and the new vault's");
  assert.equal(await P.attributedTo(RH.chainId, oldTx), shop.id);
  assert.equal(cursors.get(`${RH.chainId}:${OLD.toLowerCase()}`), RH.legacyVault!.deployBlock + 10n);
  assert.equal(cursors.get(`${RH.chainId}:${NEW.toLowerCase()}`), RH.deployBlock! + 10n);
  // the next pass picks up at each vault's own cursor
  const again = await B.runBackfill({ dryRun: true, from: "cursor", book: await AD.addressBook(), budgetMs: 60_000, chains: [RH.chainId] }, deps);
  assert.equal(again.chains.find((c) => c.oldVault)!.from, (RH.legacyVault!.deployBlock + 11n).toString());
  assert.equal(again.chains.find((c) => !c.oldVault)!.from, (RH.deployBlock! + 11n).toString());
  // the cursor kept in the store is the vault's own
  assert.match(src("lib/partnerBackfill.ts"), /k\("backfill", "cursor", chainId, vault\.toLowerCase\(\)\)/);
});

await test("two vaults: the partner relay sends a payment or cash out to the vault it names, counts it, and refuses any other vault", async () => {
  const sent: { action: string; pool: string }[] = [];
  const feeFrom: string[] = [];
  const deps: import("../src/lib/partnerRelay").PartnerRelayDeps = {
    ...R.partnerRelayDeps,
    relayTransfer: async (net) => (sent.push({ action: "transfer", pool: net.pool! }), H(0xc000 + sent.length)),
    relayUnshield: async (net) => (sent.push({ action: "unshield", pool: net.pool! }), H(0xc000 + sent.length)),
    vaultFeeBps: async (net) => (feeFrom.push(net.pool!), 50),
    record: P.recordActivity,
  };
  const cashOut = { action: "unshield", chainId: RH.chainId, proof: "0x01", root: H(1), nullifier: H(0xd1), asset: USDG, to: wallet(), amount: "10000000" };
  const a = await R.relayForPartner({ net: RH, body: { ...cashOut, pool: OLD }, partner: shop, keyId: "key_a" }, deps);
  assert.equal(sent.at(-1)!.pool, OLD, "the old vault, as named");
  assert.equal(feeFrom.at(-1), OLD, "its own fee");
  assert.ok(a.attribution.recorded && a.attribution.activity.vaultFee === "50000");
  await R.relayForPartner({ net: RH, body: { ...cashOut, nullifier: H(0xd2), pool: NEW.toUpperCase().replace("0X", "0x") }, partner: shop, keyId: "key_a" }, deps);
  assert.equal(sent.at(-1)!.pool, NEW);
  await R.relayForPartner({ net: RH, body: { ...cashOut, nullifier: H(0xd3) }, partner: shop, keyId: "key_a" }, deps);
  assert.equal(sent.at(-1)!.pool, NEW, "no vault named: the network's own");
  await R.relayForPartner({ net: RH, body: { action: "transfer", chainId: RH.chainId, pool: OLD, proof: "0x01", root: H(1), nullifier: H(0xd4), commitments: [H(5), H(6)] }, partner: shop, keyId: "key_a" }, deps);
  assert.deepEqual(sent.at(-1), { action: "transfer", pool: OLD });
  const before = sent.length;
  await assert.rejects(
    R.relayForPartner({ net: RH, body: { ...cashOut, nullifier: H(0xd5), pool: SHOP_ADDR }, partner: shop, keyId: "key_a" }, deps),
    (e: unknown) => e instanceof RelayError && e.status === 400 && /does not serve that vault/.test(e.message)
  );
  assert.equal(sent.length, before, "nothing sent");
});

await test("two vaults: a fee paid from a note in the old vault counts as charged", async () => {
  const feePartner = { id: shop.id, fees: { privatePaymentCents: 5, cashoutBps: 0, depositBps: 0 }, feeTo: { robinhood: TAG }, approvedName: "Old Vault Shop" };
  assert.ok(RH.payMemo, "Robinhood Chain has a memo board");
  const r = await F.settleFeeAfterSend(
    { partner: feePartner, net: RH, hash: H(0xfee1), fee: { kind: "private_payment", asset: USDG, amount: 50_000n }, source: "api" },
    { receipt: async () => ({ status: "success", logs: paymentLogs(OLD, H(0xfe01)) }), now: () => Date.now() }
  );
  assert.ok(r && r.amount === "50000" && r.network === "robinhood-mainnet");
  const moved = await F.settleFeeAfterSend(
    { partner: feePartner, net: RH, hash: H(0xfee2), fee: { kind: "private_payment", asset: USDG, amount: 50_000n }, source: "api" },
    { receipt: async () => ({ status: "success", logs: [...paymentLogs(OLD, H(0xfe02)), ...paymentLogs(NEW, H(0xfe03))] }), now: () => Date.now() }
  );
  assert.equal(moved, null, "one that touched both vaults is not a fee");
});

await test("two vaults: a note moved into the new vault is never a reported deposit", () => {
  const routers = everyMoveRouter().map((r) => r.toLowerCase());
  for (const n of AD.addressChains()) {
    const r = PQ_VAULTS[n.chainId]?.router;
    if (r) assert.ok(routers.includes(r.toLowerCase()), `${n.key}'s move router is known`);
  }
  const asLog = (l: { address: string; topics: string[]; data: string }) => ({ ...l, topics: l.topics as [Hex, ...Hex[]], data: l.data as Hex, address: l.address as Address, blockHash: null, blockNumber: null, logIndex: null, transactionHash: null, transactionIndex: null, removed: false }) as never;
  const moved = log(NEW, "Shielded", { commitment: H(0xe1), asset: USDG, amount: 5_000_000n, leafIndex: 1n, from: PQ_VAULTS[RH.chainId]!.router! });
  assert.equal(depositIn([asLog(moved)], NEW), null);
  const dep = log(NEW, "Shielded", { commitment: H(0xe2), asset: USDG, amount: 7_000_000n, leafIndex: 2n, from: wallet() });
  assert.deepEqual(depositIn([asLog(dep)], NEW), { asset: USDG, amount: 7_000_000n });
});

console.log(`\n${passed} partner network tests passed`);
