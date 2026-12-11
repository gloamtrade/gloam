// Writes test/fixtures/router-pq.json from script/DeployVaultSwapPQ.s.sol and this
// checkout's compile: each chain's post-quantum vault, venue, the address its router
// lands at through the CREATE2 factory, and the hash of the runtime code it leaves there
// (script/PQRouterCodeHash.s.sol, a simulated deploy that sends nothing), which
// app/scripts/check-pq-routers-live.mts compares a deployed router against. Reads only,
// no key, nothing sent. Run it after any change to the router's contracts, the pool lists
// or the plan, from contracts/:
//   forge clean && forge build && node launch/router-pq-fixture.mjs
// (clean: a cached build that recompiled only some files can embed other router bytecode)
// test_pq_predicted_addresses_are_pinned fails until it has run.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

const bin = (n) => process.env[n.toUpperCase()] ?? `${homedir()}/.foundry/bin/${n}`;
const env = { ...process.env, FOUNDRY_DISABLE_NIGHTLY_WARNING: "1" };
// a simulated deploy prints every log it made: a few MB for Robinhood Chain's pools
const run = (tool, args) =>
  execFileSync(bin(tool), args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 }).trim();
const call = (script, sig, arg) => {
  const out = run("forge", ["script", script, "--sig", sig, String(arg), "--json"]);
  return JSON.parse(out.split("\n").filter((l) => l.startsWith("{")).pop()).returns;
};
const PQ = "script/DeployVaultSwapPQ.s.sol:DeployVaultSwapPQ";
const CODE = "script/PQRouterCodeHash.s.sol:PQRouterCodeHash";
const V3 = "script/DeployVaultSwapV4c.s.sol:DeployVaultSwapV4c";
const first = (r) => Object.values(r)[0].value;
const CHAINS = [
  [4663, "Robinhood Chain"],
  [8453, "Base"],
  [1, "Ethereum"],
  [4217, "Tempo"],
  [99901, "Elysium"],
  [56, "BNB Chain"],
];

const next = JSON.parse(readFileSync(new URL("../test/fixtures/router-next.json", import.meta.url), "utf8"));
const chains = {};
for (const [id, name] of CHAINS) {
  const address = first(call(PQ, "pqPredicted(uint256)", id));
  const vault = first(call(PQ, "pqVaultOf(uint256)", id));
  const runtimeCodeHash = first(call(CODE, "codeHash(uint256)", id));
  if (id === 4217) {
    chains[id] = { name, venue: "tempo", vault, address, dex: "0xDEc0000000000000000000000000000000000000", runtimeCodeHash };
  } else {
    const r = call(V3, "config(uint256)", id);
    const owner = first(call(PQ, "pqOwnerOf(uint256)", id));
    // the pools the constructor allows, counted from the script's own list (BNB Chain has no router-next.json entry)
    const pools = (r.pools.value.match(/\(/g) ?? []).length;
    if (next.chains[id] && next.chains[id].pools.length !== pools) throw new Error(`${name}: ${pools} pools here, ${next.chains[id].pools.length} in router-next.json`);
    chains[id] = { name, venue: "v4", vault, address, owner, poolManager: r.poolManager.value, weth: r.weth.value, pools, runtimeCodeHash };
  }
  console.log(`${name}: ${address} (vault ${vault}, runtime code ${runtimeCodeHash})`);
}
const note =
  "What the post-quantum swap routers are pinned to: GloamVaultSwapV4c and GloamVaultSwapTempo2, source unchanged, bound to each chain's post-quantum vault (deployments/pq-plan.json), owned by the Gloam Owner Safe (0x8E74b2b85b40f36771f92392b42BBaeacDC75507) on Robinhood Chain, Base, Ethereum and BNB Chain and by the owner wallet on Elysium, where that Safe is not deployed (pqOwnerOf; Tempo's router has no owner), with DeployVaultSwapV4c's treasury, venue and pools (the lists in router-next.json; BNB Chain's in bnbPools(), it has no router on its old vault), through the CREATE2 factory with salt keccak256(\"gloam.vault-swap.pq.v1\"). runtimeCodeHash is keccak256 of the code a deploy leaves at the address (script/PQRouterCodeHash.s.sol). From launch/router-pq-fixture.mjs; VaultSwapPQDeploy.t.sol checks it, script/DeployVaultSwapPQ.s.sol refuses to send a compile that lands elsewhere, and app/scripts/check-pq-routers-live.mts compares deployed routers with it.";
const path = new URL("../test/fixtures/router-pq.json", import.meta.url);
writeFileSync(path, JSON.stringify({ note, salt: "gloam.vault-swap.pq.v1", escrowCodeHash: next.escrowCodeHash, chains }, null, 2) + "\n");
