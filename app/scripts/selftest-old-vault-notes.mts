/**
 * Self-test: notes left in the vault a network moved from (review, 10 December 2026).
 *
 * A private swap made before a network moved to its post-quantum vault went through a router
 * bound to the old vault, so its refund note is in the old vault. Before the fix the app's
 * lookup of a note's network (lib/cashOutSplit networkOfNote) matched only the new vault: the
 * escrow's payment was never looked for, the refund never finished, the exit threw, and the
 * sync (lib/claimSweep reconcileClaims) never read the note at all. Covers:
 *
 *  - networkOfNote: a note in the old vault gets that vault (address, first block, Groth16),
 *    one in the new vault the network as it is, one in neither nothing
 *  - claimEnvsFor: the sync reads the network's vault and, once it moved, the old one
 *  - reconcileClaims, with no env (as the page runs it): a pending refund note in the old
 *    vault whose money waits at its escrow is read there and marked returning, and the
 *    refund is tried against the old vault's history
 *
 * fetch is stubbed: nothing reaches any host.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-old-vault-notes.mts
 */
import assert from "node:assert/strict";
import "./browser-shim.mjs";
import {
  decodeFunctionData,
  encodeFunctionResult,
  multicall3Abi,
  toFunctionSelector,
  toHex,
  type Address,
  type Hex,
} from "viem";

process.env.NEXT_PUBLIC_PQ_VAULTS = "1";

const { getNetwork, setShownNetworkKey } = await import("../src/lib/networks");
const { setAllNotes, getAllNotes } = await import("../src/lib/noteVault");
const { inOldVault, networkOfNote } = await import("../src/lib/cashOutSplit");
const claimSweep = await import("../src/lib/claimSweep");
const { escrowAddress, refundEscrowKey, routesBetween, swapRouterFor, VAULT_SWAP_V2_ROUTER } = await import("../src/lib/vaultSwap");
type LocalNote = import("../src/lib/shield").LocalNote;

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const rh = getNetwork("robinhood-mainnet");
assert.equal(rh.proofSystem, "pq", "Robinhood Chain points at its post-quantum vault in this test");
const OLD = rh.legacyVault!.pool;
const NEW = rh.pool!;
setShownNetworkKey("robinhood-mainnet");

// ---------------------------------------------------------------- fake chain

const SEL = {
  isSpent: toFunctionSelector("isSpent(bytes32)"),
  spent: toFunctionSelector("spent(bytes32)"),
  commitmentSeen: toFunctionSelector("commitmentSeen(bytes32)"),
  balanceOf: toFunctionSelector("balanceOf(address)"),
};
const word = (v: bigint | boolean) => `0x${BigInt(v).toString(16).padStart(64, "0")}` as Hex;
const chain = {
  /** nullifiers each vault has spent: vault (lowercase) -> nullifiers (lowercase) */
  spent: new Map<string, Set<string>>(),
  /** what an escrow holds, by address (lowercase) */
  held: new Map<string, bigint>(),
  /** every vault or token read: where, and which function */
  reads: [] as { to: string; sel: string }[],
  /** eth_getLogs asked of each address (lowercase) */
  logs: [] as string[],
};
function readOne(to: string, data: Hex): Hex {
  const sel = data.slice(0, 10);
  chain.reads.push({ to: to.toLowerCase(), sel });
  const arg = `0x${data.slice(10, 74)}`.toLowerCase();
  if (sel === SEL.isSpent || sel === SEL.spent) return word(chain.spent.get(to.toLowerCase())?.has(arg) ?? false);
  if (sel === SEL.commitmentSeen) return word(false);
  if (sel === SEL.balanceOf) return word(chain.held.get(`0x${arg.slice(26)}`) ?? 0n);
  throw new Error(`fake chain: eth_call ${sel} at ${to}`);
}
type RpcReq = { id: number; method: string; params?: unknown[] };
function answer(r: RpcReq): unknown {
  switch (r.method) {
    case "eth_chainId":
      return toHex(4663);
    case "eth_blockNumber":
      return toHex(140_000_000n);
    case "eth_getLogs": {
      const f = r.params?.[0] as { address?: string | string[] };
      for (const a of [f?.address ?? []].flat()) chain.logs.push(String(a).toLowerCase());
      return [];
    }
    case "eth_call": {
      const call = r.params?.[0] as { to?: string; data?: string; input?: string };
      const to = String(call?.to);
      const data = (call?.data ?? call?.input ?? "0x") as Hex;
      // reads made together go out as one Multicall3 call
      if (data.startsWith(toFunctionSelector("aggregate3((address,bool,bytes)[])"))) {
        const calls = decodeFunctionData({ abi: multicall3Abi, data }).args[0] as readonly { target: Address; callData: Hex }[];
        return encodeFunctionResult({
          abi: multicall3Abi,
          functionName: "aggregate3",
          result: calls.map((c) => ({ success: true, returnData: readOne(c.target, c.callData) })),
        });
      }
      return readOne(to, data);
    }
    default:
      throw new Error(`fake chain: ${r.method}`);
  }
}
globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body));
  const one = (r: RpcReq) => {
    try {
      return { jsonrpc: "2.0", id: r.id, result: answer(r) };
    } catch (e) {
      return { jsonrpc: "2.0", id: r.id, error: { code: -32000, message: (e as Error).message } };
    }
  };
  return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

