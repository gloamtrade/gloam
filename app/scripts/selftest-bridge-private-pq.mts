/**
 * Self-test: bringing money in privately on the post-quantum vaults
 * (app/api/bridge/private, lib/bridgePrivate, app/api/bridge/status).
 *
 * Since the mainnets moved to post-quantum vaults (lib/pqVaults), the browser
 * makes a post-quantum shield proof of about 60 KB for a private landing. The
 * route took only a 256-byte Groth16 proof, so every private landing failed
 * before a quote. Covered here:
 *  - the proof's shape follows the network's vault: 256 bytes for Groth16, 1 KB
 *    to PQ_PROOF_MAX_BYTES post-quantum; a Groth16 proof for a vault that moved
 *    is a page from before the move, told to reload, with nothing read or ordered
 *  - a real post-quantum proof is checked by the vault's verifier (the wasm
 *    verifier stands in for it) and goes to Relay whole, inside shieldBound on
 *    the new vault, after an exact approve of that vault; a junk or mismatched
 *    proof never reaches Relay; an order that drops or changes the call is refused
 *  - Relay's real answer for such an order (fixtures/relay-pq-private-quote-base.json)
 *    passes the route's checks; a post-quantum quote may take up to 50 s; the
 *    router Relay pays there, which makes the deposit, is never a depositor
 *  - /api/bridge/status follows the order to done, refunded or failed
 *  - the note: made for the new vault with a post-quantum proof even while the
 *    page shows another network, saved out of the balance before anything is
 *    sent, and settled only by its own vault, with its leaf and transaction
 *
 * Every fetch is stubbed: nothing leaves the process. Proofs are real, made with
 * the prover files the app serves (checked against their pins).
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-bridge-private-pq.mts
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
env.NEXT_PUBLIC_PQ_VAULTS = "1";
delete env.UPSTASH_REDIS_REST_URL;
delete env.UPSTASH_REDIS_REST_TOKEN;
// A stand-in: Relay's /quote/v3 takes no call without Gloam's key, and every fetch here is stubbed.
env.RELAY_API_KEY = "selftest-relay-key";
delete env.CHAINALYSIS_API_KEY;
delete env.BRIDGE_FEE_BPS;
delete env.BRIDGE_FEE_RECIPIENT;
env.SCREENING_CHAINALYSIS_ORACLE = "0";
delete env.VERCEL;
env.GLOAM_RATE_LIMIT_KEY = "11".repeat(32);

const viem = await import("viem");
const { decodeFunctionData, encodeAbiParameters, parseAbi, toFunctionSelector } = viem;
type Address = import("viem").Address;
type Hex = import("viem").Hex;
const sdk = await import("@gloamtrade/sdk");
const { PQ_PROOF_MAX_BYTES, PQ_VAULTS, makeBoundNotePoseidon, pqProver, proofSystemOf } = sdk;

let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

// ---------------------------------------------------------------- the prover, for real
const { fetchPinned, pqFilesFor } = await import(`${APP}/src/lib/pq/artifacts.ts`);
const { loadPqBackend } = await import(`${APP}/src/lib/pq/backend.ts`);
const PUBLIC = new URL("../public/", import.meta.url);
const localFetch = (async (input: string | URL | Request) => {
  const url = new URL(String(input));
  return new Response(readFileSync(new URL(`.${url.pathname}`, PUBLIC)), { status: 200 });
}) as typeof fetch;
const files = pqFilesFor("shield", "http://gloam.local/circuits");
const [blob, wasm, proverWasm] = await Promise.all([
  fetchPinned(files.blob.url, files.blob.sha256, localFetch),
  fetchPinned(files.wasm.url, files.wasm.sha256, localFetch),
  fetchPinned(files.prover.url, files.prover.sha256, localFetch),
]);
const backend = await loadPqBackend(proverWasm);
const proveShield = pqProver({ backend, circuit: "shield", load: async () => ({ blob, wasm }) });
async function shieldProof(n: { commitment: string; secret: string }, amount: bigint, asset: Address): Promise<Hex> {
  const { proofBytes } = await proveShield({
    commitment: BigInt(n.commitment).toString(),
    amount: amount.toString(),
    asset: BigInt(asset).toString(),
    secret: BigInt(n.secret).toString(),
  });
  return proofBytes;
}

// ---------------------------------------------------------------- fetch stub: nothing leaves the process
type Seen = { url: string; body: any; signal: AbortSignal | null; key: string | null };
const seen: Seen[] = [];
let relayAnswer: (body: any) => { status: number; json: any } = () => ({ status: 500, json: { message: "no stub" } });
let statusAnswer: (url: string) => { status: number; json: any } = () => ({ status: 500, json: {} });
let rpcAnswer: (r: any) => any = (r) => ({ jsonrpc: "2.0", id: r.id, error: { code: -32601, message: "no stub" } });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  seen.push({ url, body, signal: init?.signal ?? null, key: new Headers(init?.headers).get("x-api-key") });
  if (url === "https://api.relay.link/quote/v3") {
    const a = relayAnswer(body);
    return json(a.status, a.json);
  }
  if (url.startsWith("https://api.relay.link/intents/status/v3")) {
    const a = statusAnswer(url);
    return json(a.status, a.json);
  }
  if (/^https?:\/\//.test(url) && body && (Array.isArray(body) || body.jsonrpc)) {
    return json(200, Array.isArray(body) ? body.map((r) => rpcAnswer(r)) : rpcAnswer(body));
  }
  throw new Error(`blocked outbound fetch: ${url}`);
}) as typeof fetch;
const relayAsked = () => seen.filter((s) => s.url === "https://api.relay.link/quote/v3");
const rpcAsked = () => seen.filter((s) => Array.isArray(s.body) || s.body?.jsonrpc);

// ---------------------------------------------------------------- the network
const { getNetwork } = await import(`${APP}/src/lib/networks.ts`);
const bridge = await import(`${APP}/src/lib/bridge.ts`);
const { BRIDGE_DESTINATIONS, GROTH16_SHIELD_PROOF_BYTES, PRIVATE_BRIDGE_STALE_MESSAGE, RELAY_DEPOSIT_ROUTERS, privateQuoteTimeoutMs, shieldProofShape } = bridge;
const base = getNetwork("base-mainnet");
const NEW_VAULT = PQ_VAULTS[8453]!.pool!.toLowerCase();
const USDC = BRIDGE_DESTINATIONS.base!.token.address as Address;
const SENDER = "0x1111111111111111111111111111111111111111" as Address;
const VERIFIER = "0x000000000000000000000000000000000000bEEF";

await test("Base is on its post-quantum vault in this build, its old one kept for old notes", () => {
  assert.equal(base.proofSystem, "pq");
  assert.equal(base.pool!.toLowerCase(), NEW_VAULT);
  assert.ok(base.legacyVault && base.legacyVault.pool.toLowerCase() !== NEW_VAULT);
  assert.equal(proofSystemOf(8453, base.pool), "pq");
});

// ---------------------------------------------------------------- the proof's shape
const realNote = await makeBoundNotePoseidon(2_000_000n, USDC);
const realProof = await shieldProof(realNote, 2_000_000n, USDC);
const realBytes = (realProof.length - 2) / 2;
const groth16Sized = `0x${"cd".repeat(GROTH16_SHIELD_PROOF_BYTES)}` as Hex;

await test(`a real post-quantum shield proof is ${realBytes} bytes, and the wasm verifier takes it`, async () => {
  assert.ok(realBytes > 50_000 && realBytes < 70_000);
  assert.equal(await backend.verify("shield", realProof, [BigInt(realNote.commitment), 2_000_000n, BigInt(USDC)]), true);
});

await test("the shape follows the vault: 256 bytes for Groth16, 1 KB to the largest post-quantum proof, and an old proof for a new vault says reload", () => {
  assert.equal(shieldProofShape(groth16Sized, "groth16"), "ok");
  assert.equal(shieldProofShape(realProof, "groth16"), "bad", "a post-quantum proof is never sent to an old vault");
  assert.equal(shieldProofShape(realProof, "pq"), "ok");
  assert.equal(shieldProofShape(groth16Sized, "pq"), "old", "a Groth16 proof for a vault that moved: a page from before the move");
  assert.equal(shieldProofShape(`0x${"cd".repeat(512)}`, "pq"), "bad", "too small to be post-quantum");
  assert.equal(shieldProofShape(`0x${"cd".repeat(PQ_PROOF_MAX_BYTES)}`, "pq"), "ok", "the largest the app passes on");
  assert.equal(shieldProofShape(`0x${"cd".repeat(PQ_PROOF_MAX_BYTES + 1)}`, "pq"), "bad", "past it");
  assert.equal(shieldProofShape(`${realProof}0`, "pq"), "bad", "half a byte");
  assert.equal(shieldProofShape(`0x${"zz".repeat(2000)}`, "pq"), "bad", "not hex");
  assert.equal(shieldProofShape(realProof.slice(2), "pq"), "bad", "no 0x");
  assert.equal(shieldProofShape(42, "pq"), "bad");
  assert.equal(shieldProofShape(null, "groth16"), "bad");
  assert.doesNotMatch(PRIVATE_BRIDGE_STALE_MESSAGE, /—|Relay/);
});

await test("a post-quantum quote may take Relay up to 50 s, inside the route's own time", async () => {
  assert.equal(privateQuoteTimeoutMs("groth16"), 20_000);
  assert.equal(privateQuoteTimeoutMs("pq"), 50_000);
  const route = readFileSync(`${APP}/src/app/api/bridge/private/route.ts`, "utf8");
  assert.match(route, /\{ timeoutMs: privateQuoteTimeoutMs\(system\) \}/);
  const relayQuote = readFileSync(`${APP}/src/lib/relayQuote.ts`, "utf8");
  assert.match(relayQuote, /signal: AbortSignal\.timeout\(opts\.timeoutMs \?\? 20_000\)/);
  // (old route)
  const { maxDuration } = await import(`${APP}/src/app/api/bridge/private/route.ts`);
  assert.ok(maxDuration * 1000 >= privateQuoteTimeoutMs("pq") + 30_000, `room for the vault reads and the quote (${maxDuration} s)`);
});

// ---------------------------------------------------------------- the route
const proute = await import(`${APP}/src/app/api/bridge/private/route.ts`);
const POOL_ABI = parseAbi([
  "function approve(address spender, uint256 amount) returns (bool)",
  "function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes proof)",
  "function verify(bytes proof, uint256[] publicInputs) view returns (bool)",
]);
const sel = (sig: string) => toFunctionSelector(sig).slice(0, 10);
const word = (type: string, v: unknown) => encodeAbiParameters([{ type }], [v as never]);
/** Vault reads go to the vault named here; the verifier answers with the wasm verifier. */
let vaultCalls: string[] = [];
let commitmentSeenNow = false;
let verifyAnswers: boolean[] = [];
/** A plain read's answer (hex), or null for a revert. The vault reads are noted by address. */
function readAnswer(to: string, data: Hex): Hex | null {
  const s = data.slice(0, 10);
  if (s === sel("balanceOf(address)")) return word("uint256", 10n ** 12n);
  vaultCalls.push(to);
  if (s === sel("depositLimitsOn()")) return word("bool", true);
  if (s === sel("depositLimit(address)")) return encodeAbiParameters([{ type: "uint128" }, { type: "uint128" }], [2n ** 128n - 1n, 2n ** 128n - 1n]);
  if (s === sel("deposited(address)")) return word("uint256", 0n);
  if (s === sel("commitmentSeen(bytes32)")) return word("bool", commitmentSeenNow);
  if (s === sel("shieldVerifier()")) return word("address", VERIFIER);
  return null;
}
const MULTICALL = parseAbi(["function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[])"]);
rpcAnswer = async (r: any) => {
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: r.id, result });
  const reverted = { jsonrpc: "2.0", id: r.id, error: { code: 3, message: "execution reverted" } };
  if (r.method === "eth_chainId") return ok("0x2105");
  if (r.method === "eth_blockNumber") return ok("0x100");
  if (r.method !== "eth_call") return { jsonrpc: "2.0", id: r.id, error: { code: -32601, message: "no" } };
  const to = String(r.params[0].to).toLowerCase();
  const data = String(r.params[0].data) as Hex;
  const s = data.slice(0, 10);
  if (s === sel("verify(bytes,uint256[])")) {
    const call = decodeFunctionData({ abi: POOL_ABI, data });
    const [proof, inputs] = call.args as [Hex, bigint[]];
    const yes = await backend.verify("shield", proof, inputs).catch(() => false);
    verifyAnswers.push(yes);
    return ok(word("bool", yes));
  }
  // the browser's client batches reads through Multicall3
  if (s === sel("aggregate3((address,bool,bytes)[])")) {
    const [calls] = decodeFunctionData({ abi: MULTICALL, data }).args as readonly [readonly { target: Address; callData: Hex }[]];
    const results = calls.map((c) => {
      const out = readAnswer(c.target.toLowerCase(), c.callData);
      return { success: out !== null, returnData: out ?? "0x" };
    });
    return ok(encodeAbiParameters([{ type: "tuple[]", components: [{ name: "success", type: "bool" }, { name: "returnData", type: "bytes" }] }], [results]));
  }
  const out = readAnswer(to, data);
  return out === null ? reverted : ok(out);
};
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  if (/^https?:\/\//.test(url) && !url.startsWith("https://api.relay.link") && body && (Array.isArray(body) || body.jsonrpc)) {
    seen.push({ url, body, signal: init?.signal ?? null, key: null });
    const out = Array.isArray(body) ? await Promise.all(body.map((r) => rpcAnswer(r))) : await rpcAnswer(body);
    return json(200, out);
  }
  return realFetch(input, init);
}) as typeof fetch;

