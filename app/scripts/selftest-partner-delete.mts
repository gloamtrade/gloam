/**
 * Self-test: Admin > Partners, Approve and Delete on each row (lib/partnerDelete).
 *
 *  - Approve clears what an account waits for: its name in links and messages,
 *    through the same two calls the panel's buttons make; a rename since the list
 *    loaded is refused and approves nothing
 *  - only an admin, from the site, can delete: no admin session is a 401, another
 *    site is a 403, a body that is not { id, delete: true } is a 400, and none of
 *    them changes anything
 *  - deleting takes every key the store holds for the account and every index entry
 *    that names it: after it, nothing in the store names its id, its key ids, key
 *    hashes, link codes, addresses, wallet or transactions
 *  - its API keys and link codes stop working; it leaves the list and the program's
 *    totals; another account's keys, codes, addresses and figures are untouched
 *  - the owner wallet signs up again as a fresh account, with no removal notice
 *  - a hidden account, a removed one, and one a delete left halfway all delete
 *  - a second delete is a clean 404, as is an unknown or malformed id
 *  - a claim older than the activity list is freed later without writing the
 *    deleted account's counters back
 *  - the tab: in-page confirm, never confirm(), with "Delete for good"
 *
 * Uses the in-process store and the development pepper on localhost. Nothing
 * reaches any chain or host.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-partner-delete.mts
 */
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { webcrypto } from "node:crypto";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Address, Hex } from "viem";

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
env.ADMIN_ACCESS_CODE = "a-long-random-admin-code-for-the-delete-selftest";

const { resetMemoryKv, kv1, k, KV_PREFIX } = await import("../src/lib/partnersKv");
const { apiKeyPepper, createApiKey, listApiKeys, lookupApiKey, meterApiKey, revokeApiKey, rotateApiKey } = await import("../src/lib/apiKeys");
const P = await import("../src/lib/partners");
const L = await import("../src/lib/partnerLinks");
const AD = await import("../src/lib/partnerAddresses");
const F = await import("../src/lib/partnerFees");
const S = await import("../src/lib/partnerSent");
const LG = await import("../src/lib/partnerLogo");
const { removePartner } = await import("../src/lib/partnerRemove");
const { deletePartner } = await import("../src/lib/partnerDelete");
const { getNetwork } = await import("../src/lib/networks");
const { shieldTokensFor } = await import("../src/lib/tokens");
const { waitsForApproval } = await import("../src/components/admin/data");
const { createSession, SESSION_COOKIE } = await import("../src/lib/partnersAuth");
const { createAdminSession, ADMIN_COOKIE } = await import("../src/lib/adminAuth");
const { POST: adminPost, GET: adminGet } = await import("../src/app/api/partners/admin/route");
const { POST: relayPost } = await import("../src/app/api/v1/relay/route");
const { GET: sessionGet } = await import("../src/app/api/partners/session/route");
const { PUT: accountPut } = await import("../src/app/api/partners/account/route");
const { GET: logoGet } = await import("../src/app/api/partners/logo/[id]/route");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const HOST = "localhost:3122";
const ORIGIN = `http://${HOST}`;
const RH_TEST = getNetwork("robinhood");
const RH = getNetwork("robinhood-mainnet");
const USDG_TEST = shieldTokensFor(RH_TEST.chainId).find((x) => x.symbol === "USDG")!.address as Address;
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
const TX = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const DAY = 86_400_000;
const pepper = (() => {
  const p = apiKeyPepper(HOST);
  if (!p.ok) throw new Error("dev pepper should apply on localhost");
  return p.pepper;
})();
const jar = globalThis as { __testCookies?: Record<string, string> };
const asAdmin = () => (jar.__testCookies = { [ADMIN_COOKIE]: createAdminSession()! });
const asNobody = () => (jar.__testCookies = {});
const wallet = () => privateKeyToAccount(generatePrivateKey()).address;

/** A real Gloam address, for a fee setting: gloamr1. and a P-256 public key. */
async function gloamAddress(): Promise<string> {
  const pair = await webcrypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const spki = Buffer.from(await webcrypto.subtle.exportKey("spki", pair.publicKey));
  return `gloamr1.${spki.toString("base64url")}`;
}
const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const png = (w: number, h: number) =>
  new Uint8Array([0x89, ...ascii("PNG"), 0x0d, 0x0a, 0x1a, 0x0a, ...u32be(13), ...ascii("IHDR"), ...u32be(w), ...u32be(h), 8, 6, 0, 0, 0, ...new Array(64).fill(0)]);

