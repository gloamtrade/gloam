/**
 * Self-test: repeat sends of a Solana transaction go to a public RPC, never to
 * Helius, so they don't use up Helius's sendTransaction allowance (1 a second
 * on its free plan). First sends and every other call stay on Helius.
 *
 *  - lib/solanaRings/server rebroadcastRpcUrl: the public mainnet or devnet
 *    RPC, or GLOAM_SOLANA_REBROADCAST_RPC when it is an https URL.
 *  - /api/solana/rpc: a sendTransaction with skipPreflight (what the pages and
 *    the SDK send again with) goes to the public RPC; a first send (preflight
 *    on) and reads go to Helius; a batch is split and answered in its order;
 *    a public RPC that fails answers -32005 for the repeat only.
 *  - lib/solanaRings/partnerAttribution: the relay's wait sends its repeats
 *    through the rebroadcast RPC and reads statuses on Helius.
 *
 * A fake fetch: nothing reaches a host.
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-solana-rebroadcast.mts
 */
import assert from "node:assert/strict";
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
env.HELIUS_API_KEY = "test-helius-key-not-real";
env.GLOAM_PARTNERS_STORE = "memory";
env.GLOAM_RATE_LIMIT_KEY = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "GLOAM_SOLANA_REBROADCAST_RPC"]) delete env[k];

const server = await import("../src/lib/solanaRings/server");
const route = await import("../src/app/api/solana/rpc/route");
const attr = await import("../src/lib/solanaRings/partnerAttribution");
const kit = await import("@solana/kit");

let pass = 0;
const ok = (cond: unknown, what: string) => {
  assert.ok(cond, what);
  pass++;
  console.log(`  ok  ${what}`);
};

// ---------------------------------------------------------------- where repeats go

console.log("Where repeats go");
ok(server.rebroadcastRpcUrl("mainnet") === "https://api.mainnet-beta.solana.com", "mainnet: Solana's public RPC");
ok(server.rebroadcastRpcUrl("devnet") === "https://api.devnet.solana.com", "devnet: the public devnet RPC");
env.GLOAM_SOLANA_REBROADCAST_RPC = "https://rpc.example.test";
ok(server.rebroadcastRpcUrl("mainnet") === "https://rpc.example.test", "an https override wins");
env.GLOAM_SOLANA_REBROADCAST_RPC = "http://plain.example.test";
ok(server.rebroadcastRpcUrl("mainnet") === "https://api.mainnet-beta.solana.com", "a non-https override is ignored");
delete env.GLOAM_SOLANA_REBROADCAST_RPC;

// ---------------------------------------------------------------- the proxy

console.log("The proxy splits repeats from everything else");
const PUBLIC = "https://api.mainnet-beta.solana.com";
type Seen = { host: string; ids: unknown[]; methods: string[] };
const realFetch = globalThis.fetch;
async function post(body: unknown, publicDown = false): Promise<{ status: number; json: unknown; seen: Seen[] }> {
  const seen: Seen[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const calls = JSON.parse(String(init?.body)) as { id: unknown; method: string }[];
    seen.push({ host: u.startsWith(PUBLIC) ? "public" : u.includes("helius") ? "helius" : u, ids: calls.map((c) => c.id), methods: calls.map((c) => c.method) });
    if (u.startsWith(PUBLIC) && publicDown) throw new TypeError("fetch failed");
    return new Response(JSON.stringify(calls.map((c) => ({ jsonrpc: "2.0", id: c.id, result: `${u.startsWith(PUBLIC) ? "public" : "helius"}:${c.method}` }))));
  }) as typeof fetch;
  try {
    const res = await route.POST(
      new Request("http://localhost:3000/api/solana/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
    );
    return { status: res.status, json: await res.json(), seen };
  } finally {
    globalThis.fetch = realFetch;
  }
}
const again = (id: number) => ({ jsonrpc: "2.0", id, method: "sendTransaction", params: ["AAAA", { encoding: "base64", skipPreflight: true, maxRetries: 0 }] });
const first = (id: number) => ({ jsonrpc: "2.0", id, method: "sendTransaction", params: ["AAAA", { encoding: "base64" }] });
const read = (id: number) => ({ jsonrpc: "2.0", id, method: "getSlot", params: [] });

