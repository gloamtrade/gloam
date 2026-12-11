/**
 * Post-quantum vaults in the SDK (src/pq.ts, src/vaultMove.ts):
 *  - the new-vault table is empty until deploy, checked when filled, and a vault's proof system follows its address
 *  - networkVaults / pqNetwork point a network at its new vault and keep the old one as legacy
 *  - pqProver passes the witness's public inputs through, and refuses a proof that differs or is too large
 *  - the stub backend's proofs are tagged, sized like the real ones, and never pass for another statement
 *  - planVaultMove / buildVaultMove: every note moves whole to a fresh secret, the fee comes off, empty notes skip,
 *    the unshield pays the move's own escrow (router.escrowFor), never the router; a move whose unshield
 *    landed alone is finished with the same new note and no old-note proof
 *  - a cash out to the new vault or its router is refused
 * Run after build:  node test/pq.selftest.mjs
 */
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { decodeFunctionData, encodeAbiParameters, keccak256 } from "viem";
import {
  PQ_VAULTS,
  PQ_ARTIFACTS,
  PQ_PROOF_MAX_BYTES,
  VAULT_MOVE_ROUTER_ABI,
  IncrementalMerkleTreePoseidon,
  buildVaultMove,
  buildVaultMoveFinish,
  cashOutFee,
  cashOutTargetProblem,
  expectedPublicSignals,
  isStubPqProof,
  makeBoundNotePoseidon,
  moveAmount,
  networkVaults,
  noteCommitmentPoseidon,
  noteNullifierPoseidon,
  planVaultMove,
  relayVaultMove,
  pqArtifactsReady,
  pqNetwork,
  pqProver,
  pqVaultFor,
  proofSystemOf,
  stubPqBackend,
  hexToField,
  toField,
} from "../dist/index.js";

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };

const OLD = "0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194";
const NEW = "0x1111111111111111111111111111111111111111";
const ROUTER = "0x2222222222222222222222222222222222222222";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

// --- the table
// Each row is either empty (that chain's vault not deployed yet) or reads back whole.
for (const [id, row] of Object.entries(PQ_VAULTS)) {
  const v = pqVaultFor(Number(id));
  if (!row.pool) eq(v, null, `chain ${id}: no new vault until deploy`);
  else ok(v && v.pool === row.pool && v.deployBlock > 0n && v.router, `chain ${id}: the deployed vault has its block and router`);
}
eq(pqVaultFor(84532)?.pool, "0xe5449fdd96072c44fca678bcc5cc3733ba4a8e7c", "Base Sepolia's new vault is in");
eq(proofSystemOf(84532, "0xE5449FDD96072C44FCA678BCC5CC3733BA4A8E7C".replace("0X", "0x")), "pq", "Base Sepolia's new vault proves post-quantum");
// Every EVM mainnet's new vault, as deployed on 9 December 2026 and checked on chain
// (vault owned by its guard, router from the old vault to the new one, fee 50 bps).
for (const [chainId, pool, deployBlock, router] of [
  [4663, "0xc62c2485f9cd4485f506be5f8a897645e7cf387e", 133321069n, "0xd484ecdc10d972684cdace683f5312daebaa7b8d"],
  [1, "0x0754b84232f18f6718cf4b7fc6463863a7dae51d", 26589843n, "0xbb7ff785e5250b8df98d26ec6d6de687eb8bc2e3"],
  [8453, "0xecba273cbece6b3b26d8f5c95c52a9685fab45c6", 67978015n, "0x1600413156a35989233cdfd22a5cf31444f3ad46"],
  [56, "0x0fc0f7748907300c7f518ae6d5da4d501b5888a2", 138264905n, "0xd1ac09f16c4a09c6048f4d9cee1322880a868507"],
  [4217, "0x9d32c9412d7766d303f33f8188b786d0ab2d1a09", 52937341n, "0xf74f82aaabef64bef8b528eeaff32d88195c76a1"],
  [99901, "0x10c4b04c78c9d4713877f36f0ded13ac61f487e1", 20559329n, "0xf693e718f0a5608b435a1de9f9935b728cdf7611"],
]) {
  eq(pqVaultFor(chainId), { pool, deployBlock, router }, `chain ${chainId}'s new vault`);
  eq(proofSystemOf(chainId, pool), "pq", `chain ${chainId}'s new vault proves post-quantum`);
}
eq(proofSystemOf(8453, OLD), "groth16", "the old vault proves with Groth16");
const table = { 8453: { pool: NEW, deployBlock: 123, router: ROUTER } };
eq(pqVaultFor(8453, table), { pool: NEW, deployBlock: 123n, router: ROUTER }, "a filled-in vault reads back");
eq(proofSystemOf(8453, NEW.toUpperCase().replace("0X", "0x"), table), "pq", "the new vault proves post-quantum (any case)");
eq(proofSystemOf(8453, OLD, table), "groth16", "the old vault stays Groth16 next to it");
eq(proofSystemOf(1, NEW, table), "groth16", "the same address on another chain is not that vault");
assert.throws(() => pqVaultFor(8453, { 8453: { pool: "0x12", deployBlock: 1, router: null } }), /not an address/); n++;
assert.throws(() => pqVaultFor(8453, { 8453: { pool: NEW, deployBlock: 0, router: null } }), /above 0/); n++;
eq(pqVaultFor(8453, { 8453: { pool: NEW, deployBlock: null, router: null } }), null, "a pool without its block is not in yet");

