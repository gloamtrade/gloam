/**
 * Self-test: relay requests sent gzipped (lib/relay/body on the server,
 * @gloamtrade/sdk postRelayBody in the app, the SDK and the partner API client).
 *
 *  - a zip bomb (4 GB of zeros in about 4 MB of gzip, under the cap as sent) is
 *    refused with a 413 as soon as the inflated bytes pass the cap: its last
 *    member is corrupt, so a reader that inflated it all would answer 400 instead
 *  - a body over the cap is refused with a 413: by its Content-Length before a
 *    byte is read, and with no Content-Length once the bytes read pass the cap,
 *    the rest never pulled; a gzip body over the cap as sent, and one that
 *    inflates to just past it, are refused too
 *  - any other coding (br, deflate, two codings) gets a 415, unsupported_encoding;
 *    x-gzip is gzip; a corrupt or cut-off gzip body is not JSON (a 400, as before)
 *  - a private swap's body (about 0.4 MB of hex proofs, the shape relayVaultSwap
 *    reads), gzipped by the app's own relay client, reads back as the very same
 *    object, and so does the same body sent as it is
 *  - the real routes: /api/relay and /api/v1/relay read a gzipped body as they
 *    read a plain one, and answer 413 and 415 in their own error shapes
 *  - the clients (the app's, the SDK's relay client and its partner API client):
 *    a short body goes as it is; a long one gzipped, and once more as it is
 *    after a 415, or the 400 a relay from before gzip gives a body it can't parse
 *    ("Invalid request.", invalid_json); never sent twice after any other answer,
 *    nor after a fetch that threw; sent as it is with no CompressionStream or
 *    with gzip: false
 *
 * fetch is stubbed: nothing reaches any host. Run from app/:
 *   ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-relay-gzip.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync, gzipSync, deflateSync, brotliCompressSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import { toHex, type Address, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";

delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.CHAINALYSIS_API_KEY;
process.env.SCREENING_CHAINALYSIS_ORACLE = "0";
process.env.GLOAM_RELAYER_PRIVATE_KEY = generatePrivateKey();

const { RELAY_MAX_BODY, RelayBodyError, readRelayBody } = await import("../src/lib/relay/body");
const relayClient = await import("../src/lib/relay/client");
const sdk = await import("@gloamtrade/sdk");
const { POST: relayPost } = await import("../src/app/api/relay/route");

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const MB = 1024 * 1024;

/** A request body that hands out `chunks` one at a time and counts the bytes pulled. */
function counted(chunks: () => Iterator<Uint8Array>) {
  const it = chunks();
  const seen = { bytes: 0, done: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(ctl) {
      const n = it.next();
      if (n.done) {
        seen.done = true;
        ctl.close();
        return;
      }
      seen.bytes += n.value.byteLength;
      ctl.enqueue(n.value);
    },
  }, { highWaterMark: 0 }); // pulled only when read
  return { stream, seen };
}
function* slices(buf: Uint8Array, size = 64 * 1024) {
  for (let i = 0; i < buf.byteLength; i += size) yield buf.subarray(i, i + size);
}
/** A Request-shaped value for the reader alone: its own headers (Content-Length kept as given) and body. */
const asReq = (headers: Record<string, string>, body: ReadableStream<Uint8Array> | null) =>
  ({ headers: new Headers(headers), body }) as unknown as Request;

async function refused(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (e: unknown) => e instanceof RelayBodyError && e.status === status && e.code === code);
}

// ---------------------------------------------------------------- the reader (lib/relay/body)

await test("the cap is Vercel's 4.5 MB request limit, read as 4,500,000 bytes", () => {
  assert.equal(RELAY_MAX_BODY, 4_500_000);
});