function req(path: string, init: { method?: string; key?: string; body?: unknown; cookie?: string; origin?: string } = {}) {
  const headers: Record<string, string> = { "x-forwarded-host": HOST, "x-forwarded-for": "198.51.100.10" };
  if (init.key) headers.authorization = `Bearer ${init.key}`;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.cookie) headers.cookie = init.cookie;
  if (init.method && init.method !== "GET") headers.origin = init.origin ?? ORIGIN;
  return new Request(`${ORIGIN}${path}`, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
}
type Envelope = { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } };
const body = async (res: Response) => (await res.json()) as Envelope;
const post = (b: Record<string, unknown>, origin?: string) => adminPost(req("/api/partners/admin", { method: "POST", body: b, origin }) as never);
const del = (id: string, origin?: string) => post({ id, delete: true }, origin);
/** A v1 relay call its key check lets through is refused next for its action ("bad_action"); a bad key never gets that far. */
const relayCode = async (secret: string) =>
  (await body(await relayPost(req("/api/v1/relay", { method: "POST", key: secret, body: { chainId: RH_TEST.chainId, action: "shield" } })))).error?.code;
const sessionOf = (owner: Address) => `${SESSION_COOKIE}=${encodeURIComponent(createSession(owner, HOST)!)}`;
type Listed = { id: string; name: string; hidden: boolean; relayApproved: boolean; approvedName: string | null; nameAwaitingApproval: boolean };
async function adminList(tier: "mainnet" | "testnet" = "testnet") {
  asAdmin();
  const d = (await body(await adminGet(req(`/api/partners/admin?tier=${tier}`) as never))).data as { partners: Listed[]; totals: { deposits: number; cashOuts: number } };
  asNobody();
  return d;
}

// ---------------------------------------------------------------- the store, read whole

type MemValue = string | Map<string, string> | Set<string> | string[] | { scores: Map<string, number> };
function memEntries(): [string, string][] {
  const m = (globalThis as { __gloamPartnersMem?: Map<string, { v: MemValue; exp: number | null }> }).__gloamPartnersMem ?? new Map();
  const out: [string, string][] = [];
  for (const [key, e] of m) {
    if (e.exp !== null && e.exp <= Date.now()) continue;
    const v = e.v;
    const text =
      typeof v === "string"
        ? v
        : v instanceof Map
          ? JSON.stringify([...v.entries()])
          : v instanceof Set
            ? JSON.stringify([...v])
            : Array.isArray(v)
              ? JSON.stringify(v)
              : JSON.stringify([...v.scores.keys()]);
    out.push([key, text]);
  }
  return out;
}
/** Every key whose name or value holds one of the needles (case-insensitive). */
function naming(needles: string[]): string[] {
  const low = needles.map((x) => x.toLowerCase());
  return memEntries()
    .filter(([key, text]) => low.some((n) => key.toLowerCase().includes(n) || text.toLowerCase().includes(n)))
    .map(([key]) => key)
    .sort();
}
/** A partner's own part of the store, as text, to show it is untouched (the list of every partner is shared, so left out). */
const snapshot = (needles: string[]) => {
  const low = needles.map((x) => x.toLowerCase());
  return memEntries()
    .filter(([key]) => key !== `${KV_PREFIX}partners`)
    .filter(([key, text]) => low.some((n) => key.toLowerCase().includes(n) || text.toLowerCase().includes(n)))
    .sort(([a], [b]) => (a < b ? -1 : 1));
};

resetMemoryKv();

// ---------------------------------------------------------------- an account with everything an account can hold

const TAG = await gloamAddress();
const FEES = { privatePaymentCents: 5, cashoutBps: 25, depositBps: 10 };

type Built = { partner: Awaited<ReturnType<typeof P.upsertPartner>>; owner: Address; secrets: string[]; keyIds: string[]; codes: string[]; addresses: string[]; txs: string[] };