/** Relay's real answer for this order (2026-12-11, rewritten into the /quote/v3 shape), with the calls it was asked for put back in. */
const fixture = JSON.parse(readFileSync(`${APP}/scripts/fixtures/relay-pq-private-quote-base.json`, "utf8"));
const relayEcho = (b: any) => {
  const approve = String(b.txs?.[0]?.data ?? "").slice(2).toLowerCase();
  const shield = String(b.txs?.[1]?.data ?? "").slice(2).toLowerCase();
  const text = JSON.stringify(fixture.response).split("{{APPROVE}}").join(approve).split("{{SHIELD}}").join(shield);
  return JSON.parse(text);
};

let ip = 10;
const post = (body: unknown) =>
  new Request("http://x/api/bridge/private", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${ip++}` },
    body: JSON.stringify(body),
  });
const order = (over: Record<string, unknown> = {}) => ({
  network: "base-mainnet",
  chainId: 42161,
  symbol: "USDC",
  amount: "2",
  recipient: SENDER,
  sender: SENDER,
  commitment: realNote.commitment,
  proof: realProof,
  ...over,
});
const fresh = () => {
  seen.length = 0;
  vaultCalls = [];
  verifyAnswers = [];
  commitmentSeenNow = false;
  relayAnswer = (b) => ({ status: 200, json: relayEcho(b) });
};

await test("an old 256-byte proof on a post-quantum network: reload, with nothing read or ordered", async () => {
  fresh();
  const res = await proute.POST(post(order({ proof: groth16Sized })));
  const out = await res.json();
  assert.equal(res.status, 400);
  assert.equal(out.error.message, PRIVATE_BRIDGE_STALE_MESSAGE);
  assert.equal(seen.length, 0, "no vault read, no Relay order");
});

await test("a proof past the largest the app passes on, or too small to be post-quantum, is refused before anything is read", async () => {
  for (const proof of [`0x${"cd".repeat(PQ_PROOF_MAX_BYTES + 32)}`, `0x${"cd".repeat(600)}`]) {
    fresh();
    const res = await proute.POST(post(order({ proof })));
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.message, "The private deposit wasn't prepared right. Try again.");
    assert.equal(seen.length, 0);
  }
});

await test("a post-quantum-sized proof the verifier refuses never reaches Relay", async () => {
  fresh();
  const junk = `0x${"5a".repeat(realBytes)}`;
  const res = await proute.POST(post(order({ proof: junk })));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.message, "The private deposit wasn't prepared right. Try again.");
  assert.deepEqual(verifyAnswers, [false], "the vault's verifier was asked, and said no");
  assert.equal(relayAsked().length, 0);
});

await test("a real proof for another amount is refused: the proof binds the amount and the asset", async () => {
  fresh();
  const res = await proute.POST(post(order({ amount: "3" })));
  assert.equal(res.status, 400);
  assert.deepEqual(verifyAnswers, [false]);
  assert.equal(relayAsked().length, 0);
});

await test("a commitment the vault has seen is refused before the verifier or Relay", async () => {
  fresh();
  commitmentSeenNow = true;
  const res = await proute.POST(post(order()));
  assert.equal(res.status, 400);
  assert.match((await res.json()).error.message, /already used/);
  assert.equal(relayAsked().length, 0);
});

let quoted: any = null;
await test("a real post-quantum proof is accepted: the new vault is read, and Relay is asked for approve + shieldBound with the whole proof", async () => {
  fresh();
  const res = await proute.POST(post(order()));
  const out = await res.json();
  assert.equal(res.status, 200, JSON.stringify(out.error ?? ""));
  assert.ok(vaultCalls.length >= 5 && vaultCalls.every((a) => a === NEW_VAULT), "every vault read went to the new vault");
  assert.deepEqual(verifyAnswers, [true]);
  const asked = relayAsked();
  assert.equal(asked.length, 1);
  const q = asked[0]!.body;
  assert.equal(q.tradeType, "EXACT_OUTPUT");
  assert.equal(q.amount, "2000000");
  assert.equal(q.destinationChainId, 8453);
  assert.equal(q.destinationCurrency.toLowerCase(), USDC.toLowerCase());
  assert.equal(q.user, SENDER);
  assert.equal(q.recipient, SENDER, "if the call can't run, the money goes to the person's own wallet");
  assert.equal(q.txs.length, 2);
  const [approveTx, shieldTx] = q.txs;
  assert.equal(approveTx.to.toLowerCase(), USDC.toLowerCase());
  const approve = decodeFunctionData({ abi: POOL_ABI, data: approveTx.data });
  assert.equal(approve.functionName, "approve");
  assert.equal(String(approve.args[0]).toLowerCase(), NEW_VAULT, "the approve is for the new vault");
  assert.equal(approve.args[1], 2_000_000n, "exactly the amount");
  assert.equal(shieldTx.to.toLowerCase(), NEW_VAULT, "the deposit goes to the new vault");
  assert.equal(shieldTx.value, "0");
  const shield = decodeFunctionData({ abi: POOL_ABI, data: shieldTx.data });
  assert.equal(shield.functionName, "shieldBound");
  const [asset, amount, commitment, proof] = shield.args as [Address, bigint, Hex, Hex];
  assert.equal(asset.toLowerCase(), USDC.toLowerCase());
  assert.equal(amount, 2_000_000n);
  assert.equal(commitment, realNote.commitment);
  assert.equal(proof, realProof, "the proof goes whole");
  assert.ok((shieldTx.data.length - 2) / 2 > 50_000, "about 60 KB of call");
  assert.ok(asked[0]!.signal, "the quote has a deadline");
  assert.equal(asked[0]!.key, "selftest-relay-key", "Gloam's key goes in the x-api-key header");
  assert.equal(q.referrer, "gloam.trade");
  quoted = out.data;
  assert.ok(/^0x[0-9a-f]{64}$/i.test(quoted.requestId));
  assert.equal(quoted.evmTxs.length, 2, "the wallet signs an approve and the deposit on Arbitrum");
  assert.equal(quoted.evmTxs[1].chainId, 42161);
  assert.equal(quoted.receive.amount, "2");
  assert.equal(quoted.send.amount, fixture.response.details.currencyIn.amountFormatted);
  assert.equal(quoted.sameChain, false);
});

await test("an order that drops, cuts or swaps the deposit call is refused", async () => {
  for (const [what, change] of [
    ["drops the deposit", (d: any) => (d.protocol.v2.orderData.output.calls = d.protocol.v2.orderData.output.calls.slice(0, 1))],
    ["cuts the proof short", (d: any) => (d.protocol.v2.orderData.output.calls[1] = d.protocol.v2.orderData.output.calls[1].slice(0, 60_000))],
    ["pays another amount", (d: any) => (d.protocol.v2.orderData.output.payments[0].minimumAmount = "1999999")],
    ["delivers elsewhere", (d: any) => (d.details.currencyOut.currency.chainId = 1)],
    ["has no requestId", (d: any) => delete d.requestId],
    ["has a step naming another request", (d: any) => (d.steps[1].requestId = `0x${"ab".repeat(32)}`)],
    ["comes in the /quote (v2) shape", (d: any) => (d.steps = d.steps.map(({ status, data, ...s }: any) => ({ ...s, items: [{ status, data }] })))],
  ] as const) {
    fresh();
    relayAnswer = (b) => {
      const d = relayEcho(b);
      change(d);
      return { status: 200, json: d };
    };
    const res = await proute.POST(post(order()));
    assert.equal(res.status, 502, what);
    assert.equal((await res.json()).error.message, "The bridge couldn't make a route right now. Try again.", what);
  }
});

await test("the router Relay pays, which makes the deposit, is counted as a router and never as a depositor", () => {
  const router = String(fixture.response.protocol.v2.orderData.output.payments[0].recipient).toLowerCase();
  assert.ok(RELAY_DEPOSIT_ROUTERS.includes(router), router);
  const metrics = readFileSync(`${APP}/src/lib/onchainMetrics.ts`, "utf8");
  assert.match(metrics, /const RELAY_ROUTERS = new Set\(RELAY_DEPOSIT_ROUTERS\);/);
  assert.match(metrics, /return w && \(RELAY_ROUTERS\.has\(w\) \|\| SWAP_ROUTERS\.has\(w\)\) \? undefined : w;/);
});

await test("Relay that cannot price it says so plainly", async () => {
  fresh();
  relayAnswer = () => ({ status: 400, json: { message: "Amount is too low", errorCode: "AMOUNT_TOO_LOW" } });
  const res = await proute.POST(post(order()));
  assert.equal(res.status, 502);
  assert.equal((await res.json()).error.message, "That amount is too small to bridge. Try a little more.");
});

await test("with no Relay key the route is switched off: nothing read, nothing ordered", async () => {
  fresh();
  delete env.RELAY_API_KEY;
  try {
    const res = await proute.POST(post(order()));
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error.message, "Bringing money over isn't switched on right now.");
    assert.equal(relayAsked().length, 0, "Relay not asked");
    assert.equal(vaultCalls.length, 0, "the vault not read");
  } finally {
    env.RELAY_API_KEY = "selftest-relay-key";
  }
});

// ---------------------------------------------------------------- the status
const sroute = await import(`${APP}/src/app/api/bridge/status/route.ts`);
const statusOf = async (requestId: string) => {
  const res = await sroute.GET(new Request(`http://x/api/bridge/status?requestId=${requestId}`, { headers: { "x-forwarded-for": `203.0.113.${ip++}` } }));
  return { code: res.status, out: await res.json() };
};

