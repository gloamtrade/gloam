/**
 * Self-test: the contract list on /verify and its CSV (lib/contractDirectory)
 * with NEXT_PUBLIC_PQ_VAULTS on, as production builds it, and the SDK's own
 * PQ_VAULTS table (the vaults deployed on 8 and 9 December 2026).
 *
 *  - each moved network lists the post-quantum vault as its vault, then its
 *    original vault, the move router and GloamProofStage, from the app's data
 *  - the new vault's owner guard (PQ_GUARDS), the original vault's holder, and
 *    the controller named once when it runs both; PQ_GUARDS, the SDK table and
 *    contracts/deployments/pq-plan.json agree
 *  - what a post-quantum vault answers becomes its checker rows (PQInputCheck in
 *    front of each hash-based verifier), read through inner()
 *  - the owner check counts the new vault's own guard, never the original one's
 *  - the CSV carries the new rows
 *  - the post-quantum swap routers come first once their address is in, the earlier ones
 *    stay for refunds, and what they say follows NEXT_PUBLIC_PQ_SWAPS
 *
 * The reads are fixtures (what Robinhood Chain mainnet's post-quantum vault
 * answered on 10 Dec 2026, cast call, read only), so nothing reaches any host.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-contract-directory-pq.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Address, PublicClient } from "viem";

globalThis.fetch = (async (url: unknown) => {
  throw new Error(`selftest-contract-directory-pq: no network calls allowed (${String(url)})`);
}) as typeof fetch;

process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
delete process.env.NEXT_PUBLIC_PQ_VAULTS_DEV;

const { PQ_VAULTS, PROOF_STAGE_ADDRESS } = await import("@gloamtrade/sdk");
const nets = await import("../src/lib/networks");
const { mainnetPool, MAINNET_POOLS } = await import("../src/lib/mainnet");
const dir = await import("../src/lib/contractDirectory");
const PQ_SWAP = await import("../src/lib/vaultSwap");

let checks = 0;
function check(name: string, fn: () => void) {
  fn();
  checks++;
  void name;
}
async function checkAsync(name: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  void name;
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const entries = dir.contractDirectory(true);
const moved = entries.filter((e) => e.live && e.network.proofSystem === "pq");

/** What Robinhood Chain mainnet's post-quantum vault answers (cast call on 10 Dec 2026). */
const RH_PQ_READ: import("../src/lib/contractDirectory").VaultRead = {
  owner: "0x8b429454795b9c51f8b7D19BAbEB8D3429Fe950e",
  pendingOwner: "0x0000000000000000000000000000000000000000",
  setupMode: false,
  changeDelay: 259_200n,
  verifier: "0x05ff8a1be884331353970e5d4c006Fdb72CA4633",
  shieldVerifier: "0x7aC85ed47453D8eCEF9932250fB45Ff6ffb5eE09",
  poseidon: "0x1a32C2c2A77225EC2dD3BF7be1018819b1039Cb4",
  feeRecipient: "0xB3900ac9350903218e4c7597bAb0f008F01B30B8",
  withdrawFeeBps: 50,
  cashOutVerifier: "0x82B95aC59bA55f4109a41463D83f9be13314BA24",
  sendVerifier: "0x172b996405FC23C21F1FA7Dd0D9126D6151a24A7",
  pqVerifiers: {
    deposit: "0xBf08E250FaDAFF86Eb73B1fc202b7318e577Bc63",
    cashOut: "0x3711EB14d41B0b886941D80397AdB5726D71a244",
    send: "0xD2E6cCa7D316619BE32CebA34231D68806f74181",
  },
};

check("every live mainnet moved, so each lists its post-quantum vault", () => {
  const mainnets = entries.filter((e) => e.live && e.kind === "mainnet");
  assert.ok(mainnets.length >= 4);
  for (const e of mainnets) {
    const row = PQ_VAULTS[e.network.chainId];
    if (row?.pool) assert.ok(moved.includes(e), `${e.key} moved`);
  }
  assert.ok(moved.some((e) => e.key === "robinhood-mainnet"));
});

