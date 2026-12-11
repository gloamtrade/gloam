/**
 * Read-only check of the post-quantum swap routers on chain, for after they are deployed
 * and before the PR that switches them on merges (DEPLOY-ROUTER.md, "Switch a chain on").
 *
 * For every chain with an address in VAULT_SWAP_PQ_LIVE (the app's and the SDK's must
 * agree), or the chain ids given on the command line:
 *
 *  - the address is the one pinned: VAULT_SWAP_PQ_ADDRESS, in the app and the SDK, and
 *    contracts/test/fixtures/router-pq.json
 *  - there is code at it, and keccak256 of that code is the reviewed build's runtime code
 *    hash (the fixture's runtimeCodeHash, from contracts/launch/router-pq-fixture.mjs on a
 *    clean compile; VaultSwapPQDeploy.t.sol holds the two together)
 *  - vault() is the chain's post-quantum vault: the SDK's PQ_VAULTS, the fixture and
 *    contracts/deployments/pq-plan.json, which must agree first
 *  - treasury() is the Gloam treasury
 *  - Robinhood Chain, Base, Ethereum and BNB Chain: owner() is the Gloam Owner Safe, with no handover
 *    pending, and the Safe has code and needs at least 2 signatures; Elysium: owner() is the
 *    owner wallet. poolManager() and weth() as pinned.
 *  - Tempo: dex() is Tempo's stablecoin exchange, and the router has no owner()
 *
 * Reads only: eth_getCode and eth_call against public RPCs. No key, nothing signed or sent.
 * It needs the network, so CI doesn't run it; selftest-check-pq-routers.mts checks its logic
 * offline. GLOAM_RPC_URL_<chainId> points a chain at another RPC.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/check-pq-routers-live.mts [chainId ...]
 * Exits 1 when anything does not match.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createPublicClient,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  http,
  keccak256,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
} from "viem";
import { PQ_VAULTS, VAULT_SWAP_PQ_ADDRESS as SDK_PQ_ADDRESS, VAULT_SWAP_PQ_LIVE as SDK_PQ_LIVE } from "@gloamtrade/sdk";
import { VAULT_SWAP_PQ_ADDRESS, VAULT_SWAP_PQ_LIVE } from "../src/lib/vaultSwap";

/** The Gloam Owner Safe (2 of 3): owns the routers on Robinhood Chain, Base, Ethereum and BNB Chain. */
export const OWNER_SAFE: Address = "0x8E74b2b85b40f36771f92392b42BBaeacDC75507";

/** Public RPCs, one per chain (the ones DEPLOY-ROUTER.md dry-runs against). */
export const PUBLIC_RPC: Record<number, string> = {
  4663: "https://rpc.mainnet.chain.robinhood.com",
  4217: "https://rpc.tempo.xyz",
  8453: "https://mainnet.base.org",
  1: "https://ethereum-rpc.publicnode.com",
  99901: "https://rpc.elysium.kinetiq.xyz",
  56: "https://bsc-rpc.publicnode.com",
};

const ABI = parseAbi([
  "function vault() view returns (address)",
  "function treasury() view returns (address)",
  "function owner() view returns (address)",
  "function pendingOwner() view returns (address)",
  "function poolManager() view returns (address)",
  "function weth() view returns (address)",
  "function dex() view returns (address)",
  "function getThreshold() view returns (uint256)",
]);
type Fn = "vault" | "treasury" | "owner" | "pendingOwner" | "poolManager" | "weth" | "dex" | "getThreshold";

/** What a chain's router must read as. */
export type Expected = {
  chainId: number;
  name: string;
  address: Address;
  runtimeCodeHash: Hex;
  vault: Address;
  treasury: Address;
  venue: "v4" | "tempo";
  /** v4 only: the router's owner, the Safe where `safe`. */
  owner?: Address;
  poolManager?: Address;
  weth?: Address;
  /** Tempo only: the stablecoin exchange. */
  dex?: Address;
  /** The owner is the Gloam Owner Safe: check it is a Safe that needs 2 or more signatures. */
  safe: boolean;
};

/** The two reads the check makes. `call` gives the raw answer, or null when the call reverts or there is no code. */
export type Reader = {
  code(at: Address): Promise<Hex | undefined>;
  call(at: Address, data: Hex): Promise<Hex | null>;
};

export type Line = { ok: boolean; what: string };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

