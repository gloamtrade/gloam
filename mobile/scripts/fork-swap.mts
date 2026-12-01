/**
 * Private swaps from the phone, end to end on a local anvil fork of Robinhood
 * Chain, against the LIVE vault and swap router, with REAL Groth16 proofs made by
 * the phone's own engine (the WebView page's scripts evaluated as-is, the
 * production circuits and the ceremony-final keys) and checked by the real
 * verifiers the vault calls.
 *
 *  1. the router's coins the phone knows, and a quote (engine swapQuote)
 *  2. a real 100 USDG note: a real shield proof from the engine, a real deposit
 *  3. planSwap + executeSwap (the app's own code): both new notes saved and
 *     backed up before anything is sent, the swap sent as the relay sends it,
 *     the new note counted, the refund note retired, a swap record kept;
 *     swapOutcome reads "swapped"
 *  4. someone sends the note's unshield alone first: the same swap call puts the
 *     money back as the refund note, and the phone counts the refund
 *  5. the vault's deposit limit lowered under the refund (the 1 December 2026
 *     report): the quote stops with refund_wont_fit and what would pass
 *
 * Nothing is broadcast to the real chain: anvil impersonates every account it
 * needs. The relay is stood in for by sending the router call the relay would
 * send (the proofs are the authorization, so the sender doesn't matter).
 *
 * Run (needs foundry's anvil):
 *   GLOAM_CIRCUITS_DIR=<a checkout>/app/public/circuits npx tsx scripts/fork-swap.mts
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import vm from 'node:vm';
import { fieldToHex, hexToField, noteCommitmentPoseidon } from '@gloamtrade/sdk';
import { createPublicClient, encodeFunctionData, formatUnits, http, parseAbi, parseUnits, toHex, type Address, type Hex, type PublicClient } from 'viem';

process.env.EXPO_PUBLIC_MONEY_LIVE = '1';
process.env.EXPO_PUBLIC_MONEY_SEND_LIVE = '1';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
  console.log(`ok  ${m}`);
};

const localCircuits = process.env.GLOAM_CIRCUITS_DIR;
const realFetch = globalThis.fetch;
if (localCircuits) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const m = url.match(/^https:\/\/www\.gloam\.trade\/circuits\/(.+)$/);
    if (m) return new Response(readFileSync(`${localCircuits}/${m[1]}`));
    return realFetch(input, init);
  }) as typeof fetch;
}

const { MONEY_NETWORKS } = await import('../src/money/config');
const { CIRCUITS } = await import('../src/money/prover/artifacts');
const { ENGINE_SOURCE } = await import('../src/money/prover/engine.generated');
const { answer, attach, request } = await import('../src/money/prover/host');
const { BRIDGE, RUNNER } = await import('../src/money/prover/page');
const { SNARKJS_SOURCE } = await import('../src/money/prover/snarkjs.generated');
const spendMod = await import('../src/money/spend');
const { keysFromSecret, openBackup } = await import('../src/money/recovery');
const { sealBackup } = await import('../src/money/backupWrite');
const { potsOf, planSwap, executeSwap, quoteSwapOf, swapTokensOn } = spendMod;
type EngineAnswer = import('../src/money/prover/types').EngineAnswer;
type PhoneNote = import('../src/money/vault/seal').PhoneNote;
type SpendEngine = import('../src/money/spend').SpendEngine;

// ---------------------------------------------------------------- the WebView, as this process
const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.self = globalThis;
g.Worker = class {
  constructor() {
    throw new Error('No workers here');
  }
};
g.ReactNativeWebView = {
  postMessage: (raw: string) => {
    if (answer(raw) === 'ready') attach((js) => void vm.runInThisContext(js));
  },
};
for (const src of [SNARKJS_SOURCE, RUNNER, ENGINE_SOURCE, BRIDGE]) vm.runInThisContext(src);
const ask = <K extends keyof EngineAnswer>(req: { op: K } & Record<string, unknown>) => request<EngineAnswer[K]>(req as never);

// ---------------------------------------------------------------- the fork
const PORT = 8791;
const url = `http://127.0.0.1:${PORT}`;
const anvil = spawn(`${homedir()}/.foundry/bin/anvil`, ['--fork-url', 'https://rpc.mainnet.chain.robinhood.com', '--port', String(PORT), '--timeout', '90000', '--retries', '12', '--silent'], { stdio: 'ignore' });
process.on('exit', () => anvil.kill('SIGTERM'));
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
// Robinhood Chain's blocks carry no blob fields, which anvil wants on the head: one local block has them.
await raw('evm_mine');

const live = MONEY_NETWORKS.find((n) => n.chainId === 4663)!;
const net = { ...live, rpc: [url] };
const usdg = net.stables.find((t) => t.symbol === 'USDG')!;
const gloam = net.priced.find((t) => t.symbol === 'GLOAM')!;
const VAULT = net.pool as Address;
const POOL_MANAGER: Address = '0x8366a39cc670b4001a1121b8f6a443a643e40951';
const GUARD: Address = '0x183e915113cbeF42Bc15a342EC48307e184ECEAB';
const DEPOSITOR: Address = '0x00000000000000000000000000000000de90517e';
const RELAYER: Address = '0x000000000000000000000000000000000000dEaD';
const STRANGER: Address = '0x0000000000000000000000000000000000057a9e';
const OWNER: Address = '0x1111111111111111111111111111111111111111';
for (const a of [POOL_MANAGER, GUARD, DEPOSITOR, RELAYER, STRANGER]) {
  await raw('anvil_impersonateAccount', [a]);
  await raw('anvil_setBalance', [a, toHex(parseUnits('100', 18))]);
}

const vaultAbi = parseAbi([
  'function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes proof) payable',
  'function unshield(bytes proof, bytes32 root, bytes32 nullifier, address asset, address to, uint256 amount)',
  'function currentRoot() view returns (bytes32)',
  'function commitmentSeen(bytes32) view returns (bool)',
  'function isSpent(bytes32) view returns (bool)',
  'function deposited(address) view returns (uint256)',
  'function depositLimit(address) view returns (uint128, uint128)',
  'function lowerDepositLimit(address, uint128, uint128)',
]);
const tokenAbi = parseAbi(['function transfer(address,uint256)', 'function approve(address,uint256)', 'function balanceOf(address) view returns (uint256)']);

async function tx(from: Address, to: Address, data: Hex) {
  const hash = (await raw('eth_sendTransaction', [{ from, to, data, gas: toHex(12_000_000n) }])) as Hex;
  await raw('evm_mine').catch(() => {});
  return client.waitForTransactionReceipt({ hash });
}

const TREE_SLOT = 4n; // nextIndex 4, currentRoot 5, filledSubtrees 6.., zeros 26.. (forge inspect ShieldPoolCore)
/** The path of the leaf about to go in, from the vault's own storage. */
async function nextLeafPath() {
  const slot = (i: bigint) => client.getStorageAt({ address: VAULT, slot: toHex(i, { size: 32 }) }).then((v) => BigInt(v ?? 0));
  const index = await slot(TREE_SLOT);
  const elements: bigint[] = [];
  const indices: number[] = [];
  let at = index;
  for (let i = 0n; i < 20n; i++) {
    const odd = at % 2n === 1n;
    indices.push(odd ? 1 : 0);
    elements.push(await slot(odd ? TREE_SLOT + 2n + i : TREE_SLOT + 22n + i));
    at /= 2n;
  }
  return { index, elements, indices };
}