async function fullAccount(name: string, seed: number): Promise<Built> {
  const owner = wallet();
  const partner = await P.upsertPartner(owner, { name, website: "https://example.com", x: `acct${seed}`, fees: FEES, feeTo: { robinhood: TAG } });
  // keys: one used, one rotated, one revoked
  const a = await createApiKey({ partnerId: partner.id, name: "a", env: "test", pepper });
  const b = await createApiKey({ partnerId: partner.id, name: "b", env: "test", pepper });
  const c = await createApiKey({ partnerId: partner.id, name: "c", env: "test", pepper });
  await meterApiKey(a.key.id);
  const rotated = await rotateApiKey({ partnerId: partner.id, keyId: b.key.id, pepper });
  await revokeApiKey({ partnerId: partner.id, keyId: c.key.id });
  // codes: one live, one revoked
  const live = await L.issueLinkCode({ partnerId: partner.id, by: "admin", label: "Fund button" });
  const gone = await L.issueLinkCode({ partnerId: partner.id, by: "partner" });
  await L.revokeLinkCode({ code: gone.code, partnerId: partner.id });
  // profile: approvals and a logo
  await P.setRelayApproved(partner.id, true);
  await P.setApprovedName(partner.id, true);
  await LG.setLogo(partner.id, png(64, 64), "upload");
  // addresses: one proven, one waiting
  const chain = AD.addressChains()[0]!;
  const proven = wallet().toLowerCase();
  const waiting = wallet().toLowerCase();
  await AD.setPartnerAddresses(partner.id, [{ chainId: chain.chainId, address: proven }, { chainId: chain.chainId, address: waiting }], "replace");
  await AD.verifyPartnerAddresses(partner.id, [{ chainId: chain.chainId, address: proven, signature: "0x01" as Hex }], async () => true);
  // activity on testnet and mainnet, by key, link and the on-chain match, a claim, fees, the relay ledger
  const p = (await P.getPartner(partner.id))!;
  const txs = [TX(seed * 100 + 1), TX(seed * 100 + 2), TX(seed * 100 + 3), TX(seed * 100 + 4), TX(seed * 100 + 5), TX(seed * 100 + 6)];
  await P.recordActivity({ partner: p, keyId: a.key.id, network: RH_TEST, kind: "deposit", txHash: txs[0]!, edge: { asset: USDG_TEST, amount: 5_000_000n } });
  await P.recordActivity({ partner: p, keyId: a.key.id, network: RH_TEST, kind: "private_payment", txHash: txs[1]! });
  await P.recordActivity({ partner: p, keyId: null, network: RH_TEST, kind: "cash_out", txHash: txs[2]!, source: "link", linkCode: live.code, linkBind: "relay", edge: { asset: USDG_TEST, amount: 2_000_000n }, vaultFee: 10_000n });
  await P.recordActivity({ partner: p, keyId: null, network: RH, kind: "cash_out", txHash: txs[3]!, source: "chain", edge: { asset: USDG, amount: 7_000_000n }, vaultFee: 35_000n, now: Date.now() - 30 * DAY });
  await P.claimTransaction(p, RH_TEST.chainId, txs[4]!);
  await F.recordFeeCharged({ partner: p, net: RH_TEST, txHash: txs[5]!, fee: { kind: "private_payment", asset: USDG_TEST, amount: 50_000n }, source: "api" });
  const base = { chainId: RH_TEST.chainId, network: RH_TEST.key, keyId: a.key.id, vault: null, asset: null, amount: null } as const;
  await S.noteSent(partner.id, { ...base, ts: Date.now(), action: "payment", txHash: txs[1]! });
  await S.noteSent(partner.id, { ...base, ts: Date.now(), action: "swap_refund", txHash: txs[4]! });
  await kv1(["HSET", k("sentres", partner.id, S.monthOf(Date.now())), `${RH_TEST.chainId}:${txs[1]}`, JSON.stringify({ status: "landed", block: "1", vault: null, fee: null, asset: null, amount: null })]);
  // counters from before mainnet and testnet were kept apart, and the replay flag
  await kv1(["HSET", k("stats", partner.id), "n:deposit", 1]);
  await P.readPartnerStats(partner.id, { tier: "testnet" });
  const hashes: string[] = [];
  for (const id of [a.key.id, b.key.id, c.key.id]) {
    const rec = JSON.parse((await kv1(["GET", k("keyrec", id)])) as string) as { hash: string };
    hashes.push(rec.hash);
  }
  return {
    partner: (await P.getPartner(partner.id))!,
    owner,
    secrets: [a.secret, rotated.secret],
    keyIds: [a.key.id, b.key.id, c.key.id, ...hashes],
    codes: [live.code, gone.code],
    addresses: [proven, waiting],
    txs,
  };
}

