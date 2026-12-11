/**
 * Self-test: Arc everywhere Gloam lists its chains, and nowhere while it is off.
 *
 * Three runs of this file (the last two as child processes):
 *
 *  - unset (no NEXT_PUBLIC_ARC_* at all, as a preview build or a missing
 *    variable leaves it) and "0": Arc is off. No network, chain list, count,
 *    contract list, CSP entry, token list, bridge or cash-out route, relay
 *    network, Glim fact or remote MCP text names it, and the copy counts the
 *    mainnets as before. The flag's words are checked: only "1", "true", "on"
 *    and "yes" turn it on. A flag with no pool stays off too.
 *  - on (flag "1", its pool, deploy block and live-since date from
 *    NEXT_PUBLIC_ARC_*): Arc is the last mainnet in every list and count, gas
 *    in USDC (18 decimals natively), the vault's USDC through its 6-decimal
 *    ERC-20 only, native USDC never shieldable, a cash out able to leave from
 *    Arc and land on Arc, bring money over landing as USDC on Arc, /verify
 *    naming VaultOwnerGuardArc, the Safe and its own deployer, Glim and the
 *    remote MCP naming it (public RPC only), and no private swaps there.
 *
 * Arc is born post-quantum, in every run: its network proves post-quantum
 * whatever NEXT_PUBLIC_PQ_VAULTS says, with no old vault and no move router; the
 * SDK's PQ_VAULTS row for 5042 is the SDK's own pool with no router; the plan
 * (contracts/deployments/pq-plan.json, arc-mainnet) names no old vault and lists
 * USDC through its ERC-20 alone, never address(0); a deposit takes the
 * post-quantum check's gas, an approve does not; and a proof too large for one
 * transaction goes in parts of at most 131,072 bytes, two a transaction.
 *
 * Every run also reads the source: a file under src/ that writes Arc as a
 * Gloam network outside a comment must be gated (it imports lib/arc, names
 * NETWORK_KEYS or an ARC_* value, or keys off family "arc"). A new ungated
 * line of Arc copy fails here.
 *
 * /verify's planned addresses for Arc (lib/contractDirectory BORN_GUARDED)
 * must match contracts/deployments/arc-mainnet.json, the plan before the deploy
 * and the read-back after it.
 *
 * Placeholder values reach no host: fetch fails the run if anything tries,
 * except with XCHAIN_LIVE=1, which asks Relay's /quote/v3 for live strict
 * quotes into and out of Arc through the app's own request and reader (no
 * funds move). v3 takes no call without a key: that run reads RELAY_API_KEY
 * from the environment, sends it as x-api-key and never prints it.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-arc-everywhere.mts
 *                 XCHAIN_LIVE=1 ../mcp/node_modules/.bin/tsx scripts/selftest-arc-everywhere.mts
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeFunctionData } from "viem";

const MODE = process.env.GLOAM_SELFTEST_ARC_EVERYWHERE ?? "unset";
const LIVE = process.env.XCHAIN_LIVE === "1";
/** Is the pool written into the SDK file yet (arc-mainnet-after-deploy.sh)? The CSP reads the same file. */
const SDK_POOL_IN = /^\s*pool:\s*"0x[0-9a-fA-F]{40}",\s*$/m.test(readFileSync(new URL("../../packages/sdk/src/arc.ts", import.meta.url), "utf8"));
const CHAIN_ID = 5042;
// The planned post-quantum vault (nonce 22) and its guard (nonce 27): contracts/deployments/arc-mainnet.json
const POOL = "0xe4AC8ed1B6B0B6a7e74D2182A9B658A771C81210";
const USDC = "0x3600000000000000000000000000000000000000";
const SAFE = "0x8E74b2b85b40f36771f92392b42BBaeacDC75507";
const GUARD = "0xEA326913e4CC1ff1C1d61e766Cc28853d4ecaC14";
const ZERO = "0x0000000000000000000000000000000000000000";
const PUBLIC_RPC = "https://rpc.mainnet.arc.io";