check("the new vault, the original vault, the move router and GloamProofStage come from the app's data", () => {
  for (const e of moved) {
    const id = e.network.chainId;
    const pq = PQ_VAULTS[id]!;
    const old = e.network.legacyVault!;
    const vault = e.rows.find((r) => r.role === "vault")!;
    assert.ok(same(vault.address, pq.pool!), `${e.key} vault is the new one`);
    assert.equal(vault.deployBlock, BigInt(pq.deployBlock!));
    assert.equal(vault.contract, "ShieldPoolPayments");
    const original = e.rows.find((r) => r.role === "original_vault")!;
    assert.ok(original, `${e.key} lists its original vault`);
    assert.equal(original.name, "Original vault");
    assert.ok(same(original.address, old.pool), `${e.key} original vault`);
    assert.equal(original.deployBlock, old.deployBlock);
    // The first four mainnets: the original vault is the launch vault in MAINNET_POOLS.
    if (id in MAINNET_POOLS) {
      const launch = mainnetPool(id as Parameters<typeof mainnetPool>[0]);
      assert.ok(launch && same(original.address, launch.pool), `${e.key} original is the launch vault`);
    }
    const router = e.rows.find((r) => r.role === "move_router")!;
    assert.equal(router.contract, "GloamVaultMigrate");
    assert.ok(same(router.address, pq.router!), `${e.key} move router`);
    const stage = e.rows.find((r) => r.role === "proof_stage")!;
    assert.equal(stage.contract, "GloamProofStage");
    assert.ok(same(stage.address, PROOF_STAGE_ADDRESS));
    for (const r of e.rows) assert.equal(r.source, "app");
    // The page keys each row by role and address: no two alike.
    const keys = e.rows.map((r) => `${r.role}-${r.address.toLowerCase()}`);
    assert.equal(new Set(keys).size, keys.length, `${e.key} rows are unique`);
  }
});

check("owners: the new vault's guard, the original vault's holder, the controller once when it runs both", () => {
  for (const e of moved) {
    const pq = dir.PQ_GUARDS[e.key];
    assert.ok(pq, `${e.key} has a post-quantum guard listed`);
    const owners = e.rows.filter((r) => r.role === "owner");
    assert.equal(owners[0]!.name, "Owner guard");
    assert.ok(same(owners[0]!.address, pq.guard), `${e.key} new guard`);
    const born = dir.BORN_GUARDED[e.key];
    const firstGuard = born?.guard ?? (e.network.testnet ? null : dir.GLOAM_OWNER_GUARD);
    if (firstGuard) {
      const og = owners.find((r) => r.name === "Original vault's owner guard")!;
      assert.ok(og && same(og.address, firstGuard), `${e.key} original guard`);
      assert.ok(!same(og.address, pq.guard), `${e.key} the two guards differ`);
    }
    const controllers = owners.filter((r) => r.name === "Guard controller");
    assert.equal(controllers.length, 1);
    assert.ok(same(controllers[0]!.address, pq.controller));
    if (pq.controllerIsSafe) assert.ok(same(pq.controller, dir.GLOAM_OWNER_SAFE));
    else assert.ok(same(pq.controller, dir.GLOAM_OWNER));
    // Every mainnet: one controller runs both guards today, so it is named once.
    if (!e.network.testnet) assert.match(controllers[0]!.what, /Runs both owner guards/);
    assert.ok(e.rows.some((r) => r.role === "fee_recipient" && same(r.address, dir.GLOAM_TREASURY)));
    assert.equal(e.rows.find((r) => r.role === "deployer")!.name, "Original vault's deployer");
  }
  assert.equal(dir.PQ_GUARDS["elysium-mainnet"]?.controllerIsSafe, false, "Elysium's guards are run by the owner wallet");
});

check("PQ_GUARDS, the SDK's PQ_VAULTS and contracts/deployments/pq-plan.json agree", () => {
  const plan = JSON.parse(readFileSync(new URL("../../contracts/deployments/pq-plan.json", import.meta.url), "utf8")) as {
    networks: Record<string, { chainId: number; pqVault?: string; pqGuard?: string; pqRouter?: string; pqDeployBlock?: number; controller: string }>;
  };
  let seen = 0;
  for (const p of Object.values(plan.networks)) {
    if (!p.pqVault) continue;
    seen++;
    const sdk = PQ_VAULTS[p.chainId]!;
    assert.ok(same(sdk.pool!, p.pqVault), `${p.chainId} vault`);
    assert.ok(same(sdk.router!, p.pqRouter!), `${p.chainId} router`);
    assert.equal(Number(sdk.deployBlock), p.pqDeployBlock, `${p.chainId} deploy block`);
    const listed = (Object.keys(dir.PQ_GUARDS) as import("../src/lib/networks").NetworkKey[])
      .filter((k) => nets.getNetwork(k).chainId === p.chainId)
      .map((k) => dir.PQ_GUARDS[k]!)[0];
    assert.ok(listed, `${p.chainId} guard listed`);
    assert.ok(same(listed.guard, p.pqGuard!), `${p.chainId} guard`);
    assert.ok(same(listed.controller, p.controller), `${p.chainId} controller`);
  }
  assert.ok(seen >= 6, "every deployed post-quantum vault was compared");
});