const acme = await fullAccount("Acme Test", 1);
const stays = await fullAccount("Stays Test", 2);
const needles = (b: Built) => [b.partner.id, b.owner, ...b.keyIds, ...b.codes, ...b.addresses, ...b.txs];

await test("before: the account holds keys, codes, a logo, addresses, activity, fees and a ledger, and they work", async () => {
  for (const s of acme.secrets) assert.equal(await relayCode(s), "bad_action");
  assert.ok(await L.resolveLinkCode(acme.codes[0]!));
  assert.ok(await LG.readLogo(acme.partner.id));
  assert.equal(await AD.addressOwner(AD.addressChains()[0]!.chainId, acme.addresses[0]!), acme.partner.id);
  assert.equal((await P.readPartnerStats(acme.partner.id, { tier: "testnet" })).totals.deposits, 1);
  assert.equal((await F.readFeesCharged(acme.partner.id, "testnet")).count, 1);
  const own = naming([acme.partner.id]);
  for (const prefix of ["partner:", "partnerkeys:", "links:", "links-live:", "addrs:", "events:", "stats2:", "stats:", "v2:", "feesum:", "feelog:", "relay-approved:", "name-ok:", "logo:", "logo-meta:", "owner:", "tx:", "txrec:", "feetx:", "sent:", "sentres:", "day2:", "addr-owner:", "keyrec:", "link:", "key:"]) {
    assert.ok(own.some((key) => key.startsWith(KV_PREFIX + prefix)), `the account holds a ${prefix} key before`);
  }
  const d = await adminList();
  assert.equal(d.totals.deposits, 2);
  assert.equal(d.totals.cashOuts, 2);
});

// ---------------------------------------------------------------- approve

await test("Approve clears the waiting state: the name and messages, by the calls the panel's buttons make", async () => {
  const w = await P.upsertPartner(wallet(), { name: "Waiting Shop" });
  let row = (await adminList()).partners.find((x) => x.id === w.id)!;
  assert.equal(row.nameAwaitingApproval, true);
  assert.equal(row.relayApproved, false);
  assert.equal(waitsForApproval(row), true, "Approve shows on the row");
  asAdmin();
  const name = await post({ id: w.id, approveName: true, name: row.name });
  assert.equal(name.status, 200);
  const msgs = await post({ id: w.id, relayApproved: true });
  assert.equal(msgs.status, 200);
  const saved = (await body(msgs)).data!.partner as Listed;
  assert.equal(saved.relayApproved, true);
  assert.equal(saved.nameAwaitingApproval, false);
  assert.equal(saved.approvedName, "Waiting Shop");
  row = (await adminList()).partners.find((x) => x.id === w.id)!;
  assert.equal(waitsForApproval(row), false, "Approve leaves the row");
  assert.equal(row.approvedName, "Waiting Shop");
  assert.equal(row.relayApproved, true);
  // a rename shows it waiting again, for the name only
  await P.upsertPartner(w.owner, { name: "Waiting Shop Two" });
  row = (await adminList()).partners.find((x) => x.id === w.id)!;
  assert.equal(waitsForApproval(row), true);
  assert.equal(row.relayApproved, true, "messages stay approved");
});

await test("Approve refuses a name renamed since the list loaded, and approves nothing with it", async () => {
  const w = await P.upsertPartner(wallet(), { name: "Before Rename" });
  const listed = (await adminList()).partners.find((x) => x.id === w.id)!;
  await P.upsertPartner(w.owner, { name: "After Rename" });
  asAdmin();
  const res = await post({ id: w.id, approveName: true, name: listed.name });
  assert.equal(res.status, 409);
  assert.equal((await body(res)).error?.code, "name_changed");
  // the row stops at the name: messages are not sent
  const row = (await adminList()).partners.find((x) => x.id === w.id)!;
  assert.equal(row.approvedName, null);
  assert.equal(row.relayApproved, false);
  assert.equal(waitsForApproval(row), true);
  // only an admin approves
  asNobody();
  assert.equal((await post({ id: w.id, relayApproved: true })).status, 401);
});