await test("a zip bomb: 4 GB of zeros in about 4 MB of gzip is refused (413) once the inflated bytes pass the cap", async () => {
  const member = gzipSync(Buffer.alloc(64 * MB), { level: 9 });
  const last = Buffer.from(member);
  // the last member's CRC is wrong: only a reader that inflated everything would get there and fail it
  last[last.length - 8] ^= 0xff;
  const bomb = Buffer.concat([...Array(63).fill(member), last]);
  assert.ok(bomb.length < RELAY_MAX_BODY, `the bomb as sent fits the cap: ${bomb.length} bytes`);
  const rss = process.memoryUsage().rss;
  const started = Date.now();
  const { stream, seen } = counted(() => slices(bomb));
  await refused(readRelayBody(asReq({ "content-encoding": "gzip" }, stream)), 413, "too_large");
  const ms = Date.now() - started;
  const grew = (process.memoryUsage().rss - rss) / MB;
  assert.ok(ms < 2_000, `refused in ${ms} ms, not after inflating 4 GB`);
  assert.ok(grew < 256, `memory grew ${grew.toFixed(0)} MB`);
  assert.ok(seen.bytes <= bomb.length);
  console.log(`    bomb ${bomb.length} bytes gzip (${(64 * 64) / 1024} GB inflated): refused in ${ms} ms, rss +${grew.toFixed(0)} MB`);
});

await test("the same bomb streamed into the real route: 413 too_large, in its own shape", async () => {
  const member = gzipSync(Buffer.alloc(64 * MB), { level: 9 });
  const bomb = Buffer.concat(Array(64).fill(member));
  const { stream } = counted(() => slices(bomb));
  const res = await relayPost(
    new Request("http://localhost/api/relay", { method: "POST", headers: { "content-type": "application/json", "content-encoding": "gzip" }, body: stream, duplex: "half" } as RequestInit)
  );
  const json = (await res.json()) as { ok: boolean; code: string };
  assert.equal(res.status, 413);
  assert.equal(json.ok, false);
  assert.equal(json.code, "too_large");
});

await test("a body over the cap by its Content-Length: 413 before a byte is read", async () => {
  const { stream, seen } = counted(() => slices(Buffer.alloc(RELAY_MAX_BODY + 1, 0x20)));
  await refused(readRelayBody(asReq({ "content-length": String(RELAY_MAX_BODY + 1) }, stream)), 413, "too_large");
  assert.equal(seen.bytes, 0, "nothing pulled");
  const gz = counted(() => slices(Buffer.alloc(16)));
  await refused(readRelayBody(asReq({ "content-length": String(RELAY_MAX_BODY + 1), "content-encoding": "gzip" }, gz.stream)), 413, "too_large");
  assert.equal(gz.seen.bytes, 0);
});

await test("a body over the cap with no Content-Length: 413 once the bytes read pass it, the rest never pulled", async () => {
  const big = Buffer.alloc(3 * RELAY_MAX_BODY, 0x20);
  const { stream, seen } = counted(() => slices(big));
  await refused(readRelayBody(asReq({}, stream)), 413, "too_large");
  assert.ok(seen.bytes > RELAY_MAX_BODY && seen.bytes <= RELAY_MAX_BODY + 256 * 1024, `pulled ${seen.bytes}`);
  assert.equal(seen.done, false);
  // through a real Request too (undici may read ahead a chunk or two)
  const r = counted(() => slices(big));
  await refused(readRelayBody(new Request("http://localhost/api/relay", { method: "POST", body: r.stream, duplex: "half" } as RequestInit)), 413, "too_large");
  assert.ok(r.seen.bytes < RELAY_MAX_BODY + MB, `pulled ${r.seen.bytes} of ${big.length}`);
});

await test("gzip over the cap as sent, and gzip that inflates to one byte past it: both 413", async () => {
  // random bytes do not compress: the gzip is bigger than the cap
  const noisy = gzipSync(randomBytes(RELAY_MAX_BODY + 1024), { level: 1 });
  assert.ok(noisy.length > RELAY_MAX_BODY);
  await refused(readRelayBody(asReq({ "content-encoding": "gzip" }, counted(() => slices(noisy)).stream)), 413, "too_large");
  const justOver = gzipSync(Buffer.alloc(RELAY_MAX_BODY + 1, 0x20));
  await refused(readRelayBody(asReq({ "content-encoding": "gzip" }, counted(() => slices(justOver)).stream)), 413, "too_large");
  // at the cap exactly it is read (and it is not JSON: null, the route's 400)
  const atCap = gzipSync(Buffer.alloc(RELAY_MAX_BODY, 0x20));
  assert.equal(await readRelayBody(asReq({ "content-encoding": "gzip" }, counted(() => slices(atCap)).stream)), null);
});

