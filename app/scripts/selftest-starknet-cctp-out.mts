/**
 * Self-test: cashing out from Starknet to another chain with Circle's CCTP
 * (lib/starknetPrivacy/cctpOut, cctpOutServer, cctpOutClient and
 * /api/starknet/cctp/burn), with every node and Circle faked: no request
 * leaves the process.
 *
 *  - the burn: deposit_for_burn_with_hook's calldata is byte for byte that of a
 *    real forwarded burn from Starknet to Base (tx 0x5788b313...b18df, 4.27 USDC,
 *    which Circle delivered: forwardState COMPLETE, read 2026-11-27); the
 *    forwarding hook is Circle's "cctp-forward" version 0.
 *  - fees: Circle's forwarding fee rows, the max fee (fast fee rounded up plus
 *    the high forwarding estimate), what arrives and what leaves.
 *  - one-time accounts: from the private account's key and an index,
 *    deterministic, one per index, never the account itself, at the address
 *    the relay's deploy gives; the next unused one is the first not deployed.
 *  - the relay's burn rule (checkCctpBurn): the shape it sends and every way it
 *    is refused (calls, amounts, destination, recipient, token, caller, fee,
 *    finality, hook, deploy key, and an apply that adds, pays elsewhere or
 *    withdraws a different amount than it burns).
 *  - the server (cctpBurnSend) against a fake chain: sends [the pool's fee
 *    approve, apply, approve 0, the one-time deploy, its burn] once with the
 *    proof; refuses what the pool's rule refuses, a used one-time account, a
 *    changed pool or minter, a transaction that wouldn't run, a cost over the
 *    cap, the day's counts; the route refuses malformed bodies.
 *  - screening: an EVM recipient on the OFAC list or named by Chainalysis's
 *    sanctions oracle (stubbed, no Ethereum read) is refused by the relay with
 *    the neutral line (403 "screened") before anything is counted or sent; the
 *    oracle down leaves the list's answer standing; a Solana burn never reaches
 *    the EVM screen; the browser asks /api/screen before it proves or signs.
 *    To Solana, against OFAC's Solana addresses: the check against Solana
 *    hands back the USDC account and its owner (from the hook, or the
 *    account's own owner field), and the relay refuses a listed owner or
 *    account the same way; Gloam's look at the address refuses a listed
 *    wallet before Solana is asked, and the browser stops there, before it
 *    proves anything.
 *  - Circle's answer about a cash out: pending, signed, delivered.
 *  - to Solana: the recipient is the wallet's USDC token account (derived as
 *    @solana/web3.js derives it), Circle's hook in its 32-byte form or the
 *    65-byte form that asks Circle to open that account (Circle's documented
 *    layout), the relay's rule for both, the check against Solana (a faked
 *    node: a new wallet, an existing account, a token account typed as the
 *    wallet, another mint, a node that doesn't answer), the form's look at an
 *    address, the browser refusing a server answer that differs, the fees
 *    with and without opening an account, and a Solana signature as Circle's
 *    delivery.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-starknet-cctp-out.mts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { CairoCustomEnum, CairoOption, CairoOptionVariant, CallData, hash, num, type Call } from "starknet";
import type { CctpBurnDecision } from "../src/lib/starknetPrivacy/cctpOut";
import type { CctpChain } from "../src/lib/starknetPrivacy/cctpServer";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};
const env = process.env as Record<string, string | undefined>;
for (const k of Object.keys(env)) if (k.startsWith("NEXT_PUBLIC_STARKNET_") || k.startsWith("STARKNET_") || k.startsWith("GLOAM_STARKNET_")) delete env[k];
delete env.UPSTASH_REDIS_REST_URL;
delete env.UPSTASH_REDIS_REST_TOKEN;
env.NEXT_PUBLIC_STARKNET_ENABLED = "1";
env.NEXT_PUBLIC_STARKNET_NETWORK = "mainnet";
env.NEXT_PUBLIC_STARKNET_CASHOUT_SOLANA = "1";
env.STARKNET_RPC_URL = "https://node.selftest/rpc";
env.STARKNET_RELAY_FEE = "0.25";
env.GLOAM_RATE_LIMIT_KEY = "ab".repeat(32); // the Solana look counts per IP
const RELAY = "0x25a6c9f0c15ef30c139065096b4b8e563e6b86191fd600a4f0616df8f22fb77";
env.GLOAM_STARKNET_RELAYER_ADDRESS = RELAY;
env.GLOAM_STARKNET_RELAYER_SECRET = "0x0" + randomBytes(30).toString("hex");

const cctp = await import("../src/lib/starknetPrivacy/cctp");
const out = await import("../src/lib/starknetPrivacy/cctpOut");
const outServer = await import("../src/lib/starknetPrivacy/cctpOutServer");
const outClient = await import("../src/lib/starknetPrivacy/cctpOutClient");
const outSol = await import("../src/lib/starknetPrivacy/cctpOutSolana");
const outSolServer = await import("../src/lib/starknetPrivacy/cctpOutSolanaServer");
const { PublicKey } = await import("@solana/web3.js");
const config = await import("../src/lib/starknetPrivacy/config");
const account = await import("../src/lib/starknetPrivacy/account");
const { PrivacyPoolABI } = await import("@starkware-libs/starknet-privacy-sdk/abi");
const { SCREEN_BLOCKED_MESSAGE } = await import("../src/lib/screening");
const { setSanctionsOracleReader } = await import("../src/lib/sanctionsOracle");
const ofacSol = (await import("../src/lib/solanaRings/ofacSolana.json", { with: { type: "json" } })).default.addresses as string[];

// Chainalysis's sanctions oracle, answered here (no Ethereum read): what `says` decides. Each
// call forgets the answers kept so far.
delete env.CHAINALYSIS_API_KEY;
delete env.SCREENING_CHAINALYSIS_ORACLE;
const oracleAsked: string[] = [];
const oracle = (says: (a: string) => Promise<boolean>) =>
  setSanctionsOracleReader(async (a) => {
    oracleAsked.push(a.toLowerCase());
    return says(a.toLowerCase());
  });
oracle(async () => false);

let pass = 0;
const ok = (c: unknown, msg: string) => {
  assert.ok(c, msg);
  pass++;
};
const eq = <T,>(a: T, b: T, msg: string) => {
  assert.deepEqual(a, b, msg);
  pass++;
};

const MAIN = cctp.STARKNET_CCTP.mainnet;
const USDC = MAIN.usdc;
const cfg = config.starknetConfig("mainnet", {});
const POOL = cfg.pool!;
const NOW = 1_800_000_000;

/* ------------------------------------------------------------------ the burn, against a real forwarded one */
{
  eq(cctp.hexToBytes(out.FORWARD_HOOK).length, 32, "the hook is 32 bytes");
  eq(new TextDecoder().decode(cctp.hexToBytes(out.FORWARD_HOOK).subarray(0, 12)), "cctp-forward", "it starts with Circle's magic");
  // Starknet mainnet tx 0x05788b313443a0338c3907a732250742fc6ad878240849e978d7110dd54b18df: its burn call's calldata.
  const real = ["0x4115db", "0x0", "0x6", "0xbf28261a6d5ff846f5a61d13d7de9840", "0x294e6248", USDC, "0x0", "0x0", "0xe671", "0x0", "0x3e8", "0x1", "0x636374702d666f727761726400000000000000000000000000000000000000", "0x0", "0x1"];
  const mine = out.burnWithForwardCall(MAIN, { amount: 0x4115dbn, domain: 6, recipient: "0x294e6248bf28261a6d5ff846f5a61d13d7de9840", maxFee: 0xe671n });
  eq(mine.contractAddress, MAIN.tokenMessengerMinter, "to Circle's minter");
  eq(mine.entrypoint, "deposit_for_burn_with_hook", "with a hook");
  eq((mine.calldata as string[]).map((x) => BigInt(x)), real.map((x) => BigInt(x)), "the same calldata as a real forwarded burn Circle delivered on Base");
  eq(out.CCTP_DESTINATIONS.map((d) => d.domain), [6, 0, 5, 3, 2, 7, 1, 10, 14, 11, 15, 19, 13, 37], "every source is a destination, Base first, Solana third");
  eq(out.cctpDestinationByDomain(5)?.name, "Solana", "Solana is one (through its USDC token account)");
  eq(out.cctpDestinationByChain(1)?.name, "Ethereum", "by chain");
}