await test("status follows the order: waiting, moving, done with the deposit's transaction, refunded, failed", async () => {
  const id = quoted.requestId as string;
  const OUT = `0x${"ab".repeat(32)}`;
  const cases: [string, unknown, string, string | null][] = [
    ["waiting", undefined, "waiting", null],
    ["unknown", undefined, "waiting", null],
    ["pending", undefined, "moving", null],
    ["submitted", undefined, "moving", null],
    ["success", [OUT], "done", OUT],
    ["refund", undefined, "refunded", null],
    ["refunded", undefined, "refunded", null],
    ["failure", undefined, "failed", null],
  ];
  for (const [status, txHashes, stage, outTx] of cases) {
    seen.length = 0;
    statusAnswer = () => ({ status: 200, json: { status, ...(txHashes ? { txHashes } : {}) } });
    const { code, out } = await statusOf(id);
    assert.equal(code, 200, status);
    assert.deepEqual(out.data, { stage, outTx }, status);
    assert.equal(seen[0]!.url, `https://api.relay.link/intents/status/v3?requestId=${id}`, "asked for this order");
  }
});

await test("status refuses an id that is not one, and says so when Relay can't answer", async () => {
  seen.length = 0;
  assert.equal((await statusOf("0x1234")).code, 400);
  assert.equal(seen.length, 0);
  statusAnswer = () => ({ status: 503, json: {} });
  const down = await statusOf(quoted.requestId);
  assert.equal(down.code, 502);
  assert.equal(down.out.error.message, "Couldn't check the transfer. Trying again.");
});

