/**
 * Deposits into the EVM vaults paused from the app (lib/depositsPause), 7 Dec 2026:
 *  - every EVM mainnet is paused, testnets stay open, NEXT_PUBLIC_DEPOSITS_OPEN=1 reopens
 *  - the hosted MCP gives no deposit plan on a paused mainnet, and still plans on a testnet
 *  - Add (ShieldView) stops before a deposit and hides the bring-in card; the private
 *    bring-in API refuses (its live check is in selftest-screening-routes)
 * Run: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-deposits-pause.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

delete process.env.NEXT_PUBLIC_DEPOSITS_OPEN;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;

const nets = await import("../src/lib/networks");
const { depositsPaused, DEPOSITS_PAUSED_MESSAGE } = await import("../src/lib/depositsPause");
const { callTool } = await import("../src/lib/mcpRemote/tools");
let n = 0;

const all = nets.NETWORK_KEYS.map((k) => nets.getNetwork(k));
const mainnets = all.filter((x) => !x.testnet);
const testnets = all.filter((x) => x.testnet);
assert.ok(mainnets.length >= 4, "the EVM mainnets are listed");
for (const net of mainnets) { assert.equal(depositsPaused(net), true, `${net.key}: paused`); n++; }
for (const net of testnets) { assert.equal(depositsPaused(net), false, `${net.key}: testnet stays open`); n++; }
process.env.NEXT_PUBLIC_DEPOSITS_OPEN = "1";
for (const net of mainnets) { assert.equal(depositsPaused(net), false, `${net.key}: reopened by the switch`); n++; }
delete process.env.NEXT_PUBLIC_DEPOSITS_OPEN;

const ctx = { origin: "https://www.gloam.trade", ip: "127.0.0.1" };
const tool = async (args: Record<string, unknown>) => {
  const r = await callTool("gloam_plan_deposit", args, ctx);
  return { isError: Boolean(r.isError), text: (r.content[0] as { text: string }).text };
};
const paused = await tool({ network: mainnets[0]!.key });
assert.equal(paused.isError, true, "no deposit plan on a paused mainnet");
assert.ok(paused.text.includes(DEPOSITS_PAUSED_MESSAGE), "and it says why");
n += 2;
if (testnets[0]) {
  const open = await tool({ network: testnets[0].key });
  assert.equal(open.isError, false, "a testnet still gets a plan");
  n++;
}

assert.ok(!/—/.test(DEPOSITS_PAUSED_MESSAGE), "no em dash in the copy");
const shield = readFileSync(new URL("../src/components/app/ShieldView.tsx", import.meta.url), "utf8");
assert.match(shield, /const paused = !demo && depositsPaused\(network\);/, "Add reads the pause (a demo runs as before)");
assert.match(shield, /function validate\(\): string \| null \{\n\s*if \(paused\) return DEPOSITS_PAUSED_MESSAGE;/, "no deposit goes out while paused");
assert.match(shield, /: paused\n\s*\? "Deposits are paused"/, "the button says so");
assert.match(shield, /\{!paused && bridgeVisible\(network\)/, "the bring-in card is hidden");
const bridge = readFileSync(new URL("../src/app/api/bridge/private/route.ts", import.meta.url), "utf8");
assert.match(bridge, /if \(depositsPaused\(network\)\) return fail\(409, DEPOSITS_PAUSED_MESSAGE\);/, "the private bring-in API refuses");
n += 6;

console.log(`${n} deposits-pause checks passed`);