for (const k of Object.keys(process.env)) if (k.startsWith("NEXT_PUBLIC_ARC_")) delete process.env[k];
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
if (MODE === "zero") process.env.NEXT_PUBLIC_ARC_ENABLED = "0";
if (MODE === "flag-only") process.env.NEXT_PUBLIC_ARC_ENABLED = "1";
if (MODE === "on") {
  Object.assign(process.env, {
    NEXT_PUBLIC_ARC_ENABLED: "1",
    NEXT_PUBLIC_ARC_POOL: POOL,
    NEXT_PUBLIC_ARC_DEPLOY_BLOCK: "40000000",
    NEXT_PUBLIC_ARC_LIVE_SINCE: "9 December 2026",
  });
}
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: unknown) => {
  throw new Error(`selftest-arc-everywhere: no network calls allowed (${String(url)})`);
}) as typeof fetch;

const APP = fileURLToPath(new URL("..", import.meta.url));

let checks = 0;
const ok = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  checks++;
};

// ---------------------------------------------------------------- the source: Arc copy is gated

/** Files that may name Arc with no gate of their own, and why that is fine. */
const ALLOWED: Record<string, string> = {
  "src/lib/networks.ts": "the network entry; listed only through NETWORK_KEYS (hasPool)",
  "src/lib/arc.ts": "the switch itself",
  // Arc as a chain that launched in 2026, market context long before any vault there
  "src/app/whitepaper/page.tsx": "names Arc's own launch date, not a Gloam network",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

/** The text with comments taken out, roughly: enough to tell copy from notes. */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/** Arc named as a chain in copy: "Arc", "on Arc", "Arc mainnet", but not "Archive", "search" or "arcade". */
const ARC_WORD = /(?<![\w-])Arc(?![\w-])/;
const GATE = /from "(?:@\/lib\/|\.\.?\/)arc"|NETWORK_KEYS|family === "arc"|\bARC(?:_[A-Z_]+)?\b|arcFacts/;
const ungated: string[] = [];
for (const file of walk(join(APP, "src"))) {
  const rel = file.slice(APP.length).replace(/^\/+/, "");
  const body = code(readFileSync(file, "utf8"));
  if (!ARC_WORD.test(body)) continue;
  if (ALLOWED[rel]) continue;
  if (!GATE.test(body)) ungated.push(rel);
}
ok(ungated.length === 0, `Arc copy with no gate: ${ungated.join(", ")}`);

// /verify's planned addresses match the deployments record, before and after the deploy.
const { BORN_GUARDED } = await import("../src/lib/contractDirectory");
const record = JSON.parse(readFileSync(join(APP, "../contracts/deployments/arc-mainnet.json"), "utf8"));
const planned = BORN_GUARDED["arc-mainnet"]!;
const same = (a: string | undefined, b: string | undefined) => Boolean(a && b) && a!.toLowerCase() === b!.toLowerCase();
if (record.contracts?.ShieldPoolPayments) {
  ok(same(planned.deployer, record.deployer), "BORN_GUARDED[arc-mainnet].deployer = the deploy's");
  ok(same(planned.poseidon, record.contracts.PoseidonT3), "BORN_GUARDED[arc-mainnet].poseidon = the deploy's PoseidonT3");
  ok(same(planned.guard, record.contracts.VaultOwnerGuardArc), "BORN_GUARDED[arc-mainnet].guard = the deploy's VaultOwnerGuardArc");
  ok(same(planned.controller, record.guard?.controller) || same(planned.controller, record.guard?.pendingController), "BORN_GUARDED[arc-mainnet].controller = the guard's controller");
} else {
  ok(record.proofSystem === "pq", "the plan is the post-quantum vault");
  ok(same(record.plan.ShieldPoolPayments, POOL), "the planned vault is the one this test uses");
  ok(same(planned.deployer, record.plan.deployer), "BORN_GUARDED[arc-mainnet].deployer = the plan's");
  ok(same(planned.poseidon, record.plan.PoseidonT3), "BORN_GUARDED[arc-mainnet].poseidon = the plan's PoseidonT3");
  ok(same(planned.guard, record.plan.VaultOwnerGuardArc) && same(planned.guard, GUARD), "BORN_GUARDED[arc-mainnet].guard = the plan's VaultOwnerGuardArc");
  ok(same(planned.controller, record.plan.guardController) && same(planned.controller, SAFE), "BORN_GUARDED[arc-mainnet].controller = the Safe");
}

// The post-quantum plan the deploy reads (contracts/deployments/pq-plan.json): no old vault, USDC alone, never address(0).
const pqPlan = JSON.parse(readFileSync(join(APP, "../contracts/deployments/pq-plan.json"), "utf8")).networks["arc-mainnet"];
ok(pqPlan && pqPlan.chainId === CHAIN_ID && !pqPlan.testnet, "pq-plan.json has arc-mainnet, chain 5042");
ok(pqPlan.oldVaultKind === "none" && pqPlan.oldVault === ZERO, "Arc's plan names no old vault: born post-quantum, no move router");
ok(pqPlan.assets.length === 1 && pqPlan.assets[0].address.toLowerCase() === USDC && pqPlan.assets[0].decimals === 6, "the plan lists USDC through its ERC-20, 6 decimals, alone");
ok(!pqPlan.assets.some((a: { address: string }) => a.address === ZERO) && pqPlan.allowNative === false, "the plan never lists address(0)");
ok(same(pqPlan.controller, SAFE) && pqPlan.withdrawFeeBps === 50 && same(pqPlan.poseidon2, record.plan?.PoseidonT3 ?? record.contracts?.PoseidonT3), "the Safe runs the guard, 0.5% fee, the deployer's PoseidonT3");
if (!record.contracts?.ShieldPoolPayments) ok(same(pqPlan.plan.ShieldPoolPayments, POOL) && same(pqPlan.plan.VaultOwnerGuardArc, GUARD), "pq-plan.json and arc-mainnet.json plan the same vault and guard");

// ---------------------------------------------------------------- the lists

const arc = await import("../src/lib/arc");
const nets = await import("../src/lib/networks");
const mainnet = await import("../src/lib/mainnet");
const tokens = await import("../src/lib/tokens");
const { chainLogoSrc } = await import("../src/lib/chainLogo");
const { contractDirectory, vaultChecks, chainRows } = await import("../src/lib/contractDirectory");
const { CSP_CONNECT_SOURCES, arcConnectSources } = await import("../csp.config.mjs");
const { knowledgeBlock, arcFacts } = await import("../src/lib/telegramBot/knowledge");
const { chainFix } = await import("../src/lib/telegramBot/rules");
const { TOOLS, callTool } = await import("../src/lib/mcpRemote/tools");
const { vaultSwapRouter, swapMainnets } = await import("../src/lib/vaultSwap");
const { relayNetworks, networkForChain } = await import("../src/lib/relay/server");
const { hourlySpendWei } = await import("../src/lib/relay/spendCap");
const { maxGasPriceWei } = await import("../src/lib/relay/gasCeiling");
const { amountOf } = await import("../src/components/verify/ProofVerdict");
const { arcUsdcGasReserve, approveGasFor, gasFor, SHIELD_BOUND_GAS_LIMIT, APPROVE_GAS_LIMIT } = await import("../src/lib/shield");
const pqv = await import("../src/lib/pqVaults");
const sdk = await import("@gloamtrade/sdk");
const { BRIDGE_DESTINATIONS, BRIDGE_CHAINS, bridgeVisible } = await import("../src/lib/bridge");
const xc = await import("../src/lib/cashOutCrossChain");

const ctx = { origin: "https://www.gloam.trade", ip: "127.0.0.1" };
const tool = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await callTool(name, args, ctx);
  return { isError: Boolean(r.isError), text: (r.content[0] as { text: string }).text };
};
const toolText = JSON.stringify(TOOLS);
const mainnetKeys = () => nets.NETWORK_KEYS.filter((k) => !nets.getNetwork(k).testnet);