/** A real note: a real shield proof from the phone's engine, a real deposit into the live vault on the fork. */
async function realNote(amount: bigint, id: string) {
  const made = await ask({ op: 'makeNote', amountWei: amount.toString(), asset: usdg.address });
  const shield = await ask({ op: 'proveShield', secret: made.secret, commitment: made.commitment, amountWei: amount.toString(), asset: usdg.address, files: CIRCUITS.shield });
  const at = await nextLeafPath();
  await tx(POOL_MANAGER, usdg.address, encodeFunctionData({ abi: tokenAbi, functionName: 'transfer', args: [DEPOSITOR, amount] }));
  await tx(DEPOSITOR, usdg.address, encodeFunctionData({ abi: tokenAbi, functionName: 'approve', args: [VAULT, amount] }));
  const dep = await tx(DEPOSITOR, VAULT, encodeFunctionData({ abi: vaultAbi, functionName: 'shieldBound', args: [usdg.address, amount, made.commitment, shield.proofBytes] }));
  if (dep.status !== 'success') throw new Error('deposit reverted');
  const root = (await client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'currentRoot' })) as Hex;
  const path = { leafIndex: Number(at.index), leaf: hexToField(made.commitment).toString(), pathElements: at.elements.map(String), pathIndices: at.indices.map(String), root: BigInt(root).toString() };
  const note: PhoneNote = {
    id,
    chainId: net.chainId,
    pool: net.pool,
    asset: usdg.address,
    amountWei: amount.toString(),
    commitment: made.commitment,
    secret: made.secret,
    nullifier: made.nullifier,
    createdAt: Date.now(),
    status: 'open',
    source: 'local',
  };
  return { note, path };
}

