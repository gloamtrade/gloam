/**
 * Self-test: partner attribution on Solana (lib/solanaRings/partnerAttribution,
 * the Solana side of lib/partners, /api/solana/relay's key, /api/v1/deposits on
 * Solana).
 *
 *  - What counts: a private payment (nothing about it), a cash out and a
 *    bring-in or add (asset and amount); a registration, a merge, a failed or
 *    unknown transaction count as nothing.
 *  - Solana as a partner network: its chain id, tier, name and explorer, and
 *    the EVM networks unchanged.
 *  - Records on Solana keep the signature and the mint as they are (base58 is
 *    case-sensitive), price USDC at $1, carry a known zero vault fee on a cash
 *    out, are claimed once, and show up in the stats by asset and network.
 *  - The relay's send: counted only once it landed, from what the chain shows;
 *    one that never lands is never counted; the real bring-in from 23 Nov
 *    counts as a deposit and the real registrations as nothing.
 *  - An add reported to /api/v1/deposits: counted when it is one deposit that
 *    landed within the window, refused otherwise.
 *  - The relay route: a bad key or a test key on mainnet is refused before
 *    anything is checked or sent; no key changes nothing.
 *
 * A fake Solana and the in-process store: nothing reaches a host.
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-solana-partner-attribution.mts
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
env.NODE_ENV = "test";
env.NEXT_PUBLIC_SOLANA_RINGS_ENABLED = "1";
env.NEXT_PUBLIC_SOLANA_RINGS_NETWORK = "mainnet";
env.GLOAM_PARTNERS_STORE = "memory";
env.GLOAM_RATE_LIMIT_KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
env.HELIUS_API_KEY = "test-helius-key-not-real";
// a pepper made for this run only
env.GLOAM_API_KEY_PEPPER = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "GLOAM_SOLANA_METRICS_RPC"]) delete env[k];

const kit = await import("@solana/kit");
// a throwaway relay key for the route test: generated here, worthless, never on any chain
const relayKp = crypto.getRandomValues(new Uint8Array(32));
const relaySigner = await kit.createKeyPairSignerFromPrivateKeyBytes(relayKp, true);
const pub = kit.getBase58Encoder().encode(relaySigner.address);
env.GLOAM_SOLANA_RELAYER_SECRET = JSON.stringify([...relayKp, ...pub]);

const b58 = kit.getBase58Decoder();
const { resetMemoryKv } = await import("../src/lib/partnersKv");
const partners = await import("../src/lib/partners");
const attr = await import("../src/lib/solanaRings/partnerAttribution");
const { SHIELDED_POOL_PROGRAM, USER_REGISTRY_PROGRAM } = await import("../src/lib/solanaRings/relayPolicy");
const parse = await import("../src/lib/solanaRings/metricsParse");
const { createApiKey } = await import("../src/lib/apiKeys");
const { portalPepper } = await import("../src/lib/partnersApi");
type RpcTx = import("../src/lib/solanaRings/metricsParse").RpcTx;
type SolEvent = import("../src/lib/solanaRings/metrics").SolEvent;

let pass = 0;
const ok = (cond: unknown, what: string) => {
  assert.ok(cond, what);
  pass++;
  console.log(`  ok  ${what}`);
};

const randomKey = (n = 32) => b58.decode(crypto.getRandomValues(new Uint8Array(n)));
const sig = () => randomKey(64);
const RELAY = "8kvtHN7Ygt53MQPSvhcKMWBVtkrV57qsxMV68oSdRWkd";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const USDC_VAULT = "H4RD4XSWp8TLmrNYCLmV74a5ixude5s9gGqpCFjXkBLQ";
const NOW = Math.floor(Date.now() / 1000);

type Tok = { acct: string; owner: string; mint: string; pre: bigint; post: bigint; d?: number };

/** A getTransaction answer: `ixs` are [program, first byte]; balances by account (as selftest-solana-metrics). */
function mkTx(o: { payer: string; signers?: string[]; ixs: [string, number][]; lam?: Record<string, [number, number]>; tok?: Tok[]; ts?: number }): RpcTx {
  const keys: string[] = [o.payer, ...(o.signers ?? [])];
  const at = (k: string) => {
    let i = keys.indexOf(k);
    if (i < 0) i = keys.push(k) - 1;
    return i;
  };
  const nSigners = keys.length;
  for (const k of Object.keys(o.lam ?? {})) at(k);
  for (const t of o.tok ?? []) at(t.acct);
  const ixs = o.ixs.map(([program, tag]) => ({ programIdIndex: at(program), accounts: [], data: b58.decode(Uint8Array.of(tag, 1, 2, 3)) }));
  const bal = (t: Tok, v: bigint) => ({ accountIndex: keys.indexOf(t.acct), mint: t.mint, owner: t.owner, uiTokenAmount: { amount: String(v), decimals: t.d ?? 6 } });
  return {
    slot: 1,
    blockTime: o.ts ?? NOW - 60,
    meta: {
      err: null,
      preBalances: keys.map((k) => o.lam?.[k]?.[0] ?? 1_000_000),
      postBalances: keys.map((k) => o.lam?.[k]?.[1] ?? 1_000_000),
      preTokenBalances: (o.tok ?? []).map((t) => bal(t, t.pre)),
      postTokenBalances: (o.tok ?? []).map((t) => bal(t, t.post)),
      loadedAddresses: { writable: [], readonly: [] },
    },
    transaction: { message: { accountKeys: keys, header: { numRequiredSignatures: nSigners }, instructions: ixs } } as RpcTx["transaction"],
  };
}