/* ------------------------------------------------------------------ fees */
const BASE_FWD = { low: 53_448n, med: 54_072n, high: 55_121n };
{
  eq(out.forwardFeeFrom([{ finalityThreshold: 1000, minimumFee: 12, forwardFee: { low: 53448, med: 54072, high: 55121 } }]), BASE_FWD, "Circle's forwarding fee to Base (2026-11-27)");
  eq(out.forwardFeeFrom([{ finalityThreshold: 1000, minimumFee: 12 }]), null, "no forwarding row");
  eq(out.forwardFeeFrom([{ finalityThreshold: 1000, forwardFee: { low: 5, med: 3, high: 9 } }]), null, "out of order");
  eq(out.outMaxFee(4_265_435n, 12, BASE_FWD), 5_119n + 55_121n, "fast fee rounded up plus the high estimate");
  const c = out.cashOutToChainCosts(5_000_000n, 12, BASE_FWD, 250_000n, 250_000n)!;
  eq([c.maxFee, c.circle, c.gloam, c.spent, c.arrives], [61_121n, 61_121n, 500_000n, 5_500_000n, 4_938_879n], "5 USDC to Base: 4.94 arrives, 5.50 leaves the private balance");
  eq(out.cashOutToChainCosts(50_000n, 12, BASE_FWD, 0n, 0n), null, "less than Circle's fee: nothing");
}

/* ------------------------------------------------------------------ one-time accounts */
const keys = await account.keysFromSeed(new Uint8Array(32).fill(3), 0);
const ot0 = await out.oneTimeKeys(keys.accountKey, 0);
{
  const again = await out.oneTimeKeys(keys.accountKey, 0);
  const ot1 = await out.oneTimeKeys(keys.accountKey, 1);
  const other = await out.oneTimeKeys((await account.keysFromSeed(new Uint8Array(32).fill(4), 0)).accountKey, 0);
  eq(again, ot0, "the same index gives the same one-time account");
  ok(ot1.address !== ot0.address && other.address !== ot0.address, "another index or another account gives another one");
  ok(ot0.address !== keys.address, "never the private account itself");
  eq(ot0.address, account.accountAddress(ot0.publicKey), "at the address the relay's deploy gives");
  // The next unused one is the first one not deployed.
  const deployed = new Set([ot0.address, ot1.address].map((a) => BigInt(a)));
  const fakeSession = {
    keys,
    provider: {
      getClassHashAt: async (a: string) => {
        if (deployed.has(BigInt(a))) return config.STARKNET_ACCOUNT_CLASS_HASH;
        throw Object.assign(new Error("Contract not found"), { code: 20 });
      },
    },
  };
  eq((await outClient.nextOneTime(fakeSession as never)).index, 2, "the first not yet deployed");
  const flaky = { ...fakeSession, provider: { getClassHashAt: async () => Promise.reject(Object.assign(new Error("down"), { code: -32000 })) } };
  await assert.rejects(outClient.nextOneTime(flaky as never), /down/);
  pass++;
  // Many cash outs behind an account: read several at once, decided in index order, the same answer as one by one.
  {
    const many = await account.keysFromSeed(new Uint8Array(32).fill(9), 0);
    const addrs = await Promise.all(Array.from({ length: 24 }, (_, i) => out.oneTimeKeys(many.accountKey, i).then((k) => BigInt(k.address))));
    const on = new Set(addrs.slice(0, 11));
    let reads = 0;
    let inFlight = 0;
    let most = 0;
    const node = {
      getClassHashAt: async (a: string) => {
        reads++;
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 2));
        inFlight--;
        if (on.has(BigInt(a))) return config.STARKNET_ACCOUNT_CLASS_HASH;
        throw Object.assign(new Error("Contract not found"), { code: 20 });
      },
    };
    eq((await outClient.nextOneTime({ keys: many, provider: node } as never)).index, 11, "eleven used: the twelfth");
    ok(most > 1 && reads <= 16, `read several at once (${most} at a time, ${reads} reads, not 12 one after another)`);
    // The next look this visit starts where the last one found a free one: those below stay deployed.
    reads = 0;
    on.add(addrs[11]!);
    eq((await outClient.nextOneTime({ keys: many, provider: node } as never)).index, 12, "after that one is used: the next");
    ok(reads <= 8, `without reading the used ones again (${reads} reads)`);
    // A failed cash out leaves its one-time account free: it is picked again.
    reads = 0;
    eq((await outClient.nextOneTime({ keys: many, provider: node } as never)).index, 12, "a one-time account a failed cash out left free is picked again");
  }
  {
    // In one round: a node error at an index after the first free one doesn't matter; one before it stops the look.
    const mixed = await account.keysFromSeed(new Uint8Array(32).fill(10), 0);
    const addrs = await Promise.all(Array.from({ length: 8 }, (_, i) => out.oneTimeKeys(mixed.accountKey, i).then((k) => BigInt(k.address))));
    const look = (deployedBelow: number, errorAt: number) => ({
      keys: mixed,
      provider: {
        getClassHashAt: async (a: string) => {
          const i = addrs.findIndex((x) => x === BigInt(a));
          if (i === errorAt) throw Object.assign(new Error("down"), { code: -32000 });
          if (i < deployedBelow) return config.STARKNET_ACCOUNT_CLASS_HASH;
          throw Object.assign(new Error("Contract not found"), { code: 20 });
        },
      },
    });
    await assert.rejects(outClient.nextOneTime(look(3, 2) as never), /down/, "an index before the first free one can't be read: the look stops");
    pass++;
    eq((await outClient.nextOneTime(look(3, 5) as never)).index, 3, "one after the first free one can't be read: the first free one still");
  }
}