check("what a post-quantum vault answers becomes its checker rows", () => {
  const n = nets.getNetwork("robinhood-mainnet");
  const rows = dir.chainRows(n, RH_PQ_READ);
  assert.deepEqual(
    rows.map((r) => [r.role, r.contract]),
    [
      ["deposit_proof_checker", "PQInputCheck"],
      ["pq_deposit_verifier", "PQShieldVerifier"],
      ["proof_checker", "DualProofVerifier"],
      ["cash_out_proof_checker", "PQInputCheck"],
      ["pq_cash_out_verifier", "PQUnshieldVerifier"],
      ["send_proof_checker", "PQInputCheck"],
      ["pq_send_verifier", "PQTransferVerifier"],
      ["poseidon", "PoseidonT3"],
    ]
  );
  assert.equal(new Set(rows.map((r) => r.role)).size, rows.length, "the page keys these rows by role");
  for (const r of rows) assert.equal(r.source, "chain");
  // No ceremony verifier is named on a post-quantum vault.
  assert.ok(!rows.some((r) => /Final|IVerifier/.test(r.contract ?? "")));
  // Without the inner reads, the input checks still show.
  const bare = dir.chainRows(n, { ...RH_PQ_READ, pqVerifiers: undefined });
  assert.deepEqual(
    bare.map((r) => r.role),
    ["deposit_proof_checker", "proof_checker", "cash_out_proof_checker", "send_proof_checker", "poseidon"]
  );
});

check("the checks pass on the post-quantum vault as it stands; the original guard is not its owner", () => {
  const n = nets.getNetwork("robinhood-mainnet");
  const ok = dir.vaultChecks(n, RH_PQ_READ);
  assert.ok(ok.every((c) => c.ok), JSON.stringify(ok));
  assert.match(ok.find((c) => c.label === "Owner as listed")!.detail, /owner guard holds this vault/);
  assert.equal(ok.find((c) => c.label === "Hash library as listed")!.detail, "PoseidonT3, the same one the original vault uses.");
  const wrong = dir.vaultChecks(n, { ...RH_PQ_READ, owner: dir.GLOAM_OWNER_GUARD! });
  assert.equal(wrong.find((c) => c.label === "Owner as listed")!.ok, false, "the original vault's guard does not hold the new vault");
});

await checkAsync("readVault reads each input check's verifier on a post-quantum vault", async () => {
  const n = nets.getNetwork("robinhood-mainnet");
  const r = RH_PQ_READ;
  const answers: Record<string, unknown> = {
    [`${n.pool!.toLowerCase()}:owner`]: r.owner,
    [`${n.pool!.toLowerCase()}:pendingOwner`]: r.pendingOwner,
    [`${n.pool!.toLowerCase()}:setupMode`]: r.setupMode,
    [`${n.pool!.toLowerCase()}:CHANGE_DELAY`]: r.changeDelay,
    [`${n.pool!.toLowerCase()}:verifier`]: r.verifier,
    [`${n.pool!.toLowerCase()}:shieldVerifier`]: r.shieldVerifier,
    [`${n.pool!.toLowerCase()}:poseidon2`]: r.poseidon,
    [`${n.pool!.toLowerCase()}:feeRecipient`]: r.feeRecipient,
    [`${n.pool!.toLowerCase()}:withdrawFeeBps`]: r.withdrawFeeBps,
    [`${r.verifier.toLowerCase()}:unshieldVerifier`]: r.cashOutVerifier,
    [`${r.verifier.toLowerCase()}:transferVerifier`]: r.sendVerifier,
    [`${r.shieldVerifier.toLowerCase()}:inner`]: r.pqVerifiers!.deposit,
    [`${r.cashOutVerifier!.toLowerCase()}:inner`]: r.pqVerifiers!.cashOut,
    [`${r.sendVerifier!.toLowerCase()}:inner`]: r.pqVerifiers!.send,
  };
  const client = {
    readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
      const k = `${address.toLowerCase()}:${functionName}`;
      if (!(k in answers)) throw new Error(`no answer for ${k}`);
      return answers[k];
    },
  } as unknown as PublicClient;
  const got = await dir.readVault(n, client);
  assert.deepEqual(got.pqVerifiers, r.pqVerifiers);
  assert.ok(same(got.owner, r.owner));
});