// ---------------------------------------------------------------- the note (in a browser)
const shim = await import("./browser-shim.mjs");
const g = globalThis as Record<string, any>;
g.self = { location: { origin: "https://gloam.trade" } };
/** The prover's worker, in-process: the same backend, files and reply the real one makes. */
const asked: string[] = [];
g.Worker = class {
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: { message: string }) => void) | null = null;
  postMessage(msg: { id: number; circuit?: "shield"; input?: Record<string, string>; warm?: string[] }) {
    void (async () => {
      if (msg.warm) return this.onmessage?.({ data: { id: msg.id, warmed: true } });
      asked.push(msg.circuit!);
      const out = await backend.prove({ circuit: msg.circuit!, blob, wasm, input: msg.input! });
      this.onmessage?.({ data: { id: msg.id, proof: out.proof, publicInputs: out.publicInputs.map((x: bigint | string) => BigInt(x).toString()), ms: 1 } });
    })();
  }
  terminate() {}
};
const { prepareBridgeNote, settleBridgeNote } = await import(`${APP}/src/lib/bridgePrivate.ts`);
const { saveLocalNote } = await import(`${APP}/src/lib/shield.ts`);
const { getAllNotes } = await import(`${APP}/src/lib/noteVault.ts`);
const nets = await import(`${APP}/src/lib/networks.ts`);
shim.resetBrowser();