await test("any other coding is refused (415 unsupported_encoding); x-gzip is gzip, identity is none", async () => {
  const json = JSON.stringify({ action: "transfer", chainId: 1 });
  for (const [coding, bytes] of [
    ["br", brotliCompressSync(json)],
    ["deflate", deflateSync(json)],
    ["gzip, gzip", gzipSync(gzipSync(json))],
    ["compress", Buffer.from(json)],
  ] as const) {
    await refused(readRelayBody(asReq({ "content-encoding": coding }, counted(() => slices(bytes)).stream)), 415, "unsupported_encoding");
  }
  assert.deepEqual(await readRelayBody(asReq({ "content-encoding": "x-gzip" }, counted(() => slices(gzipSync(json))).stream)), JSON.parse(json));
  assert.deepEqual(await readRelayBody(asReq({ "content-encoding": " GZIP " }, counted(() => slices(gzipSync(json))).stream)), JSON.parse(json));
  assert.deepEqual(await readRelayBody(asReq({ "content-encoding": "identity" }, counted(() => slices(Buffer.from(json))).stream)), JSON.parse(json));
});

await test("a corrupt or cut-off gzip body is not JSON: null (the route's 400 Invalid request.)", async () => {
  const good = gzipSync(JSON.stringify({ action: "transfer" }));
  const junk = Buffer.concat([good.subarray(0, 10), randomBytes(200)]);
  assert.equal(await readRelayBody(asReq({ "content-encoding": "gzip" }, counted(() => slices(junk)).stream)), null);
  assert.equal(await readRelayBody(asReq({ "content-encoding": "gzip" }, counted(() => slices(good.subarray(0, good.length - 6))).stream)), null);
  // a plain body sent with the gzip header (a proxy that dropped the coding, a client that lied)
  assert.equal(await readRelayBody(asReq({ "content-encoding": "gzip" }, counted(() => slices(Buffer.from('{"a":1}'))).stream)), null);
  // a client that went away mid-body: null, as req.json() rejected before
  const broken = new ReadableStream<Uint8Array>({
    pull(ctl) {
      ctl.error(new Error("socket hang up"));
    },
  });
  assert.equal(await readRelayBody(asReq({}, broken)), null);
  // no body at all
  assert.equal(await readRelayBody(asReq({}, null)), null);
});

// ---------------------------------------------------------------- a private swap, end to end

const fixtures = new URL("../../contracts/test/fixtures/pq/", import.meta.url);
const unshieldProof = toHex(readFileSync(new URL("unshield.proof", fixtures)));
const shieldProof = toHex(readFileSync(new URL("shield.proof", fixtures)));
const h32 = (v: number) => `0x${v.toString(16).padStart(64, "0")}` as Hex;
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address;
const BASE_USDT = "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2" as Address;
/** What the app's swap run hands the relay client: the unshield proof, the new note's shield proof, a placeholder refund proof. */
const swapCall = {
  chainId: 8453,
  router: "0x5a247cA472021d3C1DB876795072C71F459053f0" as Address,
  spend: { proof: unshieldProof, root: h32(0x22), nullifier: h32(0x501), asset: BASE_USDC, amount: 100_000_000n },
  deposit: { proof: shieldProof, commitment: h32(0x502), asset: BASE_USDT, amount: 99_000_000n },
  refund: { proof: `0x${"00".repeat(64)}` as Hex, commitment: h32(0x503), asset: BASE_USDC, amount: 99_900_000n },
  route: [{ currency0: BASE_USDC, currency1: BASE_USDT, fee: 100, tickSpacing: 1, hooks: "0x0000000000000000000000000000000000000000" as Address }],
  exitKey: "0x00000000000000000000000000000000000000ee" as Address,
  deadline: 1_800_000_000n,
};
const asJson = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));