// ---------------------------------------------------------------- delete

await test("a non-admin is refused: no session is a 401, another site a 403, a bad body a 400, and nothing changes", async () => {
  const before = snapshot(needles(acme));
  asNobody();
  const res = await del(acme.partner.id);
  assert.equal(res.status, 401);
  assert.equal((await body(res)).error?.code, "unauthorized");
  // a partner's own session is not an admin's
  jar.__testCookies = { [SESSION_COOKIE]: createSession(acme.owner, HOST)! };
  assert.equal((await del(acme.partner.id)).status, 401);
  asAdmin();
  assert.equal((await del(acme.partner.id, "https://elsewhere.example")).status, 403);
  assert.equal((await post({ id: acme.partner.id, delete: "yes" })).status, 400, "only delete: true deletes");
  assert.equal((await post({ id: acme.partner.id, delete: 1 })).status, 400);
  asNobody();
  assert.deepEqual(snapshot(needles(acme)), before, "the store is unchanged");
  assert.equal(await relayCode(acme.secrets[0]!), "bad_action", "its key still passes");
});

const stayedBefore = snapshot(needles(stays));
let deletedResult: Record<string, unknown> = {};

await test("an admin deletes it: a 200 that says what went", async () => {
  asAdmin();
  const res = await del(acme.partner.id);
  assert.equal(res.status, 200);
  deletedResult = (await body(res)).data!.deleted as Record<string, unknown>;
  assert.equal(deletedResult.id, acme.partner.id);
  assert.equal(deletedResult.name, "Acme Test");
  assert.equal(deletedResult.owner, acme.owner.toLowerCase());
  assert.equal(deletedResult.keys, 3, "active, rotated and revoked keys");
  assert.equal(deletedResult.codes, 2, "live and revoked codes");
  assert.equal(deletedResult.addresses, 2);
  assert.equal(deletedResult.activity, 4);
  // four counted, one claimed as a refund, one fee
  assert.equal(deletedResult.claims, 6);
  asNobody();
});

await test("nothing in the store names it: id, key ids and hashes, codes, addresses, wallet, transactions", async () => {
  assert.deepEqual(naming(needles(acme)), []);
  assert.equal(await P.getPartner(acme.partner.id), null);
  assert.equal(await P.getPartnerByOwner(acme.owner), null);
  assert.equal(await P.removedNoticeFor(acme.owner), null, "no removal notice either");
  assert.equal(await LG.readLogo(acme.partner.id), null);
  assert.equal((await logoGet(req(`/api/partners/logo/${acme.partner.id}`) as never, { params: Promise.resolve({ id: acme.partner.id }) } as never)).status, 404);
  for (const t of acme.txs) assert.equal(await P.attributedTo(RH_TEST.chainId, t), null);
  assert.equal(await P.attributedTo(RH.chainId, acme.txs[3]!), null);
  assert.equal(await P.countedRecord(RH_TEST.chainId, acme.txs[0]!), null);
});

await test("its API keys and link codes stop working", async () => {
  for (const s of acme.secrets) {
    assert.equal(await lookupApiKey(s, pepper), null);
    assert.equal(await relayCode(s), "invalid_key");
  }
  assert.deepEqual(await listApiKeys(acme.partner.id), []);
  for (const c of acme.codes) {
    assert.equal(await L.getLinkCode(c), null);
    assert.equal(await L.resolveLinkCode(c), null);
  }
  assert.deepEqual(await L.listLinkCodes(acme.partner.id), []);
  await assert.rejects(L.issueLinkCode({ partnerId: acme.partner.id, by: "admin" }), /No partner/);
});