// ---------------------------------------------------------------- the phone's side
/** The engine as the app calls it, with the note's path handed in (the fork's tree would take a full log scan). */
function engineWith(path: unknown): SpendEngine {
  return {
    proveSend: () => Promise.reject(new Error('no sends here')),
    proveCashOut: () => Promise.reject(new Error('no cash outs here')),
    cashOutCheck: async () => ({ problem: null }),
    leafOf: async () => ({ found: true }),
    swapAssets: (chainId) => ask({ op: 'swapAssets', chainId }),
    swapQuote: (pr, assetIn, assetOut, amountIn) => ask({ op: 'swapQuote', ...pr, assetIn, assetOut, amountIn: amountIn.toString() }),
    proveSwap: (pr, n, assetOut, quoteId) => ask({ op: 'proveSwap', ...pr, note: n, path, assetOut, ...(quoteId ? { quoteId } : {}), files: { shield: CIRCUITS.shield, unshield: CIRCUITS.unshield } }),
    swapOutcome: (recovery, rpc) => ask({ op: 'swapOutcome', recovery, rpc }),
  };
}

/** The phone's sealed notes, in memory. */
function memStore() {
  const kept: PhoneNote[] = [];
  return {
    kept,
    list: async () => kept,
    add: async (n: PhoneNote[]) => (kept.push(...n), n.length),
    update: async (id: string, patch: Partial<PhoneNote>) => {
      const i = kept.findIndex((x) => x.id === id);
      if (i >= 0) kept[i] = { ...kept[i], ...patch };
    },
    remove: async (id: string) => {
      const i = kept.findIndex((x) => x.id === id);
      if (i >= 0) kept.splice(i, 1);
    },
  };
}

/** gloam.trade's backup, in memory, holding a real sealed backup. */
const keys = keysFromSecret(new Uint8Array(32).fill(7));
let blob = { c: sealBackup(keys, { v: 1, savedAt: 1, notes: [] }), n: 1, t: 1 };
const backup = {
  get: async () => blob,
  put: async (b: { c: string; n: number }) => {
    if (b.n !== blob.n + 1) return { status: 409 };
    blob = { c: b.c, n: b.n, t: Date.now() };
    return { status: 200, data: { n: b.n, t: blob.t } };
  },
};

/** The relay, stood in for: the router call it would send, from its own account. */
function relayFor(planned: () => EngineAnswer['proveSwap'] | null, posted: Record<string, unknown>[]) {
  return {
    post: async (body: Record<string, unknown>) => {
      posted.push(body);
      const swap = planned();
      if (!swap || body.action !== 'swap') throw new spendMod.RelayError('Not a swap', 'bad_request');
      const hash = (await raw('eth_sendTransaction', [{ from: RELAYER, to: swap.wallet.to, data: swap.wallet.data, gas: toHex(12_000_000n) }])) as Hex;
      await raw('evm_mine').catch(() => {});
      return { hash };
    },
  };
}

const fmt = (v: bigint, d: number) => formatUnits(v, d);
const seen = (c: string) => client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'commitmentSeen', args: [c as Hex] });
const opens = async (n: { secret: string; commitment: string; amountWei: string; asset: string }) =>
  fieldToHex(await noteCommitmentPoseidon(hexToField(n.secret), BigInt(n.amountWei), n.asset)).toLowerCase() === n.commitment.toLowerCase();
console.log(`Robinhood Chain fork at block ${(await client.getBlock()).number}, live vault ${VAULT}`);