type Posted = { url: string; headers: Headers; bytes: Uint8Array };
let posted: Posted[] = [];
let answers: (() => Response | Promise<Response>)[] = [];
const HASH = `0x${"77".repeat(32)}` as Hex;
const okAnswer = () => new Response(JSON.stringify({ ok: true, hash: HASH }), { status: 200, headers: { "content-type": "application/json" } });
const stubFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const body = init?.body;
  const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body instanceof Uint8Array ? body : new Uint8Array(0);
  posted.push({ url, headers: new Headers(init?.headers), bytes });
  const next = answers.shift() ?? okAnswer;
  return next();
}) as typeof fetch;
globalThis.fetch = stubFetch;
const reset = (...a: (() => Response | Promise<Response>)[]) => {
  posted = [];
  answers = a;
};
/** A posted body read back by the server's own reader. */
const readBack = (p: Posted) =>
  readRelayBody(new Request("http://localhost/api/relay", { method: "POST", headers: p.headers, body: p.bytes as BodyInit }));
const gzipped = (p: Posted) => p.headers.get("content-encoding") === "gzip";

let swapBytes = { raw: 0, gzip: 0 };
await test("a private swap's body, gzipped by the app's relay client, reads back as the very same object", async () => {
  reset();
  const hash = await relayClient.relayVaultSwap(swapCall);
  assert.equal(hash, HASH);
  assert.equal(posted.length, 1, "sent once");
  const p = posted[0]!;
  assert.equal(p.url, "/api/relay");
  assert.ok(gzipped(p), "Content-Encoding: gzip");
  assert.equal(p.headers.get("content-type"), "application/json");
  const want = asJson({ action: "swap", ...swapCall });
  const raw = JSON.stringify(want).length;
  assert.deepEqual(JSON.parse(gunzipSync(p.bytes).toString("utf8")), want, "the gzip is the JSON the relay read before");
  assert.deepEqual(await readBack(p), want, "and the server's reader gives back the same object");
  swapBytes = { raw, gzip: p.bytes.byteLength };
  assert.ok(raw > 380_000 && raw < 480_000, `about 0.4 MB as JSON: ${raw}`);
  assert.ok(p.bytes.byteLength < raw * 0.6, `gzip ${p.bytes.byteLength} of ${raw}`);
  console.log(`    swap body ${raw} bytes as JSON, ${p.bytes.byteLength} gzipped (${((100 * p.bytes.byteLength) / raw).toFixed(1)}%)`);
});

await test("the same body sent as it is (an old client) still reads back the same", async () => {
  const want = asJson({ action: "swap", ...swapCall });
  const text = JSON.stringify(want);
  assert.deepEqual(await readRelayBody(new Request("http://localhost/api/relay", { method: "POST", headers: { "content-type": "application/json" }, body: text })), want);
  assert.deepEqual(
    await readRelayBody(new Request("http://localhost/api/relay", { method: "POST", headers: { "content-type": "application/json", "content-length": String(text.length) }, body: text })),
    want
  );
});

// ---------------------------------------------------------------- the real routes

