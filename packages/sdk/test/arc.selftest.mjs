/**
 * SDK self-test: Arc mainnet (5042), before and after its pool is filled in.
 *
 * Arc stays hidden until the pool and its deploy block are in src/arc.ts. This
 * file checks that state (chain 5042 is a mainnet on the final keys either way,
 * and the builders refuse it by name), then runs itself again in a child process
 * with a placeholder pool put in before the SDK loads, so the network can be
 * checked: payments only, USDC through its 6-decimal ERC-20 alone, the native
 * coin (the same USDC, 18 decimals) never listed, no testnet, no swaps, the memo
 * board only once it is in. Bad values (the testnet's id, another Gloam chain's
 * id, a plain http RPC, USDC with 18 decimals or another address, a keyed RPC in
 * the file) throw.
 *
 * Arc is born post-quantum: its one vault proves post-quantum (PQ_VAULTS[5042]
 * is that vault, with no move router), pqNetwork never finds an older vault, and
 * a send too large for one transaction goes in parts of at most 131,072 bytes
 * (Arc's transaction pool limit), two parts a transaction.
 *
 * Nothing here reaches any host: fetch throws.
 *
 * Run after build:  node test/arc.selftest.mjs
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

globalThis.fetch = async (url) => {
  throw new Error(`arc selftest: no network calls allowed (${String(url)})`);
};

const arc = await import("../dist/arc.js");
const MODE = process.env.GLOAM_SELFTEST_ARC ?? (arc.arcMainnetConfig() ? "live" : "empty");

// The planned addresses (contracts/deployments/arc-mainnet.json): the post-quantum vault and the memo board.
const POOL = "0xe4AC8ed1B6B0B6a7e74D2182A9B658A771C81210";
const MEMO = "0x828990FcCe34EF8F813aA4D10641C880E12D1e1a";
if (MODE === "filled" || MODE === "filled-memo") {
  Object.assign(arc.ARC_MAINNET, {
    pool: POOL,
    deployBlock: 34_300_000n,
    ...(MODE === "filled-memo" ? { payMemo: MEMO, payMemoBlock: 34_300_100n } : {}),
  });
}
if (MODE === "keyed") {
  Object.assign(arc.ARC_MAINNET, { rpcUrls: ["https://arc-mainnet.g.alchemy.com/v2/abcdefghijklmnopqrstuvwx"] });
  // The SDK builds its networks as it loads, so a keyed RPC in the file stops it there.
  let err = null;
  await import("../dist/index.js").catch((e) => (err = e));
  if (!err || !/API key/.test(err.message)) {
    console.error("FAIL: a keyed RPC in src/arc.ts must stop the SDK from loading", err?.message);
    process.exit(1);
  }
  console.log("arc selftest (keyed): 1 check passed");
  process.exit(0);
}
const sdk = await import("../dist/index.js");

let checks = 0;
function assert(cond, msg) {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exit(1);
  }
  checks++;
}
async function rejects(p, re, msg) {
  try {
    await p;
  } catch (e) {
    assert(re.test(String(e?.message ?? e)), `${msg} (threw: ${e?.message ?? e})`);
    return e;
  }
  assert(false, `${msg} (did not throw)`);
}
function throws(fn, re, msg) {
  try {
    fn();
  } catch (e) {
    assert(re.test(String(e?.message ?? e)), `${msg} (threw: ${e?.message ?? e})`);
    return;
  }
  assert(false, `${msg} (did not throw)`);
}

const NO_LIMIT = (1n << 128n) - 1n;
const USDC = "0x3600000000000000000000000000000000000000";
const ZERO = "0x0000000000000000000000000000000000000000";

// ── the values, pool or not ────────────────────────────────────────────────────────
{
  assert(sdk.ARC_MAINNET_CHAIN_ID === 5042 && arc.ARC_MAINNET.chainId === 5042, "chain id 5042");
  assert(arc.ARC_MAINNET.usdc.address === USDC && arc.ARC_MAINNET.usdc.decimals === 6, "USDC's ERC-20 view, 6 decimals (checked on chain)");
  assert(arc.ARC_MAINNET.rpcUrls[0] === "https://rpc.mainnet.arc.io", "Arc's own RPC first (it keeps every log)");
  assert(arc.ARC_MAINNET.explorerUrl === "https://explorer.arc.io", "Arc's explorer");
  assert(sdk.ARC_MAINNET_CHAIN.id === 5042 && sdk.ARC_MAINNET_CHAIN.nativeCurrency.symbol === "USDC" && sdk.ARC_MAINNET_CHAIN.nativeCurrency.decimals === 18, "viem chain: 5042, gas in USDC with 18 decimals");
  assert(sdk.ARC_MAINNET_CHAIN.rpcUrls.default.http[0] === "https://rpc.mainnet.arc.io", "viem chain carries the file's RPC");
  assert(sdk.ARC_MAINNET_CHAIN.contracts?.multicall3?.address?.toLowerCase() === "0xca11bde05977b3631167028862be2a173976ca11", "Multicall3 at its usual address");

  const assets = sdk.arcMainnetAssets();
  assert(assets.length === 1 && assets[0].symbol === "USDC" && assets[0].address === USDC && assets[0].decimals === 6, "USDC alone, through the ERC-20");
  assert(!assets.some((a) => a.address === ZERO), "the native coin is never listed");
  assert(assets[0].depositLimit.perDeposit === NO_LIMIT && assets[0].depositLimit.total === NO_LIMIT, "USDC: no limit, like Base");

  assert(sdk.isMainnetChainId(5042) && sdk.isPaymentsPoolChainId(5042), "5042 is a mainnet payments pool");
  assert(sdk.ceremonyForChainId(5042) === "production", "a shareable proof (funds, payment) for 5042 uses the final keys");
  // Born post-quantum: no Groth16 vault, ever.
  assert(sdk.isPqOnlyChain(5042) && sdk.PQ_ONLY_CHAIN_IDS.has(5042), "Arc is born post-quantum");
  assert([1, 56, 4663, 4217, 8453, 99901, 84532].every((id) => !sdk.isPqOnlyChain(id)), "no chain that moved is born post-quantum");
  assert(sdk.proofSystemOf(5042, POOL) === "pq" && sdk.proofSystemOf(5042, "0x1111111111111111111111111111111111111111") === "pq", "every vault on Arc proves post-quantum");
  assert(sdk.proofSystemOf(5042, null) === "groth16" || sdk.proofSystemOf(5042, null) === "pq", "no pool, no vault to name");
  {
    const v = sdk.networkVaults({ chainId: 5042, pool: POOL, deployBlock: 1n });
    assert(v.current.pool === POOL && v.current.proofSystem === "pq" && v.legacy === null && v.router === null, "networkVaults: the vault itself, post-quantum, nothing older, no router");
    const p = sdk.pqNetwork({ chainId: 5042, pool: POOL, deployBlock: 1n });
    assert(p.pool === POOL && p.proofSystem === "pq" && p.legacyPool === null && p.moveRouter === null, "pqNetwork: the same");
    // even a table that names another vault for 5042 never turns Arc's own into an old vault
    const other = sdk.networkVaults({ chainId: 5042, pool: POOL, deployBlock: 1n }, { 5042: { pool: MEMO, deployBlock: 2, router: null } });
    assert(other.current.pool === POOL && other.legacy === null, "a table never gives Arc an old vault");
  }
  // A cash out or private send too large for one transaction: parts of at most 131,072 bytes, two a transaction.
  assert(sdk.txMaxBytes(5042) === 131_072, "Arc's transaction pool takes 131,072 bytes (encoded)");
  assert(sdk.partsPerTx(5042) === 2, "two parts a transaction on Arc");
  assert(sdk.circuitArtifactUrls("shield", 5042).zkey.endsWith("/final/shield_final.zkey"), "final-key artifacts for 5042");
  assert(sdk.networkName(5042) === "Arc", "named Arc");
  assert(!sdk.isMainnetChainId(5042002) && sdk.ceremonyForChainId(5042002) === "dev", "5042002, Arc's testnet, is not a Gloam chain");
  assert(sdk.testnetNetwork("arc") === null, "no Gloam testnet on Arc");
  assert(sdk.treeLogRange(5042) === 9_999n, "9,999 blocks a log read (rpc.mainnet.arc.io refuses 10,000)");

  // bad values throw
  const good = { ...arc.ARC_MAINNET, pool: POOL, deployBlock: 1n };
  throws(() => arc.checkArcMainnet({ ...good, chainId: 5042002 }), /testnet/, "the testnet's id is refused");
  throws(() => arc.checkArcMainnet({ ...good, chainId: 8453 }), /another chain Gloam runs on/, "Base's id is refused");
  throws(() => arc.checkArcMainnet({ ...good, chainId: 56 }), /another chain Gloam runs on/, "BNB Chain's id is refused");
  throws(() => arc.checkArcMainnet({ ...good, chainId: 5043 }), /must be 5042/, "any other id is refused");
  throws(() => arc.checkArcMainnet({ ...good, rpcUrls: ["http://arc.example"] }), /https/, "a plain http RPC is refused");
  throws(() => arc.checkArcMainnet({ ...good, rpcUrls: [] }), /at least one/, "no RPC is refused");
  throws(() => arc.checkArcMainnet({ ...good, pool: ZERO }), /pool/, "the zero address is not a pool");
  throws(() => arc.checkArcMainnet({ ...good, deployBlock: 0n }), /deploy block/, "block 0 is not a deploy block");
  throws(() => arc.checkArcMainnet({ ...good, usdc: { address: USDC, decimals: 18 } }), /must be 6/, "USDC with the native coin's 18 decimals is refused");
  throws(() => arc.checkArcMainnet({ ...good, usdc: { address: ZERO, decimals: 6 } }), /0x3600/, "the native coin as USDC is refused");
  throws(() => arc.checkArcMainnet({ ...good, payMemo: MEMO, payMemoBlock: null }), /payMemoBlock/, "a board needs its block");
  assert(arc.checkArcMainnet({ ...good, pool: null }) === null, "no pool: not there yet");
  assert(arc.checkArcMainnet({ ...good, explorerUrl: "https://explorer.arc.io/" }).explorerUrl === "https://explorer.arc.io", "explorer trailing slash dropped");
  // Arc's id is taken by no other chain's config either.
  throws(() => sdk.checkBnbMainnet({ ...sdk.BNB_MAINNET, chainId: 5042 }), /another chain Gloam runs on/, "BNB Chain's check refuses Arc's id");
}

// ── before the pool is in ──────────────────────────────────────────────────────────
if (MODE === "empty") {
  assert(arc.arcMainnetConfig() === null, "no pool: no config");
  assert(sdk.mainnetNetwork("arc") === null, "no pool: no mainnet network");
  assert(!sdk.gloamNetworks().some((n) => n.chainId === 5042), "no pool: not in gloamNetworks()");
  assert(sdk.networkForChainId(5042) === undefined, "no pool: networkForChainId(5042) is nothing");
  throws(() => sdk.poolForChainId(5042), /Arc mainnet is not in this version/, "builders refuse 5042 by name");
  assert(!(5042 in sdk.PAY_MEMO_BOARDS) || sdk.PAY_MEMO_BOARDS[5042] === null, "no board yet");
}

// ── with the pool in ────────────────────────────────────────────────────────────────
if (MODE === "filled" || MODE === "filled-memo" || MODE === "live") {
  const n = sdk.mainnetNetwork("arc");
  assert(n && n.key === "arc-mainnet" && n.label === "Arc" && n.family === "arc", "the network");
  assert(n.chainId === 5042 && !n.testnet && n.ceremony === "production" && !n.nativeShield, "mainnet, final keys for shareable proofs, no native deposits");
  if (MODE !== "live") assert(n.pool === POOL && n.deployBlock === 34_300_000n, "pool and deploy block from the file");
  // The post-quantum vault: PQ_VAULTS names the same vault, no router; pqNetwork changes nothing but the proof system.
  const row = sdk.pqVaultFor(5042);
  assert(row && row.pool.toLowerCase() === n.pool.toLowerCase() && row.deployBlock === n.deployBlock && row.router === null, "PQ_VAULTS[5042] is Arc's vault, with no move router");
  const pn = sdk.pqNetwork(n);
  assert(pn.pool === n.pool && pn.deployBlock === n.deployBlock && pn.proofSystem === "pq" && pn.legacyPool === null && pn.moveRouter === null, "pqNetwork: Arc's own vault, post-quantum, nothing to move from");
  assert(sdk.proofSystemOf(5042, n.pool) === "pq", "its vault proves post-quantum");
  assert(n.assets.every((a) => a.address !== ZERO), "never address(0)");
  assert(n.rpcUrl === "https://rpc.mainnet.arc.io" && n.explorerUrl === "https://explorer.arc.io" && n.historyRpc === null, "RPC and explorer");
  assert(!n.logCanary, "no pruned-logs canary: the RPC keeps every log");
  assert(sdk.gloamNetworks().at(-1 - sdk.gloamNetworks().filter((x) => x.testnet).length).key === "arc-mainnet", "Arc is the last mainnet");
  assert(sdk.networkForChainId(5042) === n && sdk.getGloamNetwork("arc-mainnet") === n, "found by chain id and key");
  assert(sdk.poolForChainId(5042) === n.pool, "builders find the pool");
  sdk.assertDepositAllowed(5042, USDC, 1_000_000n);
  throws(() => sdk.assertDepositAllowed(5042, ZERO, 10n ** 18n), /takes no native deposits/, "a native deposit is refused (it is the same USDC)");
  throws(() => sdk.assertDepositAllowed(5042, "0x0000000000000000000000000000000000001234", 1n), /does not list/, "an unlisted token is refused");
  assert(sdk.cashOutTargetProblem(n.pool, { chainId: 5042 }) === sdk.CASH_OUT_TO_VAULT_MESSAGE, "cash out to the vault refused");
  assert(sdk.cashOutTargetProblem(USDC, { chainId: 5042 }) === sdk.CASH_OUT_TO_TOKEN_MESSAGE, "cash out to USDC's contract refused");
  assert(sdk.cashOutTargetProblem("0x76b7E410a227c888aBD2Bdc24Ee32E094B0FD4D8", { chainId: 5042 }) === null, "a wallet is fine");
  await rejects(sdk.planVaultSwap(null, 5042, { assetIn: USDC, assetOut: USDC, amountIn: 1n, feeBps: 50 }), /not on Arc yet/, "a swap on Arc is refused by name");
  if (MODE === "filled") assert(n.payMemo === null && !sdk.PAY_MEMO_BOARDS[5042], "no board until it is in");
  if (MODE === "filled-memo") {
    assert(n.payMemo === MEMO, "board on the network");
    assert(sdk.PAY_MEMO_BOARDS[5042]?.address === MEMO && sdk.PAY_MEMO_BOARDS[5042].deployBlock === 34_300_100n, "board scanned for incoming payments");
    assert(sdk.cashOutTargetProblem(MEMO, { chainId: 5042 }) === sdk.CASH_OUT_TO_BOARD_MESSAGE, "cash out to the board refused");
  }
}

console.log(`arc selftest (${MODE}): ${checks} checks passed`);

// ── the other states, each in its own process ──────────────────────────────────────
if (!process.env.GLOAM_SELFTEST_ARC && MODE === "empty") {
  const self = fileURLToPath(import.meta.url);
  for (const mode of ["filled", "filled-memo", "keyed"]) {
    const r = spawnSync(process.execPath, [self], { env: { ...process.env, GLOAM_SELFTEST_ARC: mode }, encoding: "utf8" });
    process.stdout.write(r.stdout);
    if (r.status !== 0) {
      process.stderr.write(r.stderr);
      console.error(`FAIL: arc selftest (${mode}) exited ${r.status}`);
      process.exit(1);
    }
  }
}