// ---------------------------------------------------------------- 1. coins and a quote
const probe = engineWith(null);
const coins = await swapTokensOn(net, probe);
ok(coins.some((t) => t.symbol === 'USDG') && coins.some((t) => t.symbol === 'GLOAM'), `the router's coins the phone knows: ${coins.map((t) => t.symbol).join(', ')}`);
const amount = parseUnits('100', 6);
const q = await quoteSwapOf({ net, from: usdg, to: gloam, amountWei: amount }, probe);
ok(q.quote && q.quote.amountOut > 0n && q.quote.routerVersion !== 3, `100 USDG quotes ${q.quote ? fmt(q.quote.amountOut, 18) : '?'} GLOAM through router v${q.quote?.routerVersion}${q.stop ? ` (${q.stop.message})` : ''}`);
const same = await quoteSwapOf({ net, from: usdg, to: usdg, amountWei: amount }, probe).catch((e: Error) => e.message);
ok(typeof same === 'string' && /two different/.test(same), 'a swap to the same coin is refused');

// ---------------------------------------------------------------- 2-3. a real note, swapped by the app's own code
{
  const { note, path } = await realNote(amount, '1700000000001-0xa1');
  ok(await seen(note.commitment), 'a real 100 USDG note in the live vault (real shield proof from the engine)');
  const engine = engineWith(path);
  const store = memStore();
  store.kept.push(note);
  const pots = await potsOf(store.kept, async () => new Set());
  ok(pots.find((p) => p.token.symbol === 'USDG')?.largestWei === amount, 'the note is in the USDG pot');
  const t0 = Date.now();
  const plan = await planSwap({ notes: store.kept, net, from: usdg, to: gloam, amountWei: amount, quote: q.quote!, owner: OWNER, engine, client, spent: async () => new Set() });
  console.log(`    three proofs on the engine: files ${plan.swap!.loadMs} ms, prove ${plan.swap!.proveMs} ms (total ${Date.now() - t0} ms)`);
  ok(plan.mode === 'whole' && plan.swap && plan.dryRun.ok, `a whole-note swap, proved, and the router's call dry-runs (${plan.dryRun.detail ?? 'ok'})`);
  const s = plan.swap!;
  ok((await opens(s.out)) && (await opens(s.refund)), 'both new notes open in the SDK');
  ok(s.out.asset.toLowerCase() === gloam.address.toLowerCase() && BigInt(s.out.amountWei) >= q.quote!.amountOut && s.refund.asset.toLowerCase() === usdg.address.toLowerCase(), 'the new note is GLOAM at least as quoted, the refund note USDG');
  ok(BigInt(s.refund.amountWei) === amount - amount / 100n, 'the refund note is the note less 1% (routers with no exit)');
  ok(s.relay.action === 'swap' && s.relay.chainId === 4663 && String(s.relay.router).toLowerCase() === s.wallet.to.toLowerCase(), 'the relay body: a swap on Robinhood Chain through the router the call goes to');
  const body = s.relay as Record<string, Record<string, unknown>>;
  ok(body.spend.nullifier === s.nullifier && body.deposit.commitment === s.out.commitment && body.refund.commitment === s.refund.commitment && body.spend.amount === amount.toString(), 'the body names the spent note, the new note and the refund note, amounts as strings');
  ok(s.info.router === s.relay.router && s.info.out.commitment === s.out.commitment && s.info.amountIn === amount.toString(), 'the refund info, the web\'s VaultSwapRefundInfo');

  const posted: Record<string, unknown>[] = [];
  const res = await executeSwap(plan, { store, keys, backup, client, engine, relay: relayFor(() => plan.swap, posted) });
  ok(posted.length === 1 && JSON.stringify(posted[0]) === JSON.stringify(s.relay), 'the relay got exactly the planned body, once');
  ok(!res.refunded && res.amountOutWei === BigInt(s.out.amountWei), `swapped: ${fmt(res.amountOutWei, 18)} GLOAM`);
  ok((await seen(s.out.commitment)) && !(await seen(s.refund.commitment)), 'the vault holds the new note, not the refund note');
  ok(await client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'isSpent', args: [s.nullifier] }), 'the USDG note is spent');
  const byId = (p: string) => store.kept.find((n) => n.id.startsWith(p));
  ok(byId('1700000000001')?.status === 'recovered', 'the phone marks the spent note');
  ok(byId('sw-')?.sweepPending === false && byId('sw-')?.status === 'open' && byId('sw-')?.sweptFrom?.nullifier === s.nullifier, 'the new note counts, and says which note it came from');
  ok(byId('swr-')?.status === 'recovered' && byId('swr-')?.vaultSwap?.router === s.info.router, 'the unused refund note is retired, keeping its refund info');
  const rec = byId('swap-');
  ok(rec?.swapped?.toWei === s.out.amountWei && rec.secret === '0x' && rec.status === 'recovered', 'a swap record for history: no secret, never counted');
  const after = await potsOf(store.kept, async (_n, ns) => new Set(ns.filter((x) => x.id === note.id).map((x) => x.id)));
  ok(after.find((p) => p.token.symbol === 'GLOAM')?.totalWei === BigInt(s.out.amountWei) && !after.find((p) => p.token.symbol === 'USDG'), 'the balance: GLOAM in, USDG gone');
  const backed = openBackup(keys, blob.c).notes.map((n) => n.id);
  ok(backed.some((id) => id.startsWith('sw-')) && backed.some((id) => id.startsWith('swr-')), 'both new notes were in the backup before the swap went out');
  const outcome = await engine.swapOutcome!(s.recovery, [url]);
  ok(outcome.state === 'swapped', `the engine reads the outcome: ${outcome.state}`);
}