/* ------------------------------------------------------------------ the relay's burn rule */
const RECIPIENT = "0x" + "ab".repeat(20);
const AMOUNT = 5_000_000n;
const FEE = 250_000n;
const MAXFEE = 61_121n;
const pcd = new CallData(PrivacyPoolABI);
const applyOf = (actions: CairoCustomEnum[]): Call => ({ contractAddress: POOL, entrypoint: "apply_actions", calldata: pcd.compile("apply_actions", { actions, screening: new CairoOption(CairoOptionVariant.None) }) });
const to = (addr: string, amount: bigint, tok = USDC) => new CairoCustomEnum({ TransferTo: { to_addr: addr, token: tok, amount } });
const from = (addr: string, amount: bigint) => new CairoCustomEnum({ TransferFrom: { from_addr: addr, token: USDC, amount } });
const write = () => new CairoCustomEnum({ WriteOnce: { storage_address: "0x77", value: ["0x1", "0x2"] } });
const used = () => new CairoCustomEnum({ EmitNoteUsed: { nullifier: "0x5" } });
const APPLY = applyOf([used(), to(ot0.address, AMOUNT + FEE), to(RELAY, 250_000n), write()]);
function outside(calls: Call[], over: { caller?: string; before?: number; after?: number; sig?: string[]; account?: string; extra?: string[] } = {}): Call {
  const flat = calls.flatMap((c) => [c.contractAddress, hash.getSelectorFromName(c.entrypoint), num.toHex((c.calldata as string[]).length), ...(c.calldata as string[])]);
  const sig = over.sig ?? ["0x1", "0x2"];
  return {
    contractAddress: over.account ?? ot0.address,
    entrypoint: "execute_from_outside_v2",
    calldata: [over.caller ?? RELAY, "0x99", num.toHex(over.after ?? NOW - 60), num.toHex(over.before ?? NOW + 600), num.toHex(calls.length), ...flat, num.toHex(sig.length), ...sig, ...(over.extra ?? [])],
  };
}
const calls = (over: Partial<Parameters<typeof out.oneTimeCalls>[1]> = {}) => out.oneTimeCalls(MAIN, { amount: AMOUNT, domain: 6, recipient: RECIPIENT, maxFee: MAXFEE, relay: RELAY, fee: FEE, ...over });
const bctx = { cctp: MAIN, relay: RELAY, now: NOW, minFee: FEE, accountClassHash: config.STARKNET_ACCOUNT_CLASS_HASH };
const check = (o = outside(calls()), apply = APPLY, deploy: string | null = ot0.publicKey) => out.checkCctpBurn({ apply, deploy, outside: o }, bctx);
const refused = (d: CctpBurnDecision, reason: string, msg: string) => eq(d.ok ? "ok" : d.reason, reason, msg);
{
  const d = check();
  ok(d.ok, "the cash out's burn passes");
  if (d.ok) eq([d.oneTime, d.amount, d.fee, d.withdrawn, d.domain, d.recipient, d.maxFee, d.finality], [num.toHex(BigInt(ot0.address)), AMOUNT, FEE, AMOUNT + FEE, 6, RECIPIENT, MAXFEE, 1000], "what it burns, where, and what it pays");
  ok(check(outside(calls()), APPLY, null).ok, "with the account already deployed (no deploy) the shape still passes; the chain decides");
  ok(check(outside(calls({ finality: 2000 }))).ok, "a standard transfer passes too");
  // the outside execution
  refused(check({ ...outside(calls()), entrypoint: "execute_from_outside" }), "outside_shape", "v1");
  refused(check(outside(calls(), { caller: "0x1234" })), "outside_caller", "another caller");
  refused(check(outside(calls().slice(0, 2))), "outside_three_calls", "no fee call");
  refused(check(outside([...calls(), calls()[2]!])), "outside_three_calls", "four calls");
  refused(check(outside(calls(), { before: NOW })), "outside_expired", "expired");
  refused(check(outside(calls(), { before: NOW + 3_601 })), "outside_window", "too long a window");
  refused(check(outside(calls(), { sig: [] })), "outside_signature", "no signature");
  refused(check(outside(calls(), { extra: ["0x0"] })), "outside_signature", "a trailing felt");
  const [ap, burn, pay] = calls();
  refused(check(outside([{ ...ap!, calldata: [RELAY, num.toHex(AMOUNT), "0x0"] }, burn!, pay!])), "approve_minter_only", "approve to someone but the minter");
  refused(check(outside([{ ...ap!, contractAddress: POOL }, burn!, pay!])), "approve_minter_only", "approve of another token");
  refused(check(outside([ap!, burn!, { ...pay!, calldata: ["0x1234", num.toHex(FEE), "0x0"] }])), "fee_to_relay_only", "the fee to someone else");
  refused(check(outside(calls({ fee: FEE - 1n }))), "fee_too_low", "a fee under the relay's");
  refused(check(outside([ap!, { ...burn!, entrypoint: "deposit_for_burn" }, pay!])), "burn_shape", "a burn with no hook");
  refused(check(outside([{ ...ap!, calldata: [MAIN.tokenMessengerMinter, num.toHex(AMOUNT + 1n), "0x0"] }, burn!, pay!])), "burn_amount", "approve and burn disagree");
  refused(check(outside(calls({ domain: 16 }))), "destination_not_listed", "Sei isn't listed");
  const cd = (c: Call) => [...(c.calldata as string[])];
  const withArg = (i: number, v: string) => {
    const x = cd(burn!);
    x[i] = v;
    return outside([ap!, { ...burn!, calldata: x }, pay!]);
  };
  refused(check(withArg(4, "0x100000000")), "recipient", "a recipient wider than an EVM address");
  refused(check(outside(calls({ recipient: "0x" + "0".repeat(40) }))), "recipient", "no recipient");
  refused(check(withArg(5, POOL)), "not_usdc", "burning another token");
  refused(check(withArg(6, "0x1")), "destination_caller", "only someone may deliver it");
  refused(check(withArg(8, num.toHex(AMOUNT))), "max_fee", "a max fee of all of it");
  refused(check(withArg(8, "0x0")), "max_fee", "no max fee (no delivery)");
  refused(check(withArg(10, "0x1f4")), "finality", "a finality Circle doesn't have");
  refused(check(withArg(12, "0x1234")), "not_forwarding", "another hook");
  // the deploy and the apply
  refused(check(outside(calls()), APPLY, keys.publicKey), "deploy_key", "the deploy of another account");
  refused(check(outside(calls()), applyOf([used(), from("0x99", 1n), to(ot0.address, AMOUNT + FEE), to(RELAY, 250_000n)])), "adds_too", "an apply that also adds");
  refused(check(outside(calls()), applyOf([used(), to(ot0.address, AMOUNT + FEE), to("0x1234", 1n), to(RELAY, 250_000n)])), "apply_elsewhere", "an apply that also pays someone else");
  refused(check(outside(calls()), applyOf([used(), to(ot0.address, AMOUNT + FEE + 1n), to(RELAY, 250_000n)])), "withdrawn_not_burned", "more withdrawn than burned (left on the one-time account)");
  refused(check(outside(calls()), applyOf([used(), to(ot0.address, AMOUNT), to(RELAY, 250_000n)])), "withdrawn_not_burned", "less withdrawn than burned");
  refused(check(outside(calls()), { ...APPLY, entrypoint: "apply" }), "apply_shape", "not apply_actions");
}

