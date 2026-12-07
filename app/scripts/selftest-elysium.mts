/**
 * Self-test: Elysium mainnet in the app, on unless NEXT_PUBLIC_ELYSIUM_ENABLED
 * says off ("0", "false", "off" or "no").
 *
 * Runs of this file (all but the first as child processes):
 *
 *  - off (NEXT_PUBLIC_ELYSIUM_ENABLED=0): Elysium does not exist. Not a
 *    network key, not in wagmi's chains, not served by the relay or the remote
 *    MCP, not in /verify's list, not in the CSP, and Glim says nothing about
 *    it. The copy still counts four mainnets. The flag's words are checked
 *    here too: only the off words turn it off, and the CSP reads them the same.
 *  - default (no NEXT_PUBLIC_ELYSIUM_* set, as a preview build or a missing
 *    variable leaves it): Elysium is on with the SDK's values, the deployed vault.
 *  - coming (flag on, no values): only while the SDK lacks Elysium's values.
 *    Still no network anywhere, but Glim and the docs word it as coming, with
 *    no partnership, and /verify lists it as next.
 *  - on (flag "1", every value from NEXT_PUBLIC_ELYSIUM_*): Elysium shows up last
 *    among the mainnets with its chain, final keys, USDC open, HYPE as the gas
 *    coin and KNTQ listed behind their limits, the relay serves it with an hourly cap in HYPE, the CSP
 *    allows its RPC, Glim and the remote MCP name it.
 *  - bad, wrongid: a wrong value (the testnet's id, another id) fails loudly,
 *    with the flag unset and with it "1".
 *
 * The placeholder values reach no host (fetch fails the run if anything tries).
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx scripts/selftest-elysium.mts
 */
import { ELYSIUM_MAINNET as SDK_ELYSIUM_MAINNET } from "@gloamtrade/sdk";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const MODE = process.env.GLOAM_SELFTEST_ELYSIUM ?? "off";
const CHAIN_ID = 99_901;
const POOL = "0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194";
const USDC = "0x00000000000000000000000000000000000E1a5c";
const RPC = "https://rpc.elysium.example/v1";

for (const k of Object.keys(process.env)) if (k.startsWith("NEXT_PUBLIC_ELYSIUM_")) delete process.env[k];
// BNB Chain stays off here: its own flag would add a sixth mainnet after Elysium (selftest-bnb and
// selftest-bnb-everywhere check the lists with both on).
for (const k of Object.keys(process.env)) if (k.startsWith("NEXT_PUBLIC_BNB_")) delete process.env[k];
// Off only when the flag says so; "default" and "bad" leave it unset, as a preview build would.
if (MODE === "off") process.env.NEXT_PUBLIC_ELYSIUM_ENABLED = "0";
// Another mainnet's id fails loudly too, now that Elysium's (99901) is known.
if (MODE === "wrongid") process.env.NEXT_PUBLIC_ELYSIUM_ENABLED = "1";
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
if (MODE === "coming" || MODE === "on") process.env.NEXT_PUBLIC_ELYSIUM_ENABLED = "1";
if (MODE === "on" || MODE === "bad") {
  Object.assign(process.env, {
    NEXT_PUBLIC_ELYSIUM_CHAIN_ID: String(MODE === "bad" ? 99801 : CHAIN_ID),
    NEXT_PUBLIC_ELYSIUM_RPC_URL: RPC,
    NEXT_PUBLIC_ELYSIUM_EXPLORER_URL: "https://explorer.elysium.example",
    NEXT_PUBLIC_ELYSIUM_USDC: USDC,
    NEXT_PUBLIC_ELYSIUM_POOL: POOL,
    NEXT_PUBLIC_ELYSIUM_DEPLOY_BLOCK: "1234",
  });
}
globalThis.fetch = (async (url: unknown) => {
  throw new Error(`selftest-elysium: no network calls allowed (${String(url)})`);
}) as typeof fetch;

if (MODE === "wrongid") {
  process.env.NEXT_PUBLIC_ELYSIUM_CHAIN_ID = "990001";
  Object.assign(process.env, {
    NEXT_PUBLIC_ELYSIUM_RPC_URL: RPC,
    NEXT_PUBLIC_ELYSIUM_EXPLORER_URL: "https://explorer.elysium.example",
    NEXT_PUBLIC_ELYSIUM_USDC: USDC,
    NEXT_PUBLIC_ELYSIUM_POOL: POOL,
    NEXT_PUBLIC_ELYSIUM_DEPLOY_BLOCK: "1234",
  });
  await assert.rejects(import("../src/lib/elysium"), /must be 99901/);
  console.log("selftest-elysium (wrongid): ok (a chain id other than 99901 fails the build)");
  process.exit(0);
}