// Every run: born post-quantum, whatever the post-quantum switch says.
for (const on of [false, true]) {
  const w = pqv.withPqVault({ chainId: CHAIN_ID, pool: POOL, deployBlock: 40_000_000n, testnet: false }, on);
  ok(w.pool === POOL && w.proofSystem === "pq" && w.legacyVault === null && w.moveRouter === null, `switch ${on ? "on" : "off"}: Arc's vault proves post-quantum, nothing older, no router`);
  ok(pqv.movedToPq(CHAIN_ID, on), `switch ${on ? "on" : "off"}: Arc counts as post-quantum (gas, swaps)`);
}
ok(pqv.proofSystemFor({ chainId: CHAIN_ID, pool: POOL }) === "pq", "every vault on Arc is post-quantum by address too");
ok(sdk.isPqOnlyChain(CHAIN_ID) && sdk.proofSystemOf(CHAIN_ID, POOL) === "pq", "the SDK says the same");
{
  const row = sdk.PQ_VAULTS[CHAIN_ID];
  ok(row && row.router === null, "the SDK's PQ_VAULTS row for Arc has no move router");
  ok(row.pool === sdk.ARC_MAINNET.pool && row.deployBlock === sdk.ARC_MAINNET.deployBlock, "and is the SDK's own Arc pool (written once, by the after-deploy script)");
  ok(!pqv.everyMoveRouter().some((r) => same(r, ZERO)), "no move router is address(0)");
}
ok(sdk.txMaxBytes(CHAIN_ID) === 131_072 && sdk.partsPerTx(CHAIN_ID) === 2, "a proof too large for one transaction: parts up to 131,072 bytes, two a transaction");
{
  // a private send's call: transfer(proof, root, nullifier, [c0, c1]) with a 152 KB proof goes in parts on Arc
  const proof = `0x${"ab".repeat(152_000)}` as `0x${string}`;
  const H = `0x${"11".repeat(32)}` as `0x${string}`;
  const data = encodeFunctionData({ abi: sdk.POOL_TRANSFER_ABI, functionName: "transfer", args: [proof, H, H, [H, H]] });
  const plan = sdk.stagePlan(CHAIN_ID, POOL, data);
  ok(plan !== null && plan.stage === sdk.PROOF_STAGE_ADDRESS && plan.writes.every((w) => w.parts.length <= 2), "a post-quantum private send on Arc goes through GloamProofStage, two parts a write");
  ok(sdk.fitsOneTx(CHAIN_ID, (plan!.forward.length - 2) / 2) && plan!.writes.every((w) => sdk.fitsOneTx(CHAIN_ID, (w.data.length - 2) / 2)), "and every transaction of it fits Arc's 131,072 bytes");
}