// ---------------------------------------------------------------- what counts

console.log("What counts");
const ev = (k: SolEvent["k"], extra: Partial<SolEvent> = {}): SolEvent => ({ sig: sig(), k, ts: NOW, slot: 1, ...extra });
ok(attr.solanaActivityOf(ev("pay"))?.kind === "private_payment" && attr.solanaActivityOf(ev("pay"))?.edge === null, "a private payment counts with nothing about it");
const co = attr.solanaActivityOf(ev("cashout", { m: USDC, v: "2500000" }));
ok(co?.kind === "cash_out" && co.edge?.asset === USDC && co.edge.amount === 2_500_000n, "a cash out counts with its asset and amount");
ok(attr.solanaActivityOf(ev("bring", { m: USDC, v: "10" }))?.kind === "deposit" && attr.solanaActivityOf(ev("add", { m: USDC, v: "10" }))?.kind === "deposit", "a bring-in and an add count as deposits");
ok(["open", "merge", "failed", "other"].every((k) => attr.solanaActivityOf(ev(k as SolEvent["k"], { m: USDC, v: "10" })) === null), "a registration, a merge, a failed or unknown transaction count as nothing");
ok(attr.solanaActivityOf(ev("cashout")) === null && attr.solanaActivityOf(ev("cashout", { m: USDC, v: "0" })) === null, "a cash out with no amount the chain showed counts as nothing");

// ---------------------------------------------------------------- Solana as a partner network

console.log("Solana as a partner network");
const sol = partners.partnerNet("solana");
ok(sol.chainId === 792703809 && sol.testnet === false && sol.label === "Solana", "Solana mainnet: Relay's chain id, a mainnet");
ok(partners.partnerNet("solana-devnet").testnet && partners.partnerNet("solana-devnet").chainId !== sol.chainId, "devnet is a testnet with a number of its own");
ok(sol.explorerTx("abc") === "https://solscan.io/tx/abc" && partners.partnerNet("solana-devnet").explorerTx("abc").endsWith("?cluster=devnet"), "explorer links on Solscan");
ok(partners.partnerNetForChain(792703809)?.key === "solana" && partners.partnerNetForChain("792703809")?.key === "solana", "found by chain id");
ok(partners.isPartnerNetworkKey("solana") && partners.isPartnerNetworkKey("robinhood") && !partners.isPartnerNetworkKey("solana-mainnet") && !partners.isPartnerNetworkKey(3), "partner network keys: Solana and every Gloam network, nothing else");
ok(partners.tierOf("solana") === "mainnet" && partners.tierOf("solana-devnet") === "testnet", "tiers");
const rh = partners.partnerNet("robinhood");
ok(rh.chainId === 4663 || rh.chainId > 0, "an EVM network still reads as before");
ok(partners.partnerAssetInfo("solana", USDC)?.symbol === "USDC" && partners.partnerAssetInfo("solana", USDC)?.decimals === 6, "USDC by its mint");
ok(partners.partnerAssetInfo("solana", "11111111111111111111111111111111")?.symbol === "SOL", "SOL by its mint");
ok(partners.partnerAssetInfo("solana", USDC.toLowerCase()) === null, "a mint is case-sensitive");

// ---------------------------------------------------------------- records