if (MODE === "bad") {
  await assert.rejects(import("../src/lib/elysium"), /testnet/);
  console.log("selftest-elysium (bad): ok (the testnet's chain id fails the build, with the flag unset)");
  process.exit(0);
}

const ely = await import("../src/lib/elysium");
const nets = await import("../src/lib/networks");
const tokens = await import("../src/lib/tokens");
const mainnet = await import("../src/lib/mainnet");
const { contractDirectory } = await import("../src/lib/contractDirectory");
const { CSP_CONNECT_SOURCES } = await import("../csp.config.mjs");
const { hourlySpendWei } = await import("../src/lib/relay/spendCap");
const { relayNetworks, networkForChain } = await import("../src/lib/relay/server");
const { knowledgeBlock, elysiumFacts } = await import("../src/lib/telegramBot/knowledge");
const { agentGasLine } = await import("../src/lib/agentTopUp");
const { walkTuning } = await import("../src/lib/leafIndex");
const { callTool } = await import("../src/lib/mcpRemote/tools");
const { gasFor, SHIELD_BOUND_GAS_LIMIT, APPROVE_GAS_LIMIT } = await import("../src/lib/shield");

let checks = 0;
const ok = (cond: unknown, msg: string) => {
  assert.ok(cond, msg);
  checks++;
};
const ctx = { origin: "https://www.gloam.trade", ip: "127.0.0.1" };
async function toolText(name: string, args: Record<string, unknown> = {}) {
  const r = await callTool(name, args, ctx);
  return { isError: Boolean(r.isError), text: (r.content[0] as { text: string }).text };
}

if (MODE === "off") {
  // The words: only these turn it off. Unset, empty or anything else is on, in the app and the CSP.
  const { elysiumConnectSources } = await import("../csp.config.mjs");
  for (const raw of [undefined, "", " ", "1", "true", "TRUE", "on", "yes", "enabled", "2", "maybe"]) {
    ok(ely.elysiumFlagFrom(raw), `"${raw}" is on`);
    ok(elysiumConnectSources({ NEXT_PUBLIC_ELYSIUM_ENABLED: raw } as unknown as NodeJS.ProcessEnv).length === 1, `"${raw}": the CSP allows the RPC`);
  }
  for (const raw of ["0", "false", "FALSE", "off", "Off", "no", " 0 ", "false\n"]) {
    ok(!ely.elysiumFlagFrom(raw), `${JSON.stringify(raw)} is off`);
    ok(elysiumConnectSources({ NEXT_PUBLIC_ELYSIUM_ENABLED: raw } as unknown as NodeJS.ProcessEnv).length === 0, `${JSON.stringify(raw)}: no Elysium RPC in the CSP`);
  }
  ok(!ely.ELYSIUM_TESTNET_FLAG && ely.ELYSIUM_TESTNET === null, "the testnet keeps its own switch, off unless set");
}

// Every run: the entry is defined, payments pool, final keys, HYPE as gas.
const e = nets.getNetwork("elysium-mainnet");
ok(e.family === "elysium" && e.label === "Elysium" && !e.testnet, "the entry is defined");
ok(e.paymentsPool && e.ceremony === "production", "mainnet pool on the final keys");
ok(e.primaryAsset.symbol === "HYPE" && e.primaryAsset.address === null && e.chain.nativeCurrency.symbol === "HYPE", "gas in HYPE");
ok(agentGasLine(e)?.includes("HYPE for gas on Elysium"), "the agent gas line names HYPE");
ok(mainnet.liveMainnetCount() >= 4, "the other mainnets still count");