/* ------------------------------------------------------------------ the server */
type Sent = { calls: Call[]; proof?: unknown };
function fakeChain(over: Partial<CctpChain> & { sent?: Sent[] } = {}): CctpChain & { sent: Sent[] } {
  const sent: Sent[] = over.sent ?? [];
  return {
    classHashAt: async (a) =>
      config.sameStarknetAddress(a, POOL) ? config.STARKNET_MAINNET_POOL_CLASS_HASH : config.sameStarknetAddress(a, MAIN.tokenMessengerMinter) ? MAIN.classHashes!.tokenMessengerMinter : null,
    poolFeeAmount: async () => 45n * 10n ** 17n,
    nonceUsed: async () => false,
    blockNumber: async () => 18_600_000,
    estimate: async () => 7n * 10n ** 18n,
    send: async (c, proof) => {
      sent.push({ calls: c, proof });
      return "0xbeef";
    },
    ...over,
    sent,
  };
}
const PROOF = { proofFacts: ["0x1", "0x2"], proof: "AAAA" };
const ENV = { ...env, STARKNET_RELAY_FEE: "0.25", STARKNET_CCTP_FEE: "0.25" };
const send = (chain: CctpChain, over: Partial<Parameters<typeof outServer.cctpBurnSend>[0]> = {}) =>
  outServer.cctpBurnSend({ apply: APPLY, proof: PROOF, deploy: ot0.publicKey, outside: outside(calls()), cfg, cctp: MAIN, relay: RELAY, chain, env: ENV, now: NOW * 1000, rate: async () => "ok", outRate: async () => "ok", lockWaitMs: 200, ...over });
{
  const chain = fakeChain();
  const r = await send(chain);
  ok(r.ok, `the cash out to Base is sent${r.ok ? "" : `: ${r.code} ${r.message}`}`);
  eq(chain.sent.length, 1, "once");
  eq(
    chain.sent[0]!.calls.map((c) => c.entrypoint),
    ["approve", "apply_actions", "approve", "deploy_contract", "execute_from_outside_v2"],
    "one transaction: the pool's STRK fee, the proven cash out, approve 0, the one-time account's deploy, its burn"
  );
  eq(chain.sent[0]!.proof, PROOF, "with the proof");
  eq(chain.sent[0]!.calls[3], account.deployAccountCall(ot0.publicKey), "the deploy is of the one-time account");
  const again = await send(chain);
  eq(again.ok ? "sent" : again.code, "already_sent", "the same proven cash out is not sent twice");
  const code = async (c: CctpChain, over: Partial<Parameters<typeof outServer.cctpBurnSend>[0]> = {}) => {
    const x = await send(c, { apply: applyOf([used(), to(ot0.address, AMOUNT + FEE), to(RELAY, 250_000n), write(), write()]), ...over });
    return x.ok ? "sent" : x.code;
  };
  eq(await code(fakeChain({ classHashAt: async (a) => (config.sameStarknetAddress(a, ot0.address) ? config.STARKNET_ACCOUNT_CLASS_HASH : fakeChain().classHashAt(a)) })), "not_relayable", "a one-time account already used");
  eq(await code(fakeChain({ classHashAt: async (a) => (config.sameStarknetAddress(a, ot0.address) ? null : fakeChain().classHashAt(a)) }), { deploy: null }), "not_relayable", "no deploy for an account that isn't there");
  eq(await code(fakeChain({ classHashAt: async (a) => (config.sameStarknetAddress(a, POOL) ? "0x1234" : fakeChain().classHashAt(a)) })), "pool_changed", "the pool changed: paused");
  eq(await code(fakeChain({ classHashAt: async (a) => (config.sameStarknetAddress(a, MAIN.tokenMessengerMinter) ? "0x1234" : fakeChain().classHashAt(a)) })), "cctp_changed", "Circle's minter changed: paused");
  eq(await code(fakeChain({ poolFeeAmount: async () => 11n * 10n ** 18n })), "pool_fee_high", "the pool's fee over the cap: paused");
  const quiet = fakeChain();
  eq(await code(fakeChain({ ...quiet, estimate: async () => Promise.reject(new Error("invalid signature")) })), "would_fail", "a burn the one-time account didn't sign: not sent");
  eq(quiet.sent.length, 0, "nothing sent");
  eq(await code(fakeChain({ estimate: async () => 21n * 10n ** 18n })), "cost_high", "over the cap: paused");
  eq(await code(fakeChain(), { outRate: async () => "limited" }), "rate_limited", "this IP's cash outs to other chains today");
  eq(await code(fakeChain(), { rate: async () => "day_used" }), "relay_day_used", "the day's moves");
  eq(await code(fakeChain(), { env: { ...ENV, STARKNET_CCTP_FEE: "", STARKNET_RELAY_FEE: "" } }), "fee_unset", "mainnet with no fee");
  eq(await code(fakeChain(), { apply: applyOf([used(), to(ot0.address, AMOUNT + FEE)]) }), "not_relayable", "the pool's rule: no relay fee in the proof");
  eq(await code(fakeChain(), { apply: applyOf([write(), write()]) }), "not_relayable", "an open is not a cash out");
  eq(await code(fakeChain(), { proof: { proofFacts: ["0x1"], proof: "" } }), "not_relayable", "no proof on mainnet");
  eq(await code(fakeChain({ send: async () => Promise.reject(new Error("boom")) })), "send_failed", "a failed send says so");
  eq(await code(fakeChain()), "sent", "and the same one can go again after a failed send");
}