console.log("Records on Solana");
resetMemoryKv();
const owner = "0x1111111111111111111111111111111111111111" as const;
const partner = await partners.upsertPartner(owner, { name: "Oren test" });
const other = await partners.upsertPartner("0x2222222222222222222222222222222222222222", { name: "Other test" });
const s1 = sig();
const r1 = await partners.recordActivity({ partner, keyId: "key_x", network: sol, kind: "cash_out", txHash: s1, edge: { asset: USDC, amount: 2_500_000n }, vaultFee: 0n });
assert.ok(r1.recorded);
ok(r1.record.txHash === s1 && r1.record.asset === USDC && r1.record.network === "solana" && r1.record.chainId === 792703809, "the signature and the mint are kept as they are");
ok(r1.record.symbol === "USDC" && r1.record.decimals === 6 && r1.record.amount === "2500000" && r1.record.volumeUsd === 2.5, "USDC priced at $1");
ok(r1.record.vaultFee === "0" && r1.record.vaultFeeUsd === 0, "a Solana cash out's vault fee is 0, known");
ok(!(await partners.recordActivity({ partner: other, keyId: "key_y", network: sol, kind: "cash_out", txHash: s1, edge: { asset: USDC, amount: 1n } })).recorded, "claimed once: a second partner can't take it");
ok((await partners.attributedTo(792703809, s1)) === partner.id && (await partners.attributedTo(792703809, s1.toLowerCase())) === null, "who it is attributed to, by the exact signature");
const s2 = sig();
await partners.recordActivity({ partner, keyId: "key_x", network: sol, kind: "private_payment", txHash: s2 });
const stats = await partners.readPartnerStats(partner.id, { recent: 10 });
ok(stats.totals.cashOuts === 1 && stats.totals.privatePayments === 1, "the stats count both");
const usdcRow = stats.byAsset.find((a) => a.network === "solana");
ok(usdcRow?.asset === USDC && usdcRow.symbol === "USDC" && usdcRow.volume === "2.5", "by asset: Solana USDC, 2.5");
ok(stats.byNetwork.solana?.cash_out === 1 && stats.byNetwork.solana?.private_payment === 1, "by network: Solana");
ok(stats.recent.some((r) => r.txHash === s1), "the recent list carries it");
const back = await partners.reverseActivity(792703809, s1);
ok(back?.partnerId === partner.id && (await partners.readPartnerStats(partner.id)).totals.cashOuts === 0, "taken back exactly, by its signature");
const csv = partners.activityCsv([{ id: partner.id, name: partner.name, recent: (await partners.readPartnerStats(partner.id, { recent: 10 })).recent }]);
ok(/,Solana,792703809,Private payment,/.test(csv), "the CSV names Solana");

// ---------------------------------------------------------------- the relay's send

console.log("A relayed send, counted once it lands");
const ACCT = randomKey();
const DEST = randomKey();
const DEST_ATA = randomKey();
function fakeSolana(txs: Map<string, RpcTx>, opts: { landed: boolean }) {
  const calls: string[] = [];
  const rpc = (async (method: string, params: unknown[]) => {
    calls.push(method);
    if (method === "getSignatureStatuses") {
      const s = (params[0] as string[])[0]!;
      return { value: [opts.landed && txs.has(s) ? { slot: 5, err: null, confirmationStatus: "confirmed", confirmations: 1 } : null] };
    }
    if (method === "isBlockhashValid") return { value: opts.landed };
    if (method === "sendTransaction") return "ok";
    if (method === "getTransaction") return txs.get(params[0] as string) ?? null;
    throw new Error(`fake rpc: ${method}`);
  }) as import("../src/lib/solanaRings/partnerAttribution").SolRpcCall;
  return { rpc, calls };
}
// a signed transaction's bytes are only read for their blockhash here: any version 0 message will do
const msg = kit.pipe(
  kit.createTransactionMessage({ version: 0 }),
  (m) => kit.setTransactionMessageFeePayer(relaySigner.address, m),
  (m) => kit.setTransactionMessageLifetimeUsingBlockhash({ blockhash: randomKey() as never, lastValidBlockHeight: 10n }, m),
  (m) => kit.appendTransactionMessageInstructions([{ programAddress: "ComputeBudget111111111111111111111111111111" as never, data: Uint8Array.of(2, 1, 0, 0, 0) }], m)
);
const signedTx = Buffer.from(kit.getTransactionEncoder().encode(kit.compileTransaction(msg))).toString("base64");
let clock = 0;
// a sleep that yields a macrotask, so a fake RPC answer (microtasks) always beats a call's timeout
const fast = { sleep: (ms: number) => new Promise<void>((done) => setImmediate(() => ((clock += ms), done()))), now: () => clock };

