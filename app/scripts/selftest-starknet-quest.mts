/**
 * Self-test: the Gloam quest on Starknet Quest (lib/starknetPrivacy/quest,
 * questServer, /api/starknet/quest and /api/starknet/quest/link), with the
 * node faked and the in-process store: no request leaves the process.
 *
 *  - the link hash: poseidon(domain, wallet, account), pinned; the same for any
 *    case or zero padding of an address; another wallet, another account or the
 *    two swapped give another hash; an address that isn't one throws.
 *  - verifyLink: a real signature by the account's own key passes, for keys
 *    whose point has either y; another key, another account, a changed wallet,
 *    a changed or out-of-range signature and malformed input are refused.
 *  - eligibility from the pool's events: opened only by a ViewingKeySet for the
 *    account sent by a relay; deposited the sum of the account's USDC Deposit
 *    amounts sent by a relay (another sender, token, account or selector, and
 *    malformed amounts, left out); the threshold met at exactly the minimum;
 *    older relays from STARKNET_QUEST_RELAYS.
 *  - the link route: off unless STARKNET_QUEST_ENABLED; same-origin only; a bad
 *    signature refused; the first link wins on both sides (the same pair again
 *    is fine); the account's owner is told which wallet it is linked to.
 *  - the check route: off unless enabled; "link" with no link; open and deposit
 *    read page by page, counting only the relay's transactions; a pass kept (no
 *    second read), a miss kept 30 seconds; the answer never names the account
 *    or an amount, and matches "eligible":true only when it passes.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-starknet-quest.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { ec, hash, num, shortString } from "starknet";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};

const RELAY = "0x4599d3c3b2563458752733b983e57d3df55decfbc66f33d432ca8f5db3ae4ec";
const OLD_RELAY = "0x25a6c9f0c15ef30c139065096b4b8e563e6b86191fd600a4f0616df8f22fb77";
const STRANGER = "0x6ed22475ef6536b5cfce2ce9481620a2391803ece0408f3d440b08295aa564e";
const USDC = "0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb";
const STRK = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";
const NODE = "https://node.selftest/rpc";

const env = process.env as Record<string, string | undefined>;
for (const k of Object.keys(env)) if (k.startsWith("NEXT_PUBLIC_STARKNET_") || k.startsWith("STARKNET_") || k.startsWith("GLOAM_STARKNET_")) delete env[k];
delete env.UPSTASH_REDIS_REST_URL;
delete env.UPSTASH_REDIS_REST_TOKEN;
env.NEXT_PUBLIC_STARKNET_NETWORK = "mainnet";
env.STARKNET_RPC_URL = NODE;
env.GLOAM_STARKNET_RELAYER_ADDRESS = RELAY;
// The relay's key: a throwaway made here, in this process only.
env.GLOAM_STARKNET_RELAYER_SECRET = "0x0" + randomBytes(30).toString("hex");

const quest = await import("../src/lib/starknetPrivacy/quest");
const qs = await import("../src/lib/starknetPrivacy/questServer");
const account = await import("../src/lib/starknetPrivacy/account");
const config = await import("../src/lib/starknetPrivacy/config");
const checkRoute = await import("../src/app/api/starknet/quest/route");
const linkRoute = await import("../src/app/api/starknet/quest/link/route");
const { resetMemoryKv } = await import("../src/lib/partnersKv");

let pass = 0;
const ok = (c: unknown, msg: string) => {
  assert.ok(c, msg);
  pass++;
};
const eq = <T,>(a: T, b: T, msg: string) => {
  assert.deepEqual(a, b, msg);
  pass++;
};
const throws = (f: () => unknown, msg: string) => {
  assert.throws(f, msg);
  pass++;
};

const enc = new TextEncoder();
const N: bigint = ec.starkCurve.CURVE.n;
const pad = (a: string) => "0x" + BigInt(a).toString(16).padStart(64, "0");

/* ------------------------------------------------------------------ the link hash */
{
  const W = "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
  const A = "0x7f20127b20b8e0a57392543f80ade598275a1de469cd9897686ee56a2ab6d87";
  eq(quest.QUEST_LINK_DOMAIN, "gloam/starknet-quest/v1", "the domain never changes");
  const h = quest.linkMessageHash(W, A);
  eq(h, num.toHex(BigInt(hash.computePoseidonHashOnElements([shortString.encodeShortString("gloam/starknet-quest/v1"), W, A]))), "poseidon of domain, wallet, account");
  eq(h, "0x1d3ff3597ce52d64c990c56ce22ff2ac482a7dd6c027151d686b8b66b235e26", "pinned: the hash for a fixed pair never changes");
  eq(quest.linkMessageHash(W.toUpperCase().replace("0X", "0x"), pad(A)), h, "case and zero padding don't change it");
  eq(quest.linkMessageHash("0x123", A), quest.linkMessageHash(pad("0x123"), A.toUpperCase().replace("0X", "0x")), "short and padded wallets hash the same");
  ok(quest.linkMessageHash("0x1234", A) !== h, "another wallet, another hash");
  ok(quest.linkMessageHash(W, "0x1234") !== h, "another account, another hash");
  ok(quest.linkMessageHash(A, W) !== h, "wallet and account swapped, another hash");
  throws(() => quest.linkMessageHash("0x0", A), "zero isn't an address");
  throws(() => quest.linkMessageHash("hello", A), "text isn't an address");
  throws(() => quest.linkMessageHash(W, "0x" + "f".repeat(64)), "2^256 - 1 is past the felt range");
  eq(quest.questAddress(pad("0xabc")), "0xabc", "an address in one form");
  eq(quest.questAddress("0x" + (1n << 251n).toString(16)), null, "2^251 is not an address");
  eq(quest.questAddress(" 0xAbC "), "0xabc", "trimmed and lower case");
  eq(quest.questAddress(123 as unknown as string), null, "a number is not an address");
}

