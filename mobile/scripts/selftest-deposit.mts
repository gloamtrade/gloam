/**
 * Adding money privately from the Gloam wallet (src/money/deposit.ts).
 *
 *  - the deposit call is byte for byte what @gloamtrade/sdk's buildShieldBoundIntent
 *    resolves for the same note and proof
 *  - approval steps and gas routes follow the web's rules (lib/tokens approvalSteps,
 *    lib/embeddedGas pickGasRoute)
 *  - live on Base, read only: the vault's reads, then approve + shieldBound simulated
 *    in order from a fresh wallet given USDC and ETH by state override, the deposit's
 *    proof checked by the vault's own verifier; and the same deposit with a proof
 *    for another amount fails
 *  - a wallet without the money is refused before any proof is made
 *  - sending refuses while MONEY_SEND_LIVE is off
 *
 * Read only: GETs of the circuit files, eth_call / eth_simulateV1 / estimateGas.
 * Run: npx tsx scripts/selftest-deposit.mts
 */
import vm from 'node:vm';
import { buildShieldBoundIntent, packGroth16Proof } from '@gloamtrade/sdk';
import { encodeAbiParameters, encodeFunctionData, keccak256, numberToHex, pad, type Address, type Hex } from 'viem';

import { MONEY_NETWORKS } from '../src/money/config';
import {
  approvalSteps,
  clientFor,
  depositCalls,
  depositTokens,
  executeDeposit,
  pickGasRoute,
  planDeposit,
  readForDeposit,
  simulateDeposit,
  vaultAbi,
  type DepositEngine,
  type DepositPlan,
} from '../src/money/deposit';
import { CIRCUITS } from '../src/money/prover/artifacts';
import { ENGINE_SOURCE } from '../src/money/prover/engine.generated';
import { answer, attach, request } from '../src/money/prover/host';
import { BRIDGE, RUNNER } from '../src/money/prover/page';
import { SNARKJS_SOURCE } from '../src/money/prover/snarkjs.generated';
import type { EngineAnswer, ProveOutput } from '../src/money/prover/types';

let checks = 0;
const same = (a: bigint[], b: bigint[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

// The WebView page, as in selftest-engine.
const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.self = globalThis;
g.Worker = class {
  constructor() {
    throw new Error('No workers here');
  }
};
g.ReactNativeWebView = { postMessage: (raw: string) => answer(raw) === 'ready' && attach((js) => void vm.runInThisContext(js)) };
for (const src of [SNARKJS_SOURCE, RUNNER, ENGINE_SOURCE, BRIDGE]) vm.runInThisContext(src);
const engine: DepositEngine = {
  makeNote: (amountWei, asset) => request<EngineAnswer['makeNote']>({ op: 'makeNote', amountWei: amountWei.toString(), asset }),
  proveShield: (note, amountWei, asset) =>
    request<EngineAnswer['proveShield']>({ op: 'proveShield', secret: note.secret, commitment: note.commitment, amountWei: amountWei.toString(), asset, files: CIRCUITS.shield }),
};

const base = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const eth = MONEY_NETWORKS.find((n) => n.chainId === 1)!;
const usdc = depositTokens(base).find((t) => t.symbol === 'USDC')!;
const amount = 1_250_000n;

// 1. The deposit call == the SDK's for the same note and proof.
const intent = await buildShieldBoundIntent({
  amountWei: amount,
  asset: usdc.address,
  chainId: 8453,
  poolAddress: base.pool,
  prove: async (input) => {
    const out = await request<ProveOutput>({ ...CIRCUITS.shield, input });
    return { proofBytes: packGroth16Proof(out.proof as never), publicSignals: out.publicSignals };
  },
});
const sdkProof = intent.exec.args[3] as Hex;
const mine = depositCalls(base, usdc, amount, intent.note.commitment, sdkProof, []);
ok(mine.length === 1 && mine[0].to.toLowerCase() === intent.exec.poolAddress.toLowerCase(), 'deposit goes to the SDK pool');
ok(mine[0].data === encodeFunctionData({ abi: vaultAbi, functionName: 'shieldBound', args: intent.exec.args as [Address, bigint, Hex, Hex] }), 'calldata == SDK exec');
ok(mine[0].value === intent.exec.valueWei, 'value == SDK exec');

// 2. The web's rules.
const usdtEth = depositTokens(eth).find((t) => t.symbol === 'USDT')!;
ok(usdtEth.resetFirst && !usdc.resetFirst, 'USDT on Ethereum resets first, nothing else does');
ok(approvalSteps(usdc, amount, amount).length === 0, 'allowance covers: no approval');
ok(same(approvalSteps(usdc, 5n, amount), [amount]), 'standard token: exact amount');
ok(same(approvalSteps(usdtEth, 5n, amount), [0n, amount]), 'USDT holding some: 0 then exact');
ok(same(approvalSteps(usdtEth, 0n, amount), [amount]), 'USDT holding none: exact');
ok(approvalSteps({ native: true, resetFirst: false }, 0n, amount).length === 0, 'native: no approval');
ok(pickGasRoute({ chainId: 4217, balance: 0n, value: 0n, cost: 1n, sponsorable: true }).kind === 'stablecoin', 'Tempo pays in a stablecoin');
ok(pickGasRoute({ chainId: 8453, balance: 10n, value: 0n, cost: 5n, sponsorable: true }).kind === 'self', 'enough ETH: self');
ok(pickGasRoute({ chainId: 8453, balance: 0n, value: 0n, cost: 5n, sponsorable: true }).kind === 'sponsored', 'Base without ETH: sponsored');
const none = pickGasRoute({ chainId: 1, balance: 0n, value: 0n, cost: 5n, sponsorable: true });
ok(none.kind === 'none' && none.why === 'no-gas', 'Ethereum without ETH: nothing pays');
ok(pickGasRoute({ chainId: 1, balance: 1n, value: 5n, cost: 1n, sponsorable: true }).kind === 'none', 'value above balance: no funds');

// 3. Live on Base, read only.
const client = clientFor(base);
const fresh = `0x${'5a'.repeat(19)}01` as Address;
const reads = await readForDeposit(base, usdc, fresh, client);
ok(reads.bound, 'Base vault takes bound deposits');
ok(reads.balance === 0n && reads.allowance === 0n, 'a fresh wallet holds nothing');
console.log(`Base limits: on ${reads.limitsOn}, per ${reads.per}, room ${reads.room}`);

const refused = await planDeposit(base, usdc, amount, fresh, engine, { client }).then(
  () => null,
  (e: Error) => e.message,
);
ok(refused && /Not enough USDC/.test(refused), `no money, refused before proving: ${refused}`);

// Give the fresh wallet 5 USDC (FiatToken balance map, slot 9) and some ETH, in the simulation only.
const slot = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [fresh, 9n]));
const overrides = [
  { address: usdc.address, stateDiff: [{ slot, value: pad(numberToHex(5_000_000n), { size: 32 }) }] },
  { address: fresh, balance: 10n ** 16n },
];
const note = await engine.makeNote(amount, usdc.address);
const proof = await engine.proveShield(note, amount, usdc.address);
const calls = depositCalls(base, usdc, amount, note.commitment, proof.proofBytes, approvalSteps(usdc, 0n, amount));
ok(calls.length === 2 && calls[0].kind === 'approve' && calls[1].kind === 'deposit', 'approve then deposit');
const sim = await simulateDeposit(client, fresh, calls, overrides);
console.log(`simulation: ${sim.method}, ok ${sim.ok}, gas ${sim.gasUsed.join(', ')}${sim.detail ? `, ${sim.detail}` : ''}`);
ok(sim.ok && sim.method === 'simulateV1', 'approve + shieldBound go through against the live vault');
ok((sim.gasUsed[1] ?? 0n) > 300_000n, 'the deposit verified a proof (its gas says so)');