/* ------------------------------------------------------------------ the EVM recipient, screened */
{
  // The Ronin bridge exploiter, on OFAC's SDN list; and an address only the (stubbed) oracle names.
  const OFAC = "0x098b716b8aaf21512996dc57eb0615e2383e2f96";
  const NAMED = "0x" + "cd".repeat(20);
  oracle(async (a) => a === NAMED);
  oracleAsked.length = 0;
  for (const [r, why] of [
    [OFAC, "on the OFAC list"],
    [NAMED, "named by Chainalysis's sanctions oracle"],
  ] as const) {
    const chain = fakeChain();
    let counted = 0;
    const x = await send(chain, {
      outside: outside(calls({ recipient: r })),
      rate: async () => (counted++, "ok"),
      outRate: async () => (counted++, "ok"),
    });
    eq(x.ok ? "sent" : [x.status, x.code, x.message], [403, "screened", SCREEN_BLOCKED_MESSAGE], `a recipient ${why}: refused with the neutral line`);
    eq([chain.sent.length, counted], [0, 0], `${why}: nothing sent, nothing counted`);
  }
  eq(oracleAsked, [NAMED], "an OFAC hit never asks the oracle");
  // The oracle can't be read: the OFAC list's answer stands, so a clean recipient is sent.
  oracle(async () => Promise.reject(new Error("rpc down")));
  const warn = console.warn;
  const warned: string[] = [];
  console.warn = (...a: unknown[]) => void warned.push(a.map(String).join(" "));
  try {
    const x = await send(fakeChain(), { outside: outside(calls({ recipient: NAMED })), proof: { proofFacts: ["0x1", "0x3"], proof: "AAAA" } });
    ok(x.ok, `the oracle down: the list's answer stands and it is sent${x.ok ? "" : `: ${x.code} ${x.message}`}`);
    ok(warned.some((l) => l.startsWith("gloam_screen_oracle_unavailable")) && !warned.some((l) => l.includes(NAMED.slice(2))), "the miss is logged, without the address");
  } finally {
    console.warn = warn;
  }
  oracle(async () => false);
}