let made: { note: any; proof: Hex } | null = null;
await test("the note is made for the new vault with a post-quantum proof, even while the page shows a Groth16 network", async () => {
  // the page on the Robinhood Chain testnet (Groth16, no new vault): the proof still follows the note's vault
  nets.setShownNetworkKey("robinhood");
  assert.equal(nets.getActiveNetwork().proofSystem, "groth16");
  made = await prepareBridgeNote(2_000_000n, USDC, base, SENDER);
  const { note, proof } = made!;
  assert.deepEqual(asked, ["shield"], "proved post-quantum, in the worker");
  assert.equal(note.chainId, 8453);
  assert.equal(note.pool.toLowerCase(), NEW_VAULT, "the note names the new vault");
  assert.equal(proofSystemOf(note.chainId, note.pool), "pq", "so its later proofs are post-quantum too");
  assert.equal(note.asset, USDC);
  assert.equal(note.amountWei, "2000000");
  assert.equal(note.bound, true);
  assert.equal(note.scheme, "poseidon");
  assert.equal(note.from, SENDER);
  assert.equal(note.status, "open");
  assert.ok(/^0x[0-9a-f]{64}$/i.test(note.secret) && /^0x[0-9a-f]{64}$/i.test(note.nullifier));
  assert.equal(shieldProofShape(proof, "pq"), "ok", "the route takes it");
  assert.equal(await backend.verify("shield", proof, [BigInt(note.commitment), 2_000_000n, BigInt(USDC)]), true, "and the verifier");
});