/* ------------------------------------------------------------------ verifyLink */
const seedKeys = async (tag: string) => account.keysFromSeed(enc.encode(`gloam quest selftest ${tag}`.padEnd(32, "-")), 0);
const QUEST_WALLET = "0x05c2f3e6a1b7d9e0f4a3c2b1d0e9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1";
const me = await seedKeys("me");
const other = await seedKeys("other");
{
  const link = quest.signLink(me.accountKey, me.publicKey, QUEST_WALLET, me.address);
  eq(link.account, quest.questAddress(me.address), "the link names the account");
  eq(link.wallet, quest.questAddress(QUEST_WALLET), "and the wallet, in one form");
  ok(quest.verifyLink(link), "a real signature by the account's key passes");
  ok(quest.verifyLink({ ...link, wallet: pad(link.wallet), account: pad(link.account), publicKey: pad(link.publicKey) }), "padded forms pass the same");
  ok(quest.verifyLink({ ...link, signature: [BigInt(link.signature[0]).toString(), BigInt(link.signature[1]).toString()] }), "a decimal signature passes");
  ok(!quest.verifyLink({ ...link, wallet: "0x1234" }), "a changed wallet is refused");
  ok(!quest.verifyLink({ ...link, account: other.address }), "another account is refused");
  ok(!quest.verifyLink({ ...link, publicKey: other.publicKey }), "another public key is refused (the account isn't its)");
  const forged = quest.signLink(other.accountKey, other.publicKey, QUEST_WALLET, me.address);
  ok(!quest.verifyLink({ ...forged, publicKey: me.publicKey }), "a signature by another key is refused");
  ok(!quest.verifyLink(forged), "another key over this account is refused (the account isn't its)");
  const theirs = quest.signLink(other.accountKey, other.publicKey, QUEST_WALLET, other.address);
  ok(quest.verifyLink(theirs), "the other account's own link passes");
  ok(!quest.verifyLink({ ...link, signature: theirs.signature }), "another account's signature over this link is refused");
  ok(!quest.verifyLink({ ...link, signature: [link.signature[0], num.toHex(BigInt(link.signature[1]) + 1n)] }), "a changed s is refused");
  ok(!quest.verifyLink({ ...link, signature: [num.toHex(BigInt(link.signature[0]) ^ 1n), link.signature[1]] }), "a changed r is refused");
  ok(!quest.verifyLink({ ...link, signature: [link.signature[0], num.toHex(BigInt(link.signature[1]) + N)] }), "s past the curve order is refused");
  ok(!quest.verifyLink({ ...link, signature: ["0x0", link.signature[1]] }), "r = 0 is refused");
  ok(!quest.verifyLink({ ...link, signature: [link.signature[0]] as unknown as [string, string] }), "one felt is refused");
  ok(!quest.verifyLink({ ...link, signature: [...link.signature, "0x1"] as unknown as [string, string] }), "three felts are refused");
  ok(!quest.verifyLink({ ...link, signature: "0xabc" as unknown as [string, string] }), "a string signature is refused");
  ok(!quest.verifyLink({ ...link, publicKey: "0x0" }), "a zero key is refused");
  ok(!quest.verifyLink({ ...link, publicKey: undefined }), "no key is refused");
  ok(!quest.verifyLink({}), "nothing is refused");
  // Stark keys are x alone: both points with that x must work, as Starknet's own check does.
  let odd = 0;
  let even = 0;
  for (let i = 0; i < 24; i++) {
    const k = await seedKeys(`many ${i}`);
    const full = ec.starkCurve.getPublicKey(num.toHex(k.accountKey), true);
    if (full[0] === 3) odd++;
    else even++;
    const l = quest.signLink(k.accountKey, k.publicKey, QUEST_WALLET, k.address);
    assert.ok(quest.verifyLink(l), `key ${i} passes`);
    assert.ok(!quest.verifyLink({ ...l, wallet: me.address }), `key ${i} with a changed wallet is refused`);
  }
  ok(odd > 0 && even > 0, `keys of both y parities were checked (${even} even, ${odd} odd)`);
}

