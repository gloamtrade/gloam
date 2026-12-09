/**
 * Post-quantum proving for real, through the app's own prover path (the steps
 * lib/pq/worker runs: pqFilesFor -> fetchPinned -> loadPqBackend -> pqProver),
 * on the files the app serves (public/circuits/pq, public/circuits/*.wasm):
 *  - every file is checked against its pin; a changed byte or a missing file is refused
 *  - shield, transfer and unshield proved from a real note and tree, and verified
 *    by the wasm verifier; a flipped byte or another public input fails
 *  - zero knowledge's randomness: two proofs of the same statement differ, and
 *    no code outside tests hands the prover a seed (the one call into it draws
 *    from crypto.getRandomValues; pq-core's test-only seeded prove is never used)
 * fetch is a local stand-in reading public/: nothing reaches any host.
 * Run: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-pq-prove.mts
 */
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  IncrementalMerkleTreePoseidon,
  PQ_ARTIFACTS,
  PQ_PROOF_MAX_BYTES,
  buildPoseidonUnshieldWitness,
  buildTransferWitness,
  fieldToHex,
  noteCommitmentPoseidon,
  pqProver,
  type PqCircuit,
} from "@gloamtrade/sdk";
import { fetchPinned, pqFilesFor } from "../src/lib/pq/artifacts";
import { loadPqBackend } from "../src/lib/pq/backend";

let n = 0;
function test(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve(fn()).then(() => {
    n++;
    console.log(`ok  ${name}`);
  });
}

const PUBLIC = new URL("../public/", import.meta.url);
const BASE = "http://gloam.local/circuits";
let fetched = 0;
/** fetch for http://gloam.local/<path>: the bytes of public/<path>, or a 404. */
const localFetch = (async (input: string | URL | Request) => {
  fetched++;
  const url = new URL(String(input));
  assert.equal(url.host, "gloam.local", "nothing reaches a real host");
  try {
    return new Response(readFileSync(new URL(`.${url.pathname}`, PUBLIC)), { status: 200 });
  } catch {
    return new Response("missing", { status: 404 });
  }
}) as typeof fetch;

const CIRCUITS: PqCircuit[] = ["shield", "transfer", "unshield"];
type Files = { blob: Uint8Array; wasm: Uint8Array; prover: Uint8Array };
async function filesFor(circuit: PqCircuit): Promise<Files> {
  const f = pqFilesFor(circuit, BASE);
  const [blob, wasm, prover] = await Promise.all([
    fetchPinned(f.blob.url, f.blob.sha256, localFetch),
    fetchPinned(f.wasm.url, f.wasm.sha256, localFetch),
    fetchPinned(f.prover.url, f.prover.sha256, localFetch),
  ]);
  return { blob, wasm, prover };
}

// ---------------------------------------------------------------- files
await test("each circuit's files: its .pqc blob, the circom witness generator and the prover, at their pins", async () => {
  for (const c of CIRCUITS) {
    const f = pqFilesFor(c, BASE);
    assert.equal(f.blob.url, `${BASE}/pq/${c}.pqc`, "the blob, never the .r1cs");
    assert.equal(f.blob.sha256, PQ_ARTIFACTS.blob[c].sha256);
    assert.equal(f.prover.url, `${BASE}/pq/pq_prover.wasm`);
    assert.equal(f.wasm.url, `${BASE}/${c}.wasm`);
    const got = await filesFor(c);
    assert.ok(got.blob.length > 10_000 && got.prover.length > 100_000 && got.wasm.length > 10_000);
  }
});
await test("a file that does not match its pin, or is missing, is refused and not kept", async () => {
  const f = pqFilesFor("shield", BASE);
  const changed = (async () => {
    const b = new Uint8Array(readFileSync(new URL("./circuits/pq/shield.pqc", PUBLIC)));
    b[100] ^= 1;
    return new Response(b, { status: 200 });
  }) as unknown as typeof fetch;
  await assert.rejects(fetchPinned(`${f.blob.url}?changed`, f.blob.sha256, changed), /hash mismatch/);
  await assert.rejects(fetchPinned(`${BASE}/pq/none.pqc`, f.blob.sha256, localFetch), /Missing prover file/);
  const before = fetched;
  await assert.rejects(fetchPinned(`${BASE}/pq/none.pqc`, f.blob.sha256, localFetch), /Missing prover file/);
  assert.equal(fetched, before + 1, "a failed fetch is tried again, not kept");
});