// Every run: no private swaps on Arc, and the flag's words.
ok(vaultSwapRouter(CHAIN_ID) === null, "no swap router on Arc");
ok(!swapMainnets().includes("Arc"), "the swap chains leave Arc out");
for (const raw of ["1", "true", "TRUE", "on", "yes", " 1 "]) {
  ok(arc.arcFlagFrom(raw), `${JSON.stringify(raw)} turns it on`);
  ok(arcConnectSources({ NEXT_PUBLIC_ARC_ENABLED: raw, NEXT_PUBLIC_ARC_POOL: POOL } as unknown as NodeJS.ProcessEnv).join() === PUBLIC_RPC, `${JSON.stringify(raw)} with a pool: the CSP allows Arc's public RPC`);
  ok(arcConnectSources({ NEXT_PUBLIC_ARC_ENABLED: raw } as unknown as NodeJS.ProcessEnv).length === (SDK_POOL_IN ? 1 : 0), `${JSON.stringify(raw)} with no pool in the env: ${SDK_POOL_IN ? "the SDK's pool, its RPC" : "nothing to allow yet"}`);
}
for (const raw of [undefined, "", "0", "false", "off", "no", "enabled", "2"]) {
  ok(!arc.arcFlagFrom(raw), `${JSON.stringify(raw)} leaves it off`);
  ok(arcConnectSources({ NEXT_PUBLIC_ARC_ENABLED: raw, NEXT_PUBLIC_ARC_POOL: POOL } as unknown as NodeJS.ProcessEnv).length === 0, `${JSON.stringify(raw)}: no Arc RPC in the CSP`);
}
// Bring money over and cross-chain cash outs touch Arc exactly while it is on.
ok(("arc" in BRIDGE_DESTINATIONS) === arc.ARC_ENABLED, `${MODE}: a bridge destination on Arc exactly when it is on`);
ok(BRIDGE_CHAINS.some((c) => c.id === CHAIN_ID) === arc.ARC_ENABLED, `${MODE}: Arc as a bridge origin exactly when it is on`);
ok((xc.crossChainDestination("arc-usdc") !== null) === arc.ARC_ENABLED, `${MODE}: a cash out lands on Arc exactly when it is on`);
ok((xc.crossChainSource(CHAIN_ID, USDC) !== null) === arc.ARC_ENABLED, `${MODE}: a cash out leaves Arc exactly when it is on`);
ok((hourlySpendWei(CHAIN_ID) !== null) === arc.ARC_ENABLED, `${MODE}: the relay's hourly spend cap on Arc exactly when it is on`);