await test("/api/relay reads a gzipped body as it reads a plain one, and answers 413 and 415 in its own shape", async () => {
  const send = async (headers: Record<string, string>, body: BodyInit) => {
    const res = await relayPost(new Request("http://localhost/api/relay", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7", ...headers }, body }));
    return { status: res.status, json: (await res.json()) as { ok: boolean; error?: string; code?: string } };
  };
  // an action the relay does not have: the answer only comes once the body was read and parsed
  const big = JSON.stringify({ chainId: 46630, action: "nope", pad: "ab".repeat(100_000) });
  const plain = await send({}, big);
  const gz = await send({ "content-encoding": "gzip" }, gzipSync(big));
  assert.equal(plain.status, 400);
  assert.notEqual(plain.json.error, "Invalid request.", "the plain body was read and parsed");
  console.log(`    both answered ${plain.status} ${plain.json.code}: ${plain.json.error}`);
  assert.deepEqual(gz, plain, "a gzipped body gets the very answer the plain one did");
  const notJson = await send({ "content-encoding": "gzip" }, gzipSync("nope"));
  assert.deepEqual(notJson, { status: 400, json: { ok: false, error: "Invalid request.", code: "bad_request" } });
  const br = await send({ "content-encoding": "br" }, brotliCompressSync(big));
  assert.equal(br.status, 415);
  assert.equal(br.json.code, "unsupported_encoding");
  const over = await send({ "content-encoding": "gzip" }, gzipSync(Buffer.alloc(RELAY_MAX_BODY + 10, 0x20)));
  assert.equal(over.status, 413);
  assert.equal(over.json.code, "too_large");
});

// ---------------------------------------------------------------- the clients

const errAnswer = (status: number, json: unknown) => () => new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
const OLD_RELAY_400 = errAnswer(400, { ok: false, error: "Invalid request.", code: "bad_request" });
const OLD_V1_400 = errAnswer(400, { v: 1, ok: false, error: { code: "invalid_json", message: "The request body must be a JSON object." }, requestId: "req_1" });
const NEW_415 = errAnswer(415, { ok: false, error: "The relay takes a JSON body, as it is or gzipped. Nothing was sent.", code: "unsupported_encoding" });

await test("app client: a short body (a Groth16 send) goes as it is, once", async () => {
  reset();
  await relayClient.relayTransfer({ chainId: 46630, proof: `0x${"11".repeat(256)}`, root: h32(1), nullifier: h32(2), commitments: [h32(3), h32(4)] });
  assert.equal(posted.length, 1);
  assert.equal(gzipped(posted[0]!), false);
  assert.equal(JSON.parse(new TextDecoder().decode(posted[0]!.bytes)).action, "transfer");
});

await test("app client: a 415 or an old relay's 400 Invalid request. gets the same body once more, as it is", async () => {
  for (const first of [NEW_415, OLD_RELAY_400]) {
    reset(first, okAnswer);
    assert.equal(await relayClient.relayVaultSwap(swapCall), HASH);
    assert.equal(posted.length, 2);
    assert.ok(gzipped(posted[0]!));
    assert.equal(gzipped(posted[1]!), false);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(posted[1]!.bytes)), JSON.parse(gunzipSync(posted[0]!.bytes).toString("utf8")), "the same body");
  }
});

await test("app client: any other answer, or a fetch that threw, is never sent again", async () => {
  for (const [first, code] of [
    [errAnswer(400, { ok: false, error: "This proof is not valid.", code: "bad_proof" }), "bad_proof"],
    [errAnswer(400, { ok: false, error: "Unknown action.", code: "bad_request" }), "bad_request"],
    [errAnswer(413, { ok: false, error: "too large", code: "too_large" }), "too_large"],
    [errAnswer(500, { ok: false, error: "The relay hit an error.", code: "internal" }), "internal"],
    [errAnswer(502, "<html>bad gateway</html>"), "error"],
  ] as const) {
    reset(first, okAnswer);
    await assert.rejects(relayClient.relayVaultSwap(swapCall), (e: unknown) => e instanceof relayClient.RelaySubmitError && e.code === code);
    assert.equal(posted.length, 1, `not retried after ${code}`);
  }
  reset(() => {
    throw new TypeError("fetch failed");
  }, okAnswer);
  await assert.rejects(relayClient.relayVaultSwap(swapCall), (e: unknown) => e instanceof relayClient.RelaySubmitError && e.code === "network");
  assert.equal(posted.length, 1, "a send that may have arrived is not sent again");
  // the old relay's 400 on the copy sent as it is: passed on, not a third send
  reset(OLD_RELAY_400, OLD_RELAY_400, okAnswer);
  await assert.rejects(relayClient.relayVaultSwap(swapCall), (e: unknown) => e instanceof relayClient.RelaySubmitError && e.code === "bad_request");
  assert.equal(posted.length, 2);
});

await test("no CompressionStream in this runtime: sent as it is", async () => {
  const keep = globalThis.CompressionStream;
  // @ts-expect-error: a runtime without it
  delete globalThis.CompressionStream;
  try {
    reset();
    assert.equal(await relayClient.relayVaultSwap(swapCall), HASH);
    assert.equal(posted.length, 1);
    assert.equal(gzipped(posted[0]!), false);
    reset();
    await sdk.relaySwapCall({ action: "swap", body: asJson(swapCall) } as never, { url: "https://relay.test/api/relay", fetch: stubFetch }).catch(() => {});
    assert.equal(posted.length, 1);
    assert.equal(gzipped(posted[0]!), false);
  } finally {
    globalThis.CompressionStream = keep;
  }
});

