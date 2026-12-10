/**
 * Sending a call too large for one transaction (src/proofStage.ts), with the real
 * post-quantum proofs from contracts/test/fixtures/pq:
 *  - a Groth16-sized call needs no plan; a post-quantum cash out or send does, on every chain
 *  - forward() and every stageMany fit the chain's size limit; Robinhood Chain and Elysium
 *    (95,000 bytes) cut more than the 128 KiB chains
 *  - the parts put back where they were cut give the very call (joinPlan), and the cut is
 *    inside the proof
 *  - a part's address follows GloamProofStage's CREATE2 rule (checked with viem's getContractAddress)
 *  - parts already written are left out of a retry
 *  - a private swap through a post-quantum router (swapStagePlan): its call of about 210 KB is
 *    cut only inside the note's unshield proof (s.proof), forward() names the router and fits
 *    every chain, and the refund call (placeholders and one shield proof) needs no plan
 * Run after build:  node test/proofStage.selftest.mjs
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decodeFunctionData, encodeFunctionData, getContractAddress, concatHex, toHex, size } from "viem";
import {
  PROOF_STAGE_ABI,
  PROOF_STAGE_ADDRESS,
  PROOF_STAGE_PART_MAX,
  TX_ENVELOPE_BYTES,
  joinPlan,
  proofPartAddress,
  proofStageReady,
  remainingWrites,
  stagePlan,
  swapProofSpan,
  swapStagePlan,
  txMaxBytes,
  vaultSwapV3Abi,
  writtenParts,
} from "../dist/index.js";

const fixtures = new URL("../../../contracts/test/fixtures/pq/", import.meta.url);
const proof = (name) => toHex(readFileSync(new URL(name, fixtures)));

const VAULT_ABI = [
  {
    type: "function",
    name: "unshield",
    stateMutability: "nonpayable",
    inputs: [
      { name: "proof", type: "bytes" },
      { name: "root", type: "bytes32" },
      { name: "nullifier", type: "bytes32" },
      { name: "asset", type: "address" },
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "proof", type: "bytes" },
      { name: "root", type: "bytes32" },
      { name: "nullifier", type: "bytes32" },
      { name: "newCommitments", type: "bytes32[2]" },
    ],
    outputs: [],
  },
];

const vault = "0xc62c2485f9cd4485f506be5f8a897645e7cf387e";
const w = (n) => toHex(n, { size: 32 });
const unshieldCall = (p) =>
  encodeFunctionData({ abi: VAULT_ABI, functionName: "unshield", args: [p, w(1n), w(2n), "0x0000000000000000000000000000000000000000", "0x00000000000000000000000000000000000000aa", 10n ** 16n] });
const transferCall = (p) => encodeFunctionData({ abi: VAULT_ABI, functionName: "transfer", args: [p, w(1n), w(2n), [w(3n), w(4n)]] });

// a Groth16-sized call fits as is
assert.equal(stagePlan(8453, vault, unshieldCall(toHex(new Uint8Array(256)))), null, "a small proof needs no plan");

const chains = [1, 8453, 56, 4217, 4663, 99901, 84532];
const calls = {
  unshield: unshieldCall(proof("unshield.proof")),
  transfer: transferCall(proof("transfer.proof")),
};
assert.ok(size(calls.unshield) > 150_000, "the fixture is a real post-quantum proof");

for (const chainId of chains) {
  const max = txMaxBytes(chainId);
  for (const [kind, call] of Object.entries(calls)) {
    const plan = stagePlan(chainId, vault, call);
    assert.ok(plan, `${kind} on ${chainId} needs a plan`);
    assert.equal(plan.stage, PROOF_STAGE_ADDRESS);
    assert.equal(joinPlan(plan), call, "the parts put back give the call");
    assert.ok(size(plan.forward) + TX_ENVELOPE_BYTES <= max, `${kind} forward fits ${chainId}`);
    for (const wr of plan.writes) assert.ok(size(wr.data) + TX_ENVELOPE_BYTES <= max, `a write fits ${chainId}`);
    assert.deepEqual(
      plan.writes.flatMap((x) => x.parts),
      plan.parts.map((_, i) => i),
      "every part written once, in order"
    );
    for (const p of plan.parts) assert.ok(size(p) >= 1 && size(p) <= PROOF_STAGE_PART_MAX);
    // the cut starts at the proof's first byte and stays inside it
    const proofLen = Number(BigInt(`0x${call.slice(2 + 2 * (plan.at - 32), 2 + 2 * plan.at)}`));
    const cut = plan.parts.reduce((s, p) => s + size(p), 0);
    assert.ok(cut <= proofLen, "the cut is inside the proof");
    // the forward call decodes back to the plan
    const f = decodeFunctionData({ abi: PROOF_STAGE_ABI, data: plan.forward });
    assert.equal(f.functionName, "forward");
    assert.equal(f.args[0].toLowerCase(), vault);
    assert.equal(f.args[1], plan.data);
    assert.equal(f.args[2], BigInt(plan.at));
    assert.deepEqual(f.args[3], plan.addresses);
    if (chainId === 4663 || chainId === 99901) assert.ok(plan.parts.length >= 3, "the 95,000-byte chains write about 57 KB");
    else assert.ok(plan.parts.length === 1, "the 128 KiB chains write one part");
    if (chainId === 4217) assert.ok(plan.writes.every((x) => x.parts.length === 1), "Tempo writes one part per transaction");
  }
}

// a part's address: CREATE2 from GloamProofStage, salt 0, init code returning 0x00 || bytes
{
  const data = "0x6001600155";
  const init = concatHex(["0x61", toHex(size(data) + 1, { size: 2 }), "0x80600c6000396000f3", "0x00", data]);
  const want = getContractAddress({ opcode: "CREATE2", from: PROOF_STAGE_ADDRESS, salt: toHex(0n, { size: 32 }), bytecode: init });
  assert.equal(proofPartAddress(data), want);
  assert.throws(() => proofPartAddress("0x"));
  assert.throws(() => proofPartAddress(toHex(new Uint8Array(PROOF_STAGE_PART_MAX + 1))));
}

// a retry skips what is written
{
  const plan = stagePlan(4663, vault, calls.unshield);
  const code = new Map([[plan.addresses[0].toLowerCase(), "0x00ff"]]);
  const client = { getCode: async ({ address }) => code.get(address.toLowerCase()) ?? "0x" };
  const written = await writtenParts(client, plan);
  assert.deepEqual(written, plan.parts.map((_, i) => i === 0));
  const left = remainingWrites(plan, written);
  assert.deepEqual(left.flatMap((x) => x.parts), plan.parts.map((_, i) => i).slice(1));
  const args = left.flatMap((x) => decodeFunctionData({ abi: PROOF_STAGE_ABI, data: x.data }).args[0]);
  assert.deepEqual(args, plan.parts.slice(1));
  assert.deepEqual(remainingWrites(plan, plan.parts.map(() => true)), []);
  assert.equal(await proofStageReady(client), false, "no code at GloamProofStage: not ready");
  code.set(PROOF_STAGE_ADDRESS.toLowerCase(), "0x6080");
  assert.equal(await proofStageReady(client), true);
}

// a private swap through a post-quantum router: the happy path carries a placeholder refund proof
{
  const router = "0xeEfd13E2D08600c49762bD52292bdc73B29e5af6";
  const UNUSED = toHex(new Uint8Array(64));
  const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
  const GLOAM = "0xDcD885F5c60b3aD49F6D58718696417314e8724d";
  const route = "0x1234";
  const swapCall = (sp, dp, rp, root = w(7n)) =>
    encodeFunctionData({
      abi: vaultSwapV3Abi,
      functionName: "swap",
      args: [
        { proof: sp, root, nullifier: w(8n), asset: USDG, amount: 10n ** 8n },
        { proof: dp, commitment: w(9n), asset: GLOAM, amount: 5n * 10n ** 20n },
        { proof: rp, commitment: w(10n), asset: USDG, amount: 99n * 10n ** 6n },
        route,
        "0x00000000000000000000000000000000000000ee",
        1_800_000_000n,
      ],
    });
  const unshieldProof = proof("unshield.proof");
  const shieldProof = proof("shield.proof");
  const happy = swapCall(unshieldProof, shieldProof, UNUSED);
  assert.ok(size(happy) > 200_000 && size(happy) < 220_000, `a swap call is about 210 KB (${size(happy)})`);

  // the span is s.proof's bytes, wherever the encoder put them
  const span = swapProofSpan(happy);
  assert.equal(toHex(new Uint8Array(Buffer.from(happy.slice(2 + 2 * span.at, 2 + 2 * (span.at + span.len)), "hex"))), unshieldProof);
  assert.equal(span.len, size(unshieldProof));
  assert.throws(() => swapProofSpan("0x12345678"), /not a swap call/);

  for (const chainId of [4663, 4217, 8453, 1, 99901]) {
    const max = txMaxBytes(chainId);
    const plan = swapStagePlan(chainId, router, happy);
    assert.ok(plan, `a swap on ${chainId} needs a plan`);
    assert.equal(joinPlan(plan), happy, "the parts put back give the swap call");
    assert.equal(plan.at, span.at, "the cut starts at the unshield proof's first byte");
    const cut = plan.parts.reduce((t, x) => t + size(x), 0);
    assert.ok(cut <= span.len, "the cut stays inside the unshield proof: the parts are proof bytes alone");
    assert.equal(concatHex(plan.parts), toHex(new Uint8Array(Buffer.from(unshieldProof.slice(2, 2 + 2 * cut), "hex"))));
    assert.ok(size(plan.forward) + TX_ENVELOPE_BYTES <= max, `forward fits ${chainId} (${size(plan.forward)})`);
    for (const wr of plan.writes) assert.ok(size(wr.data) + TX_ENVELOPE_BYTES <= max, `a write fits ${chainId}`);
    const f = decodeFunctionData({ abi: PROOF_STAGE_ABI, data: plan.forward });
    assert.equal(f.args[0].toLowerCase(), router.toLowerCase(), "forward calls the router");
    assert.deepEqual(f.args[3], plan.addresses);
    // the plan the fork tests sent (contracts/test/fork/PQSwapStageFork.t.sol)
    const parts = chainId === 4663 || chainId === 99901 ? 5 : 4;
    assert.equal(plan.parts.length, parts, `${parts} parts on ${chainId}`);
    if (chainId === 4217) assert.equal(plan.writes.length, 4, "Tempo writes one part per transaction");
  }

  // the refund: placeholders for the spend and the new note, a zero root, one shield proof
  const refund = swapCall(UNUSED, UNUSED, shieldProof, w(0n));
  for (const chainId of [4663, 4217, 8453, 1, 99901]) assert.equal(swapStagePlan(chainId, router, refund), null, `a refund fits one transaction on ${chainId}`);
  // a call whose own proofs are all post-quantum (the old way, no placeholder) cannot be cut inside s.proof on the 95,000-byte chains
  assert.throws(() => swapStagePlan(4663, router, swapCall(unshieldProof, shieldProof, shieldProof)), /too large/);
}

console.log("proofStage selftest: ok");