// ---------------------------------------------------------------- 4. the unshield sent alone first: the refund
{
  const { note, path } = await realNote(amount, '1700000000002-0xa2');
  const engine = engineWith(path);
  const store = memStore();
  store.kept.push(note);
  const fresh = await quoteSwapOf({ net, from: usdg, to: gloam, amountWei: amount }, engine);
  const plan = await planSwap({ notes: store.kept, net, from: usdg, to: gloam, amountWei: amount, quote: fresh.quote!, owner: OWNER, engine, client, spent: async () => new Set() });
  const sp = (plan.swap!.relay as Record<string, Record<string, string>>).spend;
  const alone = await tx(STRANGER, VAULT, encodeFunctionData({ abi: vaultAbi, functionName: 'unshield', args: [sp.proof as Hex, sp.root as Hex, sp.nullifier as Hex, sp.asset as Address, plan.swap!.escrow, BigInt(sp.amount)] }));
  ok(alone.status === 'success', 'someone copies the unshield and sends it alone: the money waits at the escrow');
  const waiting = await engine.swapOutcome!(plan.swap!.recovery, [url]);
  ok(waiting.state === 'refund_ready', `the engine reads it as waiting for its refund (${waiting.state}, ${fmt(BigInt(waiting.held ?? 0), 6)} USDG held)`);
  const res = await executeSwap(plan, { store, keys, backup, client, engine, relay: relayFor(() => plan.swap, []) });
  ok(res.refunded && res.amountOutWei === BigInt(plan.swap!.refund.amountWei), `the same swap call put it back: ${fmt(res.amountOutWei, 6)} USDG refunded`);
  ok(await seen(plan.swap!.refund.commitment), 'the vault holds the refund note');
  const byId = (p: string) => store.kept.find((n) => n.id.startsWith(p));
  ok(byId('swr-')?.sweepPending === false && byId('swr-')?.status === 'open' && byId('sw-')?.status === 'recovered', 'the phone counts the refund note and retires the new note');
  ok(byId('swap-')?.swapped?.refunded === true, 'the swap record says it was refunded');
}

// ---------------------------------------------------------------- 5. a deposit limit lowered under the refund
{
  const [per, total] = (await client.readContract({ address: VAULT, abi: vaultAbi, functionName: 'depositLimit', args: [usdg.address] })) as readonly [bigint, bigint];
  const lowered = parseUnits('50', 6);
  const low = await tx(GUARD, VAULT, encodeFunctionData({ abi: vaultAbi, functionName: 'lowerDepositLimit', args: [usdg.address, lowered, total] }));
  ok(low.status === 'success', `the owner lowers USDG's per-deposit limit from ${fmt(per, 6)} to 50`);
  const stopped = await quoteSwapOf({ net, from: usdg, to: gloam, amountWei: amount }, probe);
  ok(stopped.stop?.code === 'refund_wont_fit' && stopped.stop.maxIn && BigInt(stopped.stop.maxIn) <= (lowered * 100n) / 99n + 3n, `a 100 USDG swap stops before any proof: ${stopped.stop?.code}, at most ${stopped.stop?.maxIn ? fmt(BigInt(stopped.stop.maxIn), 6) : '?'} USDG`);
  const fits = await quoteSwapOf({ net, from: usdg, to: gloam, amountWei: BigInt(stopped.stop!.maxIn!) }, probe);
  ok(fits.quote && fits.quote.amountOut > 0n, 'and the amount it names quotes');
}

console.log(`fork-swap: ${checks} checks passed`);
process.exit(0);