/* ------------------------------------------------------------------ to Solana */
{
  // The hook: Circle's static 32 bytes, or the 65-byte form asking it to open the owner's USDC account.
  const owner = new PublicKey("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"); // ggignore
  const ownerBytes = owner.toBytes();
  const h = out.forwardHook(ownerBytes);
  eq(h.length, 65, "the account-opening hook is 65 bytes");
  eq(new TextDecoder().decode(h.subarray(0, 12)), "cctp-forward", "Circle's magic");
  eq([...h.subarray(12, 32)], [...new Array(19).fill(0), 33], "padding, version 0, then length 33 (big-endian)");
  eq(h[32], 1, "flag 1: open the account");
  eq([...h.subarray(33)], [...ownerBytes], "then the owner's 32 bytes");
  eq(out.readForwardHook(h)?.setupOwner && [...out.readForwardHook(h)!.setupOwner!], [...ownerBytes], "read back");
  eq(out.readForwardHook(out.forwardHook()), { setupOwner: null }, "the static hook reads as no account");
  const bad = (f: (b: Uint8Array) => void) => {
    const b = h.slice();
    f(b);
    return out.readForwardHook(b);
  };
  eq(bad((b) => (b[32] = 2)), null, "another flag");
  eq(bad((b) => (b[31] = 32)), null, "another length");
  eq(bad((b) => b.fill(0, 33)), null, "no owner");
  eq(out.readForwardHook(h.subarray(0, 64)), null, "a short hook");
  for (const b of [out.forwardHook(), h, new Uint8Array(0), new Uint8Array(62).fill(7)]) {
    eq([...out.bytesFromByteArray(cctp.byteArrayCalldata(b).map((x) => BigInt(x)))!], [...b], `a ByteArray of ${b.length} bytes reads back`);
  }
  eq(out.bytesFromByteArray([1n, 1n << 248n, 0n, 0n]), null, "a word wider than 31 bytes");
  eq(out.bytesFromByteArray([0n, 0x1234n, 1n]), null, "a pending word wider than its length");

  // The recipient: the wallet's USDC associated token account, as @solana/web3.js derives it.
  const USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"); // ggignore
  const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"); // ggignore
  const ATA_PROG = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"); // ggignore
  const web3Ata = (o: InstanceType<typeof PublicKey>) => PublicKey.findProgramAddressSync([o.toBytes(), TOKEN.toBytes(), USDC_MINT.toBytes()], ATA_PROG)[0].toBase58();
  const ata = await outSol.solanaUsdcAta(owner.toBase58() as never);
  eq(ata, web3Ata(owner), "the USDC account as web3.js derives it");
  const offCurve = PublicKey.findProgramAddressSync([new TextEncoder().encode("vault")], TOKEN)[0];
  eq(await outSol.solanaUsdcAta(offCurve.toBase58() as never), web3Ata(offCurve), "and for a program's PDA (off curve)");
  eq(outSol.bytes32ToSolana(outSol.solanaToBytes32(ata)), ata, "32 bytes and back");
  eq(outSol.solanaAddress("0x" + "ab".repeat(20)), null, "an EVM address isn't a Solana one");
  eq(outSol.solanaAddress(" " + owner.toBase58() + " "), owner.toBase58(), "spaces trimmed");

  // The relay's rule, to Solana.
  const ATA32 = outSol.solanaToBytes32(ata);
  const OWNER32 = outSol.solanaToBytes32(owner.toBase58() as never);
  const solCalls = (hook?: Uint8Array) => calls({ domain: 5, recipient: ATA32, hook });
  const d1 = check(outside(solCalls()));
  ok(d1.ok, "a burn to an existing USDC account on Solana passes the shape");
  if (d1.ok) eq([d1.domain, d1.recipient, d1.setupOwner], [5, ATA32, null], "to Solana, its 32 bytes, no account asked for");
  const d2 = check(outside(solCalls(out.forwardHook(ownerBytes))));
  ok(d2.ok, "a burn asking Circle to open the account passes the shape");
  if (d2.ok) eq([d2.recipient, d2.setupOwner], [ATA32, OWNER32], "and names the owner");
  refused(check(outside(calls({ hook: out.forwardHook(ownerBytes) }))), "not_forwarding", "the account-opening hook only to Solana");
  const [sap, sburn, spay] = solCalls();
  const sx = [...(sburn!.calldata as string[])];
  sx[3] = num.toHex(1n << 128n);
  refused(check(outside([sap!, { ...sburn!, calldata: sx }, spay!])), "recipient", "a recipient word wider than 128 bits");
  eq((sburn!.calldata as string[]).length, 15, "the static hook keeps the burn at 15 felts");
  eq((solCalls(out.forwardHook(ownerBytes))[1]!.calldata as string[]).length, 16, "the 65-byte hook makes it 16");

  // Against Solana: a faked node.
  type Acc = { owner: string; executable: boolean; data: unknown } | null;
  const usdcAccount = (mint = USDC_MINT.toBase58(), holder: string | null = owner.toBase58()): Acc => ({
    owner: TOKEN.toBase58(),
    executable: false,
    data: { parsed: { type: "account", info: { mint, ...(holder ? { owner: holder } : {}) } } },
  });
  const rpcOf = (state: Record<string, Acc>, fail = false) =>
    (async <T,>(method: string, params: unknown[]): Promise<T> => {
      if (fail) throw new Error("node down");
      assert.equal(method, "getMultipleAccounts");
      return { value: (params[0] as string[]).map((k) => state[k] ?? null) } as T;
    }) as never;
  const wallet = owner.toBase58();
  // What passes comes back as the two addresses the relay screens: the USDC account and its owner.
  const paid = { recipient: ata, owner: wallet as typeof ata };
  eq(await outSolServer.checkSolanaBurn({ recipient: ATA32, setupOwner: OWNER32 }, rpcOf({})), paid, "a new wallet: Circle opens its account");
  eq(await outSolServer.checkSolanaBurn({ recipient: outSol.solanaToBytes32(web3Ata(offCurve) as never), setupOwner: OWNER32 }, rpcOf({})), { refused: "solana_not_owners_account" }, "an account that isn't the owner's");
  eq(await outSolServer.checkSolanaBurn({ recipient: ATA32, setupOwner: OWNER32 }, rpcOf({ [wallet]: usdcAccount() })), { refused: "solana_owner_not_a_wallet" }, "a token account named as the owner");
  eq(await outSolServer.checkSolanaBurn({ recipient: ATA32, setupOwner: OWNER32 }, rpcOf({ [wallet]: { owner: "BPFLoaderUpgradeab1e11111111111111111111111", executable: true, data: null } })), { refused: "solana_owner_not_a_wallet" }, "a program named as the owner"); // ggignore
  eq(await outSolServer.checkSolanaBurn({ recipient: ATA32, setupOwner: null }, rpcOf({ [ata]: usdcAccount() })), paid, "an existing USDC account, with the wallet that owns it");
  const otherHolder = offCurve.toBase58();
  eq(await outSolServer.checkSolanaBurn({ recipient: ATA32, setupOwner: null }, rpcOf({ [ata]: usdcAccount(undefined, otherHolder) })), { recipient: ata, owner: otherHolder as typeof ata }, "its owner as Solana says, whoever that is");
  eq(await outSolServer.checkSolanaBurn({ recipient: ATA32, setupOwner: null }, rpcOf({ [ata]: usdcAccount(undefined, null) })), { refused: "solana_no_usdc_account" }, "a token account with no owner to screen: not sent");
  eq(await outSolServer.checkSolanaBurn({ recipient: ATA32, setupOwner: null }, rpcOf({})), { refused: "solana_no_usdc_account" }, "no account and none asked for: Circle couldn't deliver");
  eq(await outSolServer.checkSolanaBurn({ recipient: ATA32, setupOwner: null }, rpcOf({ [ata]: usdcAccount("Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB") })), { refused: "solana_no_usdc_account" }, "a token account of another mint"); // ggignore
  eq(await outSolServer.checkSolanaBurn({ recipient: ATA32, setupOwner: null }, rpcOf({}, true)), "unavailable", "a node that doesn't answer refuses");

  // The form's look at an address.
  eq(await outSolServer.solanaRecipientState(wallet, rpcOf({})), { ok: true, owner: wallet, ata, hasAccount: false }, "a new wallet: no account yet");
  eq(await outSolServer.solanaRecipientState(wallet, rpcOf({ [ata]: usdcAccount() })), { ok: true, owner: wallet, ata, hasAccount: true }, "a wallet with its USDC account");
  eq((await outSolServer.solanaRecipientState(ata, rpcOf({ [ata]: usdcAccount() }))).ok, false, "the USDC account typed instead of the wallet");
  eq((await outSolServer.solanaRecipientState("0x1234", rpcOf({}))).ok, false, "not an address");

  // The server sends a Solana burn only once Solana agrees.
  const solApply = applyOf([used(), to(ot0.address, AMOUNT + FEE), to(RELAY, 250_000n), write(), write(), write()]);
  const solSend = async (fake: Parameters<typeof outServer.cctpBurnSend>[0]["solana"], o = outside(solCalls())) => {
    const r = await send(fakeChain(), { apply: solApply, outside: o, solana: fake });
    return r.ok ? "sent" : r.code;
  };
  eq(await solSend(async () => ({ refused: "solana_no_usdc_account" })), "not_relayable", "Solana says no: not sent");
  {
    const r = await send(fakeChain(), { apply: solApply, outside: outside(solCalls()), solana: async () => paid, env: { ...ENV, NEXT_PUBLIC_STARKNET_CASHOUT_SOLANA: "" } });
    eq(r.ok ? "sent" : r.code, "solana_off", "cashing out to Solana switched off: not sent");
  }
  eq(await solSend(async () => "unavailable"), "upstream_unavailable", "Solana doesn't answer: not sent");

  // Screened like the Solana paths (OFAC's Solana addresses): the account's owner, from the hook or from Solana.
  {
    const listed = ofacSol[0]!;
    const listedAta = await outSol.solanaUsdcAta(listed as never);
    const listedHook = out.forwardHook(new PublicKey(listed).toBytes());
    const toListed = outside(calls({ domain: 5, recipient: outSol.solanaToBytes32(listedAta), hook: listedHook }));
    for (const [why, o, check] of [
      ["a listed wallet whose USDC account Circle would open", toListed, (d: Parameters<typeof outSolServer.checkSolanaBurn>[0]) => outSolServer.checkSolanaBurn(d, rpcOf({}))],
      ["an existing USDC account a listed wallet owns", outside(solCalls()), (d: Parameters<typeof outSolServer.checkSolanaBurn>[0]) => outSolServer.checkSolanaBurn(d, rpcOf({ [ata]: usdcAccount(undefined, listed) }))],
      ["a listed address as the account itself", outside(solCalls()), async () => ({ recipient: listed, owner: wallet })],
    ] as const) {
      const chain = fakeChain();
      let counted = 0;
      const x = await send(chain, { apply: solApply, outside: o, solana: check as never, rate: async () => (counted++, "ok"), outRate: async () => (counted++, "ok") });
      eq(x.ok ? "sent" : [x.status, x.code, x.message], [403, "screened", SCREEN_BLOCKED_MESSAGE], `to Solana, ${why}: refused with the neutral line`);
      eq([chain.sent.length, counted], [0, 0], `${why}: nothing sent, nothing counted`);
    }
  }
  let seen: unknown = null;
  // An oracle that names everything: a Solana burn has no EVM address, so it isn't asked (OFAC's Solana list allows these).
  oracle(async () => true);
  oracleAsked.length = 0;
  eq(
    await solSend(async (d) => {
      seen = d;
      return paid as never;
    }, outside(solCalls(out.forwardHook(ownerBytes)))),
    "sent",
    "Solana agrees: sent"
  );
  eq(seen, { recipient: ATA32, setupOwner: OWNER32 }, "with what the burn names");
  eq(oracleAsked, [], "a Solana recipient never reaches the EVM screen");
  oracle(async () => false);

  // The browser: derives the account itself and refuses a server answer that differs.
  const realFetch = globalThis.fetch;
  const answer = (body: unknown, status = 200) => {
    globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  };
  try {
    answer({ ok: true, owner: wallet, ata, hasAccount: false });
    const r1 = await outClient.solanaBurnRecipient(wallet);
    eq([r1.recipient, r1.setup, r1.hook && [...r1.hook]], [ATA32, true, [...h]], "no account yet: the hook asks Circle to open it");
    answer({ ok: true, owner: wallet, ata, hasAccount: true });
    const r2 = await outClient.solanaBurnRecipient(wallet);
    eq([r2.recipient, r2.setup, r2.hook], [ATA32, false, undefined], "an account already: the static hook");
    answer({ ok: true, owner: wallet, ata: web3Ata(offCurve), hasAccount: true });
    await assert.rejects(outClient.solanaBurnRecipient(wallet), /didn't match/);
    pass++;
    answer({ ok: false, error: { code: "not_a_wallet", message: "That's a token account or a program, not a wallet." } }, 422);
    await assert.rejects(outClient.solanaBurnRecipient(ata), /not a wallet/);
    pass++;
    await assert.rejects(outClient.solanaBurnRecipient("0x" + "ab".repeat(20)), /isn't an address on Solana/);
    pass++;
    answer({ ok: false, error: { code: "screened", message: SCREEN_BLOCKED_MESSAGE } }, 403);
    await assert.rejects(outClient.solanaBurnRecipient(wallet), (e: Error & { code?: string }) => e.code === "screened" && e.message === SCREEN_BLOCKED_MESSAGE);
    pass++;
  } finally {
    globalThis.fetch = realFetch;
  }

  // Fees: with and without opening an account.
  const info = {
    destinations: [{ domain: 5, chainId: 792703809, fastBps: 12, forward: { low: "100363", med: "102717", high: "117801" }, forwardSetup: { low: "206034", med: "207524", high: "223487" } }],
  };
  eq(outClient.destinationFees(info, 5)?.forward.high, 117_801n, "to an existing account: about 0.12 USDC to deliver (2026-11-30)");
  eq(outClient.destinationFees(info, 5, true)?.forward.high, 223_487n, "opening one: about 0.22 (rent included)");
  eq(outClient.destinationFees({ destinations: [{ ...info.destinations[0]!, forwardSetup: null }] }, 5, true), null, "no price for opening one: none");
  const urls: string[] = [];
  const fees = await outServer.cctpOutFees({ iris: "https://iris.selftest" }, (async (u: string | URL | Request) => {
    urls.push(String(u));
    const setup = String(u).includes("includeRecipientSetup=true");
    return new Response(JSON.stringify([{ finalityThreshold: 1000, minimumFee: 12, forwardFee: setup ? { low: 206034, med: 207524, high: 223487 } : { low: 100363, med: 102717, high: 117801 } }]), { status: 200 });
  }) as typeof fetch, NOW * 1000 + 1);
  eq([fees[5]?.forward?.high, fees[5]?.forwardSetup?.high], [117_801n, 223_487n], "Circle asked both ways for Solana");
  eq(fees[6]?.forwardSetup, undefined, "and only for Solana");
  eq(urls.filter((u) => u.includes("includeRecipientSetup")).length, 1, "one extra question");

  // Circle's delivery on Solana is a signature.
  const sig = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW"; // ggignore
  eq(
    out.irisOutboundFrom({ messages: [{ status: "complete", forwardState: "COMPLETE", destinationMintTxHash: sig, decodedMessage: { sourceDomain: "25", destinationDomain: "5" } }] }),
    { status: "complete", forwardState: "COMPLETE", destinationMintTxHash: sig, destinationDomain: 5 },
    "delivered on Solana"
  );
}

/* ------------------------------------------------------------------ the route and Circle's answer */
{
  const route = await import("../src/app/api/starknet/cctp/burn/route");
  const post = async (body: unknown, headers: Record<string, string> = {}) =>
    (await route.POST(new Request("https://www.gloam.trade/api/starknet/cctp/burn", { method: "POST", body: JSON.stringify(body), headers: { "x-forwarded-for": "198.51.100.40", "sec-fetch-site": "same-origin", "content-type": "application/json", ...headers } }))).status;
  const good = { apply: { ...APPLY, calldata: (APPLY.calldata as string[]).map((x) => num.toHex(BigInt(x))) }, proof: PROOF, deploy: ot0.publicKey, outside: outside(calls()) };
  eq(await post({ ...good, apply: { ...good.apply, entrypoint: "transfer" } }), 400, "only apply_actions");
  eq(await post({ ...good, outside: { ...good.outside, entrypoint: "__execute__" } }), 400, "only an outside execution");
  eq(await post({ ...good, proof: { proofFacts: [], proof: "" } }), 400, "a proof");
  eq(await post({ ...good, deploy: "nope" }), 400, "a key or null");
  eq(await post(good, { "sec-fetch-site": "cross-site" }), 403, "same site only");
  const solRoute = await import("../src/app/api/starknet/cctp/solana-recipient/route");
  const solLook = (to: unknown, headers: Record<string, string> = {}) =>
    solRoute.POST(new Request("https://www.gloam.trade/api/starknet/cctp/solana-recipient", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ to }) }));
  eq((await solLook("0xabc")).status, 400, "the Solana look refuses what isn't an address");
  eq((await solLook("11111111111111111111111111111111", { "sec-fetch-site": "cross-site" })).status, 403, "the Solana look: same site only");
  eq((await solRoute.GET()).status, 405, "the Solana look takes the address in a body, never the URL");
  {
    // A listed Solana wallet: refused with the neutral line before Solana is asked (no network here).
    const realFetch = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (async () => {
      asked++;
      throw new Error("no network in this self-test");
    }) as typeof fetch;
    try {
      const r = await solLook(ofacSol[1]!);
      eq([r.status, ((await r.json()) as { error?: { code?: string; message?: string } }).error], [403, { code: "screened", message: SCREEN_BLOCKED_MESSAGE }], "the Solana look screens the address: a listed wallet is refused");
      eq(asked, 0, "and Solana isn't asked about it");
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  eq(out.irisOutboundFrom({ messages: [{ status: "pending_confirmations", decodedMessage: { sourceDomain: "25", destinationDomain: "6" } }] }), { status: "pending" }, "not signed yet");
  eq(
    out.irisOutboundFrom({ messages: [{ status: "complete", forwardState: "PENDING", decodedMessage: { sourceDomain: "25", destinationDomain: "6" } }] }),
    { status: "complete", forwardState: "PENDING", destinationMintTxHash: null, destinationDomain: 6 },
    "signed, Circle delivering"
  );
  eq(
    out.irisOutboundFrom({ messages: [{ status: "complete", forwardState: "COMPLETE", destinationMintTxHash: "0x93cd", decodedMessage: { sourceDomain: "25", destinationDomain: "6" } }] }),
    { status: "complete", forwardState: "COMPLETE", destinationMintTxHash: "0x93cd", destinationDomain: 6 },
    "delivered (the real burn above: forwardState COMPLETE)"
  );
  eq(out.irisOutboundFrom({ messages: [{ status: "complete", decodedMessage: { sourceDomain: "6" } }] }), null, "a burn from somewhere else");
  eq(out.irisOutboundFrom({ messages: [] }), null, "nothing");
}

/* ------------------------------------------------------------------ the browser's cash out, end to end (node, relay and Circle faked) */
{
  const { RpcProvider } = await import("starknet");
  const mine = await account.keysFromSeed(new Uint8Array(32).fill(11), 0);
  const used = await out.oneTimeKeys(mine.accountKey, 0);
  const fresh1 = await out.oneTimeKeys(mine.accountKey, 1);
  const log: string[] = [];
  // The node, answered here: its chain id (for the burn's signature) and which one-time accounts are deployed.
  const node = (async (_u: unknown, init?: RequestInit) => {
    const { method, params, id } = JSON.parse(String(init?.body)) as { method: string; params: unknown; id: unknown };
    const answer = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
    if (method === "starknet_chainId") return answer("0x534e5f4d41494e");
    if (method === "starknet_specVersion") return answer("0.10.0");
    if (method === "starknet_getClassHashAt") {
      log.push("look");
      const p = params as { contract_address?: string } | string[];
      const addr = BigInt(Array.isArray(p) ? p[1]! : p.contract_address!);
      if (addr === BigInt(used.address)) return answer(config.STARKNET_ACCOUNT_CLASS_HASH);
      return Response.json({ jsonrpc: "2.0", id, error: { code: 20, message: "Contract not found" } });
    }
    throw new Error(`no network in this self-test: ${method}`);
  }) as typeof fetch;
  const provider = new RpcProvider({ nodeUrl: "https://node.selftest/rpc", baseFetch: node });
  const proven = { call: { contractAddress: POOL, entrypoint: "apply_actions", calldata: ["0x1"] }, proof: { proofFacts: ["0x2"], data: "AA==" } };
  const session = {
    cfg: { network: "mainnet", pool: POOL },
    keys: mine,
    provider,
    relayer: RELAY,
    feeFor: () => ({ recipient: RELAY, amount: 250_000n }),
    // The session's own cash out: it reads the relay and waits for its block first, then needs the address to prove.
    cashOut: async (to: string | Promise<string>, _t: unknown, _a: bigint, step: (at: number) => void, opts: { send: (p: typeof proven) => Promise<string> }) => {
      log.push("relay and block");
      step(0);
      log.push(`prove to ${BigInt(await to) === BigInt(fresh1.address) ? "one-time 1" : "another"}`);
      step(1);
      return opts.send(proven);
    },
  };
  let burn: { deploy?: string; outside?: { contractAddress?: string } } | null = null;
  let looks = 0;
  const screened: unknown[] = [];
  let screenAllows = true;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u === "https://gloam.test/api/starknet/cctp/solana-recipient") {
      return Response.json({ ok: false, error: { code: "screened", message: SCREEN_BLOCKED_MESSAGE } }, { status: 403 });
    }
    if (u === "https://gloam.test/api/screen") {
      screened.push(JSON.parse(String(init?.body)));
      return Response.json(screenAllows ? { ok: true, allowed: true } : { ok: true, allowed: false, message: SCREEN_BLOCKED_MESSAGE });
    }
    if (u === "https://gloam.test/api/starknet/cctp/burn") {
      burn = JSON.parse(String(init?.body));
      return Response.json({ ok: true, txHash: "0xabc" });
    }
    if (u.startsWith("https://gloam.test/api/starknet/cctp/message?domain=25&tx=0xabc")) {
      ok(init?.signal instanceof AbortSignal, "each look at Circle's answer has its own time limit");
      return Response.json(++looks < 3 ? { ok: true, status: "pending" } : { ok: true, status: "complete", forwardState: "COMPLETE", destinationMintTxHash: "0x93cd", destinationDomain: 6 });
    }
    throw new Error(`no network in this self-test: ${u}`);
  }) as typeof fetch;
  try {
    const steps: number[] = [];
    const info = { on: true, fee: "250000", destinations: [{ domain: 6, fastBps: 12, forward: { low: "53448", med: "54072", high: "55121" } }] };
    const r = await outClient.cashOutToChain({
      session: session as never,
      token: cfg.tokens[0]!,
      info: info as never,
      dest: out.cctpDestinationByChain(8453)!,
      recipient: "0x" + "ab".repeat(20),
      amount: 5_000_000n,
      step: (at) => steps.push(at),
      origin: "https://gloam.test",
      pollMs: 1,
    });
    eq(log[0], "relay and block", "the relay check and the block wait start before the one-time account is found, not after");
    ok(log.includes("prove to one-time 1"), "the proof withdraws to the first one-time account not yet deployed");
    eq(BigInt(burn!.deploy!), BigInt(fresh1.publicKey), "and the relay deploys that one");
    eq(BigInt(burn!.outside!.contractAddress!), BigInt(fresh1.address), "whose own signed burn follows");
    eq([r.txHash, r.delivered, looks], ["0xabc", true, 3], "Circle's answer is followed until it delivers");
    eq(steps, [0, 1, 2, 3], "every step, in order");
    eq(screened, [{ addresses: ["0x" + "ab".repeat(20)] }], "the recipient was screened at /api/screen first");

    // A recipient /api/screen refuses: stopped before anything is proved, signed or sent.
    screenAllows = false;
    burn = null;
    log.length = 0;
    await assert.rejects(
      outClient.cashOutToChain({
        session: session as never,
        token: cfg.tokens[0]!,
        info: info as never,
        dest: out.cctpDestinationByChain(8453)!,
        recipient: "0x" + "cd".repeat(20),
        amount: 5_000_000n,
        step: () => {},
        origin: "https://gloam.test",
        pollMs: 1,
      }),
      (e: Error & { code?: string }) => e.code === "screened" && e.message === SCREEN_BLOCKED_MESSAGE
    );
    pass++;
    eq([log, burn], [[], null], "a screened recipient: no proof, no burn sent");
    // An OFAC-listed recipient is stopped by the list in the browser, before /api/screen.
    const asked = screened.length;
    await assert.rejects(
      outClient.cashOutToChain({
        session: session as never,
        token: cfg.tokens[0]!,
        info: info as never,
        dest: out.cctpDestinationByChain(8453)!,
        recipient: "0x098B716B8Aaf21512996dC57EB0615e2383E2f96",
        amount: 5_000_000n,
        step: () => {},
        origin: "https://gloam.test",
        pollMs: 1,
      }),
      (e: Error & { code?: string }) => e.code === "screened"
    );
    pass++;
    eq(screened.length, asked, "the OFAC list stops it in the browser");
    // To Solana: Gloam's look at the address screens it, and a listed one stops before anything is proved.
    log.length = 0;
    await assert.rejects(
      outClient.cashOutToChain({
        session: session as never,
        token: cfg.tokens[0]!,
        info: info as never,
        dest: out.cctpDestinationByDomain(5)!,
        recipient: ofacSol[0]!,
        amount: 5_000_000n,
        step: () => {},
        origin: "https://gloam.test",
        pollMs: 1,
      }),
      (e: Error & { code?: string }) => e.code === "screened" && e.message === SCREEN_BLOCKED_MESSAGE
    );
    pass++;
    eq([log, burn], [[], null], "a screened Solana recipient: no proof, no burn sent");
  } finally {
    globalThis.fetch = realFetch;
  }
}

console.log(`\nselftest-starknet-cctp-out: ${pass} checks passed`);