if (MODE !== "on") {
  ok(arc.ARC === null && !arc.ARC_ENABLED, `${MODE}: Arc is off`);
  ok(arc.ARC_FLAG === (MODE === "flag-only"), `${MODE}: the flag reads as set`);
  ok(arc.ARC_LIVE_SINCE === "", `${MODE}: no live-since date`);
  ok(!nets.NETWORK_KEYS.some((k) => nets.getNetwork(k).family === "arc") && !nets.isNetworkKey("arc-mainnet"), `${MODE}: no Arc network key`);
  ok(!nets.SHOWN_NETWORK_KEYS.includes("arc-mainnet"), `${MODE}: not shown`);
  ok(!mainnet.MAINNET_CHAINS.some((c) => c.name === "Arc"), `${MODE}: not in MAINNET_CHAINS`);
  ok(!/\bArc\b/.test(mainnet.liveMainnetNames()) && !/\bArc\b/.test(mainnet.liveMainnetsSinceText()), `${MODE}: not in the live mainnet names`);
  if (MODE === "flag-only") {
    // the flag alone puts its planned addresses on /verify as next, like BNB Chain's before its deploy
    const next = contractDirectory(true).find((d) => d.key === "arc-mainnet");
    ok(next && !next.live, `${MODE}: /verify lists it as next, not live`);
  } else {
    ok(!contractDirectory(true).some((d) => d.key === "arc-mainnet" || /\bArc\b/.test(d.name)), `${MODE}: /verify does not list it`);
  }
  ok(!CSP_CONNECT_SOURCES.includes(PUBLIC_RPC), `${MODE}: no Arc RPC in the CSP`);
  // an unknown chain falls back to the testnet list, as before: never Arc's USDC
  ok(tokens.shieldTokensFor(CHAIN_ID).every((t) => t.address.toLowerCase() !== USDC) && tokens.ARC_MAINNET_TOKENS.length === 0, `${MODE}: no Arc token list`);
  ok(!tokens.knownTokens().some((t) => t.address.toLowerCase() === USDC), `${MODE}: Arc's USDC is not a known token`);
  ok(arcFacts() === null, `${MODE}: Glim has no Arc facts`);
  ok(!/\bARC\b|chain ID 5042|Arc mainnet/.test(knowledgeBlock()), `${MODE}: Glim never names an Arc vault`);
  ok(!/arc-mainnet|Arc mainnet|\bArc\b/.test(toolText), `${MODE}: no remote MCP tool names Arc`);
  ok(!/arc-mainnet|\bArc\b/.test((await tool("gloam_networks")).text), `${MODE}: the remote MCP's networks say nothing`);
  ok((await tool("gloam_networks", { network: "arc-mainnet" })).isError, `${MODE}: the remote MCP refuses the key`);
  ok(!relayNetworks().some((n) => n.family === "arc"), `${MODE}: the relay does not serve it`);
  ok(!chainFix("Ada", { wallet: 1, want: CHAIN_ID }).includes("Arc"), `${MODE}: Glim's wrong-network help never names Arc`);
} else {
  ok(arc.ARC?.chainId === CHAIN_ID && arc.ARC.pool === POOL && arc.ARC.deployBlock === 40_000_000n, "on: Arc is on with its pool");
  ok(arc.ARC_LIVE_SINCE === "9 December 2026", "on: its live-since date");
  const mk = mainnetKeys();
  ok(mk[mk.length - 1] === "arc-mainnet", "on: the last mainnet key");
  ok(nets.shownNetworks().some((n) => n.key === "arc-mainnet"), "on: shown in the network selector");
  ok(mainnet.MAINNET_CHAINS[mainnet.MAINNET_CHAINS.length - 1]?.name === "Arc", "on: last in MAINNET_CHAINS");
  ok(mainnet.liveMainnetNames().endsWith("and Arc"), "on: last in the live mainnet names");
  ok(mainnet.liveMainnetsSinceText().endsWith("Arc since 9 December 2026"), "on: in the since-when line");
  ok(chainLogoSrc(CHAIN_ID) === "/brand/chains/5042.png" && chainLogoSrc(CHAIN_ID, true) === "/brand/chains/5042-dark.png", "on: Arc's mark path");
  const n = nets.getNetwork("arc-mainnet");
  ok(n.label === "Arc" && n.family === "arc" && n.chainId === CHAIN_ID, "on: the Arc network");
  ok(n.primaryAsset.symbol === "USDC" && n.primaryAsset.decimals === 18 && n.chain.nativeCurrency.symbol === "USDC" && n.chain.nativeCurrency.decimals === 18, "on: gas in USDC, 18 decimals natively");
  ok(n.ceremony === "production" && n.paymentsPool && !n.logCanary && n.logRange === 9_999n, "on: final keys for shareable proofs, payments pool, logs in 9,999-block ranges");
  ok(n.pool === POOL && n.proofSystem === "pq" && n.legacyVault === null && n.moveRouter === null, "on: the network is the post-quantum vault, with no old vault and no move router");
  ok(gasFor(CHAIN_ID, SHIELD_BOUND_GAS_LIMIT) === 16_777_216n, "on: a deposit asks for Arc's whole per-transaction cap (the post-quantum check)");
  ok(approveGasFor(CHAIN_ID) === APPROVE_GAS_LIMIT, "on: an approve never takes the post-quantum check's gas");
  ok(networkForChain(CHAIN_ID).key === "arc-mainnet", "on: the relay serves it on its public RPC");
  ok(relayNetworks().some((x) => x.family === "arc"), "on: listed among the relay's networks");
  ok(hourlySpendWei(CHAIN_ID) === 25n * 10n ** 18n, "on: the relay spends at most 25 USDC of gas an hour on Arc (post-quantum sends)");
  ok(maxGasPriceWei(CHAIN_ID) === 100n * 10n ** 9n, "on: the relay waits while Arc's gas is above 100 gwei");
  // The vault's one asset: USDC through its ERC-20, 6 decimals; the native coin is never shieldable.
  const list = tokens.shieldTokensFor(CHAIN_ID);
  ok(list.length === 1 && list[0]!.symbol === "USDC" && list[0]!.decimals === 6 && list[0]!.address.toLowerCase() === USDC, "on: USDC through 0x3600...0000, 6 decimals, and nothing else");
  ok(tokens.nativeTokenFor(CHAIN_ID).symbol === "USDC" && tokens.nativeTokenFor(CHAIN_ID).decimals === 18, "on: the native coin is USDC with 18 decimals");
  ok(!tokens.supportsNativeShield(CHAIN_ID), "on: the native coin is never added privately");
  ok(!list.some((t) => same(t.address ?? undefined, ZERO)) && !n.stableAssets.some((t) => same(t.address ?? undefined, ZERO)), "on: address(0) is never listed on Arc");
  // Max keeps back the approve's and the post-quantum deposit's gas limits at twice the price read, in 6 decimals, rounded up.
  const reserve = arcUsdcGasReserve(25_000_000_000n);
  ok(reserve === 844_861n, `on: at 25 gwei a Max keeps back 0.844861 USDC (${reserve})`);
  ok(arcUsdcGasReserve(1n) === 1n, "on: any gas at all keeps back at least one unit");
  // A proof on Arc reads its USDC in 6 decimals.
  ok(amountOf("1500000", USDC, CHAIN_ID) === "1.5", "on: an Arc USDC proof reads in 6 decimals");
  // Bring money over lands on Arc as USDC (6 decimals).
  const d = BRIDGE_DESTINATIONS.arc!;
  ok(d.chainId === CHAIN_ID && d.chain === "Arc" && d.token.symbol === "USDC" && d.token.address.toLowerCase() === USDC && d.token.decimals === 6, "on: the bridge lands on Arc as USDC, 6 decimals");
  ok(bridgeVisible(n), "on: Bring money over shows on Arc");
  // Cash outs: from Arc to every other destination, never to Arc itself; from another chain to Arc.
  const fromArc = xc.crossChainDestinations(CHAIN_ID, USDC).map((x) => x.id);
  ok(fromArc.includes("base-usdc") && fromArc.includes("solana-usdc") && !fromArc.includes("arc-usdc"), "on: Arc's USDC leaves for Base or Solana, never for Arc");
  ok(xc.crossChainDestinations(8453, "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913").some((x) => x.id === "arc-usdc"), "on: Base USDC can land on Arc");
  ok(xc.crossChainDestinations(CHAIN_ID, ZERO).length === 0, "on: the native coin never leaves this way");
  // /verify: the Arc guard, the Safe and its own deployer, and checks that pass for a vault as planned.
  const entry = contractDirectory().find((x) => x.key === "arc-mainnet");
  ok(entry?.live && entry.kind === "mainnet", "on: /verify lists it");
  const rows = entry!.rows;
  ok(rows.some((r) => r.name === "Owner guard" && same(r.address, GUARD)), "on: the guard row");
  ok(JSON.stringify(rows, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).includes("VaultOwnerGuardArc"), "on: the guard row names VaultOwnerGuardArc");
  ok(rows.some((r) => r.name === "Guard controller" && same(r.address, SAFE)), "on: the Safe runs the guard");
  ok(!rows.some((r) => same(r.address, "0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8")), "on: no owner-wallet row");
  ok(rows.some((r) => r.role === "deployer" && same(r.address, "0xec9993765e249e8e9DC677B7BCB61F78b31c6b60")), "on: its own deployer");
  // Born post-quantum: GloamProofStage is listed, and nothing of a move (no original vault, no move router).
  ok(rows.some((r) => r.role === "proof_stage" && same(r.address, "0x2c00706190Ea23f8c56Fe6f8706e83b5F9D177d2")), "on: /verify lists GloamProofStage");
  ok(!rows.some((r) => r.role === "original_vault" || r.role === "move_router"), "on: /verify lists no original vault and no move router");
  ok(!rows.some((r) => same(r.address, ZERO)), "on: /verify lists no address(0)");
  const read = {
    owner: GUARD,
    pendingOwner: ZERO,
    setupMode: false,
    changeDelay: 3n * 24n * 60n * 60n,
    // the planned DualProofVerifier (nonce 21) and shield PQInputCheck (nonce 18)
    verifier: "0xb692c86B13f65a123f45cF9A21580b2dDC7B8a79",
    shieldVerifier: "0x6f9fB06e7aF1e15193CC0C1E5fd2Aa923967B9DB",
    poseidon: planned.poseidon,
    feeRecipient: "0xB3900ac9350903218e4c7597bAb0f008F01B30B8",
    withdrawFeeBps: 50,
    cashOutVerifier: null,
    sendVerifier: null,
  } as Parameters<typeof vaultChecks>[1];
  const vc = vaultChecks(n, read);
  ok(vc.every((c) => c.ok), `on: a vault as planned passes every check (${vc.filter((c) => !c.ok).map((c) => c.label).join(", ")})`);
  ok(!vc.some((c) => /original vault/.test(c.detail)), "on: no check speaks of an original vault");
  ok(!vaultChecks(n, { ...read, owner: "0x268D7CAd645282D1e77461b5B2dd997bd54eFAf5" }).every((c) => c.ok), "on: a vault held by any other guard fails the owner check");
  const checkers = chainRows(n, { ...read, cashOutVerifier: "0x474C66c65878ff4A43070ab0EDa7A6650b3B1871", sendVerifier: "0x2dCF76cB1cD70d3f735958779e2e8266EE7038e6" });
  ok(checkers.filter((r) => /proof_checker/.test(r.role) && r.role !== "proof_checker").every((r) => r.contract?.startsWith("PQInputCheck")), "on: /verify names the post-quantum checkers, never Groth16 keys");
  ok(CSP_CONNECT_SOURCES.includes(PUBLIC_RPC), "on: the CSP allows Arc's public RPC");
  // Glim: live facts, the public RPC, no partnership.
  const facts = arcFacts() ?? "";
  ok(facts.includes("chain ID 5042") && facts.includes("USDC") && facts.includes("6 decimals") && facts.includes("9 December 2026"), "on: Glim's live facts");
  ok(facts.includes(PUBLIC_RPC) && !/\/v\d+\/|apikey|api_key/i.test(facts), "on: Glim names the public RPC only");
  ok(!/partner(ed|ship) with|official partner|\bfirst\b|\bthe only\b/i.test(facts.replace(/no partnership with Circle or Arc/, "")), "on: Glim claims no partnership, no first or only");
  ok(knowledgeBlock().includes(facts), "on: the facts are in Glim's block");
  const fix = chainFix("Ada", { wallet: 1, want: CHAIN_ID });
  ok(fix.includes('"Switch to Arc"') && fix.includes("currency USDC") && fix.includes(PUBLIC_RPC), "on: Glim's wrong-network help names Arc");
  // The remote MCP.
  ok(/arc-mainnet/.test(toolText), "on: the remote MCP's tool text names it");
  const one = await tool("gloam_networks", { network: "arc-mainnet" });
  ok(!one.isError && one.text.includes("Arc's gas coin") && /\b5042\b/.test(one.text), "on: the remote MCP names it, gas in USDC");
  const mpp = await tool("gloam_mpp_how_to", { network: "arc-mainnet", role: "both" });
  ok(!mpp.isError && mpp.text.includes("ARC_MAINNET.usdc.address") && mpp.text.includes("50_000n"), "on: the MPP snippet uses Arc's USDC in 6 decimals");
  ok(!/RH_MAINNET_USDG/.test(mpp.text), "on: never Robinhood Chain's USDG for Arc");
  // Logo files the picker and /verify point at. Missing ones show a broken image, so they block the flip, not this test.
  const missing = ["public/brand/networks/arc.png", "public/brand/chains/5042.png", "public/brand/chains/5042-dark.png"].filter((f) => !existsSync(join(APP, f)));
  if (missing.length) console.log(`  BEFORE THE FLIP, add: ${missing.join(", ")}`);
}