/* ------------------------------------------------------------------ eligibility */
const D = num.toHex(hash.getSelectorFromName("Deposit"));
const V = num.toHex(hash.getSelectorFromName("ViewingKeySet"));
eq(quest.DEPOSIT_SELECTOR, D, "Deposit's selector");
eq(quest.VIEWING_KEY_SET_SELECTOR, V, "ViewingKeySet's selector");
const ME = quest.questAddress(me.address)!;
const OTHER = quest.questAddress(other.address)!;
const usdc = (n: number) => BigInt(Math.round(n * 1e6));
const dep = (acct: string, token: string, amount: bigint | string, sender: string | null) => ({ keys: [D, acct, token], data: [typeof amount === "string" ? amount : num.toHex(amount)], sender });
const vks = (acct: string, sender: string | null) => ({ keys: [V, acct, "0x1234"], data: ["0x1", "0x2"], sender });
{
  const base = { account: ME, token: USDC, relays: [RELAY], min: usdc(20) };
  const at = (viewingKeySets: ReturnType<typeof vks>[], deposits: ReturnType<typeof dep>[], over: Partial<typeof base> = {}) =>
    quest.questEligibility({ ...base, ...over, viewingKeySets, deposits });
  eq(at([], []).eligible, { open: false, deposit: false }, "nothing done, nothing passes");
  eq(at([vks(ME, RELAY)], []).eligible.open, true, "a ViewingKeySet sent by the relay: opened");
  eq(at([vks(pad(ME), pad(RELAY))], []).eligible.open, true, "padded keys and senders read the same");
  eq(at([vks(ME, STRANGER)], []).eligible.open, false, "a ViewingKeySet sent by someone else: not opened through Gloam");
  eq(at([vks(ME, null)], []).eligible.open, false, "a sender that couldn't be read doesn't count");
  eq(at([vks(OTHER, RELAY)], []).eligible.open, false, "another account's ViewingKeySet: not this one's");
  eq(at([{ ...vks(ME, RELAY), keys: [D, ME, "0x1234"] }], []).eligible.open, false, "another selector is not an open");
  eq(at([], [dep(ME, USDC, usdc(20), RELAY)]).eligible.deposit, true, "exactly the minimum passes");
  eq(at([], [dep(ME, USDC, usdc(19.999999), RELAY)]).eligible.deposit, false, "one base unit short does not");
  eq(at([], [dep(ME, USDC, usdc(12), RELAY), dep(ME, USDC, usdc(8), RELAY)]).deposited, usdc(20), "deposits add up");
  eq(at([], [dep(ME, USDC, usdc(12), RELAY), dep(ME, USDC, usdc(8), RELAY)]).eligible.deposit, true, "and the sum passes");
  eq(at([], [dep(ME, USDC, usdc(12), RELAY), dep(ME, USDC, usdc(50), STRANGER)]).deposited, usdc(12), "a deposit someone else sent is left out");
  eq(at([], [dep(ME, USDC, usdc(12), RELAY), dep(ME, STRK, usdc(50), RELAY)]).deposited, usdc(12), "another token is left out");
  eq(at([], [dep(ME, USDC, usdc(12), RELAY), dep(OTHER, USDC, usdc(50), RELAY)]).deposited, usdc(12), "another account's deposit is left out");
  eq(at([], [dep(ME, USDC, usdc(12), RELAY), { ...dep(ME, USDC, usdc(50), RELAY), keys: [V, ME, USDC] }]).deposited, usdc(12), "another selector is left out");
  eq(at([], [dep(ME, USDC, usdc(12), RELAY), dep(ME, USDC, "0x" + (1n << 128n).toString(16), RELAY), dep(ME, USDC, "nope", RELAY)]).deposited, usdc(12), "an amount past u128 or not a number is left out");
  eq(at([], [dep(ME, USDC, usdc(30), OLD_RELAY)]).eligible.deposit, false, "an older relay counts only when listed");
  eq(at([], [dep(ME, USDC, usdc(30), OLD_RELAY)], { relays: quest.questRelays(RELAY, ` ${OLD_RELAY}, nope,,`) }).eligible.deposit, true, "listed in STARKNET_QUEST_RELAYS, it counts");
  eq(at([], [dep(ME, USDC, usdc(30), RELAY)], { min: usdc(50) }).eligible.deposit, false, "a higher minimum is not met by less");
  eq(at([], [], { min: 0n }).eligible.deposit, false, "a minimum of 0 still needs a deposit");
  eq(at([vks(ME, RELAY)], [dep(ME, USDC, usdc(5), RELAY)]).eligible, { open: true, deposit: false }, "opened and short of the minimum");
  eq(quest.questRelays(RELAY, `${pad(RELAY)},${OLD_RELAY.toUpperCase().replace("0X", "0x")}`), [quest.questAddress(RELAY), quest.questAddress(OLD_RELAY)], "relays in one form, no repeats");
  eq(quest.questRelays(null, undefined), [], "no relay, none");
  eq(quest.questEventKeys(pad(ME), USDC), { open: [[V], [ME]], deposit: [[D], [ME], [num.toHex(BigInt(USDC))]] }, "the node filters by selector, account and token");
}

