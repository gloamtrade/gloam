/**
 * Self-test: screening and rate buckets on the bridge and cross-chain cash-out routes
 * (30 November 2026 sweep). Every fetch is stubbed: nothing leaves the process.
 *
 *  - /api/cashout/cross-chain refuses a sanctioned Solana recipient (screenAddresses reads
 *    0x addresses only, so a Solana one is screened on its own) before asking Relay
 *  - /api/bridge/private refuses a sanctioned Solana payer before any vault read or Relay order
 *  - /api/bridge/quote puts a deposit-address quote in the 12-a-minute bucket even when its
 *    chain id is another network's swap source
 *  - Relay is asked at /quote/v3 with the key (x-api-key), and its stub answers in v3's shape;
 *    with no RELAY_API_KEY each route refuses (503) before it asks Relay anything
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-screening-routes.mts
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- stubbed fetch bodies and Relay JSON, read field by field */
import assert from "node:assert/strict";
import Module from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const APP = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const stub = `${APP}/scripts/server-only-stub.cjs`;
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};
const env = process.env as Record<string, string | undefined>;
delete env.UPSTASH_REDIS_REST_URL;
delete env.UPSTASH_REDIS_REST_TOKEN;
// A stand-in: /quote/v3 takes no call without a key, and the stub checks one is sent.
const RELAY_KEY = "selftest-relay-key";
env.RELAY_API_KEY = RELAY_KEY;
delete env.CHAINALYSIS_API_KEY;
env.SCREENING_CHAINALYSIS_ORACLE = "0"; // no live Ethereum read: selftest-screening-oracle covers the oracle
delete env.VERCEL;
env.GLOAM_RATE_LIMIT_KEY = "11".repeat(32);

// ---- fetch stub: nothing leaves the process
type Seen = { url: string; body: any; key: string | null };
const seen: Seen[] = [];
let relayAnswer: (body: any) => any = () => ({ message: "no stub" });
let rpcAnswer: (body: any) => any = () => {
  throw new Error("rpc stub: refuse");
};
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === "string" ? input : input.url;
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  const key = new Headers(init?.headers).get("x-api-key");
  seen.push({ url, body, key });
  if (url === "https://api.relay.link/quote/v3") {
    assert.equal(key, RELAY_KEY, "every /quote/v3 call carries the key");
    return new Response(JSON.stringify(relayAnswer(body)), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (/^https?:\/\//.test(url) && body && body.jsonrpc) {
    return new Response(JSON.stringify(rpcAnswer(body)), { status: 200, headers: { "content-type": "application/json" } });
  }
  throw new Error(`blocked outbound fetch: ${url}`);
}) as typeof fetch;

const ofacEvm: string = (JSON.parse(readFileSync(`${APP}/src/lib/screeningList.json`, "utf8")).addresses as string[])[0]!;
const ofacSol: string = (JSON.parse(readFileSync(`${APP}/src/lib/solanaRings/ofacSolana.json`, "utf8")).addresses as string[])[0]!;
const { screenOtherChainAddresses, screenAddresses } = await import(`${APP}/src/lib/screeningServer.ts`);
assert.equal(await screenOtherChainAddresses([ofacSol]), false, "the Solana OFAC list does flag this address");
assert.equal((await screenAddresses([ofacEvm])).allowed, false, "the EVM OFAC list does flag this address");
console.log("lists: OFAC Solana entry and OFAC EVM entry are both flagged by their own screen");

const post = (url: string, body: unknown, ip = "203.0.113.7") =>
  new Request(url, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) });