// --- networks
const net = { chainId: 8453, pool: OLD, deployBlock: 53109632n, key: "base-mainnet" };
eq(networkVaults({ ...net, chainId: 11155111 }).legacy, null, "no legacy vault before the new one exists (Ethereum Sepolia has none)");
const pqNet = pqNetwork(net, table);
eq([pqNet.pool, pqNet.deployBlock, pqNet.proofSystem, pqNet.moveRouter], [NEW, 123n, "pq", ROUTER], "pqNetwork points at the new vault");
eq(pqNet.legacyPool, { pool: OLD, deployBlock: 53109632n, proofSystem: "groth16" }, "and keeps the old one");
eq(pqNet.key, "base-mainnet", "the rest of the network is unchanged");
eq(pqNetwork({ ...net, chainId: 11155111 }).proofSystem, "groth16", "with no new vault the network stays as it is");

// --- artifacts
eq(pqArtifactsReady(), true, "every prover file is pinned (pq-core's SHA256SUMS; test/pqWasm.selftest.mjs checks the bytes)");
eq(pqArtifactsReady({ ...PQ_ARTIFACTS, prover: { ...PQ_ARTIFACTS.prover, sha256: "" } }), false, "a missing prover pin is not ready");
eq(pqArtifactsReady({ ...PQ_ARTIFACTS, blob: { ...PQ_ARTIFACTS.blob, transfer: { file: "x", sha256: "" } } }), false, "nor a missing circuit blob pin");
ok(Object.values(PQ_ARTIFACTS.blob).every((b) => b.file.endsWith(".pqc")), "the prover takes each circuit's .pqc blob, not its .r1cs");

// --- public inputs and the prover adapter
const shieldIn = { commitment: "7", amount: "1000000", asset: BigInt(USDC).toString(), secret: "5" };
eq(expectedPublicSignals("shield", shieldIn), ["7", "1000000", BigInt(USDC).toString()], "shield: commitment, amount, asset");
eq(expectedPublicSignals("unshield", { root: "1", nullifier: "2", asset: "3", amount: "4", recipient: "5" }), ["1", "2", "3", "4", "5"], "unshield: root, nullifier, asset, amount, recipient");
eq(expectedPublicSignals("transfer", { root: "1", nullifier: "2", newCommitment0: "3", newCommitment1: "4" }), ["1", "2", "3", "4"], "transfer: root, nullifier, payment, change");
assert.throws(() => expectedPublicSignals("shield", { amount: "1", asset: "2" }), /no commitment/); n++;

const stub = stubPqBackend();
const files = async () => ({ blob: new Uint8Array([1]), wasm: new Uint8Array([2]) });
const prove = pqProver({ backend: stub, circuit: "shield", load: files });
const made = await prove(shieldIn);
eq(made.publicSignals, ["7", "1000000", BigInt(USDC).toString()], "the prover returns the witness's public inputs");
eq((made.proofBytes.length - 2) / 2, 24 * 1024, "a stub proof is sized like a real one (24 KB)");
ok(isStubPqProof(made.proofBytes), "and is tagged as a stub");
ok(await stub.verify("shield", made.proofBytes, made.publicSignals), "the stub checks its own proof");
ok(!(await stub.verify("shield", made.proofBytes, ["8", "1000000", BigInt(USDC).toString()])), "not for another commitment");
ok(!(await stub.verify("unshield", made.proofBytes, made.publicSignals)), "not for another circuit");
const liar = { kind: "pq", prove: async () => ({ proof: "0x01", publicInputs: [8n, 1000000n, BigInt(USDC)] }), verify: async () => true };
await assert.rejects(pqProver({ backend: liar, circuit: "shield", load: files })(shieldIn), /did not come out as expected/); n++;
const huge = { kind: "pq", prove: async ({ input }) => ({ proof: new Uint8Array(PQ_PROOF_MAX_BYTES + 1), publicInputs: expectedPublicSignals("shield", input) }), verify: async () => true };
await assert.rejects(pqProver({ backend: huge, circuit: "shield", load: files })(shieldIn), /too large/); n++;