await test("off the list and out of the totals; the other account is untouched", async () => {
  const listed = await P.listPartners();
  assert.ok(!listed.some((p) => p.id === acme.partner.id));
  const d = await adminList();
  assert.ok(!d.partners.some((p) => p.id === acme.partner.id));
  assert.equal(d.totals.deposits, 1, "only the other account's deposit");
  assert.equal(d.totals.cashOuts, 1);
  const main = await adminList("mainnet");
  assert.equal(main.totals.cashOuts, 1, "the mainnet match is gone with it");
  assert.ok(!(await AD.addressBook()).get(AD.addressChains()[0]!.chainId)?.has(acme.addresses[0]!), "its proven address is free");
  assert.deepEqual(snapshot(needles(stays)), stayedBefore, "not one key of the other account changed");
  for (const s of stays.secrets) assert.equal(await relayCode(s), "bad_action");
  assert.ok(await L.resolveLinkCode(stays.codes[0]!));
});

await test("the owner wallet signs up again as a fresh account, with no removal notice", async () => {
  const s = await body(await sessionGet(req("/api/partners/session", { cookie: sessionOf(acme.owner) }) as never));
  assert.equal(s.data!.partner, null);
  assert.equal(s.data!.removed, null);
  const made = await accountPut(req("/api/partners/account", { method: "PUT", cookie: sessionOf(acme.owner), body: { name: "Acme Test" } }) as never);
  assert.equal(made.status, 200);
  const fresh = (await body(made)).data!.partner as { id: string; relayApproved: boolean; approvedName: string | null; logo: unknown };
  assert.notEqual(fresh.id, acme.partner.id);
  assert.equal(fresh.relayApproved, false);
  assert.equal(fresh.approvedName, null);
  assert.equal(fresh.logo, null);
  assert.deepEqual(await listApiKeys(fresh.id), []);
  assert.deepEqual(await L.listLinkCodes(fresh.id), []);
  assert.deepEqual(await AD.getPartnerAddresses(fresh.id), {});
  const st = await P.readPartnerStats(fresh.id, { tier: "testnet" });
  assert.equal(st.totals.deposits + st.totals.privatePayments + st.totals.cashOuts, 0);
  assert.equal((await F.readFeesCharged(fresh.id, "testnet")).count, 0);
  assert.equal(await relayCode(acme.secrets[0]!), "invalid_key", "the old keys stay dead");
});

await test("delete is idempotent: a second call is a clean 404, as is an unknown or malformed id", async () => {
  asAdmin();
  const again = await del(acme.partner.id);
  assert.equal(again.status, 404);
  assert.equal((await body(again)).error?.code, "not_found");
  assert.equal(await deletePartner(acme.partner.id), null);
  assert.equal((await del("ptr_nobody00")).status, 404);
  assert.equal((await del("not-an-id")).status, 404);
  asNobody();
  assert.ok(await P.getPartnerByOwner(acme.owner), "the wallet's new account is untouched");
});

await test("a hidden account deletes the same way", async () => {
  const h = await fullAccount("Hidden Test", 3);
  await P.setHidden(h.partner.id, true);
  let d = await adminList();
  assert.equal(d.partners.find((p) => p.id === h.partner.id)?.hidden, true);
  const totals = d.totals.deposits;
  asAdmin();
  const res = await del(h.partner.id);
  assert.equal(res.status, 200);
  asNobody();
  assert.deepEqual(naming(needles(h)), []);
  d = await adminList();
  assert.ok(!d.partners.some((p) => p.id === h.partner.id), "gone from the list, hidden ones shown or not");
  assert.equal(d.totals.deposits, totals, "it was out of the totals already, and they stay");
  for (const s of h.secrets) assert.equal(await relayCode(s), "invalid_key");
});

await test("a removed account deletes too; a newer account of its wallet is untouched", async () => {
  const r = await fullAccount("Removed Test", 4);
  assert.ok(await removePartner(r.partner.id));
  assert.ok(naming([r.partner.id]).length > 0, "removing kept its history");
  const newer = await accountPut(req("/api/partners/account", { method: "PUT", cookie: sessionOf(r.owner), body: { name: "Removed Fresh" } }) as never);
  const newerId = ((await body(newer)).data!.partner as { id: string }).id;
  asAdmin();
  const res = await del(r.partner.id);
  assert.equal(res.status, 200);
  asNobody();
  assert.deepEqual(naming([r.partner.id, ...r.keyIds, ...r.codes, ...r.addresses, ...r.txs]), []);
  assert.equal((await P.getPartnerByOwner(r.owner))?.id, newerId, "the wallet keeps its newer account");
  assert.equal(await P.removedNoticeFor(r.owner), null, "the old notice named the deleted account");
});

