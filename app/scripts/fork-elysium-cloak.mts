/**
 * CLOAK into the Elysium vault, end to end on a local anvil fork of Elysium
 * mainnet, before anything is queued for real:
 *
 *  1. the exact queueChange the controller sends through the owner guard
 *     (setDepositLimit(CLOAK, 10,000,000, 100,000,000)), from the controller;
 *  2. the 3-day notice passed on the fork, then executeChange with the same bytes;
 *  3. a real CLOAK holder approves the vault and deposits 100,000 CLOAK with a real
 *     shield proof on the ceremony's final keys: the vault takes exactly that much
 *     (no transfer tax), counts it in `deposited`, and holds the commitment;
 *  4. CLOAK leaving the vault (as a cash out does) arrives whole;
 *  5. a deposit over the per-deposit limit is refused.
 *
 * Nothing is broadcast to the real chain: anvil impersonates every account.
 *
 * Run from app/ (needs foundry's anvil): ../mcp/node_modules/.bin/tsx scripts/fork-elysium-cloak.mts
 */
import "./browser-shim.mts";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import * as snarkjs from "snarkjs";
import { createPublicClient, encodeFunctionData, formatUnits, http, parseAbi, parseUnits, toHex, type Address, type Hex, type PublicClient } from "viem";
import * as sdk from "@gloamtrade/sdk";

const PORT = 8795;
const url = `http://127.0.0.1:${PORT}`;
const VAULT: Address = "0x89d3042390204f57b8b4F8949D3c2203E4002164";
const GUARD: Address = "0x268D7CAd645282D1e77461b5B2dd997bd54eFAf5";
const CONTROLLER: Address = "0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8";
const CLOAK: Address = "0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877";
const HOLDER: Address = "0xEc56672BDD31Ad76183a8b1E74D19620E35421d9";
const RECEIVER: Address = "0x00000000000000000000000000000000c10a6e00";
const PER = parseUnits("10000000", 18);
const TOTAL = parseUnits("100000000", 18);

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error("FAIL:", m);
    process.exit(1);
  }
  checks++;
  console.log(`ok  ${m}`);
};

const anvil = spawn(`${homedir()}/.foundry/bin/anvil`, ["--fork-url", "https://rpc.elysium.kinetiq.xyz", "--port", String(PORT), "--timeout", "90000", "--retries", "12", "--silent"], { stdio: "ignore" });
process.on("exit", () => anvil.kill("SIGTERM"));
const client = createPublicClient({ transport: http(url, { timeout: 180_000 }) }) as PublicClient;
const raw = (method: string, params: unknown[] = []) => client.request({ method: method as never, params: params as never }) as Promise<unknown>;
for (let i = 0; ; i++) {
  try {
    await client.getChainId();
    break;
  } catch (e) {
    if (i > 90) throw e;
    await new Promise((r) => setTimeout(r, 1000));
  }
}
await raw("evm_mine");
for (const a of [CONTROLLER, HOLDER, VAULT]) {
  await raw("anvil_impersonateAccount", [a]);
  await raw("anvil_setBalance", [a, toHex(parseUnits("10", 18))]);
}

const vaultAbi = parseAbi([
  "function setDepositLimit(address asset, uint128 perDeposit, uint128 total)",
  "function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes proof) payable",
  "function depositLimit(address) view returns (uint128, uint128)",
  "function deposited(address) view returns (uint256)",
  "function commitmentSeen(bytes32) view returns (bool)",
  "error OverDepositLimit()",
]);
const guardAbi = parseAbi(["function queueChange(bytes call) returns (bytes32 id, uint256 eta)", "function executeChange(bytes call)"]);
const tokenAbi = parseAbi(["function approve(address,uint256) returns (bool)", "function transfer(address,uint256) returns (bool)", "function balanceOf(address) view returns (uint256)", "function symbol() view returns (string)"]);

async function tx(from: Address, to: Address, data: Hex) {
  const hash = (await raw("eth_sendTransaction", [{ from, to, data, gas: toHex(3_000_000n) }])) as Hex;
  await raw("evm_mine").catch(() => {});
  return client.waitForTransactionReceipt({ hash });
}
const bal = (who: Address) => client.readContract({ address: CLOAK, abi: tokenAbi, functionName: "balanceOf", args: [who] });
const fmt = (v: bigint) => Number(formatUnits(v, 18)).toLocaleString("en-US");

console.log(`Elysium fork at block ${(await client.getBlock()).number}, vault ${VAULT}, ${await client.readContract({ address: CLOAK, abi: tokenAbi, functionName: "symbol" })} ${CLOAK}`);

