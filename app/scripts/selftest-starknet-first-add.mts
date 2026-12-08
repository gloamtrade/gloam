/**
 * Self-test: "your first private deposit on Starknet is on us"
 * (lib/starknetPrivacy/server firstAddRule, firstAddStore, relaySend; GET
 * /api/starknet/relay with an x-gloam-account header), with the chain and the node faked and the
 * shared store in memory: no request leaves the process.
 *
 *  - the rule: off unless STARKNET_FIRST_ADD_FREE_PER_DAY, mainnet only, never
 *    above STARKSCAN_DAILY_PROOFS, a 5 USDC minimum by default.
 *  - an account's first add with no fee in it is sent, and claimed for good;
 *    its second is refused as before (fee_missing); one below the minimum, on a
 *    testnet, with the rule off, or with a fee withdrawal short of the fee is
 *    refused too; an add that pays the fee still goes, used or not.
 *  - the day's budget: once used, a free add is refused (first_add_gone) and
 *    nothing is sent.
 *  - a store that can't answer: the add pays the fee (fail closed).
 *  - a send that fails gives the claim back.
 *  - GET says whether it is on, and for one account whether its next add is
 *    free, never a count.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-starknet-first-add.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { num, type Call } from "starknet";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};

const RELAY = "0x25a6c9f0c15ef30c139065096b4b8e563e6b86191fd600a4f0616df8f22fb77";
const POOL = "0x707b48deabbccebce6e3e0af4d9d232fb860e95bffe7efa66ac250b9e28acff";
const USDC = "0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb";
const NODE = "https://node.selftest/rpc";

const env = process.env as Record<string, string | undefined>;
for (const k of Object.keys(env)) if (k.startsWith("NEXT_PUBLIC_STARKNET_") || k.startsWith("STARKNET_") || k.startsWith("GLOAM_STARKNET_") || k.startsWith("STARKSCAN_")) delete env[k];
delete env.UPSTASH_REDIS_REST_URL;
delete env.UPSTASH_REDIS_REST_TOKEN;
env.GLOAM_PARTNERS_STORE = "memory";
env.NEXT_PUBLIC_STARKNET_ENABLED = "1";
env.NEXT_PUBLIC_STARKNET_NETWORK = "mainnet";
env.NEXT_PUBLIC_STARKNET_POOL = POOL;
env.STARKNET_RPC_URL = NODE;
env.STARKNET_RELAY_FEE = "0.25";
env.STARKNET_MAX_APPROVE = "1000";
env.STARKSCAN_DAILY_PROOFS = "30";
env.STARKNET_FIRST_ADD_FREE_PER_DAY = "3";
// The relay's key: a throwaway made here, in this process only.
env.GLOAM_STARKNET_RELAYER_ADDRESS = RELAY;
env.GLOAM_STARKNET_RELAYER_SECRET = "0x0" + randomBytes(30).toString("hex");

let pass = 0;
const ok = (c: unknown, msg: string) => {
  assert.ok(c, msg);
  pass++;
};
const eq = <T,>(a: T, b: T, msg: string) => {
  assert.deepEqual(a, b, msg);
  pass++;
};

// The node: the relay holds 50 STRK. Nothing else is asked of it here.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.startsWith(NODE)) {
    const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as { id: unknown; method: string } | { id: unknown; method: string }[];
    const one = (c: { id: unknown; method: string }) => ({ jsonrpc: "2.0", id: c.id, result: c.method === "starknet_call" ? ["0x2b5e3af16b1880000", "0x0"] : null });
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { headers: { "content-type": "application/json" } });
  }
  return realFetch(input as never, init);
}) as typeof fetch;

const config = await import("../src/lib/starknetPrivacy/config");
const server = await import("../src/lib/starknetPrivacy/server");
const relayRoute = await import("../src/app/api/starknet/relay/route");
const { resetMemoryKv } = await import("../src/lib/partnersKv");
const { CallData, CairoCustomEnum, CairoOption, CairoOptionVariant } = await import("starknet");
const { PrivacyPoolABI } = await import("@starkware-libs/starknet-privacy-sdk/abi");

const cfg = config.starknetConfig("mainnet", env);
// The same pool and tokens with the network a testnet: only the network differs.
const sepolia = { ...cfg, network: "sepolia" as const };
const USDC_KEY = num.toHex(BigInt(USDC));

/* ------------------------------------------------------------------ the rule */
{
  eq(server.firstAddRule(cfg, env), { perDay: 3, min: { [USDC_KEY]: 5_000_000n } }, "on: 3 a day, 5 USDC least by default");
  eq(server.firstAddRule(cfg, { ...env, STARKNET_FIRST_ADD_FREE_PER_DAY: undefined }).perDay, 0, "off when unset");
  eq(server.firstAddRule(cfg, { ...env, STARKNET_FIRST_ADD_FREE_PER_DAY: "0" }).perDay, 0, "off at 0");
  eq(server.firstAddRule(cfg, { ...env, STARKNET_FIRST_ADD_FREE_PER_DAY: "500" }).perDay, 30, "never more a day than Starkscan's proofs");
  eq(server.firstAddRule(sepolia, env).perDay, 0, "off on a testnet");
  eq(server.firstAddRule(cfg, { ...env, STARKNET_FIRST_ADD_MIN_USDC: "10" }).min[USDC_KEY], 10_000_000n, "the minimum from the environment");
  eq(server.firstAddRule(cfg, { ...env, STARKNET_FIRST_ADD_MIN_USDC: "nonsense" }).min[USDC_KEY], 5_000_000n, "a malformed minimum falls back to 5");
}