await test("a delete that stopped partway is still listed, and the next call finishes it", async () => {
  const half = await fullAccount("Halfway Test", 5);
  // a delete that stopped right after its first write, the mark that shuts the account
  await kv1(["SET", k("removed", half.partner.id), JSON.stringify({ id: half.partner.id, owner: half.owner.toLowerCase(), name: "Halfway Test", createdAt: 1, removedAt: Date.now() })]);
  assert.equal(await relayCode(half.secrets[0]!), "invalid_key", "already shut");
  assert.ok((await P.listPartners()).some((p) => p.id === half.partner.id), "still listed, so Delete can be pressed again");
  asAdmin();
  assert.equal((await del(half.partner.id)).status, 200);
  asNobody();
  assert.deepEqual(naming(needles(half)), []);
});

await test("a claim past the activity list is freed later, and the deleted account's counters are not written back", async () => {
  const x = await fullAccount("Old Claims", 6);
  const old = TX(9_999);
  await P.recordActivity({ partner: x.partner, keyId: null, network: RH_TEST, kind: "cash_out", txHash: old, source: "link", edge: { asset: USDG_TEST, amount: 1_000_000n } });
  // the list keeps the latest 200: this one fell out of it
  const events = (await kv1(["LRANGE", k("events", x.partner.id), 0, -1])) as string[];
  await kv1(["LREM", k("events", x.partner.id), 0, events.find((e) => e.includes(old.slice(2)))!]);
  assert.ok(await deletePartner(x.partner.id));
  assert.ok(await P.countedRecord(RH_TEST.chainId, old), "out of reach, so left to lapse");
  // the on-chain match moving it to another account takes it back: nothing is written for the deleted one
  const back = await P.reverseActivity(RH_TEST.chainId, old);
  assert.equal(back?.partnerId, x.partner.id);
  assert.equal(await P.attributedTo(RH_TEST.chainId, old), null, "the claim is free");
  assert.deepEqual(naming([x.partner.id]), [], "no counters written back under its id");
  // a live account's reversal still takes its counters back
  const live = (await P.getPartner(stays.partner.id))!;
  const t = TX(8_888);
  await P.recordActivity({ partner: live, keyId: null, network: RH_TEST, kind: "cash_out", txHash: t, source: "link", edge: { asset: USDG_TEST, amount: 1_000_000n } });
  assert.equal((await P.readPartnerStats(live.id, { tier: "testnet" })).totals.cashOuts, 2);
  await P.reverseActivity(RH_TEST.chainId, t);
  assert.equal((await P.readPartnerStats(live.id, { tier: "testnet" })).totals.cashOuts, 1);
});

await test("the tab: Approve and Delete on each row, an in-page confirm, never confirm()", () => {
  const src = readFileSync(new URL("../src/components/admin/tabs/Partners.tsx", import.meta.url), "utf8");
  assert.ok(!/\bconfirm\(/.test(src.replace(/setConfirm\w*\(/g, "")), "no browser confirm()");
  assert.ok(!/\u2014/.test(src), "no em dashes");
  assert.match(src, /Delete for good/);
  assert.match(src, /can&apos;t be undone/);
  assert.match(src, /can sign up again as a new account/);
  // the same server calls the panel's buttons make, then delete
  assert.match(src, /\{ id: p\.id, approveName: true, name: p\.name \}/);
  assert.match(src, /\{ id: p\.id, relayApproved: true \}/);
  assert.match(src, /\{ id: p\.id, delete: true \}/);
  assert.match(src, /waitsForApproval\(x\) && \(/, "Approve shows only while something waits");
  // Remove stays as it was
  assert.match(src, /\{ id: p\.id, remove: true \}/);
  assert.match(src, /Remove for good/);
  assert.equal(waitsForApproval({ nameAwaitingApproval: false, relayApproved: true }), false);
  assert.equal(waitsForApproval({ nameAwaitingApproval: true, relayApproved: true }), true);
  assert.equal(waitsForApproval({ nameAwaitingApproval: false, relayApproved: false }), true);
});

console.log(`\n${passed} partner approve and delete tests passed`);
process.exit(0);