type RouterFixture = {
  name: string;
  venue: "v4" | "tempo";
  vault: Address;
  address: Address;
  owner?: Address;
  poolManager?: Address;
  weth?: Address;
  dex?: Address;
  runtimeCodeHash?: Hex;
};

const FIXTURE_URL = new URL("../../contracts/test/fixtures/router-pq.json", import.meta.url);
const PLAN_URL = new URL("../../contracts/deployments/pq-plan.json", import.meta.url);

/**
 * What a chain's post-quantum router must read as, from the fixture, the SDK and the plan.
 * Throws when they disagree with each other: that is a broken checkout, not a deploy to check.
 */
export function expectedFor(chainId: number): Expected {
  const fx = JSON.parse(readFileSync(FIXTURE_URL, "utf8")) as { chains: Record<string, RouterFixture> };
  const plan = JSON.parse(readFileSync(PLAN_URL, "utf8")) as {
    treasury: Address;
    networks: Record<string, { chainId: number; pqVault: Address | null }>;
  };
  const c = fx.chains[String(chainId)];
  if (!c) throw new Error(`no post-quantum router is pinned for chain ${chainId}`);
  if (!c.runtimeCodeHash) throw new Error(`router-pq.json has no runtimeCodeHash for ${c.name}: run contracts/launch/router-pq-fixture.mjs`);
  const pinned = VAULT_SWAP_PQ_ADDRESS[chainId];
  if (!pinned || !same(pinned, c.address) || !same(SDK_PQ_ADDRESS[chainId] ?? "", c.address)) {
    throw new Error(`${c.name}: VAULT_SWAP_PQ_ADDRESS in the app or the SDK is not router-pq.json's ${c.address}`);
  }
  const sdkVault = PQ_VAULTS[chainId]?.pool;
  const planVault = Object.values(plan.networks).find((n) => n.chainId === chainId)?.pqVault;
  if (!sdkVault || !same(sdkVault, c.vault) || !planVault || !same(planVault, c.vault)) {
    throw new Error(`${c.name}: the post-quantum vault differs between the SDK's PQ_VAULTS, router-pq.json and pq-plan.json`);
  }
  const base = {
    chainId,
    name: c.name,
    address: getAddress(c.address),
    runtimeCodeHash: c.runtimeCodeHash,
    vault: getAddress(c.vault),
    treasury: getAddress(plan.treasury),
  };
  if (c.venue === "tempo") return { ...base, venue: "tempo", dex: getAddress(c.dex!), safe: false };
  return {
    ...base,
    venue: "v4",
    owner: getAddress(c.owner!),
    poolManager: getAddress(c.poolManager!),
    weth: getAddress(c.weth!),
    safe: same(c.owner!, OWNER_SAFE),
  };
}

/** The chains to check: every one with an address in VAULT_SWAP_PQ_LIVE, which the app and the SDK must agree on. */
export function liveChains(): number[] {
  const ids = new Set([...Object.keys(VAULT_SWAP_PQ_LIVE), ...Object.keys(SDK_PQ_LIVE)].map(Number));
  for (const id of ids) {
    const a = VAULT_SWAP_PQ_LIVE[id] ?? null;
    const b = SDK_PQ_LIVE[id] ?? null;
    if ((a === null) !== (b === null) || (a && b && !same(a, b))) {
      throw new Error(`VAULT_SWAP_PQ_LIVE[${id}] differs: the app has ${a}, the SDK ${b}`);
    }
  }
  return [...ids].filter((id) => VAULT_SWAP_PQ_LIVE[id]).sort((x, y) => x - y);
}

async function readAddress(r: Reader, at: Address, fn: Fn): Promise<Address | null> {
  const out = await r.call(at, encodeFunctionData({ abi: ABI, functionName: fn }));
  if (!out || out === "0x") return null;
  try {
    return getAddress(decodeFunctionResult({ abi: ABI, functionName: fn, data: out }) as string);
  } catch {
    return null;
  }
}