/* ------------------------------------------------------------------ relaySend against a fake chain and store */
const cd = new CallData(PrivacyPoolABI);
const applyCall = (acts: InstanceType<typeof CairoCustomEnum>[]): Call => ({
  contractAddress: POOL,
  entrypoint: "apply_actions",
  calldata: cd.compile("apply_actions", { actions: acts, screening: new CairoOption(CairoOptionVariant.None) }),
});
const from = (addr: string, amount: bigint) => new CairoCustomEnum({ TransferFrom: { from_addr: addr, token: USDC, amount } });
const to = (addr: string, amount: bigint) => new CairoCustomEnum({ TransferTo: { to_addr: addr, token: USDC, amount } });
const PROOF = { proofFacts: ["0x1", "0x2"], proof: "QUJD" };
const NOW = 1_800_000_000_000;
const okRate = async () => "ok" as const;

function fakeChain(o: { sendThrows?: string } = {}) {
  const sent: Call[][] = [];
  const chain = {
    async classHashAt() {
      return null;
    },
    async poolFeeAmount() {
      return 0n;
    },
    async send(calls: Call[]) {
      if (o.sendThrows) throw new Error(o.sendThrows);
      sent.push(calls);
      return "0xabc";
    },
    async estimate() {
      return 7n * 10n ** 18n;
    },
  };
  return { chain, sent };
}

/** A store in this process, with a switch to make it fail. */
function fakeStore() {
  const had = new Map<string, string>();
  let today = 0;
  const s = {
    down: { used: false, claim: false, take: false },
    had,
    get today() {
      return today;
    },
    store: {
      async used(a: string) {
        if (s.down.used) throw new Error("store down");
        return had.has(num.toHex(BigInt(a)));
      },
      async claim(a: string) {
        if (s.down.claim) throw new Error("store down");
        const k = num.toHex(BigInt(a));
        if (had.has(k)) return false;
        had.set(k, "claimed");
        return true;
      },
      async landed(a: string, tx: string) {
        had.set(num.toHex(BigInt(a)), tx);
      },
      async release(a: string) {
        had.delete(num.toHex(BigInt(a)));
      },
      async left(perDay: number) {
        return Math.max(0, perDay - today);
      },
      async take(perDay: number) {
        if (s.down.take) throw new Error("store down");
        today++;
        return today <= perDay;
      },
    } satisfies import("../src/lib/starknetPrivacy/server").FirstAddStore,
  };
  return s;
}