// ---------------------------------------------------------------- tests

await test("networkOfNote: a note in the old vault gets that vault, with its first block and Groth16", () => {
  const old = networkOfNote({ chainId: rh.chainId, pool: OLD });
  assert.ok(old, "found");
  assert.equal(old!.key, rh.key);
  assert.ok(same(old!.pool!, OLD), "the old vault's address");
  assert.equal(old!.deployBlock, rh.legacyVault!.deployBlock, "its first block, where its logs start");
  assert.equal(old!.proofSystem, "groth16");
  const now = networkOfNote({ chainId: rh.chainId, pool: NEW });
  assert.ok(now && same(now.pool!, NEW) && now.proofSystem === "pq", "a note in the new vault: the network as it is");
  assert.equal(networkOfNote({ chainId: rh.chainId, pool: "0x000000000000000000000000000000000000dEaD" }), undefined, "neither vault");
  assert.equal(inOldVault({ chainId: rh.chainId, pool: OLD }), true);
  assert.equal(inOldVault({ chainId: rh.chainId, pool: NEW }), false);
});

await test("claimEnvsFor: the sync reads the network's vault and, once it moved, the old one", () => {
  const envs = claimSweep.claimEnvsFor(rh);
  assert.deepEqual(envs.map((e) => e.pool?.toLowerCase()), [NEW.toLowerCase(), OLD.toLowerCase()]);
  assert.ok(envs.every((e) => e.chainId === rh.chainId));
  const unmoved = { ...rh, legacyVault: null, moveRouter: null };
  assert.equal(claimSweep.claimEnvsFor(unmoved).length, 1, "a network that never moved: its one vault");
});

await test("reconcileClaims, as the page runs it: a pre-move swap's refund in the old vault is read there and marked returning", async () => {
  const router = VAULT_SWAP_V2_ROUTER[4663]!;
  const v2 = swapRouterFor(4663, router)!;
  assert.ok(v2 && !v2.pq, "the router the swap went through, bound to the old vault");
  const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Address;
  const GLOAM = "0xDcD885F5c60b3aD49F6D58718696417314e8724d" as Address;
  const route = routesBetween(USDG, GLOAM, v2)[0]!;
  const nullifier = `0x${"a1".repeat(32)}` as Hex;
  const commitment = `0x${"0b".repeat(32)}` as Hex;
  const refundAmount = 99_500_000n;
  const vaultSwap = {
    router,
    assetIn: USDG,
    amountIn: "100000000",
    out: { commitment: `0x${"0c".repeat(32)}` as Hex, asset: GLOAM, amount: "500000000000000000000" },
    route,
  };
  const escrow = escrowAddress(router, USDG, refundEscrowKey(vaultSwap, nullifier, commitment, refundAmount));
  chain.spent.set(OLD.toLowerCase(), new Set([nullifier.toLowerCase()]));
  chain.held.set(escrow.toLowerCase(), refundAmount);
  const refund: LocalNote = {
    id: "swap-refund-old",
    chainId: rh.chainId,
    pool: OLD,
    asset: USDG,
    amountWei: refundAmount.toString(),
    commitment,
    secret: `0x${"0d".repeat(31)}`,
    bound: true,
    scheme: "poseidon",
    createdAt: Date.now(),
    status: "open",
    source: "local",
    sweepPending: true,
    sweptFrom: { id: "swap-source-old", nullifier },
    vaultSwap,
  };
  await setAllNotes([refund]);
  chain.reads.length = 0;
  chain.logs.length = 0;
  assert.equal(await claimSweep.reconcileClaims(), true, "something changed");
  const after = getAllNotes().find((n) => n.id === refund.id)!;
  assert.equal(after.refundHeld, "returning", "its money waits at the escrow: the refund is on its way back");
  assert.equal(after.sweepPending, true, "still pending until the refund lands");
  assert.ok(chain.reads.some((x) => x.to === OLD.toLowerCase() && x.sel === SEL.isSpent), "the old vault's nullifier read");
  assert.ok(chain.reads.some((x) => x.to === OLD.toLowerCase() && x.sel === SEL.commitmentSeen), "the old vault's commitment read");
  assert.ok(!chain.reads.some((x) => x.to === NEW.toLowerCase()), "nothing asked of the new vault for this note");
  // the refund (finishVaultSwapRefund, not awaited by the sync) looks for the escrow's payment in the old vault
  for (let i = 0; i < 50 && !chain.logs.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(chain.logs.includes(OLD.toLowerCase()), "the escrow's payment is looked for in the old vault's logs");
  assert.ok(!chain.logs.includes(NEW.toLowerCase()));
});

console.log(`\n${passed} passed`);
process.exit(0);