await test("saved before the wallet is asked, out of the balance until it lands", async () => {
  const { note } = made!;
  await saveLocalNote({ ...note, status: "open", sweepPending: true });
  const kept = getAllNotes().find((n: any) => n.id === note.id);
  assert.ok(kept);
  assert.equal(kept.sweepPending, true);
  assert.equal(kept.pool.toLowerCase(), NEW_VAULT);
  assert.equal(kept.secret, note.secret, "the secret is kept: it is the money");
});

const settleEnv = (pool: string, chainId: number, seenNow: boolean, leaf?: number) => ({
  chainId,
  pool: pool as Address,
  chain: { isCommitmentSeen: async () => seenNow },
  leafIndexOf: async () => leaf,
});

await test("settled only by its own vault: not while it hasn't landed, never by the old vault or another chain", async () => {
  const { note } = made!;
  const OUT = `0x${"cd".repeat(32)}`;
  assert.equal(await settleBridgeNote(note, OUT, settleEnv(NEW_VAULT, 8453, false)), false, "not landed yet");
  assert.equal(await settleBridgeNote(note, OUT, settleEnv(base.legacyVault!.pool, 8453, true, 3)), false, "the old vault can't show it");
  assert.equal(await settleBridgeNote(note, OUT, settleEnv(NEW_VAULT, 4663, true, 3)), false, "another chain can't either");
  assert.equal(await settleBridgeNote(note, OUT, null), false, "no network here has its vault");
  const kept = getAllNotes().find((n: any) => n.id === note.id);
  assert.equal(kept.sweepPending, true, "still pending");
  assert.equal(kept.leafIndex, undefined);
});