// ---------------------------------------------------------------- a real note
const USD = "0x20C0000000000000000000000000000000000000";
const secret = 0xfeedface1234n;
const amount = 7_000_000n;
const commitment = await noteCommitmentPoseidon(secret, amount, USD);
const tree = new IncrementalMerkleTreePoseidon();
await tree.insert(5n);
await tree.insert(6n);
const path = await tree.path(await tree.insert(commitment));
const inputs: Record<PqCircuit, Record<string, string | string[]>> = {
  shield: { commitment: commitment.toString(), amount: amount.toString(), asset: BigInt(USD).toString(), secret: secret.toString() },
  transfer: (await buildTransferWitness({ secretHex: fieldToHex(secret), amountIn: amount, amountPay: 2_500_000n, asset: USD, path })).circomInput,
  unshield: (await buildPoseidonUnshieldWitness({ secretHex: fieldToHex(secret), amount, asset: USD, to: "0x000000000000000000000000000000000000dEaD", path })).circomInput,
};

// ---------------------------------------------------------------- prove
const timings: string[] = [];
await test("the worker's backend is made once and kept", async () => {
  const { prover } = await filesFor("shield");
  const a = loadPqBackend(prover);
  assert.equal(loadPqBackend(prover), a);
  assert.equal((await a).kind, "pq");
});
for (const c of CIRCUITS) {
  await test(`${c}: proved for real and verified by the wasm verifier; two proofs differ; tampering fails`, async () => {
    const files = await filesFor(c);
    const backend = await loadPqBackend(files.prover);
    const prove = pqProver({ backend, circuit: c, load: async () => ({ blob: files.blob, wasm: files.wasm }) });
    const t0 = performance.now();
    const a = await prove(inputs[c]);
    const t1 = performance.now();
    const b = await prove(inputs[c]);
    const t2 = performance.now();
    timings.push(`${c} ${Math.round(t1 - t0)} ms cold, ${Math.round(t2 - t1)} ms warm, ${(a.proofBytes.length - 2) / 2} bytes`);
    const size = (a.proofBytes.length - 2) / 2;
    assert.ok(size > 10_000 && size <= PQ_PROOF_MAX_BYTES, `a real proof (${size} bytes)`);
    assert.notEqual(a.proofBytes, b.proofBytes, "fresh randomness in each proof");
    assert.deepEqual(a.publicSignals, b.publicSignals);
    assert.equal(await backend.verify(c, a.proofBytes, a.publicSignals), true);
    assert.equal(await backend.verify(c, b.proofBytes, b.publicSignals), true);
    const i = 2 + 2 * Math.floor(size / 3);
    const flipped = `${a.proofBytes.slice(0, i)}${(parseInt(a.proofBytes.slice(i, i + 2), 16) ^ 0x80).toString(16).padStart(2, "0")}${a.proofBytes.slice(i + 2)}`;
    assert.equal(await backend.verify(c, flipped as `0x${string}`, a.publicSignals), false, "a flipped byte fails");
    const other = [...a.publicSignals];
    other[0] = (BigInt(other[0]!) + 1n).toString();
    assert.equal(await backend.verify(c, a.proofBytes, other), false, "another public input fails");
  });
}

// ---------------------------------------------------------------- no seed from outside
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(ts|tsx|mts|mjs|js)$/.test(name)) out.push(p);
  }
  return out;
}
await test("no code outside tests hands the prover a seed: the one call into it draws its own", () => {
  const root = new URL("../..", import.meta.url).pathname;
  const files = ["app/src", "packages/sdk/src", "mcp/src"].flatMap((d) => sources(join(root, d)));
  assert.ok(files.length > 100, "the sources were read");
  const calls: string[] = [];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    if (/proveWitnessWithSeed|WithSeed\(/.test(text)) calls.push(`${f}: a seeded prove`);
    if (/\.pq_prove\(/.test(text) && !f.endsWith("packages/sdk/src/pqWasm.ts")) calls.push(`${f}: calls the prover directly`);
    if (/pq-prover\/js\/index\.mjs/.test(text)) calls.push(`${f}: pq-core's wrapper (its seeded test path) in shipped code`);
  }
  assert.deepEqual(calls, []);
  const wasm = readFileSync(join(root, "packages/sdk/src/pqWasm.ts"), "utf8");
  assert.equal((wasm.match(/\.pq_prove\(/g) ?? []).length, 1, "one call into the prover");
  assert.match(wasm, /const seed = freshSeed\(\);\n[\s\S]{0,200}check\(ex\.pq_prove\(id, w\[0\], w\[1\], s\[0\]\)\)/, "its seed is the fresh one");
  assert.match(wasm, /c\.getRandomValues\(seed\)/, "drawn from crypto.getRandomValues");
  const worker = readFileSync(join(root, "app/src/lib/pq/worker.ts"), "utf8");
  assert.match(worker, /backend\.prove\(\{ circuit, blob, wasm, input \}\)/, "the worker passes the circuit, its files and the input, nothing else");
  const client = readFileSync(join(root, "app/src/lib/pq/client.ts"), "utf8");
  assert.match(client, /postMessage\(\{ id, circuit, input, base: /, "and the page sends the worker no seed");
});

for (const t of timings) console.log(`    node: ${t}`);
console.log(`pq prove: ${n} passed`);
process.exit(0);