/* ------------------------------------------------------------------ settings */
{
  const s = qs.questSettings({ ...env });
  ok(s, "mainnet settings");
  eq(s!.pool, config.STARKNET_MAINNET_POOL, "the canonical pool");
  eq(s!.token.address, "0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb", "Circle's USDC");
  eq(s!.min, 20_000_000n, "20 USDC by default");
  eq(s!.fromBlock, 18_491_031, "from the first block of 25 November 2026 by default");
  eq(s!.relays, [quest.questAddress(RELAY)], "the relay from GLOAM_STARKNET_RELAYER_ADDRESS");
  eq(s!.upstream, NODE, "the node from STARKNET_RPC_URL");
  const t = qs.questSettings({ ...env, STARKNET_QUEST_MIN_USDC: "25.5", STARKNET_QUEST_FROM_BLOCK: "18600000", STARKNET_QUEST_RELAYS: OLD_RELAY })!;
  eq([t.min, t.fromBlock, t.relays.length], [25_500_000n, 18_600_000, 2], "the minimum, the first block and older relays from the environment");
  eq(qs.questSettings({ ...env, STARKNET_QUEST_MIN_USDC: "0", STARKNET_QUEST_FROM_BLOCK: "soon" })!.min, 20_000_000n, "a minimum of 0 falls back to 20");
  eq(qs.questSettings({ ...env, STARKNET_QUEST_FROM_BLOCK: "soon" })!.fromBlock, 18_491_031, "a first block that isn't a number falls back");
}