const cashSig = sig();
const cashTx = mkTx({
  payer: RELAY,
  signers: [ACCT],
  ixs: [[SHIELDED_POOL_PROGRAM, 16]],
  tok: [
    { acct: USDC_VAULT, owner: parse.POOL_AUTHORITY, mint: USDC, pre: 50_000_000n, post: 47_000_000n },
    { acct: DEST_ATA, owner: DEST, mint: USDC, pre: 0n, post: 3_000_000n },
  ],
});
{
  const chain = fakeSolana(new Map([[cashSig, cashTx]]), { landed: true });
  const r = await attr.attributeRelayedSolana({ partner, keyId: "key_x", signature: cashSig, signedTx, relay: RELAY }, { rpc: chain.rpc, ...fast });
  ok(r.recorded && r.kind === "cash_out" && r.record.amount === "3000000" && r.record.asset === USDC, "a landed cash out counts with the amount the chain shows");
  const again = await attr.attributeRelayedSolana({ partner, keyId: "key_x", signature: cashSig, signedTx, relay: RELAY }, { rpc: chain.rpc, ...fast });
  ok(!again.recorded && again.reason === "duplicate", "counted once");
}
{
  const paySig = sig();
  const payTx = mkTx({ payer: RELAY, signers: [ACCT], ixs: [[SHIELDED_POOL_PROGRAM, 16]] });
  const chain = fakeSolana(new Map([[paySig, payTx]]), { landed: true });
  const r = await attr.attributeRelayedSolana({ partner, keyId: "key_x", signature: paySig, signedTx, relay: RELAY }, { rpc: chain.rpc, ...fast });
  ok(r.recorded && r.kind === "private_payment" && r.record.asset === null && r.record.amount === null, "a landed private payment counts with nothing about it");
}
{
  const lostSig = sig();
  clock = 0;
  const chain = fakeSolana(new Map(), { landed: false });
  const r = await attr.attributeRelayedSolana({ partner, keyId: "key_x", signature: lostSig, signedTx, relay: RELAY }, { rpc: chain.rpc, ...fast });
  ok(!r.recorded && r.reason === "not_landed" && r.state === "dropped", "one that never lands is never counted");
  ok(!chain.calls.includes("getTransaction") && (await partners.attributedTo(792703809, lostSig)) === null, "and nothing about it is stored");
}
{
  const fixtures = JSON.parse(readFileSync(new URL("./fixtures/solana-relay-2026-11-23.json", import.meta.url), "utf8")) as Record<string, RpcTx>;
  const realBring = Object.entries(fixtures).find(([s, tx]) => parse.parseRelayTx(s, tx, RELAY).k === "bring")!;
  const realOpen = Object.entries(fixtures).find(([s, tx]) => parse.parseRelayTx(s, tx, RELAY).k === "open")!;
  const chain = fakeSolana(new Map([realBring, realOpen]), { landed: true });
  const b = await attr.attributeRelayedSolana({ partner, keyId: "key_x", signature: realBring[0], signedTx, relay: RELAY }, { rpc: chain.rpc, ...fast });
  ok(b.recorded && b.kind === "deposit" && b.record.asset === USDC && b.record.symbol === "USDC", "the real bring-in from 23 Nov counts as a deposit of USDC");
  const o = await attr.attributeRelayedSolana({ partner, keyId: "key_x", signature: realOpen[0], signedTx, relay: RELAY }, { rpc: chain.rpc, ...fast });
  ok(!o.recorded && o.reason === "not_billable", "a real registration counts as nothing");
}

// ---------------------------------------------------------------- an add the app reports

console.log("An add reported to the API");
{
  const WALLET = randomKey();
  const addSig = sig();
  const addTx = mkTx({
    payer: WALLET,
    ixs: [[SHIELDED_POOL_PROGRAM, 15]],
    tok: [
      { acct: randomKey(), owner: WALLET, mint: USDC, pre: 9_000_000n, post: 4_000_000n },
      { acct: USDC_VAULT, owner: parse.POOL_AUTHORITY, mint: USDC, pre: 1n, post: 5_000_001n },
    ],
  });
  const oldSig = sig();
  const oldTx = { ...addTx, blockTime: NOW - 3 * 86_400 };
  const regSig = sig();
  const regTx = mkTx({ payer: RELAY, signers: [ACCT], ixs: [[USER_REGISTRY_PROGRAM, 0]] });
  const chain = fakeSolana(new Map([[addSig, addTx], [oldSig, oldTx], [regSig, regTx]]), { landed: true });
  const base = { partner, keyId: "key_x", relays: [RELAY], maxAgeSec: 86_400 };
  const deps = { rpc: chain.rpc, sleep: fast.sleep };
  const r = await attr.attributeSolanaAdd({ ...base, signature: addSig }, deps);
  ok(r.recorded && r.kind === "deposit" && r.record.amount === "5000000", "a fresh add counts as a deposit of what went in");
  const dup = await attr.attributeSolanaAdd({ ...base, partner: other, signature: addSig }, deps);
  ok(!dup.recorded && dup.reason === "duplicate", "first claim wins");
  const old = await attr.attributeSolanaAdd({ ...base, signature: oldSig }, deps);
  ok(!old.recorded && old.reason === "not_a_deposit" && "detail" in old && old.detail === "not recent", "older than the window: refused");
  const reg = await attr.attributeSolanaAdd({ ...base, signature: regSig }, deps);
  ok(!reg.recorded && reg.reason === "not_a_deposit", "a registration is not a deposit");
  const none = await attr.attributeSolanaAdd({ ...base, signature: sig() }, deps);
  ok(!none.recorded && none.reason === "not_found", "a signature Solana doesn't know: not found");
}