// 1-2. queue through the guard, the notice, execute
const call = encodeFunctionData({ abi: vaultAbi, functionName: "setDepositLimit", args: [CLOAK, PER, TOTAL] });
console.log(`queueChange(${call})`);
const queued = await tx(CONTROLLER, GUARD, encodeFunctionData({ abi: guardAbi, functionName: "queueChange", args: [call] }));
ok(queued.status === "success", "the controller queues setDepositLimit(CLOAK, 10,000,000, 100,000,000) through the guard");
const early = await tx(CONTROLLER, GUARD, encodeFunctionData({ abi: guardAbi, functionName: "executeChange", args: [call] }));
ok(early.status === "reverted", "it can't run before the 3-day notice is over");
await raw("evm_increaseTime", [3 * 24 * 3600 + 60]);
await raw("evm_mine");
const ran = await tx(CONTROLLER, GUARD, encodeFunctionData({ abi: guardAbi, functionName: "executeChange", args: [call] }));
const [per, total] = await client.readContract({ address: VAULT, abi: vaultAbi, functionName: "depositLimit", args: [CLOAK] });
ok(ran.status === "success" && per === PER && total === TOTAL, `after 3 days executeChange runs: ${fmt(per)} per deposit, ${fmt(total)} in total`);

// 3. a real deposit with a real proof
const amount = parseUnits("100000", 18);
const note = await sdk.makeBoundNotePoseidon(amount, CLOAK);
const vkey = JSON.parse(readFileSync("public/circuits/final/shield_vkey.json", "utf8"));
const proved = await sdk.proveGroth16(
  { commitment: note.commitmentField.toString(), amount: amount.toString(), asset: BigInt(CLOAK).toString(), secret: note.secretField.toString() },
  "public/circuits/shield.wasm",
  "public/circuits/final/shield_final.zkey"
);
ok(await snarkjs.groth16.verify(vkey, proved.publicSignals, proved.proof), "a shield proof for 100,000 CLOAK on the ceremony's final keys");
const vaultBefore = await bal(VAULT);
const depositedBefore = await client.readContract({ address: VAULT, abi: vaultAbi, functionName: "deposited", args: [CLOAK] });
ok((await tx(HOLDER, CLOAK, encodeFunctionData({ abi: tokenAbi, functionName: "approve", args: [VAULT, amount] }))).status === "success", "a real holder approves the vault for exactly the deposit");
const dep = await tx(HOLDER, VAULT, encodeFunctionData({ abi: vaultAbi, functionName: "shieldBound", args: [CLOAK, amount, note.commitment, proved.proofBytes] }));
ok(dep.status === "success", `the deposit lands (${dep.gasUsed} gas, under the app's fixed 1,900,000)`);
ok(dep.gasUsed < 1_900_000n, "inside the fixed gas limit the app sends on Elysium");
ok((await bal(VAULT)) - vaultBefore === amount, "the vault received exactly 100,000 CLOAK: no tax on a plain transfer");
ok((await client.readContract({ address: VAULT, abi: vaultAbi, functionName: "deposited", args: [CLOAK] })) - depositedBefore === amount, "deposited(CLOAK) counts it");
ok(await client.readContract({ address: VAULT, abi: vaultAbi, functionName: "commitmentSeen", args: [note.commitment] }), "the vault holds the note's commitment");

// 4. leaving the vault arrives whole
const out = parseUnits("1234.5", 18);
const sent = await tx(VAULT, CLOAK, encodeFunctionData({ abi: tokenAbi, functionName: "transfer", args: [RECEIVER, out] }));
ok(sent.status === "success" && (await bal(RECEIVER)) === out, "CLOAK sent out of the vault (as a cash out pays) arrives whole");

// 5. over the limit
const big = PER + 1n;
const note2 = await sdk.makeBoundNotePoseidon(big, CLOAK);
const proved2 = await sdk.proveGroth16(
  { commitment: note2.commitmentField.toString(), amount: big.toString(), asset: BigInt(CLOAK).toString(), secret: note2.secretField.toString() },
  "public/circuits/shield.wasm",
  "public/circuits/final/shield_final.zkey"
);
await tx(HOLDER, CLOAK, encodeFunctionData({ abi: tokenAbi, functionName: "approve", args: [VAULT, big] }));
const over = await tx(HOLDER, VAULT, encodeFunctionData({ abi: vaultAbi, functionName: "shieldBound", args: [CLOAK, big, note2.commitment, proved2.proofBytes] }));
ok(over.status === "reverted", "a deposit one unit over 10,000,000 CLOAK is refused");

console.log(`fork-elysium-cloak: ${checks} checks passed`);
process.exit(0);