check("the CSV carries the post-quantum vault, the original vault, the move router and GloamProofStage", () => {
  const csv = dir.directoryCsv(entries);
  const rh = moved.find((e) => e.key === "robinhood-mainnet")!;
  const vault = rh.rows.find((r) => r.role === "vault")!;
  assert.ok(csv.includes(`Robinhood Chain,4663,mainnet,vault,Vault,ShieldPoolPayments,${vault.address},`));
  assert.ok(csv.includes("Robinhood Chain,4663,mainnet,original_vault,Original vault,ShieldPoolPayments,0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194,94194599,"));
  assert.ok(csv.includes(`Robinhood Chain,4663,mainnet,move_router,Move router,GloamVaultMigrate,`));
  assert.ok(csv.includes(`Robinhood Chain,4663,mainnet,proof_stage,Proof stage,GloamProofStage,${PROOF_STAGE_ADDRESS},`));
  const withRead = dir.directoryCsv(entries, { "robinhood-mainnet": RH_PQ_READ });
  assert.match(withRead, /Robinhood Chain,4663,mainnet,pq_send_verifier,Post-quantum private send verifier,PQTransferVerifier,0xD2E6cCa7D316619BE32CebA34231D68806f74181,/);
});

check("the post-quantum swap routers: listed first once their address is in, and what they say follows NEXT_PUBLIC_PQ_SWAPS", () => {
  const { VAULT_SWAP_PQ_ADDRESS } = PQ_SWAP;
  const routers = (key: string, list = entries) => list.find((e) => e.key === key)!.rows.filter((r) => r.role === "swap_router");
  const stage = (key: string, list = entries) => list.find((e) => e.key === key)!.rows.find((r) => r.role === "proof_stage")!;
  // as it ships: the addresses on all five mainnets, new swaps still off
  const FIVE = [
    ["robinhood-mainnet", 4663, "GloamVaultSwapV4c", 2],
    ["tempo-mainnet", 4217, "GloamVaultSwapTempo2", 1],
    ["base-mainnet", 8453, "GloamVaultSwapV4c", 0],
    ["ethereum-mainnet", 1, "GloamVaultSwapV4c", 0],
    ["elysium-mainnet", 99901, "GloamVaultSwapV4c", 0],
  ] as const;
  for (const [key, id, contract, before] of FIVE) {
    const [first, ...earlier] = routers(key);
    assert.ok(first && same(first.address, VAULT_SWAP_PQ_ADDRESS[id]!), `${key}: the post-quantum router first`);
    assert.equal(first!.name, "Swap router");
    assert.equal(first!.contract, contract);
    assert.match(first!.what, /post-quantum vault.*Not open for new swaps yet/);
    assert.equal(earlier.length, before, `${key}: the earlier routers stay for refunds`);
    for (const r of earlier) {
      assert.equal(r.name, "Earlier swap router");
      assert.match(r.what, /^Bound to the original vault\. Kept for refunds/);
    }
    assert.doesNotMatch(stage(key).what, /swap/);
  }
  // BNB Chain, when its flag lists it: its post-quantum router alone (it had none on its old vault)
  if (entries.some((e) => e.key === "bnb-mainnet")) {
    const bnb = routers("bnb-mainnet");
    assert.equal(bnb.length, 1, "BNB Chain: one router");
    assert.ok(same(bnb[0]!.address, VAULT_SWAP_PQ_ADDRESS[56]!) && bnb[0]!.contract === "GloamVaultSwapV4c");
    assert.match(bnb[0]!.what, /post-quantum vault.*Not open for new swaps yet/);
  }
  // with new swaps on
  process.env.NEXT_PUBLIC_PQ_SWAPS = "1";
  try {
    const on = dir.contractDirectory(true);
    const rh = routers("robinhood-mainnet", on)[0]!;
    assert.match(rh.what, /sent in parts through the proof stage/);
    assert.match(rh.what, /its owner, the Gloam Owner Safe, can only add a pool, with 3 days of public notice, or take one off/);
    const tempo = routers("tempo-mainnet", on)[0]!;
    assert.match(tempo.what, /Tempo's stablecoin exchange.*No owner, no admin, no upgrade/);
    for (const key of ["base-mainnet", "ethereum-mainnet"]) {
      assert.match(routers(key, on)[0]!.what, /its owner, the Gloam Owner Safe, can only add a pool/, key);
    }
    assert.match(routers("elysium-mainnet", on)[0]!.what, /No upgrade; its owner can only add a pool/);
    for (const [key] of FIVE) assert.match(stage(key, on).what, /cash out, private send or swap/, key);
    if (on.some((e) => e.key === "bnb-mainnet")) {
      assert.match(stage("bnb-mainnet", on).what, /cash out, private send or swap/, "BNB Chain");
      assert.match(routers("bnb-mainnet", on)[0]!.what, /its owner, the Gloam Owner Safe, can only add a pool/, "BNB Chain");
    }
  } finally {
    delete process.env.NEXT_PUBLIC_PQ_SWAPS;
  }
});

console.log(`selftest-contract-directory-pq: ${checks} checks passed`);
