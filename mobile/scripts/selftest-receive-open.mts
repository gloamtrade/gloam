/**
 * Opening a payment found on the board (src/money/receiveOpen.ts), the way
 * gloam.trade's auto-receive does: a real note made in the money engine, packed
 * and sealed to a receive key exactly as a payer's app does, opened on the
 * phone's path, checked in the engine, and kept with the web's id and fields.
 * A code whose amount, secret or asset doesn't open the commitment, a spent
 * one, and one with no secret are all left out.
 *
 * Run: npx tsx scripts/selftest-receive-open.mts
 */
import vm from 'node:vm';
import type { PublicClient } from 'viem';

import { MONEY_NETWORKS } from '../src/money/config';
import { openSealed, readPackage, type Incoming } from '../src/money/incoming';
import { ENGINE_SOURCE } from '../src/money/prover/engine.generated';
import { answer, attach, request } from '../src/money/prover/host';
import { BRIDGE, RUNNER } from '../src/money/prover/page';
import { SNARKJS_SOURCE } from '../src/money/prover/snarkjs.generated';
import type { EngineAnswer } from '../src/money/prover/types';
import { openIncomingPayment, receivedNoteId, type OpenEngine } from '../src/money/receiveOpen';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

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
const engine: OpenEngine & { makeNote: (a: bigint, asset: string) => Promise<EngineAnswer['makeNote']> } = {
  openNote: (secret, amountWei, asset) => request<EngineAnswer['openNote']>({ op: 'openNote', secret, amountWei: amountWei.toString(), asset }),
  makeNote: (amountWei, asset) => request<EngineAnswer['makeNote']>({ op: 'makeNote', amountWei: amountWei.toString(), asset }),
};

const subtle = globalThis.crypto.subtle;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const b64url = (b: Uint8Array) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The SDK's sealToReceiveTag, byte for byte (packages/sdk/src/receiveTag.ts). */
async function seal(plaintext: string, theirSpki: Uint8Array): Promise<string> {
  const theirPub = await subtle.importKey('spki', theirSpki, ECDH, false, []);
  const ephem = await subtle.generateKey(ECDH, true, ['deriveBits']);
  const ephemSpki = new Uint8Array(await subtle.exportKey('spki', ephem.publicKey));
  const bits = await subtle.deriveBits({ name: 'ECDH', public: theirPub }, ephem.privateKey, 256);
  const base = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey']);
  const aes = await subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new TextEncoder().encode('gloam-pay-to-tag-v1') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const raw = new TextEncoder().encode(plaintext);
  const padded = new Uint8Array(Math.min(Math.ceil(raw.length / 512) * 512, 1177)).fill(0x20);
  padded.set(raw);
  const cipher = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, aes, padded));
  const out = new Uint8Array(2 + ephemSpki.length + 12 + cipher.length);
  out[0] = (ephemSpki.length >> 8) & 0xff;
  out[1] = ephemSpki.length & 0xff;
  out.set(ephemSpki, 2);
  out.set(iv, 2 + ephemSpki.length);
  out.set(cipher, 2 + ephemSpki.length + 12);
  return `gloam2t.${b64url(out)}`;
}


const mine = await subtle.generateKey(ECDH, true, ['deriveBits']);
const myJwk = (await subtle.exportKey('jwk', mine.privateKey)) as JsonWebKey;
const mySpki = new Uint8Array(await subtle.exportKey('spki', mine.publicKey));

const base = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const usdc = base.stables.find((t) => t.symbol === 'USDC')!;
const wallet = '0x00000000000000000000000000000000000000aa';
const amount = 2_000_000n;
const paid = await engine.makeNote(amount, usdc.address);

// The payer's code: a compact note package, sealed to this account's receive key.
const pack = (o: Record<string, unknown>) => `gloam1.${b64url(new TextEncoder().encode(JSON.stringify(o)))}`;
const code = pack({ p: base.pool, a: usdc.address, w: amount.toString(), c: paid.commitment, k: paid.secret, ch: 8453, n: 'Dinner' });
const opened = openSealed(await seal(code, mySpki), myJwk);
ok(opened !== null, 'the sealed code opens with this key');
const read = readPackage(opened!)!;
ok(read.secret === paid.secret && read.note === 'Dinner' && read.amountWei === amount.toString(), 'the package reads back with its secret');

const item = (over: Partial<Incoming> = {}): Incoming => ({
  commitment: paid.commitment,
  network: base.name,
  chainId: 8453,
  pool: base.pool,
  asset: read.asset,
  amountWei: read.amountWei,
  at: 1,
  note: read.note,
  secret: read.secret,
  ...over,
});
const vault = (spent: boolean) => ({ readContract: async () => spent }) as unknown as PublicClient;

const note = await openIncomingPayment(item(), wallet, engine, { client: vault(false), now: 99 });
ok(note !== null, 'a real payment opens');
ok(note!.id === receivedNoteId(paid.commitment) && note!.id.startsWith('imp-rx-0x'), `web id: ${note!.id}`);
ok(note!.commitment === paid.commitment.toLowerCase() && note!.nullifier === paid.nullifier, 'commitment and nullifier from the engine');
ok(note!.secret === paid.secret && note!.amountWei === '2000000' && note!.note === 'Dinner' && note!.from === wallet, 'the note keeps what the web keeps');
ok(note!.bound === true && note!.scheme === 'poseidon' && note!.status === 'open' && note!.source === 'local' && note!.unfunded === false && note!.createdAt === 99, 'web fields');

// Anyone can post to the board: only a code that opens the commitment counts.
ok((await openIncomingPayment(item({ amountWei: '2000001' }), wallet, engine, { client: vault(false) })) === null, 'a changed amount is left out');
const stranger = await engine.makeNote(amount, usdc.address);
ok((await openIncomingPayment(item({ secret: stranger.secret }), wallet, engine, { client: vault(false) })) === null, 'another secret is left out');
ok((await openIncomingPayment(item({ asset: base.stables[1].address }), wallet, engine, { client: vault(false) })) === null, 'another asset is left out');
ok((await openIncomingPayment(item({ secret: undefined }), wallet, engine, { client: vault(false) })) === null, 'no secret, nothing to open');
ok((await openIncomingPayment(item({ amountWei: '0' }), wallet, engine, { client: vault(false) })) === null, 'a zero amount is left out');
ok((await openIncomingPayment(item(), wallet, engine, { client: vault(true) })) === null, 'a spent payment is left out');
ok((await openIncomingPayment(item({ pool: '0x89d3042390204f57b8b4F8949D3c2203E4002164' }), wallet, engine, { client: vault(false) })) === null, 'another vault is left out');

console.log(`selftest-receive-open: ${checks} checks passed`);
process.exit(0);
