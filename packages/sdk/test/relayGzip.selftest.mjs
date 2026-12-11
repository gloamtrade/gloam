/**
 * Relay bodies sent gzipped (postRelayBody, used by relayIntent, relayVaultMove,
 * relayMemo, relaySwapCall and GloamApiClient's relay calls).
 *
 *  - a short body goes as it is; one of RELAY_GZIP_MIN_BYTES or more goes with
 *    Content-Encoding: gzip, and inflates to the very JSON sent before
 *  - a 415, or the 400 a relay from before gzip gives a body it can't parse
 *    (/api/relay "Invalid request.", /api/v1/relay invalid_json), gets the same
 *    body once more as it is; any other answer, and a fetch that threw, never
 *  - gzip: false, or no CompressionStream: as it is
 *
 * No network. Run after build:  node test/relayGzip.selftest.mjs
 */
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { GloamApiClient, GloamRelayError, RELAY_GZIP_MIN_BYTES, postRelayBody, relayRefusedGzip, relaySwapCall } from "../dist/index.js";

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

const HASH = "0x" + "77".repeat(32);
let posted = [];
let answers = [];
const fetchStub = async (url, init) => {
  const gz = init.headers["Content-Encoding"] === "gzip";
  posted.push({ url, gz, headers: init.headers, text: gz ? gunzipSync(init.body).toString("utf8") : init.body });
  const next = answers.shift();
  if (next) return next();
  return new Response(JSON.stringify({ ok: true, hash: HASH, v: 1, data: { hash: HASH } }), { status: 200 });
};
const reset = (...a) => {
  posted = [];
  answers = a;
};
const answer = (status, json) => () => new Response(JSON.stringify(json), { status });

const long = JSON.stringify({ action: "swap", chainId: 8453, spend: { proof: "0x" + "ab12".repeat(40_000) } });
const short = JSON.stringify({ action: "transfer", chainId: 8453, proof: "0x" + "11".repeat(256) });
ok(long.length > RELAY_GZIP_MIN_BYTES && short.length < RELAY_GZIP_MIN_BYTES, "the two bodies sit either side of the line");

// --- short as it is, long gzipped
reset();
await postRelayBody(fetchStub, "https://relay.test/api/relay", short, { "Content-Type": "application/json" });
eq([posted.length, posted[0].gz, posted[0].text], [1, false, short], "a short body goes as it is");
reset();
const r = await postRelayBody(fetchStub, "https://relay.test/api/relay", long, { "Content-Type": "application/json" });
eq([posted.length, posted[0].gz, posted[0].text, posted[0].headers["Content-Type"]], [1, true, long, "application/json"], "a long one gzipped, the same JSON inside");
eq([r.res.status, r.json.hash], [200, HASH], "and the answer read");

// --- refusals unread: once more as it is
for (const [first, what] of [
  [answer(415, { ok: false, code: "unsupported_encoding" }), "a 415"],
  [answer(400, { ok: false, error: "Invalid request.", code: "bad_request" }), "an old /api/relay's 400"],
  [answer(400, { v: 1, ok: false, error: { code: "invalid_json", message: "The request body must be a JSON object." } }), "an old /api/v1/relay's 400"],
]) {
  reset(first);
  const out = await postRelayBody(fetchStub, "https://relay.test/api/relay", long, {});
  eq([posted.length, posted[0].gz, posted[1].gz, posted[1].text, out.res.status], [2, true, false, long, 200], `${what}: sent again as it is`);
}

// --- anything else: never twice
for (const [first, what] of [
  [answer(400, { ok: false, error: "Invalid proof.", code: "bad_request" }), "a 400 about the payment"],
  [answer(413, { ok: false, code: "too_large" }), "a 413"],
  [answer(500, { ok: false, error: "The relay hit an error.", code: "internal" }), "a 500"],
  [() => new Response("<html>502</html>", { status: 502 }), "a 502 page"],
]) {
  reset(first);
  const out = await postRelayBody(fetchStub, "https://relay.test/api/relay", long, {});
  eq([posted.length, out.res.status >= 400], [1, true], `${what}: not sent again`);
}
reset(() => {
  throw new TypeError("fetch failed");
});
await assert.rejects(postRelayBody(fetchStub, "https://relay.test/api/relay", long, {}), /fetch failed/);
eq(posted.length, 1, "a fetch that threw: passed on, not sent again");
n++;

ok(!relayRefusedGzip(200, { error: "Invalid request." }) && !relayRefusedGzip(400, null) && !relayRefusedGzip(400, { error: { code: "bad_proof" } }), "relayRefusedGzip reads only those refusals");

// --- through the relay client and the partner API client
const swap = { action: "swap", body: { chainId: 8453, deadline: String(Math.floor(Date.now() / 1000) + 600), spend: { proof: "0x" + "cd".repeat(60_000) } } };
reset();
eq(await relaySwapCall(swap, { url: "https://relay.test/api/relay", fetch: fetchStub }), HASH, "relaySwapCall sends");
eq([posted[0].gz, JSON.parse(posted[0].text).action], [true, "swap"], "gzipped");
reset(answer(400, { ok: false, error: "Invalid request.", code: "bad_request" }));
eq(await relaySwapCall(swap, { url: "https://relay.test/api/relay", fetch: fetchStub }), HASH, "an old relay gets it as it is");
eq([posted.length, posted[1].gz], [2, false], "on the second try");
reset(() => {
  throw new TypeError("fetch failed");
});
await assert.rejects(relaySwapCall(swap, { url: "https://relay.test/api/relay", fetch: fetchStub }), (e) => e instanceof GloamRelayError && e.code === "maybe_sent");
eq(posted.length, 1, "a dropped send is maybe_sent and not sent again");
reset();
await relaySwapCall(swap, { url: "https://relay.test/api/relay", fetch: fetchStub, gzip: false });
eq(posted[0].gz, false, "gzip: false sends it as it is");

const api = new GloamApiClient({ apiKey: "gloam_live_" + "a".repeat(43), baseUrl: "https://api.test", fetch: fetchStub });
reset();
await api.relaySwap(swap);
eq([posted[0].url, posted[0].gz, posted[0].headers.Authorization.startsWith("Bearer ")], ["https://api.test/api/v1/relay", true, true], "the partner API client gzips a long relay body, key and all");
reset(answer(400, { v: 1, ok: false, error: { code: "invalid_json", message: "The request body must be a JSON object." } }));
await api.relaySwap(swap);
eq([posted.length, posted[1].gz], [2, false], "and sends it as it is after an old relay's invalid_json");

// --- no CompressionStream
const keep = globalThis.CompressionStream;
delete globalThis.CompressionStream;
reset();
await postRelayBody(fetchStub, "https://relay.test/api/relay", long, {});
eq(posted[0].gz, false, "no CompressionStream: as it is");
globalThis.CompressionStream = keep;

console.log(`relayGzip.selftest: ok (${n} assertions)`);
