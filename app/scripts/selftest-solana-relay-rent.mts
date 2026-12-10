/**
 * Self-test: the Solana relay counts a cash out that sets up the recipient's token
 * account as rent (5 a day per IP, 300 for everyone), however that address looks
 * first (30 November sweep). Lamports sent to the address beforehand make a bare
 * system account there, and the token program still takes the rest of the rent
 * from the relay, so only an account already set up as a token account (a token
 * program's, with 165 bytes or more) counts as a plain payment.
 *
 * Real route (/api/solana/relay POST), real relay policy and counts (in memory,
 * as outside production without Redis); Helius faked, nothing leaves the process.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-solana-relay-rent.mts
 */
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import Module, { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const APP = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (r: string, ...rest: unknown[]) {
  return r === "server-only" ? `${APP}/scripts/server-only-stub.cjs` : resolve.call(this, r, ...rest);
};
const req = createRequire(`${APP}/package.json`);

const env = process.env as Record<string, string | undefined>;
env.NEXT_PUBLIC_SOLANA_RINGS_ENABLED = "1";
env.NEXT_PUBLIC_SOLANA_RINGS_NETWORK = "mainnet";
env.HELIUS_API_KEY = "poc-helius-key-00000";
delete env.CHAINALYSIS_API_KEY;
env.SCREENING_CHAINALYSIS_ORACLE = "0"; // no live Ethereum read: selftest-screening-oracle covers the oracle
delete env.UPSTASH_REDIS_REST_URL;
delete env.UPSTASH_REDIS_REST_TOKEN;
const kit = await import(req.resolve("@solana/kit"));
{
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  env.GLOAM_SOLANA_RELAYER_SECRET = kit.getBase58Decoder().decode(new Uint8Array([...seed, ...pub]));
}
const { AccountRole, address, appendTransactionMessageInstructions, createTransactionMessage, generateKeyPairSigner, getTransactionEncoder, partiallySignTransactionMessageWithSigners, pipe, setTransactionMessageConfig, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash } = kit;
const { getAssociatedTokenAddress } = await import(`${APP}/node_modules/@heliuslabs/spr/dist/addresses.js`);
const server = await import(`${APP}/src/lib/solanaRings/server.ts`);
const policy = await import(`${APP}/src/lib/solanaRings/relayPolicy.ts`);
const route = await import(`${APP}/src/app/api/solana/relay/route.ts`);

const relayer = (await server.relayerSigner())!;
const owner = await generateKeyPairSigner(); // the attacker's private account (signs the transact)
const wallet = await generateKeyPairSigner(); // the attacker's cash-out wallet
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"; // ggignore
const ata = await getAssociatedTokenAddress(wallet.address, address(USDC), address(TOKEN));

// What the chain says the ATA address holds: nothing, or a bare system account the attacker funded.
let ataState: "missing" | "prefunded" | "token" = "missing";
let sent = 0;
globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const body = JSON.parse(String(init.body ?? "{}")) as { id: unknown; method: string; params: unknown[] };
  const reply = (result: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), { headers: { "content-type": "application/json" } });
  if (body.method === "getMultipleAccounts") {
    const v =
      ataState === "missing"
        ? null
        : ataState === "token"
          ? { lamports: 2_039_280, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: [Buffer.alloc(165).toString("base64"), "base64"], executable: false, rentEpoch: 0, space: 165 } // ggignore
          : { lamports: 890_880, owner: "11111111111111111111111111111111", data: ["", "base64"], executable: false, rentEpoch: 0, space: 0 };
    return reply({ context: { slot: 1 }, value: (body.params[0] as unknown[]).map(() => v) });
  }
  if (body.method === "simulateTransaction") {
    return reply({ context: { slot: 1 }, value: { err: null, logs: [] } });
  }
  if (body.method === "sendTransaction") {
    sent++;
    return reply("sig");
  }
  if (body.method === "getSignatureStatuses") return reply({ value: [{ err: null, confirmationStatus: "confirmed", slot: 7 }] });
  return reply(null);
}) as typeof fetch;