const send = (calls: Call[], o: { chain?: ReturnType<typeof fakeChain>["chain"]; store?: ReturnType<typeof fakeStore>["store"]; c?: typeof cfg; e?: Record<string, string | undefined> } = {}) => {
  resetMemoryKv();
  return server.relaySend({ calls, proof: PROOF, cfg: o.c ?? cfg, relay: RELAY, chain: o.chain ?? fakeChain().chain, env: o.e ?? env, now: NOW, rate: okRate, firstAdd: o.store });
};
const ALICE = "0x0aa11ce";
const BOB = "0x0b0b";
{
  const st = fakeStore();
  let f = fakeChain();
  // 1. the first add, no fee in it: sent, and the account claimed with its transaction.
  let r = await send([applyCall([from(ALICE, 10_000_000n)])], { chain: f.chain, store: st.store });
  ok(r.ok, "an account's first add with no fee is sent");
  eq(f.sent.length, 1, "and reaches the chain");
  eq(st.had.get(num.toHex(BigInt(ALICE))), "0xabc", "the account is claimed with its transaction");
  eq(st.today, 1, "and one of today's is taken");

  // 2. its second add with no fee: refused as before.
  f = fakeChain();
  r = await send([applyCall([from(ALICE, 10_000_000n)])], { chain: f.chain, store: st.store });
  ok(!r.ok && r.code === "not_relayable" && /fee_missing/.test(r.message), "a second add with no fee is refused (fee_missing)");
  eq(f.sent.length, 0, "and nothing is sent");

  // An add that pays the fee still goes, the free one used or not.
  f = fakeChain();
  r = await send([applyCall([from(ALICE, 10_000_000n), to(RELAY, 250_000n)])], { chain: f.chain, store: st.store });
  ok(r.ok, "an add that pays the fee goes as before");

  // 3. below the minimum: the usual fee.
  r = await send([applyCall([from(BOB, 4_999_999n)])], { store: st.store });
  ok(!r.ok && /fee_missing/.test(r.message), "a first add below 5 USDC is refused with no fee");
  ok(!st.had.has(num.toHex(BigInt(BOB))), "and Bob's free add isn't used up by it");
  r = await send([applyCall([from(BOB, 5_000_000n)])], { store: st.store });
  ok(r.ok, "exactly 5 USDC is free");

  // A fee withdrawal short of the fee is not a free add either.
  r = await send([applyCall([from("0x0c0c", 10_000_000n), to(RELAY, 1n)])], { store: st.store });
  ok(!r.ok && /fee_too_low/.test(r.message), "an add with a fee short of the relay's is refused (fee_too_low)");
  // Two deposits in one apply: not the shape of a first add.
  r = await send([applyCall([from("0x0d0d", 10_000_000n), from("0x0d0d", 10_000_000n)])], { store: st.store });
  ok(!r.ok && /fee_missing/.test(r.message), "two deposits with no fee are refused");
  // A payment with no fee (no deposit) is never free.
  r = await send([applyCall([to("0x0123", 1_000_000n)])], { store: st.store });
  ok(!r.ok && /fee_missing/.test(r.message), "a cash out with no fee is refused");

  // 4. the day's budget: 3 a day, two used above.
  r = await send([applyCall([from("0x0e01", 10_000_000n)])], { store: st.store });
  ok(r.ok, "the third free add of the day goes");
  f = fakeChain();
  r = await send([applyCall([from("0x0e02", 10_000_000n)])], { chain: f.chain, store: st.store });
  ok(!r.ok && r.code === "first_add_gone" && r.status === 409, "the fourth is refused: today's are used (first_add_gone)");
  eq(f.sent.length, 0, "and nothing is sent");
  ok(!st.had.has(num.toHex(BigInt("0x0e02"))), "and that account keeps its free add for another day");
}
{
  // 5. a store that can't answer: the usual fee (fail closed).
  const st = fakeStore();
  st.down.used = true;
  let r = await send([applyCall([from("0x0f01", 10_000_000n)])], { store: st.store });
  ok(!r.ok && /fee_missing/.test(r.message), "store down on the check: no free add");
  st.down.used = false;
  st.down.take = true;
  r = await send([applyCall([from("0x0f02", 10_000_000n)])], { store: st.store });
  ok(!r.ok && r.code === "first_add_gone", "store down on the day's count: no free add");
  st.down.take = false;
  st.down.claim = true;
  const f = fakeChain();
  r = await send([applyCall([from("0x0f03", 10_000_000n)])], { chain: f.chain, store: st.store });
  ok(!r.ok && r.code === "first_add_gone" && f.sent.length === 0, "store down on the claim: nothing is sent");
}
{
  // The real store, in memory: taken for good, the day counted.
  resetMemoryKv();
  const s = server.firstAddStore;
  ok(!(await s.used(ALICE)), "the real store: not used yet");
  ok(await s.claim(ALICE), "claimed");
  ok(!(await s.claim(ALICE)), "a second claim is refused");
  ok(await s.used(ALICE), "used");
  await s.release(ALICE);
  ok(!(await s.used(ALICE)), "given back");
  eq(await s.left(2, NOW), 2, "two left today");
  ok(await s.take(2, NOW), "one taken");
  ok(await s.take(2, NOW), "two taken");
  ok(!(await s.take(2, NOW)), "a third is refused");
  eq(await s.left(2, NOW), 0, "none left");
}
{
  // 6. a testnet, and the rule off: the usual fee.
  const st = fakeStore();
  let r = await send([applyCall([from("0x1001", 10_000_000n)])], { store: st.store, c: sepolia });
  ok(!r.ok && /fee_missing/.test(r.message), "on a testnet a first add with no fee is refused");
  r = await send([applyCall([from("0x1002", 10_000_000n)])], { store: st.store, e: { ...env, STARKNET_FIRST_ADD_FREE_PER_DAY: "0" } });
  ok(!r.ok && /fee_missing/.test(r.message), "with the rule off a first add with no fee is refused");
  eq(st.had.size, 0, "and neither used a free add");
}
{
  // 7. a send that fails gives the claim back.
  const st = fakeStore();
  const r = await send([applyCall([from("0x1101", 10_000_000n)])], { chain: fakeChain({ sendThrows: "nonce" }).chain, store: st.store });
  ok(!r.ok && r.code === "send_failed", "a failed send says so");
  ok(!st.had.has(num.toHex(BigInt("0x1101"))), "and the account keeps its free add");
}

