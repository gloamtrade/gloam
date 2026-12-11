/**
 * Self-test: the client-side speedups in the money flows, and that each kept its
 * checks.
 *  - receipt waits look again at the chain's pace (lib/receiptPoll): every 250 ms
 *    on the chains with sub-second blocks, every 2 s on Ethereum and Sepolia (as
 *    their clients already poll), every second elsewhere; every wait in the flows uses it
 *  - the progress lines (lib/progressCopy): step counts, and no "10 to 30 seconds"
 *    for a post-quantum proof
 *  - a split returns the path it read as the part landed, and the next step proves
 *    against it instead of reading the tree again (every root stays valid on chain)
 *  - a swap: its reads run together, its proofs while the router's escrow answer
 *    comes back, and that answer still gates saving and sending
 *  - a landed note's leaf index is looked up after the flow shows done (a spend
 *    reads the tree itself while it is missing)
 * No network: pure functions and the app's own source.
 * Run from app/: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-flow-speed.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "./browser-shim.mts";

const { FAST_RECEIPT_CHAINS, receiptPollMs } = await import("../src/lib/receiptPoll");
const { BLOCK_POLL_MS } = await import("../src/lib/readTransport");
const { provingLine, stepStatus, withStep } = await import("../src/lib/progressCopy");
const { NETWORK_KEYS, getNetwork } = await import("../src/lib/networks");

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok  ${name}`);
}

const SRC = new URL("../src/", import.meta.url);
const src = (p: string) => readFileSync(new URL(p, SRC), "utf8");
/** The text of `from` up to `to`, in one file. */
function between(text: string, from: string, to: string): string {
  const a = text.indexOf(from);
  assert.ok(a >= 0, `found: ${from}`);
  const b = text.indexOf(to, a + from.length);
  assert.ok(b > a, `found after it: ${to}`);
  return text.slice(a, b);
}

// ---------------------------------------------------------------- receipt polling
test("receipts: 250 ms on the fast chains, 2 s on Ethereum and Sepolia, 1 s for any other", () => {
  for (const id of [4663, 46630, 99901, 99801, 8453, 84532, 4217, 42431, 56, 5042]) {
    assert.equal(receiptPollMs(id), 250, `chain ${id}`);
  }
  assert.equal(receiptPollMs(1), 2_000);
  assert.equal(receiptPollMs(11155111), 2_000);
  assert.equal(receiptPollMs(1), BLOCK_POLL_MS[1], "the same pace as Ethereum's own client");
  assert.equal(receiptPollMs(137), 1_000, "a chain Gloam does not run on");
  assert.equal(receiptPollMs(undefined), 1_000);
  assert.equal(receiptPollMs(null), 1_000);
  for (const id of Object.keys(BLOCK_POLL_MS)) assert.ok(!FAST_RECEIPT_CHAINS.has(Number(id)), "a 12 s chain is never polled as a fast one");
});

test("every network Gloam runs on has its pace set, none left to the default", () => {
  for (const key of NETWORK_KEYS) {
    const { chainId } = getNetwork(key);
    assert.ok(FAST_RECEIPT_CHAINS.has(chainId) || BLOCK_POLL_MS[chainId], `${key} (${chainId})`);
  }
});

test("every receipt wait in the flows uses it", () => {
  const relay = src("lib/relay/client.ts");
  assert.match(relay, /waitForTransactionReceipt\(\{ hash, timeout: timeoutMs, pollingInterval: receiptPollMs\(client\.chain\?\.id\) \}\)/);
  assert.doesNotMatch(relay, /pollingInterval: 1_000/, "no fixed 1 s left");
  assert.match(relay, /export async function waitForTx[\s\S]{0,300}return \(await waitForReceipt\(hash, timeoutMs, client\)\)\.status;/, "waitForTx is the same wait");
  assert.match(src("lib/demo.ts"), /useWaitForTransactionReceipt\(\{[^}]*pollingInterval: receiptPollMs\(q\.chainId\)/);
  assert.match(src("lib/stagedWallet.ts"), /waitForTransactionReceipt\(\{ hash, pollingInterval: receiptPollMs\(chainId\) \}\)/);
  // money brought in through Relay: the wallet's approval and deposit
  assert.match(src("lib/relayWalletPay.ts"), /waitForTransactionReceipt\(config, \{ hash, chainId: chainId as GloamChainId, pollingInterval: receiptPollMs\(chainId\) \}\)/);
  const bridge = src("components/app/BridgeIn.tsx");
  assert.equal((bridge.match(/waitForTransactionReceipt\(config, \{[^}]*pollingInterval: receiptPollMs\(chainId\) \}\)/g) ?? []).length, 2);
  assert.doesNotMatch(bridge, /waitForTransactionReceipt\(config, \{ hash(: sent)?, chainId \}\)/);
  // the timeout is the caller's, as before: only how soon a receipt is seen changed
  assert.match(relay, /timeoutMs = 120_000/);
});

test("a claim's wait returns the receipt's logs, so the vault's own event settles it without another read", () => {
  const claim = src("lib/claimSweep.ts");
  const env = between(claim, "waitForReceipt: async (hash) => {", "},");
  assert.match(env, /return waitForReceipt\(hash, undefined, client\);/);
});