// --- the move plan
const notes = [
  { id: "a", amount: 1_000_000n, asset: USDC },
  { id: "b", amount: 0n, asset: USDC },
  { id: "c", amount: 5n, asset: "0x3333333333333333333333333333333333333333" },
  { id: "d", amount: 1n, asset: USDC },
];
const plan = planVaultMove(notes, (a) => a.toLowerCase() === USDC.toLowerCase(), 50);
eq(plan.move.map((x) => x.id), ["a", "d"], "notes with money in a listed asset move, dust included");
eq(plan.empty.map((x) => x.id), ["b"], "a note of 0 holds nothing and is skipped");
eq(plan.unlisted.map((x) => x.id), ["c"], "an asset the new vault does not take is named");
eq(plan.total.get(USDC.toLowerCase()), { in: 1_000_001n, out: 1_000_001n - cashOutFee(1_000_000n, 50) }, "totals in and out per asset");
eq(moveAmount(1_000_000n, 50), 995_000n, "0.5% comes off on the way out");
eq(moveAmount(1n, 50), 1n, "1 unit moves whole (the fee rounds down)");

// --- one move, end to end with the stub prover
const old = await makeBoundNotePoseidon(1_000_000n, USDC);
const tree = new IncrementalMerkleTreePoseidon();
await tree.insert(123n);
const index = await tree.insert(old.commitmentField);
const path = await tree.path(index);
const proveShield = pqProver({ backend: stub, circuit: "shield", load: files });
const proveUnshield = pqProver({ backend: stub, circuit: "unshield", load: files }); // stands in for Groth16 here
// router.escrowFor stands in: one address per move, as CREATE2 gives it
const asked = [];
const escrowFor = async (k) => {
  asked.push(k);
  const h = keccak256(encodeAbiParameters(
    [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint256" }],
    [k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut]
  ));
  return `0x${h.slice(26)}`;
};
const mv = await buildVaultMove({ router: ROUTER, secretHex: old.secret, amount: 1_000_000n, asset: USDC, path, feeBps: 50, escrowFor, proveUnshield, proveShield, newSecret: 99n });
eq(mv.newNote.amount, 995_000n, "the new note holds what arrives");
eq(mv.fee, 5_000n, "the fee is the old vault's");
const c = await noteCommitmentPoseidon(99n, 995_000n, USDC);
eq(hexToField(mv.newNote.commitment), c, "under a fresh secret");
eq(hexToField(mv.newNote.nullifier), await noteNullifierPoseidon(99n, c), "with its nullifier");
eq(hexToField(mv.nullifier), old.nullifierField, "spending the old note");
eq(hexToField(mv.root), path.root, "at the old vault's root");
eq(asked.length, 1, "the escrow is read once");
eq([asked[0].nullifier, asked[0].asset, asked[0].amountIn, asked[0].commitment, asked[0].amountOut], [mv.nullifier, USDC, 1_000_000n, mv.newNote.commitment, 995_000n], "for exactly this move");
const call = decodeFunctionData({ abi: VAULT_MOVE_ROUTER_ABI, data: mv.call.data });
eq(call.functionName, "migrate", "a router migrate call");
const [spend, dep] = call.args;
eq([spend.root, spend.nullifier, spend.asset, spend.amount], [mv.root, mv.nullifier, USDC, 1_000_000n], "with the old note's spend");
eq([dep.commitment, dep.amount], [mv.newNote.commitment, 995_000n], "and the new note's deposit");
eq(mv.call.to, ROUTER, "to the router");
// the unshield proof names the move's escrow as its recipient: a copied proof can't fund another note
const pays = (to) => [hexToField(mv.root), hexToField(mv.nullifier), toField(BigInt(USDC)), 1_000_000n, BigInt(to)];
ok(await stub.verify("unshield", spend.proof, pays(mv.escrow)), "the unshield proof pays this move's escrow");
ok(!(await stub.verify("unshield", spend.proof, pays(ROUTER))), "not the router");
ok(await stub.verify("shield", dep.proof, [c, 995_000n, toField(BigInt(USDC))]), "the shield proof binds the new note");
const fresh = await buildVaultMove({ router: ROUTER, secretHex: old.secret, amount: 1_000_000n, asset: USDC, path, feeBps: 50, escrowFor, proveUnshield, proveShield });
ok(fresh.newNote.secret !== mv.newNote.secret && fresh.newNote.secret !== old.secret, "a fresh secret per move by default");
ok(fresh.escrow.toLowerCase() !== mv.escrow.toLowerCase(), "and its own escrow");
await assert.rejects(buildVaultMove({ router: ROUTER, secretHex: old.secret, amount: 0n, asset: USDC, path, feeBps: 50, escrowFor, proveUnshield, proveShield }), /nothing to move/); n++;
await assert.rejects(
  buildVaultMove({ router: ROUTER, secretHex: (await makeBoundNotePoseidon(1n, USDC)).secret, amount: 1_000_000n, asset: USDC, path, feeBps: 50, escrowFor, proveUnshield, proveShield }),
  /does not open/
); n++;
await assert.rejects(
  buildVaultMove({ router: ROUTER, secretHex: old.secret, amount: 1_000_000n, asset: USDC, path, feeBps: 50, escrowFor: async () => "0x0000000000000000000000000000000000000000", proveUnshield, proveShield }),
  /where this move pays/
); n++;

// --- finishing a move whose unshield landed alone: same new note, no old-note proof
const fin = await buildVaultMoveFinish({ router: ROUTER, nullifier: mv.nullifier, asset: USDC, amountIn: 1_000_000n, fresh: { secretHex: mv.newNote.secret, amount: 995_000n }, proveShield });
eq(fin.commitment.toLowerCase(), mv.newNote.commitment.toLowerCase(), "the finish makes the same new note");
const finCall = decodeFunctionData({ abi: VAULT_MOVE_ROUTER_ABI, data: fin.call.data });
const [fs, fd] = finCall.args;
eq([fs.proof, fs.nullifier, fs.asset, fs.amount], ["0x", mv.nullifier, USDC, 1_000_000n], "naming the same spend, with no proof (the router skips a spent note's unshield)");
eq([fd.commitment, fd.amount], [mv.newNote.commitment, 995_000n], "and the same deposit, so the same escrow");
ok(await stub.verify("shield", fd.proof, [c, 995_000n, toField(BigInt(USDC))]), "with a fresh shield proof of that note");

// --- the relay gets the move as flat fields, with both proofs
{
  let sent = null;
  let gzipped = false;
  const fakeFetch = async (_url, init) => {
    // a move carries two post-quantum proofs: long enough to go gzipped (postRelayBody)
    gzipped = init.headers["Content-Encoding"] === "gzip";
    sent = JSON.parse(gzipped ? gunzipSync(init.body).toString("utf8") : init.body);
    return new Response(JSON.stringify({ ok: true, hash: "0x" + "ab".repeat(32) }), { status: 200 });
  };
  const h = await relayVaultMove(8453, mv.call, { url: "http://relay.test", fetch: fakeFetch });
  eq(h, "0x" + "ab".repeat(32), "relayVaultMove returns the relay's hash");
  ok(gzipped, "sent gzipped");
  const [ms, md] = mv.call.args;
  eq(
    [sent.action, sent.chainId, sent.unshieldProof, sent.root, sent.nullifier, sent.asset, sent.amount, sent.newCommitment, sent.newAmount, sent.shieldProof],
    ["move", 8453, ms.proof, ms.root, ms.nullifier, ms.asset, ms.amount.toString(), md.commitment, md.amount.toString(), md.proof],
    "and posts action move with the spend and the deposit"
  );
}

// --- cash-out targets
PQ_VAULTS[8453] = { pool: NEW, deployBlock: 123, router: ROUTER };
ok(cashOutTargetProblem(NEW, { chainId: 8453, pool: OLD }), "a cash out to the new vault is refused");
ok(cashOutTargetProblem(ROUTER, { chainId: 8453, pool: OLD }), "and to its move router");
PQ_VAULTS[8453] = { pool: null, deployBlock: null, router: null };
eq(cashOutTargetProblem(NEW, { chainId: 8453, pool: OLD }), null, "an ordinary address is fine while no new vault exists");

console.log(`pq.selftest: ${n} checks passed`);