/* ------------------------------------------------------------------ GET /api/starknet/relay */
{
  resetMemoryKv();
  // the account rides in the x-gloam-account header, never the URL
  const get = async (account?: string) =>
    (await (
      await relayRoute.GET(
        new Request("https://www.gloam.trade/api/starknet/relay", {
          headers: { "x-forwarded-for": "203.0.113.9", ...(account === undefined ? {} : { "x-gloam-account": account }) },
        }),
      )
    ).json()) as {
      firstAddFree?: boolean;
      firstAdd?: { free: boolean; min: Record<string, string> };
    } & Record<string, unknown>;
  let g = await get();
  eq(g.firstAddFree, true, "GET says the free first add is on");
  ok(!("firstAdd" in g), "and says nothing about an account it wasn't asked about");
  g = await get(ALICE);
  eq(g.firstAdd, { free: true, min: { [USDC_KEY]: "5000000" } }, "for a fresh account: free, 5 USDC least");
  await server.firstAddStore.claim(ALICE);
  g = await get(ALICE);
  eq(g.firstAdd?.free, false, "for an account that had it: not free");
  g = await get("not-an-address");
  eq(g.firstAdd?.free, false, "a malformed account: not free");
  const keys = JSON.stringify(Object.keys(g)) + JSON.stringify(g.firstAdd);
  ok(!/count|left|used|today/i.test(keys), "no counts in the answer");
}

console.log(`selftest-starknet-first-add: ${pass} checks passed`);