/* ------------------------------------------------------------------ the routes, against a fake node */
type Ev = { keys: string[]; data: string[]; transaction_hash: string; from_address: string; block_number: number };
const chain: Ev[] = [];
const senders = new Map<string, string>();
let nodeCalls = 0;
const pageSize = 1;
const pool = config.STARKNET_MAINNET_POOL;
function addEvent(keys: string[], data: string[], sender: string) {
  const tx = "0x" + randomBytes(31).toString("hex");
  chain.push({ keys, data, transaction_hash: tx, from_address: pool, block_number: 18_600_000 + chain.length });
  senders.set(tx, sender);
}
const matches = (e: Ev, filter: string[][]) => filter.every((want, i) => want.length === 0 || want.some((w) => e.keys[i] !== undefined && BigInt(w) === BigInt(e.keys[i]!)));
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url !== NODE) throw new Error(`unexpected fetch ${url}`);
  nodeCalls++;
  const body = JSON.parse(String(init?.body));
  const answer = (c: { id: unknown; method: string; params: unknown }) => {
    if (c.method === "starknet_getEvents") {
      const f = (c.params as { filter: { address: string; keys: string[][]; continuation_token?: string; from_block: { block_number: number } } }).filter;
      assert.equal(BigInt(f.address), BigInt(pool), "events are read from the pool");
      const all = chain.filter((e) => e.block_number >= f.from_block.block_number && matches(e, f.keys));
      const at = Number(f.continuation_token ?? "0");
      const page = all.slice(at, at + pageSize);
      return { jsonrpc: "2.0", id: c.id, result: { events: page, ...(at + pageSize < all.length ? { continuation_token: String(at + pageSize) } : {}) } };
    }
    if (c.method === "starknet_getTransactionByHash") {
      const h = (c.params as string[])[0]!;
      const s = senders.get(h);
      return s ? { jsonrpc: "2.0", id: c.id, result: { type: "INVOKE", sender_address: s } } : { jsonrpc: "2.0", id: c.id, error: { code: 29, message: "Transaction hash not found" } };
    }
    return { jsonrpc: "2.0", id: c.id, error: { code: -32601, message: "no" } };
  };
  return Response.json(Array.isArray(body) ? body.map(answer) : answer(body));
}) as typeof fetch;