{
  const r = await post([read(1), again(2), first(3)]);
  const helius = r.seen.find((x) => x.host === "helius");
  const pub = r.seen.find((x) => x.host === "public");
  ok(helius && helius.ids.join() === "1,3" && pub && pub.ids.join() === "2", "a read and a first send go to Helius; the repeat goes to the public RPC");
  const replies = r.json as { id: number; result?: string }[];
  ok(
    r.status === 200 && replies.map((x) => `${x.id}=${x.result}`).join() === "1=helius:getSlot,2=public:sendTransaction,3=helius:sendTransaction",
    "answered in the batch's own order"
  );
}
{
  const r = await post(again(9));
  ok(r.seen.length === 1 && r.seen[0]!.host === "public", "a lone repeat never reaches Helius");
  ok((r.json as { result?: string }).result === "public:sendTransaction", "and is answered as one reply");
}
{
  const r = await post([read(1), again(2)], true);
  const replies = r.json as { id: number; result?: string; error?: { code: number } }[];
  ok(r.status === 200 && replies[0]!.result === "helius:getSlot" && replies[1]!.error?.code === -32005, "a public RPC that fails: the repeat says not taken (-32005), the rest is answered");
  ok(!r.seen.some((x) => x.host === "helius" && x.methods.includes("sendTransaction")), "and the repeat is not moved onto Helius");
}

// ---------------------------------------------------------------- the relay's wait

console.log("The relay's wait for a partner's send");
{
  const calls: { where: string; method: string }[] = [];
  const mk = (where: string) =>
    (async (method: string) => {
      calls.push({ where, method });
      if (method === "getSignatureStatuses") return { value: [null] };
      if (method === "isBlockhashValid") return { value: true };
      if (method === "sendTransaction") return "ok";
      throw new Error(method);
    }) as import("../src/lib/solanaRings/partnerAttribution").SolRpcCall;
  const relayKp = await kit.generateKeyPairSigner();
  const msg = kit.pipe(
    kit.createTransactionMessage({ version: 0 }),
    (m) => kit.setTransactionMessageFeePayer(relayKp.address, m),
    (m) => kit.setTransactionMessageLifetimeUsingBlockhash({ blockhash: "11111111111111111111111111111111" as never, lastValidBlockHeight: 10n }, m),
    (m) => kit.appendTransactionMessageInstructions([{ programAddress: "ComputeBudget111111111111111111111111111111" as never, data: Uint8Array.of(2, 1, 0, 0, 0) }], m)
  );
  const signedTx = Buffer.from(kit.getTransactionEncoder().encode(kit.compileTransaction(msg))).toString("base64");
  let clock = 0;
  const r = await attr.attributeRelayedSolana(
    { partner: { id: "ptn_x" } as never, keyId: "key_x", signature: "sig", signedTx, relay: relayKp.address },
    {
      rpc: mk("helius"),
      rebroadcastRpc: mk("public"),
      sleep: (ms) => new Promise<void>((done) => setImmediate(() => ((clock += ms), done()))),
      now: () => clock,
      // the fake clock also moves by each call's timeout race, so give the wait room for a few rounds
      maxMs: 200_000,
    }
  );
  ok(!r.recorded && r.reason === "not_landed", "a send that never shows within the wait is not counted");
  const sends = calls.filter((c) => c.method === "sendTransaction");
  ok(sends.length > 0 && sends.every((c) => c.where === "public"), `every repeat went to the public RPC (${sends.length})`);
  ok(calls.filter((c) => c.method === "getSignatureStatuses").every((c) => c.where === "helius"), "statuses are read on Helius");
}

console.log(`\n${pass} Solana rebroadcast checks passed`);
process.exit(0);