// ---------------------------------------------------------------- a sponsored add (Oren, 30 Nov)

console.log("An add whose fee someone else paid");
{
  // Oren's real add: their sponsor 4tm6TU... pays the fee and signs first; the
  // depositing wallet 3eX9QP... signs second and its 1 USDC goes in.
  const fx = JSON.parse(readFileSync(new URL("./fixtures/solana-sponsored-add-2026-11-30.json", import.meta.url), "utf8")) as Record<string, RpcTx>;
  const [s, tx] = Object.entries(fx)[0]!;
  const nowSec = (tx.blockTime ?? 0) + 60;
  const v = parse.parseAddTx(s, tx, { relays: [RELAY], nowSec, maxAgeSec: 86_400 });
  ok(v.ok && v.event.w?.startsWith("3eX9QP") && v.event.v === "1000000" && v.event.m === USDC, "the depositor is the deposit's own signer, not the sponsor who paid the fee");
  const chain = fakeSolana(new Map([[s, tx]]), { landed: true });
  const r = await attr.attributeSolanaAdd({ partner, keyId: "key_x", signature: s, relays: [RELAY], maxAgeSec: 86_400 }, { rpc: chain.rpc, sleep: fast.sleep, nowSec: () => nowSec });
  ok(r.recorded && r.kind === "deposit" && r.record.amount === "1000000" && r.record.symbol === "USDC", "Oren's sponsored add counts as a 1 USDC deposit");
  // the same transaction with the deposit naming an account that never signed: refused
  const forged = JSON.parse(JSON.stringify(tx)) as RpcTx;
  const ix = forged.transaction.message.instructions.find((i) => (i.accounts?.length ?? 0) > 1)!;
  ix.accounts![1] = forged.transaction.message.accountKeys.length - 1;
  const f = parse.parseAddTx(s, forged, { relays: [RELAY], nowSec, maxAgeSec: 86_400 });
  ok(!f.ok && f.reason === "no depositor", "a deposit whose depositor never signed is not anyone's add");
}

// ---------------------------------------------------------------- the relay route's key

console.log("The relay route and a key");
{
  const realFetch = globalThis.fetch;
  let solanaCalls = 0;
  globalThis.fetch = (async () => {
    solanaCalls++;
    throw new Error("no network in this test");
  }) as typeof fetch;
  try {
    const route = await import("../src/app/api/solana/relay/route");
    const url = "http://localhost:3000/api/solana/relay";
    const post = (headers: Record<string, string>) =>
      route.POST(new Request(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ tx: "AAAA" }) }));
    const junk = await post({ authorization: "Bearer gloam_live_nope" });
    ok(junk.status === 401 && ((await junk.json()) as { error: { code: string } }).error.code === "invalid_key", "a bad key is refused");
    const pepper = portalPepper(new Request(url));
    const test = await createApiKey({ partnerId: partner.id, name: "Test", env: "test", pepper });
    const wrongEnv = await post({ authorization: `Bearer ${test.secret}` });
    ok(wrongEnv.status === 403 && ((await wrongEnv.json()) as { error: { code: string } }).error.code === "key_env_mismatch", "a test key on Solana mainnet is refused");
    ok(solanaCalls === 0, "before anything is checked or sent");
    const live = await createApiKey({ partnerId: partner.id, name: "Live", env: "live", pepper });
    const good = await post({ authorization: `Bearer ${live.secret}` });
    ok(good.status === 422, "a good key goes on to the usual checks (here: a transaction the relay won't pay for)");
    const keyless = await post({});
    ok(keyless.status === 422 && !("attribution" in ((await keyless.json()) as object)), "no key: the same answer as before");
  } finally {
    globalThis.fetch = realFetch;
  }
}

console.log(`\n${pass} Solana partner attribution checks passed`);
process.exit(0);