if (MODE === "off" || MODE === "coming") {
  ok(gasFor(CHAIN_ID, SHIELD_BOUND_GAS_LIMIT) === undefined, "off: no fixed gas for a chain the build does not run");
  ok(ely.ELYSIUM === null && !ely.ELYSIUM_ENABLED, `${MODE}: Elysium is off`);
  ok(!nets.NETWORK_KEYS.includes("elysium-mainnet") && !nets.isNetworkKey("elysium-mainnet"), `${MODE}: not a network key`);
  ok(e.pool === null && e.deployBlock === null, `${MODE}: no pool`);
  ok(!relayNetworks().some((n) => n.family === "elysium"), `${MODE}: the relay does not serve it`);
  ok(!mainnet.liveMainnetNames().includes("Elysium"), `${MODE}: not in the live names`);
  ok(!CSP_CONNECT_SOURCES.some((s: string) => s.includes("elysium")), `${MODE}: no Elysium host in the CSP`);
  ok(tokens.shieldTokensFor(CHAIN_ID).every((t) => t.address.toLowerCase() !== USDC.toLowerCase()), `${MODE}: no Elysium USDC`);
  ok(nets.ceremonyForChain(0) === "dev", `${MODE}: the stand-in chain id 0 is no Gloam chain`);
  const all = await toolText("gloam_networks");
  ok(!all.text.includes("Elysium") && !all.text.includes("elysium"), `${MODE}: the remote MCP says nothing`);
  const dir = contractDirectory().map((d) => d.key);
  if (MODE === "off") {
    ok(elysiumFacts() === null, "off: Glim has no Elysium facts");
    ok(!/elysium/i.test(knowledgeBlock()), "off: Glim never names Elysium");
    ok(!dir.includes("elysium-mainnet"), "off: /verify does not list it");
  } else {
    const facts = elysiumFacts() ?? "";
    ok(/coming/.test(facts) && /not live yet/.test(facts), "coming: Glim words it as coming");
    ok(/no partnership/.test(facts), "coming: Glim never claims a partnership");
    ok(!/\d{1,2} November/.test(facts), "coming: Glim gives no date");
    ok(knowledgeBlock().includes(facts), "coming: the facts are in the block");
    const entry = contractDirectory().find((d) => d.key === "elysium-mainnet");
    ok(entry && !entry.live && entry.rows.length === 0, "coming: /verify lists it as next, with no rows");
  }
} else {
  // "on" sets every value by NEXT_PUBLIC_ELYSIUM_*; "default" has none set and runs on the SDK's.
  const want =
    MODE === "default"
      ? { rpc: SDK_ELYSIUM_MAINNET.rpcUrl!, pool: SDK_ELYSIUM_MAINNET.pool!, block: SDK_ELYSIUM_MAINNET.deployBlock!, explorer: SDK_ELYSIUM_MAINNET.explorerUrl!, usdc: SDK_ELYSIUM_MAINNET.usdc! }
      : { rpc: RPC, pool: POOL, block: 1234n, explorer: "https://explorer.elysium.example", usdc: USDC };
  if (MODE === "default") ok(process.env.NEXT_PUBLIC_ELYSIUM_ENABLED === undefined, "default: no flag set");
  ok(ely.ELYSIUM_ENABLED && ely.ELYSIUM?.chainId === CHAIN_ID, `${MODE}: Elysium is on`);
  ok(nets.NETWORK_KEYS.includes("elysium-mainnet"), "on: a network key");
  const mainnets = nets.NETWORK_KEYS.filter((k) => !nets.getNetwork(k).testnet);
  ok(mainnets[mainnets.length - 1] === "elysium-mainnet", "on: listed after the other mainnets");
  ok(e.chainId === CHAIN_ID && e.chain.id === CHAIN_ID, "on: its chain id");
  ok(e.chain.rpcUrls.default.http[0] === want.rpc, "on: its RPC");
  ok(e.pool === want.pool && e.deployBlock === want.block, "on: its pool and block");
  ok(e.explorerTx("0xab") === `${want.explorer}/tx/0xab`, "on: explorer links");
  if (MODE === "default") {
    ok(e.payMemo?.address === "0xB99DB19CdEAF3779013a75F2Cb7a13d0eecd075a" && e.payMemo?.deployBlock === 6033047n, "default: the shared memo board");
  } else {
    ok(e.payMemo?.address === SDK_ELYSIUM_MAINNET.payMemo && e.payMemo?.deployBlock === SDK_ELYSIUM_MAINNET.payMemoBlock, "on: the SDK's memo board unless overridden");
  }
  ok(nets.isNetworkWritable(e), "on: writable");
  ok(nets.ceremonyForChain(CHAIN_ID) === "production", "on: proofs use the final keys");
  const usdc = tokens.shieldTokensFor(CHAIN_ID);
  ok(usdc.length === 3 && usdc[0]!.symbol === "USDC" && usdc[0]!.address === want.usdc && usdc[0]!.decimals === 6 && !usdc[0]!.opensWithLimit, "on: USDC open from launch");
  ok(usdc[1]!.symbol === "KNTQ" && usdc[1]!.decimals === 18 && usdc[1]!.opensWithLimit === true && usdc[1]!.address === "0xe45a355d9e9cAd2aD85F2d03E3eE3102A036acF0", "on: KNTQ listed, open only once its queued limit lands");
  ok(usdc[2]!.symbol === "CLOAK" && usdc[2]!.decimals === 18 && usdc[2]!.opensWithLimit === true && usdc[2]!.dexOnly === true && usdc[2]!.address === "0x5Ded55d1B995088658fd9Cd7C4df7d7005a8d877", "on: CLOAK listed, priced by DEX Screener, open only once its queued limit lands");
  // HYPE is the vault's native asset there, offered only once its queued limit lands (selftest-elysium-hype-kntq).
  ok(tokens.supportsNativeShield(CHAIN_ID) && !tokens.isNativeAddable(CHAIN_ID), "on: HYPE listed, not offered while its limit is unread");
  ok(tokens.nativeTokenFor(CHAIN_ID).symbol === "HYPE", "on: the native coin is named HYPE");
  // A deposit goes out right after its approval; a wallet estimating on its own RPC can
  // ask a node that has not seen the approval yet, so Elysium gives the limit like Robinhood Chain.
  ok(gasFor(CHAIN_ID, SHIELD_BOUND_GAS_LIMIT) === SHIELD_BOUND_GAS_LIMIT && gasFor(CHAIN_ID, APPROVE_GAS_LIMIT) === APPROVE_GAS_LIMIT, "on: deposits carry a fixed gas limit");
  ok(walkTuning(CHAIN_ID, e.logRange).span === 1_000_000n, "on: tree reads at the RPC's range (1,000,000 blocks at 100 ms)");
  ok(networkForChain(CHAIN_ID).key === "elysium-mainnet", "on: the relay serves it");
  ok(hourlySpendWei(CHAIN_ID, {}) === 10n ** 18n, "on: the relay's hourly cap is 1 HYPE by default");
  ok(CSP_CONNECT_SOURCES.includes(new URL(want.rpc).origin), "on: the CSP allows its RPC");
  ok(mainnet.liveMainnetNames().endsWith("and Elysium"), "on: named last in the live mainnets");
  ok(mainnet.liveMainnetCountWords() === "five mainnets", "on: five mainnets");
  const facts = elysiumFacts() ?? "";
  ok(facts.includes(`chain ID ${CHAIN_ID}`) && facts.includes("HYPE") && facts.includes("KNTQ") && facts.includes("USDC: 500 per deposit"), "on: Glim's live facts");
  ok(!facts.includes("can't be added privately"), "on: Glim never says HYPE can't be added");
  ok(/no partnership/.test(facts) && !/coming/.test(facts), "on: no partnership, no longer coming");
  const entry = contractDirectory().find((d) => d.key === "elysium-mainnet");
  ok(entry?.live && entry.rows.some((r) => r.role === "vault"), "on: /verify lists its vault");
  ok(
    entry!.rows.some((r) => r.role === "owner" && r.name === "Owner guard") && !entry!.rows.some((r) => r.role === "owner" && r.name === "Owner"),
    "on: the guard owns it (an owner-guard row, no launch-wallet owner row)",
  );
  const one = await toolText("gloam_networks", { network: "elysium-mainnet" });
  ok(!one.isError && one.text.includes("HYPE") && one.text.includes(String(CHAIN_ID)), "on: the remote MCP names it, gas in HYPE");
}

// "coming" (flag on, no values) only exists until the SDK carries Elysium's values.
// Once packages/sdk/src/elysium.ts is filled in, the flag alone turns Elysium on.
const SDK_FILLED = ["rpcUrl", "explorerUrl", "usdc", "pool", "deployBlock"].every(
  (k) => (SDK_ELYSIUM_MAINNET as unknown as Record<string, unknown>)[k] != null,
);
if (MODE === "off") {
  const modes = SDK_FILLED ? ["default", "on", "bad", "wrongid"] : ["coming", "on", "bad", "wrongid"];
  if (SDK_FILLED) console.log("selftest-elysium: the SDK has Elysium's values, so there is no coming state to test");
  for (const mode of modes) {
    const child = spawnSync(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url)], {
      env: { ...process.env, GLOAM_SELFTEST_ELYSIUM: mode },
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
console.log(`selftest-elysium (${MODE}): ok (${checks} checks)`);
