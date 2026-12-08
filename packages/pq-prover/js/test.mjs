// Node checks for the wasm build: same proof bytes as the native prover for the same seed, each
// side verifies the other's proofs, negatives, the circom witness generator, and timings.
// Run from packages/pq-prover after `cargo build --release` and the wasm build (see README):
//   node js/test.mjs
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as pq from "./index.mjs";

const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const CLI = process.env.PQ_CLI || at("../target/release/pq-cli");
const RUNS = Number(process.env.PQ_RUNS || 3);
let passed = 0;
function ok(cond, what) {
  if (!cond) {
    console.error(`FAIL ${what}`);
    process.exit(1);
  }
  passed++;
}

function parseWtns(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (String.fromCharCode(...b.subarray(0, 4)) !== "wtns") throw new Error("not a .wtns");
  const nSec = dv.getUint32(8, true);
  let off = 12;
  let n8 = 0;
  let nW = 0;
  let out = null;
  for (let s = 0; s < nSec; s++) {
    const type = dv.getUint32(off, true);
    const size = Number(dv.getBigUint64(off + 4, true));
    const body = off + 12;
    if (type === 1) {
      n8 = dv.getUint32(body, true);
      nW = dv.getUint32(body + 4 + n8, true);
    } else if (type === 2) {
      out = [];
      for (let i = 0; i < nW; i++) {
        let x = 0n;
        for (let j = n8 - 1; j >= 0; j--) x = (x << 8n) | BigInt(b[body + i * n8 + j]);
        out.push(x);
      }
    }
    off = body + size;
  }
  return out;
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const hex = (b) => Buffer.from(b).toString("hex");

const tmp = mkdtempSync(join(tmpdir(), "pq-js-"));
const rows = [];
try {
  const t0 = performance.now();
  await pq.init(readFileSync(at("./pq_prover.wasm")));
  const tInit = performance.now() - t0;
  for (const c of ["shield", "transfer", "unshield"]) {
    const blobPath = at(`../artifacts/${c}.pqc`);
    const wtnsPath = at(`../fixtures/${c}.wtns`);
    const blob = readFileSync(blobPath);
    const witness = parseWtns(readFileSync(wtnsPath));
    const tl = performance.now();
    await pq.loadCircuit(c, blob);
    const tLoad = performance.now() - tl;

    // same seed, same bytes as the native prover
    const seed = new Uint8Array(32).map((_, i) => (i * 37 + c.length) & 0xff);
    const w = await pq.proveWitnessWithSeed(c, blob, witness, seed);
    const nativeOut = join(tmp, `${c}.native`);
    execFileSync(CLI, ["prove", c, blobPath, wtnsPath, nativeOut, hex(seed)], { stdio: "ignore" });
    const native = readFileSync(nativeOut);
    ok(Buffer.compare(Buffer.from(w.proof), native) === 0, `${c}: wasm and native proofs are byte-identical for one seed`);

    // timings (fresh randomness each run)
    const times = [];
    let last;
    for (let i = 0; i < RUNS; i++) {
      const s = performance.now();
      last = await pq.proveWitness(c, blob, witness);
      times.push(performance.now() - s);
    }
    ok(Buffer.compare(Buffer.from(last.proof), Buffer.from(w.proof)) !== 0, `${c}: fresh proofs differ`);
    const vt = [];
    for (let i = 0; i < RUNS; i++) {
      const s = performance.now();
      ok(await pq.verify(c, last.proof, last.publicInputs), `${c}: wasm verifies its own proof`);
      vt.push(performance.now() - s);
    }

    // native verifies the wasm proof
    const wasmOut = join(tmp, `${c}.wasm-proof`);
    writeFileSync(wasmOut, last.proof);
    const res = execFileSync(CLI, ["verify", c, blobPath, wasmOut, ...last.publicInputs.map(String)]).toString().trim();
    ok(res === "valid", `${c}: native verifies the wasm proof`);

    // wasm verifies the native fixture proof the Solidity tests use
    const fx = readFileSync(at(`../../../contracts/test/fixtures/pq/${c}.proof`));
    const pubBytes = readFileSync(at(`../../../contracts/test/fixtures/pq/${c}.pub`));
    const pubs = [];
    for (let i = 0; i < pubBytes.length; i += 32) pubs.push(BigInt("0x" + hex(pubBytes.subarray(i, i + 32))));
    ok(await pq.verify(c, fx, pubs), `${c}: wasm verifies the Solidity fixture proof`);

    // negatives
    for (const pos of [0, 4, 40, 3000, fx.length - 1]) {
      const bad = Uint8Array.from(fx);
      bad[pos] ^= 1;
      ok(!(await pq.verify(c, bad, pubs)), `${c}: flipped byte ${pos} rejected`);
    }
    const wrong = [...pubs];
    wrong[wrong.length - 1] += 1n;
    ok(!(await pq.verify(c, fx, wrong)), `${c}: wrong public input rejected`);
    ok(!(await pq.verify(c, fx.subarray(0, fx.length - 32), pubs)), `${c}: truncated proof rejected`);
    ok(!(await pq.verify(c, fx, [...pubs, 0n])), `${c}: extra public input rejected`);

    rows.push({ circuit: c, proofBytes: last.proof.length, loadMs: tLoad, proveMs: median(times), verifyMs: median(vt) });
  }

  // a blob that is not the pinned one is refused
  const tampered = Uint8Array.from(readFileSync(at("../artifacts/unshield.pqc")));
  tampered[tampered.length - 1] ^= 1;
  let refused = false;
  try {
    await pq.loadCircuit("transfer", tampered);
  } catch {
    refused = true;
  }
  ok(refused, "a blob that is not pinned is refused");

  // circom witness generator in JS == the .wtns fixture
  const gen = readFileSync(at("../../../app/public/circuits/shield.wasm"));
  const input = JSON.parse(readFileSync(at("../fixtures/shield-input.json"), "utf8"));
  const wjs = await pq.calculateWitness(gen, input);
  const wfx = parseWtns(readFileSync(at("../fixtures/shield.wtns")));
  ok(wjs.length === wfx.length && wjs.every((x, i) => x === wfx[i]), "shield: JS witness equals the .wtns fixture");
  const blob = readFileSync(at("../artifacts/shield.pqc"));
  const full = await pq.prove("shield", blob, gen, input);
  ok(await pq.verify("shield", full.proof, full.publicInputs), "shield: prove() from circom input verifies");

  console.log(`wasm init ${tInit.toFixed(0)} ms, ${RUNS} runs each (median), Node ${process.version}`);
  for (const r of rows) {
    console.log(
      `${r.circuit.padEnd(9)} proof ${r.proofBytes} bytes  load ${r.loadMs.toFixed(0)} ms  prove ${r.proveMs.toFixed(0)} ms  verify ${r.verifyMs.toFixed(0)} ms`,
    );
  }
  console.log(`${passed} checks passed`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