// ---------------------------------------------------------------- live strict quotes (opt-in)

if (LIVE && MODE === "on") {
  globalThis.fetch = realFetch;
  const { fetchRelayQuote } = await import("../src/lib/relayQuote");
  const KEY = process.env.RELAY_API_KEY?.trim() ?? "";
  if (!KEY) throw new Error("XCHAIN_LIVE=1 needs RELAY_API_KEY: /quote/v3 takes no call without it");
  // plain addresses: Relay refuses a refund to a low, precompile-like address on Arc
  const RECIPIENT = "0x1111111111111111111111111111111111111111";
  const REFUND = "0x2222222222222222222222222222222222222222";
  const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const USDG_RH = "0x5fc5360D0400a0fD4F2Af552ADd042D716F1D168";
  const quote = async (sourceChainId: number, asset: string, destId: string) => {
    const destination = xc.crossChainDestination(destId)!;
    const recipient = destination.kind === "svm" ? "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1" : RECIPIENT;
    const amount = 20n * 10n ** BigInt(xc.crossChainSource(sourceChainId, asset)!.decimals);
    const a = { sourceChainId, asset, amount, destination, recipient, refundTo: REFUND };
    const r = xc.readCrossChainQuote((await fetchRelayQuote(xc.crossChainRelayBody(a), KEY)).data, a);
    ok(r.ok, `live ${sourceChainId} to ${destId}: ${r.ok ? "" : r.reason}`);
    if (r.ok) console.log(`  live: 20 from ${sourceChainId} to ${destId}: ${r.quote.receive.amount} ${r.quote.destination.symbol}, at least ${r.quote.receive.minimum}`);
  };
  // out of Arc's vault
  for (const id of ["base-usdc", "solana-usdc", "ethereum-usdc", "arbitrum-usdc"]) await quote(CHAIN_ID, USDC, id);
  // into a wallet on Arc, from other vaults
  await quote(8453, USDC_BASE, "arc-usdc");
  await quote(4663, USDG_RH, "arc-usdc");
  // Bring money over: Base USDC to a one-time deposit address that lands USDC on Arc (the bridge's own order shape).
  const { relayDepositAddress } = await import("../src/lib/relayQuote");
  const answer = await fetchRelayQuote(
    {
      user: "0x000000000000000000000000000000000000dEaD",
      recipient: RECIPIENT,
      originChainId: 8453,
      destinationChainId: CHAIN_ID,
      originCurrency: USDC_BASE,
      destinationCurrency: BRIDGE_DESTINATIONS.arc!.token.address,
      amount: "20000000",
      tradeType: "EXACT_INPUT",
      useDepositAddress: true,
      refundTo: RECIPIENT,
    },
    KEY,
  );
  const data = answer.data;
  ok(answer.ok && relayDepositAddress(data?.steps?.[0]) !== "" && data?.details?.currencyOut?.currency?.decimals === 6, "live: bring money over from Base lands USDC on Arc through a deposit address");
  console.log(`  live: bring 20 USDC from Base to Arc: ${data?.details?.currencyOut?.amountFormatted} USDC`);
}

if (MODE === "unset") {
  for (const mode of ["zero", "flag-only", "on"]) {
    const child = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], {
      env: { ...process.env, GLOAM_SELFTEST_ARC_EVERYWHERE: mode },
      encoding: "utf8",
    });
    if (child.status !== 0) {
      console.error(child.stdout, child.stderr);
      assert.fail(`the ${mode} run failed`);
    }
    process.stdout.write(child.stdout);
    checks++;
  }
}
console.log(`selftest-arc-everywhere (${MODE}): ok (${checks} checks)`);