const ORIGIN = "https://www.gloam.trade";
const post = (body: unknown, headers: Record<string, string> = {}) =>
  linkRoute.POST(new Request(`${ORIGIN}/api/starknet/quest/link`, { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.7", ...headers }, body: JSON.stringify(body) }));
const check = async (addr: string, step: string) => {
  const res = await checkRoute.GET(new Request(`${ORIGIN}/api/starknet/quest?addr=${addr}&step=${step}`, { headers: { "x-forwarded-for": "198.51.100.9" } }));
  return { status: res.status, text: await res.text() };
};
const passes = (text: string) => /"eligible":true/.test(text);

try {
  resetMemoryKv();
  const link = quest.signLink(me.accountKey, me.publicKey, QUEST_WALLET, me.address);

  // Off unless STARKNET_QUEST_ENABLED is "1".
  eq((await post(link)).status, 404, "link: off by default");
  eq((await check(QUEST_WALLET, "open")).status, 404, "check: off by default");
  env.STARKNET_QUEST_ENABLED = "1";

  // The link route.
  eq((await post(link, { "sec-fetch-site": "cross-site" })).status, 403, "link: another site is refused");
  eq((await post({ ...link, wallet: "0x1234" })).status, 400, "link: a signature over another wallet is refused");
  eq(await (await post({ ...link, wallet: "0x1234" })).json(), { error: "bad_signature" }, "and says why");
  eq((await post({ ...link, wallet: "nope" })).status, 400, "link: a wallet that isn't an address is refused");
  eq(await (await post({ ...link, wallet: link.account })).json(), { error: "same_account" }, "link: the account itself is not a quest wallet");
  const first = await post(link);
  eq([first.status, await first.json()], [200, { ok: true, wallet: link.wallet }], "link: the first link is kept");
  eq((await post({ ...link, wallet: pad(link.wallet) })).status, 200, "link: the same pair again (padded) is fine");
  const otherWallet = "0x0777";
  const sameAccount = await post(quest.signLink(me.accountKey, me.publicKey, otherWallet, me.address));
  eq([sameAccount.status, await sameAccount.json()], [409, { error: "already_linked", taken: "account", linked: link.wallet }], "link: this account is already linked, and its owner is told to which wallet");
  const sameWallet = await post(quest.signLink(other.accountKey, other.publicKey, QUEST_WALLET, other.address));
  eq([sameWallet.status, await sameWallet.json()], [409, { error: "already_linked", taken: "wallet" }], "link: a wallet another account linked is refused, without naming that account");
  eq((await post(quest.signLink(other.accountKey, other.publicKey, otherWallet, other.address))).status, 200, "link: the other account links its own wallet");

  // The check route.
  eq((await check("nope", "open")).status, 400, "check: an address that isn't one is refused");
  eq((await check(QUEST_WALLET, "swap")).status, 400, "check: a step that isn't one is refused");
  const unlinked = await check("0x0abc", "open");
  eq([unlinked.status, unlinked.text], [200, '{"eligible":false,"step":"link"}'], "check: a wallet with no link is told to link");
  ok(!passes(unlinked.text), "and it doesn't match the quest's pattern");

  // Not opened yet; then opened by someone else (doesn't count); then by the relay.
  nodeCalls = 0;
  const notYet = await check(pad(QUEST_WALLET), "open");
  eq(notYet.text, '{"eligible":false,"step":"open"}', "check: linked, not opened");
  ok(nodeCalls > 0, "it read the node");
  addEvent([V, ME, "0x99"], ["0x1", "0x2"], STRANGER);
  addEvent([V, OTHER, "0x98"], ["0x1", "0x2"], RELAY);
  nodeCalls = 0;
  eq((await check(QUEST_WALLET, "open")).text, '{"eligible":false,"step":"open"}', "a miss is kept for 30 seconds");
  eq(nodeCalls, 0, "with no read");
  qs.resetQuestMisses();
  eq((await check(QUEST_WALLET, "open")).text, '{"eligible":false,"step":"open"}', "an open sent by someone else, or another account's, doesn't pass");
  addEvent([V, ME, "0x97"], ["0x1", "0x2"], RELAY);
  qs.resetQuestMisses();
  nodeCalls = 0;
  const opened = await check(QUEST_WALLET, "open");
  eq([opened.status, opened.text], [200, '{"eligible":true}'], "check: opened through Gloam's relay passes, read over pages");
  ok(passes(opened.text), "and matches the quest's pattern");
  ok(nodeCalls >= 3, "the events came over more than one page");
  nodeCalls = 0;
  eq((await check(QUEST_WALLET, "open")).text, '{"eligible":true}', "a pass is kept");
  eq(nodeCalls, 0, "with no read");

  // Deposits: someone else's send and another token don't count; the relay's add up to the minimum.
  addEvent([D, ME, USDC], [num.toHex(usdc(15))], RELAY);
  addEvent([D, ME, USDC], [num.toHex(usdc(100))], STRANGER);
  addEvent([D, ME, STRK], [num.toHex(usdc(100))], RELAY);
  addEvent([D, OTHER, USDC], [num.toHex(usdc(100))], RELAY);
  qs.resetQuestMisses();
  const short = await check(QUEST_WALLET, "deposit");
  eq(short.text, '{"eligible":false,"step":"deposit"}', "check: 15 USDC through the relay is short of 20");
  ok(!short.text.includes(ME.slice(2, 12)) && !short.text.includes("15"), "the answer names neither the account nor an amount");
  addEvent([D, ME, USDC], [num.toHex(usdc(5))], RELAY);
  qs.resetQuestMisses();
  const funded = await check(QUEST_WALLET, "deposit");
  eq([funded.status, funded.text], [200, '{"eligible":true}'], "check: 15 + 5 USDC through the relay passes");
  eq((await check("0x0777", "deposit")).text, '{"eligible":true}', "the other account's own 100 USDC through the relay passes for its own wallet");

  // The node failing says so, and keeps nothing.
  const before = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("down");
  }) as typeof fetch;
  qs.resetQuestMisses();
  const down = await check("0x0777", "open");
  eq([down.status, down.text], [503, '{"eligible":false,"step":"open","error":"unavailable"}'], "check: a node that doesn't answer says so");
  globalThis.fetch = before;
  eq((await check("0x0777", "open")).text, '{"eligible":true}', "and the next check reads again: the other account's open came through the relay");
} finally {
  globalThis.fetch = realFetch;
}

console.log(`\nselftest-starknet-quest: ${pass} checks passed`);
