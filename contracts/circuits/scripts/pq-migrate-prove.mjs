#!/usr/bin/env node
/**
 * Real proofs for the move fork test, contracts/test/fork/PQMigrateFork.t.sol,
 * which calls this through vm.ffi on a fork of each mainnet: Groth16 with the
 * ceremony's final keys (the ones the live verifiers hold), and hash-based ones
 * from pq-core's prover (packages/pq-prover, `pq-cli prove`, on the circuit blobs
 * the Solidity verifiers pin, contracts/test/fixtures/pq/<circuit>.pqc). Both take
 * the witness from the same Circom .wasm the app ships. It prints one hex string,
 * the ABI encoding of the answer, and nothing else.
 *
 *   commit   <secret> <amount> <asset>
 *     -> abi.encode(bytes32 commitment, bytes32 nullifier)
 *   shield   <secret> <amount> <asset>
 *     -> abi.encode(bytes32 commitment, bytes32 nullifier, bytes proof)
 *   unshield <secret> <amount> <asset> <to> <leafIndex> <sibling0,...,sibling19>
 *     -> abi.encode(bytes32 root, bytes32 nullifier, bytes proof)
 *   pqshield, pqunshield: the same, with a hash-based proof
 *   pqtransfer <secretIn> <amountIn> <asset> <leafIndex> <siblings> <secretPay> <amountPay> <secretChange>
 *     -> abi.encode(bytes32 root, bytes32 nullifier, bytes32 pay, bytes32 change, bytes proof)
 *
 * PQ_CLI names the pq-cli binary (default: packages/pq-prover/target/release/pq-cli).
 *
 * The siblings are the note's path in the vault's tree as the test read it from
 * the fork's storage; the root printed is the one they hash up to, so the test
 * can check it against the vault's own. The secrets are test values made by the
 * test, never anyone's money.
 *
 * snarkjs and viem come from the app's dependencies, circomlibjs from the SDK's.
 */
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { execFileSync } from "child_process";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const appRequire = createRequire(here("../../../app/package.json"));
const snarkjs = appRequire("snarkjs");
const { buildPoseidon } = createRequire(here("../../../packages/sdk/package.json"))("circomlibjs");
const { encodeAbiParameters } = appRequire("viem");

const WASM = here("../../../app/public/circuits/");
const FINAL = here("../../../app/public/circuits/final/");
const DEPTH = 20;
const R = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

const big = (s) => {
  const v = BigInt(s);
  if (v < 0n || v >= R) throw new Error(`not a field element: ${s}`);
  return v;
};
const hex32 = (v) => `0x${v.toString(16).padStart(64, "0")}`;

const poseidon = await buildPoseidon();
const H2 = (a, b) => poseidon.F.toObject(poseidon([a, b]));
const H3 = (a, b, c) => poseidon.F.toObject(poseidon([a, b, c]));

function note(secret, amount, asset) {
  const commitment = H3(secret, amount, asset);
  return { secret, amount, asset, commitment, nullifier: H2(secret, commitment) };
}

async function prove(circuit, input) {
  const zkey = `${FINAL}${circuit}_final.zkey`;
  const vkey = await snarkjs.zKey.exportVerificationKey(zkey);
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, `${WASM}${circuit}.wasm`, zkey);
  if (!(await snarkjs.groth16.verify(vkey, publicSignals, proof))) throw new Error(`${circuit} proof does not verify`);
  const [a, b, c] = JSON.parse(`[${await snarkjs.groth16.exportSolidityCallData(proof, publicSignals)}]`);
  // abi.encode(a, b, c) with b in verifier order, as the IVerifier adapters take it
  return encodeAbiParameters(
    [{ type: "uint256[2]" }, { type: "uint256[2][2]" }, { type: "uint256[2]" }],
    [a.map(BigInt), b.map((r) => r.map(BigInt)), c.map(BigInt)],
  );
}

const PQC = here("../../test/fixtures/pq/");
const PQ_CLI = process.env.PQ_CLI || here("../../../packages/pq-prover/target/release/pq-cli");