await test("once the new vault shows it: in the balance, with its leaf and the deposit's transaction", async () => {
  const { note } = made!;
  const OUT = `0x${"cd".repeat(32)}`;
  assert.equal(await settleBridgeNote(note, OUT, settleEnv(NEW_VAULT, 8453, true, 7)), true);
  const kept = getAllNotes().find((n: any) => n.id === note.id);
  assert.equal(kept.sweepPending, false);
  assert.equal(kept.leafIndex, 7);
  assert.equal(kept.txHash, OUT);
  assert.equal(kept.pool.toLowerCase(), NEW_VAULT);
});

await test("left to itself, it reads the note's own vault even while the page shows another network", async () => {
  const other = await makeBoundNotePoseidon(3_000_000n, USDC);
  const note = { ...made!.note, id: "bridge-two", commitment: other.commitment, secret: other.secret, nullifier: other.nullifier, amountWei: "3000000" };
  await saveLocalNote({ ...note, sweepPending: true });
  seen.length = 0;
  vaultCalls = [];
  commitmentSeenNow = true;
  assert.equal(nets.getActiveNetwork().key, "robinhood");
  assert.equal(await settleBridgeNote(note, null), true);
  assert.ok(vaultCalls.includes(NEW_VAULT), "asked Base's new vault");
  assert.ok(rpcAsked().length > 0);
  assert.equal(getAllNotes().find((n: any) => n.id === "bridge-two").sweepPending, false);
});

await test("Ethereum mainnet's post-quantum vault: private landing starts at 25, said before any order", () => {
  const eth = { key: "ethereum-mainnet", proofSystem: "pq" };
  assert.equal(bridge.privateBridgeMinUsd(eth), 25);
  assert.match(bridge.privateBridgeMinNote(eth, "USDC"), /starts at 25 USDC/);
  assert.equal(bridge.privateBridgeMinUsd({ key: "ethereum-mainnet", proofSystem: "groth16" }), bridge.BRIDGE_MIN_USD);
  for (const key of ["base-mainnet", "robinhood-mainnet", "tempo-mainnet", "bnb-mainnet", "elysium-mainnet"]) {
    assert.equal(bridge.privateBridgeMinUsd({ key, proofSystem: "pq" }), bridge.BRIDGE_MIN_USD, key);
    assert.equal(bridge.privateBridgeMinNote({ key, proofSystem: "pq" }, "USDC"), null, key);
  }
  assert.ok(!/\u2014/.test(bridge.privateBridgeMinNote(eth, "USDC")), "no em dash");
});

console.log(`\nbridge private (post-quantum): ${passed} passed`);
process.exit(0);