/** Every check on one router, in order. All `ok` means it is the reviewed build, wired as pinned. */
export async function checkRouter(e: Expected, r: Reader): Promise<Line[]> {
  const lines: Line[] = [];
  const want = (ok: boolean, what: string) => lines.push({ ok, what });
  const eq = async (fn: Fn, expected: Address, label: string) => {
    const got = await readAddress(r, e.address, fn);
    want(got !== null && same(got, expected), got && same(got, expected) ? `${label} ${expected}` : `${label} is ${got ?? "unreadable"}, not ${expected}`);
  };

  const code = await r.code(e.address);
  if (!code || code === "0x") {
    want(false, `no code at ${e.address}: not deployed yet`);
    return lines;
  }
  const hash = keccak256(code);
  want(same(hash, e.runtimeCodeHash), same(hash, e.runtimeCodeHash) ? `runtime code is the reviewed build (${hash})` : `runtime code hash ${hash}, not the reviewed build's ${e.runtimeCodeHash}`);
  await eq("vault", e.vault, "bound to the post-quantum vault");
  await eq("treasury", e.treasury, "treasury");
  if (e.venue === "tempo") {
    await eq("dex", e.dex!, "venue: Tempo's stablecoin exchange");
    const owner = await r.call(e.address, encodeFunctionData({ abi: ABI, functionName: "owner" }));
    want(!owner || owner === "0x", !owner || owner === "0x" ? "no owner" : "owner() answers, but this router should have no owner");
    return lines;
  }
  await eq("owner", e.owner!, e.safe ? "owner: the Gloam Owner Safe" : "owner");
  const pending = await readAddress(r, e.address, "pendingOwner");
  want(pending !== null && same(pending, zeroAddress), pending && same(pending, zeroAddress) ? "no ownership handover pending" : `pendingOwner is ${pending ?? "unreadable"}: a handover is pending`);
  await eq("poolManager", e.poolManager!, "PoolManager");
  await eq("weth", e.weth!, "WETH");
  if (e.safe) {
    const safeCode = await r.code(e.owner!);
    const out = safeCode && safeCode !== "0x" ? await r.call(e.owner!, encodeFunctionData({ abi: ABI, functionName: "getThreshold" })) : null;
    let threshold = 0n;
    try {
      if (out && out !== "0x") threshold = decodeFunctionResult({ abi: ABI, functionName: "getThreshold", data: out }) as bigint;
    } catch {
      threshold = 0n;
    }
    want(threshold >= 2n, threshold >= 2n ? `the Safe needs ${threshold} signatures` : `the owner Safe ${safeCode && safeCode !== "0x" ? `needs ${threshold} signatures, under 2` : "has no code on this chain"}`);
  }
  return lines;
}

/** A Reader over a JSON-RPC URL (viem): eth_getCode, and eth_call at the latest block. */
export function rpcReader(url: string): Reader {
  const client = createPublicClient({ transport: http(url, { timeout: 20_000, retryCount: 2 }) });
  return {
    code: (at) => client.getCode({ address: at }),
    call: async (at, data) => {
      try {
        const { data: out } = await client.call({ to: at, data });
        return out ?? null;
      } catch {
        return null;
      }
    },
  };
}

async function main(): Promise<number> {
  const args = process.argv.slice(2).map((a) => Number(a));
  if (args.some((a) => !Number.isInteger(a) || a <= 0)) {
    console.error("usage: check-pq-routers-live.mts [chainId ...]");
    return 2;
  }
  const ids = args.length ? args : liveChains();
  if (!ids.length) {
    console.log("No post-quantum router is switched on (VAULT_SWAP_PQ_LIVE is empty). Name chain ids to check them anyway.");
    return 0;
  }
  let failed = 0;
  for (const id of ids) {
    const e = expectedFor(id);
    const url = process.env[`GLOAM_RPC_URL_${id}`]?.trim() || PUBLIC_RPC[id];
    if (!url) throw new Error(`no RPC for chain ${id}: set GLOAM_RPC_URL_${id}`);
    console.log(`\n${e.name} (${id}) ${e.address}${VAULT_SWAP_PQ_LIVE[id] ? "" : " [not in VAULT_SWAP_PQ_LIVE]"}`);
    let lines: Line[];
    try {
      lines = await checkRouter(e, rpcReader(url));
    } catch (err) {
      lines = [{ ok: false, what: `could not read the chain: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}` }];
    }
    for (const l of lines) console.log(`  ${l.ok ? "ok  " : "FAIL"} ${l.what}`);
    if (lines.some((l) => !l.ok)) failed++;
  }
  console.log(failed ? `\n${failed} of ${ids.length} not as pinned. Don't merge the switch.` : `\nAll ${ids.length} as pinned.`);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
