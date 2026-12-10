/**
 * The proof-system switch per vault (lib/pqVaults), with NEXT_PUBLIC_PQ_VAULTS on
 * and new vaults for Robinhood Chain mainnet and testnet from the development
 * table (NEXT_PUBLIC_PQ_VAULTS_DEV; the SDK's own table fills in per deploy):
 *  - withPqVault: off, or no new vault, leaves a network as it was (Groth16, no old
 *    vault); on, its pool IS the new vault, the old one kept with its deploy block
 *  - the development table is never read in a production build
 *  - the network list follows it: only the moved chains change
 *  - proofSystemFor by address, movedToPq, oldVaultNetwork
 *  - deposits reopen on a moved mainnet only; the hosted MCP plans a deposit into the new
 *    vault there and still refuses a mainnet that has not moved
 *  - new swaps and private name claims are off on a moved chain; refunds by address still find their router
 *  - fixed-gas chains add the post-quantum check's gas on a moved chain
 *  - the prover picks the proof system from the network, or from what it is told
 * Run: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-pq-vaults.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Address } from "viem";

const NEW_MAIN = "0x7777777777777777777777777777777777777777" as Address;
const ROUTER_MAIN = "0x8888888888888888888888888888888888888888" as Address;
const NEW_TEST = "0x6666666666666666666666666666666666666666" as Address;
const ROUTER_TEST = "0x5555555555555555555555555555555555555555" as Address;
delete process.env.NEXT_PUBLIC_DEPOSITS_OPEN;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
process.env.NEXT_PUBLIC_PQ_VAULTS_DEV = JSON.stringify({
  "4663": { pool: NEW_MAIN, deployBlock: 1234, router: ROUTER_MAIN },
  "46630": { pool: NEW_TEST, deployBlock: 99, router: ROUTER_TEST },
});

const pq = await import("../src/lib/pqVaults");
const nets = await import("../src/lib/networks");
const { depositsPaused, DEPOSITS_PAUSED_MESSAGE } = await import("../src/lib/depositsPause");
const { callTool } = await import("../src/lib/mcpRemote/tools");
const { vaultSwapRouter, swapRouterFor } = await import("../src/lib/vaultSwap");
const { gasFor } = await import("../src/lib/shield");
const { proofSystemNow } = await import("../src/lib/proveClient");
const { PQ_VAULTS, isPqOnlyChain } = await import("@gloamtrade/sdk");

let n = 0;
const ok = (c: unknown, m: string) => {
  assert.ok(c, m);
  n++;
};
const eq = <T,>(a: T, b: T, m: string) => {
  assert.deepEqual(a, b, m);
  n++;
};

// ------------------------------------------------------------------ withPqVault
const OLD = "0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194" as Address;
const base = { chainId: 4663, pool: OLD, deployBlock: 100n, testnet: false };
{
  const off = pq.withPqVault(base, false);
  eq([off.pool, off.proofSystem, off.legacyVault, off.moveRouter], [OLD, "groth16", null, null], "switch off: the network is as it was");
  const on = pq.withPqVault(base, true);
  eq([on.pool, on.deployBlock, on.proofSystem, on.moveRouter], [NEW_MAIN, 1234n, "pq", ROUTER_MAIN], "switch on: the pool is the new vault");
  eq(on.legacyVault, { pool: OLD, deployBlock: 100n, proofSystem: "groth16" }, "and the old vault is kept, with its deploy block");
  const none = pq.withPqVault({ ...base, chainId: 11155111 }, true);
  eq([none.pool, none.proofSystem, none.legacyVault], [OLD, "groth16", null], "a chain with no new vault filled in stays on Groth16");
  const same = pq.withPqVault({ ...base, pool: NEW_MAIN }, true);
  eq([same.proofSystem, same.legacyVault], ["groth16", null], "a network already pointed at the new vault is not moved twice");
  const noPool = pq.withPqVault({ ...base, pool: null, deployBlock: null }, true);
  eq([noPool.pool, noPool.legacyVault], [null, null], "a network with no vault gets none");
  const old = pq.oldVaultNetwork(on)!;
  eq([old.pool, old.deployBlock, old.proofSystem, old.legacyVault, old.moveRouter], [OLD, 100n, "groth16", null, null], "oldVaultNetwork points back at the old vault");
  eq(pq.oldVaultNetwork(off), null, "and is null for a network that has not moved");
  eq(pq.proofSystemFor(on), "pq", "the new vault proves post-quantum");
  eq(pq.proofSystemFor(on, OLD.toLowerCase()), "groth16", "the old one Groth16, by address");
  eq(pq.proofSystemFor(on, "0x1111111111111111111111111111111111111111"), "groth16", "anything else Groth16");
  ok(
    Object.entries(PQ_VAULTS).every(([id, v]) =>
      isPqOnlyChain(Number(id))
        ? v.router === null && (v.pool === null) === (v.deployBlock === null)
        : (v.pool === null && v.router === null) || (v.pool !== null && v.router !== null && v.deployBlock !== null)
    ),
    "each row of the SDK's own table is empty until its deploy, then whole (vault, block, router); a chain born post-quantum (Arc) never has a router",
  );
  const deployed = PQ_VAULTS[4663];
  ok(deployed.pool !== null && deployed.pool.toLowerCase() !== NEW_MAIN.toLowerCase(), "Robinhood Chain mainnet's deployed vault is in the SDK (the development table stands over it below)");
  ok(PQ_VAULTS[46630].pool === null, "Robinhood Chain testnet is in the development table only");
  const env = process.env as Record<string, string | undefined>;
  const was = env.NODE_ENV;
  env.NODE_ENV = "production";
  const prod = pq.withPqVault(base, true);
  eq([prod.pool?.toLowerCase(), prod.proofSystem], [deployed.pool!.toLowerCase(), "pq"], "a production build uses the SDK's deployed vault, never the development table's");
  eq(pq.movedToPq(46630), false, "a chain only in the development table never moves in production");
  eq(pq.movedToPq(4663), true, "a chain with its deployed vault in the SDK does");
  env.NODE_ENV = was;
  eq(pq.movedToPq(46630), true, "outside production the development table counts");
  eq(pq.movedToPq(4663, false), false, "and the switch off wins");
}

// ------------------------------------------------------------------ the network list
const all = nets.NETWORK_KEYS.map((k) => nets.getNetwork(k));
const moved = all.filter((x) => x.legacyVault);
eq(
  moved.map((x) => x.key).sort(),
  ["base", "base-mainnet", "elysium-mainnet", "ethereum-mainnet", "robinhood", "robinhood-mainnet", "tempo-mainnet"],
  "only the chains with a new vault moved (the mainnets and Base Sepolia deployed, Robinhood Chain testnet from the development table; BNB Chain is off in this run)"
);
const baseSepolia = nets.getNetwork("base");
eq([baseSepolia.pool?.toLowerCase(), baseSepolia.proofSystem, baseSepolia.moveRouter?.toLowerCase()], ["0xe5449fdd96072c44fca678bcc5cc3733ba4a8e7c", "pq", "0x0d717ffed340fec88c3db612c49c830ae9c974ab"], "Base Sepolia's pool is its deployed new vault");
const rh = nets.getNetwork("robinhood-mainnet");
eq([rh.pool, rh.proofSystem, rh.moveRouter], [NEW_MAIN, "pq", ROUTER_MAIN], "Robinhood Chain's pool is its new vault");
ok(all.filter((x) => !x.legacyVault).every((x) => x.proofSystem === "groth16" && x.moveRouter === null), "every other network is on Groth16, unchanged");

// ------------------------------------------------------------------ deposits
const mainnets = all.filter((x) => !x.testnet);
eq(depositsPaused(rh), false, "deposits reopen on the moved mainnet");
ok(mainnets.every((x) => depositsPaused(x) === !x.legacyVault), "a mainnet takes deposits again exactly when it has moved");
eq(depositsPaused({ testnet: false, proofSystem: "groth16" }), true, "a mainnet still on its old vault stays paused");
const ctx = { origin: "https://www.gloam.trade", ip: "127.0.0.1" };
const tool = async (name: string, args: Record<string, unknown>) => {
  const r = await callTool(name, args, ctx);
  return { isError: Boolean(r.isError), text: (r.content[0] as { text: string }).text };
};
const plan = await tool("gloam_plan_deposit", { network: "robinhood-mainnet", asset: "USDG" });
eq(plan.isError, false, "the hosted MCP plans a deposit on the moved mainnet");
const planned = JSON.parse(plan.text) as { vault: string; proofSystem: string; steps: string[] };
eq([planned.vault, planned.proofSystem], [NEW_MAIN, "pq"], "into the new vault, post-quantum");
ok(planned.steps.some((s) => s.includes("post-quantum zero-knowledge proof")), "and the steps say the proof is post-quantum");
const eth = nets.getNetwork("ethereum-mainnet");
const ethPlan = JSON.parse((await tool("gloam_plan_deposit", { network: "ethereum-mainnet", asset: "USDC" })).text) as { vault: string; proofSystem: string };
eq([ethPlan.vault.toLowerCase(), ethPlan.proofSystem], [eth.pool!.toLowerCase(), "pq"], "Ethereum plans into its own new vault too");
const other = mainnets.find((x) => !x.legacyVault);
if (other) {
  const refused = await tool("gloam_plan_deposit", { network: other.key });
  ok(refused.isError && refused.text.includes(DEPOSITS_PAUSED_MESSAGE), "a mainnet that has not moved still gets no plan");
}
const listed = JSON.parse((await tool("gloam_networks", { network: "robinhood-mainnet" })).text) as {
  networks?: { network: string; pool: string; proofSystem: string; oldVault?: { pool: string }; moveRouter?: string }[];
} & { pool?: string; proofSystem?: string; oldVault?: { pool: string }; moveRouter?: string };
const row = listed.networks ? listed.networks.find((x) => x.network === "robinhood-mainnet")! : listed;
eq([row.pool, row.proofSystem, row.oldVault?.pool, row.moveRouter], [NEW_MAIN, "pq", rh.legacyVault!.pool, ROUTER_MAIN], "gloam_networks names the new vault, the old one and the router");
const bring = readFileSync(new URL("../src/app/api/bridge/private/route.ts", import.meta.url), "utf8");
ok(/if \(depositsPaused\(network\)\) return fail\(409, DEPOSITS_PAUSED_MESSAGE\);/.test(bring), "the bring-in API follows the same rule (the network carries its proof system)");
const shield = readFileSync(new URL("../src/components/app/ShieldView.tsx", import.meta.url), "utf8");
ok(/const paused = !demo && depositsPaused\(network\);/.test(shield), "and so does Add funds");

// ------------------------------------------------------------------ swaps, names, gas, prover
eq(vaultSwapRouter(4663), null, "no new swaps on the moved chain");
eq(swapRouterFor(4663), null, "nor a router to start one");
ok(vaultSwapRouter(42431) !== null || swapRouterFor(42431) === null, "a chain that has not moved keeps its swaps as they were");
const nameRun = readFileSync(new URL("../src/lib/nameClaimRun.ts", import.meta.url), "utf8");
ok(/if \(movedToPq\(NAME_CLAIM_CHAIN_ID\)\) throw new Error\("Private name claims are paused while balances move to the new vault\."\);/.test(nameRun), "private name claims stop on a moved chain");
eq(gasFor(4663, 1_000_000n), 1_000_000n + pq.PQ_VERIFY_GAS, "a fixed-gas moved chain adds the post-quantum check");
ok(gasFor(4663, 2_400_000n)! >= 17_634_739n, "room for a whole post-quantum private send at the most any verifier so far needed on a fork (17.6M; 10.2M now)");
eq(gasFor(4663, 20_000_000n), 32_000_000n, "never above the chain's per-transaction cap");
eq(gasFor(8453, 1_000_000n), undefined, "a chain the wallet estimates stays estimated");
eq(proofSystemNow({ system: "pq" }), "pq", "the prover proves post-quantum when told");
eq(proofSystemNow({ system: "groth16" }), "groth16", "and Groth16 when told (old-vault notes)");
const prove = readFileSync(new URL("../src/lib/proveClient.ts", import.meta.url), "utf8");
for (const fn of ["proveUnshieldInBrowser", "proveTransferInBrowser", "proveShieldInBrowser"]) {
  ok(new RegExp(`export async function ${fn}\\([\\s\\S]{0,200}if \\(proofSystemNow\\(opts\\) === "pq"\\) return pq\\(`).test(prove), `${fn} switches on the proof system`);
}
const mv = readFileSync(new URL("../src/lib/vaultMoveApp.ts", import.meta.url), "utf8");
ok(/proveUnshield: \(input\) => proveUnshieldInBrowser\(input, \{ system: "groth16" \}\)/.test(mv), "a move proves the old note with Groth16");
ok(/proveShield: \(input\) => proveShieldInBrowser\(input, \{ system: "pq" \}\)/.test(mv), "and the new note post-quantum");

console.log(`pq vaults: ${n} passed`);
process.exit(0);