// =====================================================================
// 1. /api/cashout/cross-chain: a sanctioned Solana recipient is refused
// =====================================================================
{
  const xroute = await import(`${APP}/src/app/api/cashout/cross-chain/route.ts`);
  const fixture = JSON.parse(readFileSync(`${APP}/scripts/fixtures/relay-xchain-strict-quote.json`, "utf8"));
  const SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
  // Relay's order echoes what was asked: the recipient and destination token from the request.
  relayAnswer = (b) => {
    const d = structuredClone(fixture);
    d.protocol.v2.orderData.output.payments[0].recipient = b.recipient;
    d.protocol.v2.orderData.output.payments[0].currency = b.destinationCurrency;
    d.protocol.v2.orderData.inputs[0].refunds[0].recipient = b.refundTo;
    return d;
  };
  const base = { network: "robinhood-mainnet", asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", amount: "9950000", refundTo: "0x2222222222222222222222222222222222222222" };

  const evm = await xroute.POST(post("http://x/api/cashout/cross-chain", { ...base, destination: "base-usdc", recipient: ofacEvm }, "198.51.100.1"));
  console.log(`cross-chain, sanctioned EVM recipient on Base   -> ${evm.status} ${JSON.stringify((await evm.json()).error ?? "")}`);
  assert.equal(evm.status, 403);

  seen.length = 0;
  const sol = await xroute.POST(post("http://x/api/cashout/cross-chain", { ...base, destination: "solana-usdc", recipient: ofacSol }, "198.51.100.2"));
  const solJson = await sol.json();
  console.log(`cross-chain, sanctioned Solana recipient        -> ${sol.status} ok=${solJson.ok} depositAddress=${solJson.data?.depositAddress} recipient=${solJson.data?.recipient}`);
  const asked = seen.find((s) => s.url.endsWith("/quote/v3"))?.body;
  console.log(`   Relay was asked to deliver to: ${asked?.recipient} (destination ${asked?.destinationCurrency === SOL_USDC ? "Solana USDC" : asked?.destinationCurrency})`);
  assert.equal(sol.status, 403, "FIXED 1: sanctioned Solana recipient refused");
  assert.equal(asked, undefined, "and Relay was never asked");
}

// =====================================================================
// 2. /api/bridge/private: a sanctioned Solana payer is refused
// =====================================================================
{
  const proute = await import(`${APP}/src/app/api/bridge/private/route.ts`);
  const { encodeAbiParameters, toFunctionSelector } = await import(`${APP}/node_modules/viem/_esm/index.js`);
  const sel = (sig: string) => toFunctionSelector(sig).slice(2, 10);
  const VERIFIER = "0x000000000000000000000000000000000000bEEF";
  const answers: Record<string, string> = {
    [sel("depositLimitsOn()")]: encodeAbiParameters([{ type: "bool" }], [false]),
    [sel("depositLimit(address)")]: encodeAbiParameters([{ type: "uint128" }, { type: "uint128" }], [0n, 0n]),
    [sel("deposited(address)")]: encodeAbiParameters([{ type: "uint256" }], [0n]),
    [sel("commitmentSeen(bytes32)")]: encodeAbiParameters([{ type: "bool" }], [false]),
    [sel("shieldVerifier()")]: encodeAbiParameters([{ type: "address" }], [VERIFIER]),
    [sel("verify(bytes,uint256[])")]: encodeAbiParameters([{ type: "bool" }], [true]),
  };
  const one = (r: any) => {
    if (r.method === "eth_chainId") return { jsonrpc: "2.0", id: r.id, result: "0x1237" };
    if (r.method !== "eth_call") return { jsonrpc: "2.0", id: r.id, error: { code: -32601, message: "no" } };
    const s = String(r.params[0].data).slice(2, 10);
    return answers[s] ? { jsonrpc: "2.0", id: r.id, result: answers[s] } : { jsonrpc: "2.0", id: r.id, error: { code: 3, message: "revert" } };
  };
  rpcAnswer = (b) => (Array.isArray(b) ? b.map(one) : one(b));
  // Relay answers something the Solana branch refuses, so nothing reaches a Solana node: the point is what was asked.
  relayAnswer = () => ({ steps: [], details: {} });

  const common = {
    network: "robinhood-mainnet",
    chainId: 792703809,
    symbol: "USDC",
    amount: "50",
    commitment: "0x" + "ab".repeat(32),
    proof: "0x" + "cd".repeat(256),
  };
  // Deposits paused (lib/depositsPause): refused before any screening, vault read or Relay order.
  seen.length = 0;
  const paused = await proute.POST(post("http://x/api/bridge/private", { ...common, recipient: "0x1111111111111111111111111111111111111111", sender: "11111111111111111111111111111112" }, "198.51.100.2"));
  console.log(`private, deposits paused -> ${paused.status} (no RPC or Relay call: ${seen.length === 0})`);
  assert.equal(paused.status, 409, "deposits paused: a private bring-in is refused");
  assert.equal(seen.length, 0, "and nothing was read or ordered");
  process.env.NEXT_PUBLIC_DEPOSITS_OPEN = "1";

  seen.length = 0;
  const blocked = await proute.POST(post("http://x/api/bridge/private", { ...common, recipient: ofacEvm, sender: "11111111111111111111111111111112" }, "198.51.100.3"));
  console.log(`private, clean Solana payer, sanctioned EVM recipient -> ${blocked.status} (no RPC or Relay call: ${seen.length === 0})`);
  assert.equal(blocked.status, 403);

  seen.length = 0;
  const res = await proute.POST(post("http://x/api/bridge/private", { ...common, recipient: "0x1111111111111111111111111111111111111111", sender: ofacSol }, "198.51.100.4"));
  const q = seen.find((s) => s.url === "https://api.relay.link/quote/v3")?.body;
  const rpcCalls = seen.filter((s) => s.body?.jsonrpc || Array.isArray(s.body)).length;
  console.log(`private, SANCTIONED Solana payer, clean recipient     -> ${res.status} after ${rpcCalls} vault RPC reads; Relay order asked with user=${q?.user} refundTo=${q?.refundTo} txs=${q?.txs?.length} (approve+shieldBound)`);
  assert.equal(res.status, 403, "FIXED 2: sanctioned Solana payer refused");
  assert.equal(q, undefined, "and no Relay order was built");
  delete process.env.NEXT_PUBLIC_DEPOSITS_OPEN;
}

// =====================================================================
// 3. /api/bridge/quote: deposit-address quotes stay under 12 a minute
// =====================================================================
{
  const qroute = await import(`${APP}/src/app/api/bridge/quote/route.ts`);
  let n = 0;
  // v3's shape: the request id at the top, the deposit address as { address, type, ... } on the step.
  relayAnswer = (b) => ({
    requestId: "0x" + (++n).toString(16).padStart(64, "0"),
    steps: [
      {
        id: "deposit",
        kind: "transaction",
        status: "incomplete",
        depositAddress: { address: "0x" + n.toString(16).padStart(40, "9"), type: "open", depositor: null, depositTxHash: null, recoveryAddress: null },
      },
    ],
    details: { currencyIn: { amountUsd: "10" }, currencyOut: { amount: "9900000", amountFormatted: "9.9", minimumAmount: "9800000" } },
    fees: {},
    _asked: b,
  });
  const ask = (chainId: number, ip: string) =>
    qroute.POST(post("http://x/api/bridge/quote", { network: "robinhood-mainnet", chainId, symbol: "USDC", amount: "10", recipient: "0x1111111111111111111111111111111111111111" }, ip));
  const count = async (chainId: number, ip: string) => {
    let ok = 0;
    let deposit = 0;
    for (let i = 0; i < 80; i++) {
      const r = await ask(chainId, ip);
      if (r.status === 200) {
        ok++;
        const j = await r.json();
        if (j.data?.depositAddress) deposit++;
      }
    }
    return { ok, deposit };
  };
  const arb = await count(42161, "192.0.2.10");
  const baseC = await count(8453, "192.0.2.11");
  console.log(`quote, Arbitrum USDC -> Robinhood (bucket bridge-quote):       ${arb.ok}/80 allowed, ${arb.deposit} deposit addresses`);
  console.log(`quote, Base USDC -> Robinhood (bucket bridge-swap-quote):      ${baseC.ok}/80 allowed, ${baseC.deposit} deposit addresses`);
  assert.equal(arb.ok, 12);
  assert.equal(baseC.ok, 12, "a deposit-address quote stays in the 12-a-minute bucket, whatever its chain id");
}

// =====================================================================
// 4. No RELAY_API_KEY: every quote route refuses before it asks Relay
// =====================================================================
{
  delete env.RELAY_API_KEY;
  process.env.NEXT_PUBLIC_DEPOSITS_OPEN = "1";
  const qroute = await import(`${APP}/src/app/api/bridge/quote/route.ts`);
  const xroute = await import(`${APP}/src/app/api/cashout/cross-chain/route.ts`);
  const proute = await import(`${APP}/src/app/api/bridge/private/route.ts`);
  seen.length = 0;
  const quote = await qroute.POST(post("http://x/api/bridge/quote", { network: "robinhood-mainnet", chainId: 42161, symbol: "USDC", amount: "10", recipient: "0x1111111111111111111111111111111111111111" }, "192.0.2.40"));
  const cash = await xroute.POST(
    post("http://x/api/cashout/cross-chain", { network: "robinhood-mainnet", asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", amount: "9950000", destination: "base-usdc", recipient: "0x1111111111111111111111111111111111111111", refundTo: "0x2222222222222222222222222222222222222222" }, "192.0.2.41"),
  );
  const priv = await proute.POST(
    post("http://x/api/bridge/private", { network: "robinhood-mainnet", chainId: 792703809, symbol: "USDC", amount: "50", commitment: "0x" + "ab".repeat(32), proof: "0x" + "cd".repeat(256), recipient: "0x1111111111111111111111111111111111111111", sender: "11111111111111111111111111111112" }, "192.0.2.42"),
  );
  console.log(`no key: bridge/quote -> ${quote.status}, cashout/cross-chain -> ${cash.status}, bridge/private -> ${priv.status} (Relay or a vault asked: ${seen.length})`);
  assert.equal(quote.status, 503);
  assert.equal(cash.status, 503);
  assert.equal(priv.status, 503);
  assert.equal(seen.length, 0, "no Relay call and no vault read without the key");
  delete process.env.NEXT_PUBLIC_DEPOSITS_OPEN;
  env.RELAY_API_KEY = RELAY_KEY;
}
console.log("screening routes: ok (no request left the process)");