// ---------------------------------------------------------------- copy
test("step counts and honest proof times", () => {
  assert.equal(withStep("Setting the amount aside privately…", 1, 2), "Step 1 of 2: setting the amount aside privately…");
  assert.equal(withStep("Swapping through the Gloam relay…", 2, 2), "Step 2 of 2: swapping through the Gloam relay…");
  assert.equal(withStep("Proving privately…", 1, 1), "Proving privately…", "one step: no count");
  const seen: string[] = [];
  stepStatus((s) => seen.push(s), 2, 2)("Waiting for the swap to land…");
  assert.deepEqual(seen, ["Step 2 of 2: waiting for the swap to land…"]);
  assert.equal(provingLine("Proving privately", "pq"), "Proving privately…");
  assert.equal(provingLine("Proving privately", "groth16"), "Proving privately, this takes 10 to 30 seconds…");
  assert.equal(provingLine("Proving privately", undefined), "Proving privately, this takes 10 to 30 seconds…");
  for (const line of [withStep("Confirm the move in your wallet…", 1, 2), provingLine("x", "pq"), provingLine("x", "groth16")]) {
    assert.doesNotMatch(line, /—|happy to/, "no em dash, no stock phrases");
  }
});

test("no flow promises 10 to 30 seconds for a post-quantum proof", () => {
  for (const f of ["lib/cashOutSplit.ts", "lib/vaultSwapRun.ts", "lib/montraRun.ts", "lib/nameClaimRun.ts", "lib/partnerFeeClient.ts", "components/app/MoveView.tsx", "components/app/AgentTopUpsView.tsx"]) {
    assert.doesNotMatch(src(f), /setStatus\("[^"]*10 to 30 seconds|onStatus\("[^"]*10 to 30 seconds/, f);
  }
});

// ---------------------------------------------------------------- split
const split = src("lib/cashOutSplit.ts");
test("a split reads both new paths in one go and returns the part's", () => {
  const landed = between(split, 'throw new Error(SPLIT_REVERTED);', "\n}\n");
  assert.match(landed, /await Promise\.all\(\[\s*freshPath\(part\.commitment, net\),\s*change \? freshPath\(change\.commitment, net\)/);
  assert.match(landed, /if \(!fresh\) throw new Error\(SPLIT_NO_PATH\);/, "no path: still refused");
  assert.match(landed, /partPath: fresh\.path/);
  assert.doesNotMatch(split, /setTimeout\(r, 1_250\)/, "no fixed wait after the receipt: freshPath waits for a node behind");
  // still: the receipt decides, a revert is never called nothing moved
  assert.match(split, /outcome = await waitForTx\(hash, undefined, client\);/);
  assert.match(split, /if \(outcome === "reverted"\) \{[\s\S]{0,400}throw new Error\(SPLIT_REVERTED\);/);
});

test("the step after a split proves against the split's path", () => {
  const move = src("components/app/MoveView.tsx");
  const cashOut = between(move, "const split = await splitNote({", "} else {");
  assert.match(cashOut, /path = split\.partPath;/);
  assert.doesNotMatch(cashOut, /freshPath\(target\.commitment/, "not read again");
  for (const f of ["lib/montraRun.ts", "lib/nameClaimRun.ts"]) {
    assert.match(src(f), /const at = splitPath \? \{ path: splitPath \} : await freshPath\(target\.commitment, network\);/, f);
  }
});

// ---------------------------------------------------------------- swap
const swap = src("lib/vaultSwapRun.ts");
const run = between(swap, "export async function runVaultSwap(", "\n}\n");
test("a swap: reads together, proofs while the escrow answer comes back, and that answer gates saving and sending", () => {
  assert.match(run, /splitPath \? Promise\.resolve\(splitPath\) : args\.pathFor\(target\)/, "the split's path, or one read");
  assert.match(run, /const \[back, plan, deadline, path\] = await Promise\.all\(\[/);
  assert.match(run, /if \(!pqRouter\) await backing;/, "an old router's refund proof still comes before the price");
  const checks = run.indexOf("routerSays.toLowerCase() !== escrow.toLowerCase()");
  const gate = run.indexOf("await Promise.all([checked, proving]);");
  const save = run.indexOf("await saveLocalNote(outNote);");
  const send = run.indexOf("const hash = await sendVaultSwap(");
  assert.ok(checks > 0 && gate > checks && save > gate && send > save, "check, then save, then send");
  assert.match(run, /to: escrow,/, "the unshield names the escrow worked out here");
  assert.match(run, /deposit: \{ proof: outProof, commitment: outNote\.commitment/);
  // the unshield's own checks stay
  assert.match(run, /if \(!w\.checks\.commitmentMatches\) throw/);
  assert.match(run, /fieldToBytes32\(w\.publicInputs\.nullifier\)\.toLowerCase\(\) !== nullifier\.toLowerCase\(\)/);
});

test("a landed swap counts at once; its leaf index follows", () => {
  const end = run.slice(run.indexOf("const refunded = !outSeen;"));
  assert.match(end, /updateLocalNote\(landed\.id, \{ status: "open", sweepPending: false, txHash: hash \}\);/);
  assert.match(end, /void freshPath\(landed\.commitment, network\)/);
  assert.doesNotMatch(end, /await freshPath/);
  // which note landed is still read from the vault, both pending when it can't be
  assert.match(run, /if \(!outSeen && !refundSeen\) throw/);
});

test("a private send: the change counts once the payment landed, its leaf index follows", () => {
  const move = src("components/app/MoveView.tsx");
  const confirm = between(move, "if (pendingChange.current) {\n        const change: LocalNote", "refreshNotes();\n      void refreshTree();");
  assert.match(confirm, /const saved = saveLocalNote\(change\);/);
  assert.match(confirm, /void Promise\.all\(\[saved, syncShieldTree\(/);
  assert.doesNotMatch(confirm, /await syncShieldTree/);
});

console.log(`\n${passed} flow-speed checks passed`);
process.exit(0);
