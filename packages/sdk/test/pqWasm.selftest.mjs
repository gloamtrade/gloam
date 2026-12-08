/**
 * The hash-based prover for real (src/pqWasm.ts), on pq-core's files:
 *  - PQ_ARTIFACTS pins are pq-core's SHA256SUMS, and the copies the app serves
 *    (app/public/circuits/pq) are the same bytes
 *  - shield, transfer and unshield proved end to end from a real note and tree
 *    (the circuits' own circom witness generators, app/public/circuits/*.wasm)
 *    and verified by the wasm verifier, both this SDK's and pq-core's own
 *    wrapper (js/index.mjs), each checking the other's proofs
 *  - zero knowledge's randomness: two proofs of the same statement differ; a
 *    random source that gives zeros or repeats itself makes no proof; the
 *    backend takes no seed from anyone
 *  - refused: a flipped proof byte, another public input, another circuit, a
 *    circuit blob that is not the pinned one, a witness that does not open its note
 * Run after build:  node test/pqWasm.selftest.mjs
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  IncrementalMerkleTreePoseidon,
  PQ_ARTIFACTS,
  PQ_PROOF_MAX_BYTES,
  buildPoseidonUnshieldWitness,
  buildTransferWitness,
  fieldToHex,
  noteCommitmentPoseidon,
  pqProver,
  pqWasmBackend,
} from "../dist/index.js";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const read = (p) => new Uint8Array(readFileSync(at(p)));
const sha = (b) => createHash("sha256").update(b).digest("hex");
let n = 0;
const ok = (c, what) => {
  assert.ok(c, what);
  n++;
};
const eq = (a, b, what) => {
  assert.deepEqual(a, b, what);
  n++;
};
const CIRCUITS = ["shield", "transfer", "unshield"];

// ---------------------------------------------------------------- pins
const sums = Object.fromEntries(
  readFileSync(at("../../pq-prover/artifacts/SHA256SUMS"), "utf8")
    .trim()
    .split("\n")
    .map((l) => l.trim().split(/\s+/).reverse())
);
eq(PQ_ARTIFACTS.prover.sha256, sums["js/pq_prover.wasm"], "the prover's pin is pq-core's");
for (const c of CIRCUITS) eq(PQ_ARTIFACTS.blob[c].sha256, sums[`artifacts/${c}.pqc`], `${c}: the blob's pin is pq-core's`);
const proverWasm = read("../../pq-prover/js/pq_prover.wasm");
eq(sha(proverWasm), PQ_ARTIFACTS.prover.sha256, "pq-core's prover file matches its pin");
eq(sha(read(`../../../app/public/${"circuits/" + PQ_ARTIFACTS.prover.file}`)), PQ_ARTIFACTS.prover.sha256, "the app serves the same prover");
const blobs = {};
const witnessGens = {};
for (const c of CIRCUITS) {
  blobs[c] = read(`../../pq-prover/artifacts/${c}.pqc`);
  eq(sha(blobs[c]), PQ_ARTIFACTS.blob[c].sha256, `${c}: pq-core's blob matches its pin`);
  eq(sha(read(`../../../app/public/circuits/${PQ_ARTIFACTS.blob[c].file}`)), PQ_ARTIFACTS.blob[c].sha256, `${c}: the app serves the same blob`);
  witnessGens[c] = read(`../../../app/public/circuits/${c}.wasm`);
}

// ---------------------------------------------------------------- a real note
const USD = "0x20C0000000000000000000000000000000000000";
const secret = 0x1234567890abcdef1234567890abcdefn;
const amount = 2_500_000n;
const commitment = await noteCommitmentPoseidon(secret, amount, USD);
const tree = new IncrementalMerkleTreePoseidon();
await tree.insert(42n);
const path = await tree.path(await tree.insert(commitment));
const inputs = {
  shield: { commitment: commitment.toString(), amount: amount.toString(), asset: BigInt(USD).toString(), secret: secret.toString() },
  transfer: (await buildTransferWitness({ secretHex: fieldToHex(secret), amountIn: amount, amountPay: 1_000_000n, asset: USD, path })).circomInput,
  unshield: (await buildPoseidonUnshieldWitness({ secretHex: fieldToHex(secret), amount, asset: USD, to: "0x000000000000000000000000000000000000dEaD", path })).circomInput,
};

// ---------------------------------------------------------------- prove and verify
const backend = await pqWasmBackend(proverWasm);
const core = await import("../../pq-prover/js/index.mjs");
await core.init(proverWasm);
const made = {};
for (const c of CIRCUITS) {
  const prove = pqProver({ backend, circuit: c, load: async () => ({ blob: blobs[c], wasm: witnessGens[c] }) });
  const a = await prove(inputs[c]);
  const b = await prove(inputs[c]);
  made[c] = a;
  const size = (a.proofBytes.length - 2) / 2;
  ok(size > 10_000 && size <= PQ_PROOF_MAX_BYTES, `${c}: a real proof, ${size} bytes`);
  ok(a.proofBytes !== b.proofBytes, `${c}: two proofs of the same statement differ (fresh randomness each)`);
  eq(a.publicSignals, b.publicSignals, `${c}: for the same public inputs`);
  ok(await backend.verify(c, a.proofBytes, a.publicSignals), `${c}: the SDK's wasm verifier accepts it`);
  ok(await backend.verify(c, b.proofBytes, b.publicSignals), `${c}: and the second one`);
  await core.loadCircuit(c, blobs[c]);
  ok(await core.verify(c, Buffer.from(a.proofBytes.slice(2), "hex"), a.publicSignals.map(BigInt)), `${c}: pq-core's own wrapper accepts it`);
  const theirs = await core.prove(c, blobs[c], witnessGens[c], inputs[c]);
  ok(await backend.verify(c, theirs.proof, theirs.publicInputs), `${c}: and the SDK accepts pq-core's proof`);
  eq(theirs.publicInputs.map(String), a.publicSignals, `${c}: with the same public inputs`);
}

// ---------------------------------------------------------------- refused
const flip = (hex, at) => {
  const i = 2 + 2 * at;
  const byte = (parseInt(hex.slice(i, i + 2), 16) ^ 1).toString(16).padStart(2, "0");
  return hex.slice(0, i) + byte + hex.slice(i + 2);
};
for (const c of CIRCUITS) {
  const p = made[c];
  const size = (p.proofBytes.length - 2) / 2;
  for (const at of [8, Math.floor(size / 2), size - 1]) {
    ok(!(await backend.verify(c, flip(p.proofBytes, at), p.publicSignals)), `${c}: a flipped byte at ${at} fails`);
  }
  const other = [...p.publicSignals];
  other[1] = (BigInt(other[1]) + 1n).toString();
  ok(!(await backend.verify(c, p.proofBytes, other)), `${c}: another public input fails`);
}
let crossed = false;
try {
  crossed = await backend.verify("unshield", made.transfer.proofBytes, [...made.transfer.publicSignals, "0"]);
} catch {
  crossed = false;
}
ok(!crossed, "a transfer proof does not pass as an unshield");
const badBlob = blobs.shield.slice();
badBlob[badBlob.length - 1] ^= 1;
const fresh = await pqWasmBackend(proverWasm);
await assert.rejects(fresh.loadCircuit("shield", badBlob), /not the pinned one|could not be read/);
n++;
await assert.rejects(
  pqProver({ backend, circuit: "shield", load: async () => ({ blob: blobs.shield, wasm: witnessGens.shield }) })({ ...inputs.shield, secret: (secret + 1n).toString() }),
  /Witness generation failed|does not satisfy/
);
n++;

// ---------------------------------------------------------------- randomness
const real = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
const shieldProve = pqProver({ backend, circuit: "shield", load: async () => ({ blob: blobs.shield, wasm: witnessGens.shield }) });
try {
  globalThis.crypto.getRandomValues = (a) => a.fill(0);
  await assert.rejects(shieldProve(inputs.shield), /random source repeated itself/);
  n++;
  globalThis.crypto.getRandomValues = (a) => a.fill(7);
  await shieldProve(inputs.shield);
  await assert.rejects(shieldProve(inputs.shield), /random source repeated itself/);
  n++;
} finally {
  globalThis.crypto.getRandomValues = real;
}
ok((await shieldProve(inputs.shield)).proofBytes !== made.shield.proofBytes, "with the real source back, proofs are fresh again");
const src = readFileSync(at("../src/pqWasm.ts"), "utf8");
ok(/getRandomValues\(seed\)/.test(src) && (src.match(/pq_prove\(/g) ?? []).length === 2, "the seed comes from getRandomValues, at the one call into the prover");
ok(!/seed\??:/.test(src.replace(/function freshSeed[\s\S]*?\n}\n/, "")), "no option or argument takes a seed");
ok(!/proveWitnessWithSeed/.test(src), "and pq-core's test-only seeded prove is not used");

console.log(`pqWasm.selftest: ${n} checks passed`);