// Hash-based proof: Circom witness from the app's .wasm, then pq-core's prover.
async function provePQ(circuit, input) {
  const dir = mkdtempSync(join(tmpdir(), "pq-move-"));
  try {
    const wtns = join(dir, "w.wtns");
    const out = join(dir, "p.proof");
    await snarkjs.wtns.calculate(input, `${WASM}${circuit}.wasm`, { type: "file", fileName: wtns });
    execFileSync(PQ_CLI, ["prove", circuit, `${PQC}${circuit}.pqc`, wtns, out], { stdio: ["ignore", "ignore", "inherit"] });
    return `0x${readFileSync(out).toString("hex")}`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function pathUp(leaf, index, siblings) {
  if (siblings.length !== DEPTH) throw new Error(`want ${DEPTH} siblings, got ${siblings.length}`);
  const pathIndices = [];
  let node = leaf;
  for (let level = 0; level < DEPTH; level++) {
    const right = (index >> level) & 1;
    pathIndices.push(String(right));
    node = right ? H2(siblings[level], node) : H2(node, siblings[level]);
  }
  return { root: node, pathIndices };
}

const [rawMode, ...args] = process.argv.slice(2);
const pq = rawMode.startsWith("pq");
const mode = pq ? rawMode.slice(2) : rawMode;
const proveAny = (circuit, input) => (pq ? provePQ(circuit, input) : prove(circuit, input));
let out;
if (mode === "commit" && !pq) {
  const n = note(big(args[0]), big(args[1]), big(args[2]));
  out = encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [hex32(n.commitment), hex32(n.nullifier)]);
} else if (mode === "shield") {
  const n = note(big(args[0]), big(args[1]), big(args[2]));
  const proof = await proveAny("shield", {
    commitment: String(n.commitment),
    amount: String(n.amount),
    asset: String(n.asset),
    secret: String(n.secret),
  });
  out = encodeAbiParameters(
    [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes" }],
    [hex32(n.commitment), hex32(n.nullifier), proof],
  );
} else if (mode === "unshield") {
  const n = note(big(args[0]), big(args[1]), big(args[2]));
  const to = big(args[3]);
  const index = Number(args[4]);
  const siblings = args[5].split(",").map(big);
  const { root: node, pathIndices } = pathUp(n.commitment, index, siblings);
  const proof = await proveAny("unshield", {
    root: String(node),
    nullifier: String(n.nullifier),
    asset: String(n.asset),
    amount: String(n.amount),
    recipient: String(to),
    secret: String(n.secret),
    pathElements: siblings.map(String),
    pathIndices,
  });
  out = encodeAbiParameters(
    [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes" }],
    [hex32(node), hex32(n.nullifier), proof],
  );
} else if (mode === "transfer" && pq) {
  const n = note(big(args[0]), big(args[1]), big(args[2]));
  const index = Number(args[3]);
  const siblings = args[4].split(",").map(big);
  const amountPay = big(args[6]);
  if (amountPay > n.amount) throw new Error("pay more than the note");
  const pay = note(big(args[5]), amountPay, n.asset);
  const change = note(big(args[7]), n.amount - amountPay, n.asset);
  const { root, pathIndices } = pathUp(n.commitment, index, siblings);
  const proof = await provePQ("transfer", {
    root: String(root),
    nullifier: String(n.nullifier),
    newCommitment0: String(pay.commitment),
    newCommitment1: String(change.commitment),
    secretIn: String(n.secret),
    amountIn: String(n.amount),
    asset: String(n.asset),
    pathElements: siblings.map(String),
    pathIndices,
    secretPay: String(pay.secret),
    amountPay: String(pay.amount),
    secretChange: String(change.secret),
    amountChange: String(change.amount),
  });
  out = encodeAbiParameters(
    [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "bytes" }],
    [hex32(root), hex32(n.nullifier), hex32(pay.commitment), hex32(change.commitment), proof],
  );
} else {
  throw new Error("usage: commit|shield|unshield|pqshield|pqunshield|pqtransfer ...");
}
// snarkjs keeps its worker threads open, so exit by hand, but only once stdout has
// drained: a hash-based proof is far larger than a pipe's buffer.
process.stdout.write(out, () => process.exit(0));
