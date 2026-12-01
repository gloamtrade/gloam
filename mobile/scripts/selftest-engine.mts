/**
 * The money engine end to end, the way the phone runs it: the WebView page's
 * scripts (snarkjs, the runner, the engine bundle, the bridge) evaluated as-is,
 * with the app's own request queue (src/money/prover/host.ts) on the other side
 * of postMessage.
 *
 *  - bridge round trip (ping), and an unknown request refused
 *  - a note made in the engine opens the same way in @gloamtrade/sdk run directly
 *  - the deposit proof checks out against the mainnet shield key (snarkjs), and
 *    against the live verifier the Base vault itself uses (eth_call, read only),
 *    and a changed amount does not
 *
 * Read only: GETs of the public circuit files from gloam.trade, and eth_call.
 * Run: npx tsx scripts/selftest-engine.mts
 */
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { openNotePoseidon } from '@gloamtrade/sdk';
import * as snarkjs from 'snarkjs';
import { createPublicClient, fallback, http, type Hex } from 'viem';
import { base } from 'viem/chains';

import { MONEY_NETWORKS } from '../src/money/config';
import { CIRCUITS } from '../src/money/prover/artifacts';
import { ENGINE_SOURCE } from '../src/money/prover/engine.generated';
import { answer, attach, request } from '../src/money/prover/host';
import { BRIDGE, RUNNER } from '../src/money/prover/page';
import { SNARKJS_SOURCE } from '../src/money/prover/snarkjs.generated';
import type { EngineAnswer } from '../src/money/prover/types';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

// The WebView, as this process: its globals, and postMessage back into the app's queue.
const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.self = globalThis;
// A WebView has Web Workers and Node has none: one that can't start makes the runner fall back to one thread, as a page would.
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

// 1. Round trip.
const pong = await ask({ op: 'ping' });
ok(pong.pong === true && pong.sdk === '0.11.1', `ping: ${JSON.stringify(pong)}`);
const refused = await ask({ op: 'nope' as 'ping' }).then(
  () => null,
  (e: Error) => e.message,
);
ok(refused && /Unknown request/.test(refused), 'an unknown request is refused');
const bad = await ask({ op: 'makeNote', amountWei: '-1', asset: '0x0' }).then(
  () => null,
  (e: Error) => e.message,
);
ok(bad && /Bad/.test(bad), 'a bad amount is refused');

// 2. A note, checked against the SDK run directly.
const net = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const usdc = net.stables.find((t) => t.symbol === 'USDC')!;
const amount = 1_250_000n; // 1.25 USDC
const note = await ask({ op: 'makeNote', amountWei: amount.toString(), asset: usdc.address });
ok(/^0x[0-9a-f]{64}$/.test(note.secret) && /^0x[0-9a-f]{64}$/.test(note.commitment), 'note shape');
const sdk = await openNotePoseidon(note.secret, amount, usdc.address);
ok(sdk.commitment === note.commitment && sdk.nullifier === note.nullifier, 'engine note == SDK note');
const opened = await ask({ op: 'openNote', secret: note.secret, amountWei: amount.toString(), asset: usdc.address });
ok(opened.commitment === note.commitment && opened.nullifier === note.nullifier, 'openNote opens it');
const other = await ask({ op: 'openNote', secret: note.secret, amountWei: (amount + 1n).toString(), asset: usdc.address });
ok(other.commitment !== note.commitment, 'another amount opens another commitment');
const second = await ask({ op: 'makeNote', amountWei: amount.toString(), asset: usdc.address });
ok(second.secret !== note.secret, 'every note gets its own secret');

// 3. The deposit proof.
const t0 = Date.now();
const made = await ask({ op: 'proveShield', secret: note.secret, commitment: note.commitment, amountWei: amount.toString(), asset: usdc.address, files: CIRCUITS.shield });
ok(/^0x[0-9a-f]{512}$/.test(made.proofBytes), `proof bytes: ${made.proofBytes.length}`);
ok(made.publicSignals[0] === BigInt(note.commitment).toString(), 'public signal 0 is the commitment');
ok(made.publicSignals[1] === amount.toString(), 'public signal 1 is the amount');
ok(made.publicSignals[2] === BigInt(usdc.address).toString(), 'public signal 2 is the asset');
console.log(`shield proof: files ${made.loadMs} ms, prove ${made.proveMs} ms (total ${Date.now() - t0} ms)`);

// Against the mainnet key itself (the same pinned file).
const zkey = new Uint8Array(await (await fetch(CIRCUITS.shield.zkey.url)).arrayBuffer());
ok(createHash('sha256').update(zkey).digest('hex') === CIRCUITS.shield.zkey.sha256, 'zkey fingerprint');
const vkey = await snarkjs.zKey.exportVerificationKey(zkey);
const words = (made.proofBytes.slice(2).match(/.{64}/g) ?? []).map((w) => BigInt(`0x${w}`).toString());
// packGroth16Proof order: a(2), b(2x2, swapped inside each pair for the EVM), c(2)
const proof = { pi_a: [words[0], words[1], '1'], pi_b: [[words[3], words[2]], [words[5], words[4]], ['1', '0']], pi_c: [words[6], words[7], '1'], protocol: 'groth16', curve: 'bn128' };
ok(await snarkjs.groth16.verify(vkey, made.publicSignals, proof), 'proof verifies with the mainnet shield key');

// And against the verifier the Base vault calls in shieldBound.
const c = createPublicClient({ chain: base, transport: fallback(net.rpc.map((u) => http(u))) });
const poolAbi = [{ type: 'function', name: 'shieldVerifier', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] }] as const;
const verifierAbi = [
  { type: 'function', name: 'verify', stateMutability: 'view', inputs: [{ name: 'proof', type: 'bytes' }, { name: 'publicInputs', type: 'uint256[]' }], outputs: [{ type: 'bool' }] },
] as const;
const verifier = await c.readContract({ address: net.pool, abi: poolAbi, functionName: 'shieldVerifier' });
ok(verifier !== '0x0000000000000000000000000000000000000000', 'the Base vault takes bound deposits only');
const inputs = [BigInt(note.commitment), amount, BigInt(usdc.address)];
ok(await c.readContract({ address: verifier, abi: verifierAbi, functionName: 'verify', args: [made.proofBytes as Hex, inputs] }), 'the live verifier accepts the proof');
ok(!(await c.readContract({ address: verifier, abi: verifierAbi, functionName: 'verify', args: [made.proofBytes as Hex, [inputs[0], amount + 1n, inputs[2]]] })), 'and refuses it for another amount');

// Warming the circuit files ahead of time: they load and check out; a file with the wrong fingerprint is refused.
const warmed = await ask({ op: 'warm', files: [CIRCUITS.shield.wasm, CIRCUITS.shield.zkey] });
ok(warmed.loaded === 2, 'warm loads and checks the circuit files');
const badWarm = await ask({ op: 'warm', files: [{ url: CIRCUITS.shield.zkey.url, sha256: '00'.repeat(32) }] }).then(
  () => null,
  (e: Error) => e.message,
);
ok(badWarm && /Fingerprint mismatch/.test(badWarm), `a file with the wrong fingerprint is refused (${badWarm})`);

console.log(`selftest-engine: ${checks} checks passed`);
process.exit(0);