await test("SDK relay client: gzipped, read back the same by the server, retried as it is only after a refusal unread", async () => {
  const call = { action: "swap", body: { ...asJson(swapCall), deadline: String(Math.floor(Date.now() / 1000) + 600) } } as never;
  const opts = { url: "https://relay.test/api/relay", fetch: stubFetch };
  reset();
  assert.equal(await sdk.relaySwapCall(call, opts), HASH);
  assert.equal(posted.length, 1);
  assert.ok(gzipped(posted[0]!));
  assert.equal((await readBack(posted[0]!) as { action: string }).action, "swap");
  for (const first of [NEW_415, OLD_RELAY_400]) {
    reset(first, okAnswer);
    assert.equal(await sdk.relaySwapCall(call, opts), HASH);
    assert.equal(posted.length, 2);
    assert.equal(gzipped(posted[1]!), false);
  }
  reset(errAnswer(400, { ok: false, error: "This proof is not valid.", code: "bad_proof" }), okAnswer);
  await assert.rejects(sdk.relaySwapCall(call, opts), (e: unknown) => e instanceof sdk.GloamRelayError && e.code === "bad_proof");
  assert.equal(posted.length, 1);
  reset(() => {
    throw new TypeError("fetch failed");
  });
  await assert.rejects(sdk.relaySwapCall(call, opts), (e: unknown) => e instanceof sdk.GloamRelayError && e.code === "maybe_sent");
  assert.equal(posted.length, 1);
  // gzip: false, for a relay that answers a gzipped body some other way
  reset();
  assert.equal(await sdk.relaySwapCall(call, { ...opts, gzip: false }), HASH);
  assert.equal(gzipped(posted[0]!), false);
});

await test("SDK partner API client: a long relay body gzipped, retried as it is after invalid_json or a 415, other calls as before", async () => {
  const data = { hash: HASH, action: "swap", charged: false };
  const ok = () => new Response(JSON.stringify({ v: 1, ok: true, data, requestId: "req_2" }), { status: 200 });
  const api = new sdk.GloamApiClient({ apiKey: `gloam_live_${"a".repeat(43)}`, baseUrl: "https://api.test", fetch: stubFetch });
  const call = { action: "swap", body: { ...asJson(swapCall), deadline: String(Math.floor(Date.now() / 1000) + 600) } } as never;
  reset(ok);
  assert.equal((await api.relaySwap(call)).hash, HASH);
  assert.equal(posted.length, 1);
  assert.equal(posted[0]!.url, "https://api.test/api/v1/relay");
  assert.ok(gzipped(posted[0]!));
  assert.ok(posted[0]!.headers.get("authorization")?.startsWith("Bearer gloam_live_"), "the key goes with it");
  for (const first of [OLD_V1_400, NEW_415]) {
    reset(first, ok);
    assert.equal((await api.relaySwap(call)).hash, HASH);
    assert.equal(posted.length, 2);
    assert.equal(gzipped(posted[1]!), false);
  }
  reset(errAnswer(400, { v: 1, ok: false, error: { code: "bad_proof", message: "no" }, requestId: "r" }), ok);
  await assert.rejects(api.relaySwap(call), (e: unknown) => e instanceof sdk.GloamApiError && e.code === "bad_proof");
  assert.equal(posted.length, 1);
  // a quote is not a relay call: never gzipped
  reset(() => new Response(JSON.stringify({ v: 1, ok: true, data: {}, requestId: "r" })));
  await api.swapQuote({ chainId: 4663, assetIn: BASE_USDC, assetOut: BASE_USDT, amountIn: 100n }).catch(() => {});
  assert.equal(gzipped(posted[0]!), false);
});

console.log(`\nselftest-relay-gzip: ${passed} passed`);
console.log(`swap body: ${swapBytes.raw} bytes as JSON, ${swapBytes.gzip} gzipped`);