// The same deposit with a proof made for another amount: the vault's verifier refuses it.
const other = await engine.makeNote(amount + 1n, usdc.address);
const wrong = await engine.proveShield(other, amount + 1n, usdc.address);
const badCalls = depositCalls(base, usdc, amount, note.commitment, wrong.proofBytes, [amount]);
const badSim = await simulateDeposit(client, fresh, badCalls, overrides);
ok(!badSim.ok && /deposit would fail/.test(badSim.detail ?? ''), `a proof that doesn't fit is refused: ${badSim.detail}`);

// 4. The whole plan with the money in place (the wallet's reads come from the override too: they're eth_calls).
const planned: DepositPlan = await planDeposit(base, usdc, amount, fresh, engine, {
  client: {
    ...client,
    // readForDeposit's reads, answered as the override would: 5 USDC, no allowance, 0.01 ETH.
    readContract: (async (args: { functionName: string }) => {
      if (args.functionName === 'balanceOf') return 5_000_000n;
      if (args.functionName === 'allowance') return 0n;
      return client.readContract(args as never);
    }) as never,
    getBalance: (async () => 10n ** 16n) as never,
  } as never,
  stateOverrides: overrides,
  now: 1_765_000_000_000,
});
ok(planned.simulation.ok && planned.calls.length === 2, 'plan: simulated');
ok(planned.note.id === `1765000000000-${planned.note.commitment.slice(0, 10)}` && planned.note.scheme === 'poseidon' && planned.note.bound === true, 'plan: the web note id and fields');
ok(planned.fee.coin === 'ETH' && planned.fee.cost !== null && planned.fee.route.kind === 'self', `plan: fee ${planned.fee.cost} wei, route ${planned.fee.route.kind}`);

// 5. Sending is off.
const off = await executeDeposit(planned, { store: null as never, keys: null as never, sendTx: async () => '0x' }).then(
  () => null,
  (e: Error) => e.message,
);
ok(off && /switched off/.test(off), 'executeDeposit refuses with sending off');

console.log(`selftest-deposit: ${checks} checks passed`);
process.exit(0);