const POOL = policy.SHIELDED_POOL_PROGRAM;
async function cashOutWire(): Promise<string> {
  // A cash out: the pool transact names the destination ATA (as a real withdrawal does), plus the
  // relay-funded CreateIdempotent for that same ATA. Transact data is opaque to the policy.
  const transact = {
    programAddress: address(POOL),
    data: Uint8Array.from([16, ...crypto.getRandomValues(new Uint8Array(8))]),
    accounts: [
      { address: relayer.address, role: AccountRole.WRITABLE_SIGNER },
      { address: owner.address, role: AccountRole.READONLY_SIGNER, signer: owner },
      { address: ata, role: AccountRole.WRITABLE },
    ],
  };
  const create = {
    programAddress: address(policy.ATA_PROGRAM),
    data: Uint8Array.of(1),
    accounts: [
      { address: relayer.address, role: AccountRole.WRITABLE_SIGNER },
      { address: ata, role: AccountRole.WRITABLE },
      { address: wallet.address, role: AccountRole.READONLY },
      { address: address(USDC), role: AccountRole.READONLY },
      { address: address("11111111111111111111111111111111"), role: AccountRole.READONLY },
      { address: address(TOKEN), role: AccountRole.READONLY },
    ],
  };
  const msg = pipe(
    createTransactionMessage({ version: 1 }),
    (m: never) => setTransactionMessageFeePayer(relayer.address, m),
    (m: never) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: kit.getBase58Decoder().decode(crypto.getRandomValues(new Uint8Array(32))), lastValidBlockHeight: 1_000n }, m),
    (m: never) => setTransactionMessageConfig({ computeUnitLimit: 450_000, priorityFeeLamports: 10_000n }, m),
    (m: never) => appendTransactionMessageInstructions([create, transact], m)
  );
  const tx = await partiallySignTransactionMessageWithSigners(msg as never);
  return Buffer.from(getTransactionEncoder().encode(tx as never)).toString("base64");
}

const IP = "198.51.100.77";
const post = async () => {
  const res = await route.POST(new Request("http://localhost/api/solana/relay", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": IP }, body: JSON.stringify({ tx: await cashOutWire() }) }));
  return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: { code: string } } };
};

// Policy view: a normal cash out with one ATA, ataAccounts names it.
{
  const w = new Uint8Array(Buffer.from(await cashOutWire(), "base64"));
  const v = policy.checkSponsoredTransaction(w, relayer.address);
  assert.ok(v.ok && v.kind === "transact" && v.ataAccounts.length === 1 && v.ataAccounts[0] === ata, JSON.stringify(v));
  console.log("policy: cash out with relay-funded CreateIdempotent accepted, ataAccounts =", v.ok ? v.ataAccounts : null);
}

// 1. Honest classification: ATA missing -> rent bucket, 5 per IP per day.
const t0 = Date.UTC(2026, 10, 30, 1, 0, 0);
let t = t0;
server.ringsRelayClock.now = () => t;
const rentRuns: number[] = [];
for (let i = 0; i < 7; i++) {
  t += 61_000; // stay under the per-minute counts
  rentRuns.push((await post()).status);
}
console.log("ATA missing (counted as rent), 7 cash outs from one IP:", rentRuns.join(","));
assert.deepEqual(rentRuns, [200, 200, 200, 200, 200, 429, 429]);

// 2. Same IP, same day, rent budget used: the address pre-funded with lamports still counts as rent.
ataState = "prefunded";
const prefundRuns: number[] = [];
for (let i = 0; i < 6; i++) {
  t += 61_000;
  prefundRuns.push((await post()).status);
}
console.log("ATA address pre-funded, same IP after its rent budget:", prefundRuns.join(","));
assert.deepEqual(prefundRuns, [429, 429, 429, 429, 429, 429], "a pre-funded address still counts as rent");

// 3. A token account already set up there: a plain payment, not rent.
ataState = "token";
const tokenRuns: number[] = [];
for (let i = 0; i < 3; i++) {
  t += 61_000;
  tokenRuns.push((await post()).status);
}
console.log("token account already there, same IP:", tokenRuns.join(","));
assert.deepEqual(tokenRuns, [200, 200, 200], "an existing token account costs no rent");
assert.equal(sent, 8, "the five rent cash outs and the three payments were sent, nothing else");
console.log("solana relay rent: ok (no request left the process)");
