/**
 * Spending from the phone: private send, a cash out's split, securing a
 * received payment, and a whole-note cash out, run the way the phone runs them
 * (the WebView page's scripts evaluated as-is, the app's request queue on the
 * other side of postMessage).
 *
 * The note spent here lives in a tree of this test's own, so nothing real is
 * touched: its path is handed to the engine. Everything else is checked against
 * @gloamtrade/sdk run directly and against Base mainnet, read only:
 *
 *  - every note the engine makes opens in the SDK (commitments, the nullifier)
 *  - the relay request is the SDK's relayBodyFor for the same call, which is the
 *    body gloam.trade's relay client posts (lib/relay/client relayTransfer and
 *    relayUnshield); it is never posted
 *  - the calldata is the SDK's own ABI encoding
 *  - the proofs check out against the dual verifier the Base vault calls
 *    (verifier().verify, eth_call), and a changed input does not
 *  - the payment sealed to a Gloam address opens with that address's key only,
 *    and carries the amount, secret, chain, note and seed
 *  - the vault's live fee (withdrawFeeBps) and the fee math
 *  - recipients, @names (the live registry), and which note pays
 *  - the plans dry-run against the vault and stop before sending
 *
 * Run: npx tsx scripts/selftest-spend.mts
 * (on a slow connection: GLOAM_CIRCUITS_DIR=<a checkout>/app/public/circuits npx tsx scripts/selftest-spend.mts)
 */
import './stub-images.mts';
import { createHash } from 'node:crypto';
import vm from 'node:vm';
import * as snarkjs from 'snarkjs';
import {
  GLOAM_VAULT_AGENT_ABI,
  IncrementalMerkleTreePoseidon,
  POOL_TRANSFER_ABI,
  decodeNotePackage,
  fieldToHex,
  generateReceiveKey,
  hexToField,
  noteCommitmentPoseidon,
  noteNullifierPoseidon,
  openSealedTicket,
  relayBodyFor,
  readShortClaim,
  encodeNotePackage,
  decodeShortRequest,
  proofContext,
  readReceiptSignals,
  readFundsSignals,
  type GloamIntent,
} from '@gloamtrade/sdk';
import { createPublicClient, encodeFunctionData, fallback, http, type Address, type Hex } from 'viem';
import { base } from 'viem/chains';

import { MONEY_NETWORKS } from '../src/money/config';
import { CIRCUITS } from '../src/money/prover/artifacts';
import { ENGINE_SOURCE } from '../src/money/prover/engine.generated';
import { answer, attach, request } from '../src/money/prover/host';
import { BRIDGE, RUNNER } from '../src/money/prover/page';
import { SNARKJS_SOURCE } from '../src/money/prover/snarkjs.generated';
import type { EngineAnswer, PoolRef, SendKind, SpendNote } from '../src/money/prover/types';
import { lookupName } from '../src/money/names';
import { sentMoves } from '../src/money/history';
import {
  SpendRefused,
  cashOutFeeOf,
  classifyRecipient,
  executeCashOut,
  executeSecure,
  executeSend,
  feePercent,
  needsSecuring,
  pickNote,
  potsOf,
  sentRecord,
  planLink,
  linkRecord,
  claimUrl,
  readClaimLink,
  planClaim,
  sentLinkState,
  planTakeBack,
  makeRequestLink,
  readRequestLink,
  planCashOut,
  planSecure,
  planSend,
  readFeeBps,
  relayCallData,
  relayServer,
  resolvePayee,
  type SpendEngine,
} from '../src/money/spend';
import { fundsNotesFor, proveFundsFor, provePaymentFor, verifyLinkFor } from '../src/money/proofs';
import type { PhoneNote } from '../src/money/vault/seal';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};
const throwsWith = async (fn: () => Promise<unknown>, re: RegExp, m: string) => {
  const msg = await fn().then(
    () => null,
    (e: Error) => e.message,
  );
  ok(msg && re.test(msg), `${m} (got ${msg})`);
};

// With GLOAM_CIRCUITS_DIR set (a checkout's app/public/circuits), circuit files come from disk instead of
// gloam.trade: for slow connections. The engine still checks every file against its fingerprint.
const localCircuits = process.env.GLOAM_CIRCUITS_DIR;
if (localCircuits) {
  const { readFileSync } = await import('node:fs');
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const m = url.match(/^https:\/\/www\.gloam\.trade\/circuits\/(.+)$/);
    if (m) return new Response(readFileSync(`${localCircuits}/${m[1]}`));
    return real(input, init);
  }) as typeof fetch;
}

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

const net = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const usdc = net.stables.find((t) => t.symbol === 'USDC')!;
const pool: PoolRef = { chainId: net.chainId, pool: net.pool, rpc: net.rpc };
const client = createPublicClient({ chain: base, transport: fallback(net.rpc.map((u) => http(u))) });
const owner = '0x1111111111111111111111111111111111111111' as Address;

// ---------------------------------------------------------------- a note in a tree of our own
const amount = 5_000_000n; // 5 USDC
const made = await ask({ op: 'makeNote', amountWei: amount.toString(), asset: usdc.address });
const tree = new IncrementalMerkleTreePoseidon();
await tree.init();
for (let i = 1n; i <= 5n; i++) await tree.insert(i * 1_000_003n);
const leafIndex = await tree.insert(hexToField(made.commitment));
const p = await tree.path(leafIndex);
const path = { leafIndex: p.leafIndex, leaf: p.leaf.toString(), pathElements: p.pathElements.map(String), pathIndices: p.pathIndices.map(String), root: p.root.toString() };
const rootHex = fieldToHex(p.root).toLowerCase();
const note: SpendNote = { secret: made.secret, commitment: made.commitment, amountWei: amount.toString(), asset: usdc.address };
const spentNullifier = fieldToHex(await noteNullifierPoseidon(hexToField(made.secret), hexToField(made.commitment)));

/** The engine as the app calls it, with this test's path handed in. */
const testEngine: SpendEngine = {
  proveSend: (pr, kind: SendKind, n, opts = {}) =>
    ask({
      op: 'proveSend',
      ...pr,
      kind,
      note: n,
      path,
      ...(opts.amountPayWei !== undefined ? { amountPayWei: opts.amountPayWei.toString() } : {}),
      ...(opts.tag ? { tag: opts.tag } : {}),
      ...(opts.payNote ? { payNote: opts.payNote } : {}),
      ...(opts.asLink ? { asLink: true } : {}),
      files: CIRCUITS.transfer,
    }),
  proveCashOut: (pr, n, to, extra = {}) => ask({ op: 'proveCashOut', ...pr, note: n, to, path, ...extra, files: CIRCUITS.unshield }),
  cashOutCheck: (pr, to, extra = {}) => ask({ op: 'cashOutCheck', ...pr, to, ...extra }),
  leafOf: async () => ({ found: true }),
  readClaim: (text: string) => ask({ op: 'readClaim', text }),
  requestLink: (r) => ask({ op: 'requestLink', ...r }),
  readRequest: (text, tokens) => ask({ op: 'readRequest', text, tokens }),
};

const verifierAbi = [
  { type: 'function', name: 'verifier', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'verify', stateMutability: 'view', inputs: [{ name: 'proof', type: 'bytes' }, { name: 'publicInputs', type: 'uint256[]' }], outputs: [{ type: 'bool' }] },
] as const;
const verifier = await client.readContract({ address: net.pool, abi: verifierAbi, functionName: 'verifier' });
ok(verifier !== '0x0000000000000000000000000000000000000000', 'the Base vault has its spend verifier');
const verify = (proof: Hex, inputs: bigint[]) => client.readContract({ address: verifier, abi: verifierAbi, functionName: 'verify', args: [proof, inputs] });

const opens = async (n: { secret: string; commitment: string; amountWei: string; asset: string }) =>
  fieldToHex(await noteCommitmentPoseidon(hexToField(n.secret), BigInt(n.amountWei), n.asset)).toLowerCase() === n.commitment.toLowerCase();

const asIntent = (fn: 'transfer' | 'unshield', args: readonly unknown[]) => ({ chainId: net.chainId, exec: { fn, args } }) as unknown as GloamIntent;

// ---------------------------------------------------------------- 1. a private payment to a Gloam address
const key = await generateReceiveKey();
const t0 = Date.now();
const pay = await testEngine.proveSend(pool, 'pay', note, { amountPayWei: 2_000_000n, tag: key.tag, payNote: 'Invoice 7' });
console.log(`transfer proof: files ${pay.loadMs} ms, prove ${pay.proveMs} ms (total ${Date.now() - t0} ms)`);
ok(pay.payment.amountWei === '2000000' && pay.change.amountWei === '3000000', 'payment 2, change 3');
ok((await opens(pay.payment)) && (await opens(pay.change)), 'both new notes open in the SDK');
ok(pay.payment.seed && /^0x[0-9a-f]{32}$/.test(pay.payment.seed), 'the payment secret comes from a 16-byte seed (short claim links)');
ok(pay.nullifier.toLowerCase() === spentNullifier.toLowerCase(), 'the nullifier is the spent note\'s');
ok(pay.root.toLowerCase() === rootHex, 'the root is the tree\'s');
ok(pay.paymentCommitment.toLowerCase() === pay.payment.commitment.toLowerCase(), 'the payment is output 0');
const r = pay.relay;
ok(r.action === 'transfer', 'a transfer');
if (r.action !== 'transfer') process.exit(1);
const expected = relayBodyFor(asIntent('transfer', [r.proof, r.root, r.nullifier, r.commitments]));
ok(JSON.stringify(r) === JSON.stringify(expected), 'the relay body is the SDK\'s relayBodyFor, key for key');
ok(JSON.stringify(Object.keys(r)) === JSON.stringify(['action', 'chainId', 'proof', 'root', 'nullifier', 'commitments']), 'the same keys, in the order the web posts them');
ok(r.commitments[0].toLowerCase() === pay.payment.commitment.toLowerCase() && r.commitments[1].toLowerCase() === pay.change.commitment.toLowerCase(), 'commitments [payment, change]');
ok(relayCallData(r) === encodeFunctionData({ abi: POOL_TRANSFER_ABI, functionName: 'transfer', args: [r.proof, r.root, r.nullifier, r.commitments] }), 'calldata == the SDK ABI');
const tIn = [BigInt(r.root), BigInt(r.nullifier), BigInt(r.commitments[0]), BigInt(r.commitments[1])];
ok(await verify(r.proof, tIn), 'the Base vault\'s verifier accepts the transfer proof');
ok(!(await verify(r.proof, [tIn[0], tIn[1], tIn[3], tIn[2]])), 'and refuses it with the outputs swapped');
// The sealed payment: only the payee's key opens it.
ok(pay.sealed?.startsWith('gloam2t.') && pay.memo, 'sealed and a memo');
ok(pay.memo === `0x${Buffer.from(pay.sealed!, 'utf8').toString('hex')}`, 'the memo bytes are the sealed text (web ticketToMemoBytes)');
const pack = decodeNotePackage(await openSealedTicket(pay.sealed!, key));
ok(pack.amountWei === '2000000' && pack.secret.toLowerCase() === pay.payment.secret.toLowerCase() && pack.commitment.toLowerCase() === pay.payment.commitment.toLowerCase(), 'the package carries the payment');
ok(pack.chainId === 8453 && pack.note === 'Invoice 7' && pack.seed?.toLowerCase() === pay.payment.seed!.toLowerCase(), 'with its chain, note and seed');
const other = await generateReceiveKey();
await throwsWith(() => openSealedTicket(pay.sealed!, other), /./, 'another key cannot open it');
await throwsWith(() => testEngine.proveSend(pool, 'pay', note, { amountPayWei: 6_000_000n }), /more than this balance/, 'more than the note is refused');
await throwsWith(() => testEngine.proveSend(pool, 'pay', { ...note, amountWei: '4000000' }, { amountPayWei: 1n }), /does not open/, 'a note that does not open is refused');

// ---------------------------------------------------------------- 2. a cash out's split, and securing a payment
const split = await testEngine.proveSend(pool, 'self', note, { amountPayWei: 1_250_000n });
ok(split.payment.amountWei === '1250000' && split.change.amountWei === '3750000' && !split.sealed, 'split: the piece and the rest, nothing sealed');
ok((await opens(split.payment)) && (await opens(split.change)), 'split notes open');
const sweep = await testEngine.proveSend(pool, 'sweep', note);
ok(sweep.payment.amountWei === amount.toString() && sweep.change.amountWei === '0' && !sweep.payment.seed, 'sweep: all of it to a fresh note, zero change (SDK sweepReceivedNote)');
ok(sweep.payment.secret !== note.secret, 'the fresh note has its own secret');
const sw = sweep.relay;
if (sw.action !== 'transfer') process.exit(1);
ok(await verify(sw.proof, [BigInt(sw.root), BigInt(sw.nullifier), BigInt(sw.commitments[0]), BigInt(sw.commitments[1])]), 'the verifier accepts the sweep proof');

// ---------------------------------------------------------------- 3. a whole-note cash out
const to = '0x2222222222222222222222222222222222222222' as Address;
const cash = await testEngine.proveCashOut(pool, note, to, { tokens: [usdc.address], payMemo: net.memo!.address });
const u = cash.relay;
ok(u.action === 'unshield', 'an unshield');
if (u.action !== 'unshield') process.exit(1);
ok(u.to.toLowerCase() === to.toLowerCase() && u.amount === amount.toString() && u.asset.toLowerCase() === usdc.address.toLowerCase(), 'to, amount, asset');
const uExpected = relayBodyFor(asIntent('unshield', [u.proof, u.root, u.nullifier, u.asset, u.to, BigInt(u.amount)]));
ok(JSON.stringify(u) === JSON.stringify(uExpected), 'the unshield relay body is relayBodyFor\'s');
ok(JSON.stringify(Object.keys(u)) === JSON.stringify(['action', 'chainId', 'proof', 'root', 'nullifier', 'asset', 'to', 'amount']), 'keys in the web\'s order');
ok(relayCallData(u) === encodeFunctionData({ abi: GLOAM_VAULT_AGENT_ABI, functionName: 'unshield', args: [u.proof, u.root, u.nullifier, u.asset, u.to, BigInt(u.amount)] }), 'unshield calldata == the SDK ABI');
const uIn = [BigInt(u.root), BigInt(u.nullifier), BigInt(u.asset), BigInt(u.amount), BigInt(u.to)];
ok(await verify(u.proof, uIn), 'the verifier accepts the unshield proof');
ok(!(await verify(u.proof, [uIn[0], uIn[1], uIn[2], uIn[3], BigInt(owner)])), 'and refuses it for another address');
const bps = await readFeeBps(client, net.pool);
ok(bps === 50, `the Base vault keeps 0.5% (${bps} bps)`);
ok(cash.fee.bps === bps && cash.fee.fee === cashOutFeeOf(amount, bps).toString() && cash.fee.receives === (amount - cashOutFeeOf(amount, bps)).toString(), 'the engine read the same fee');
ok(cashOutFeeOf(1_000_000n, 50) === 5_000n && cashOutFeeOf(199n, 50) === 0n && cashOutFeeOf(10n, 0) === 0n, 'fee math rounds down');
ok(feePercent(50) === '0.5%' && feePercent(25) === '0.25%' && feePercent(100) === '1%', 'fee percent text');
// Where a cash out must never go (the SDK's rule).
const problem = async (a: string) => (await testEngine.cashOutCheck(pool, a, { tokens: [usdc.address], payMemo: net.memo!.address })).problem ?? '';
ok(/vault itself/.test(await problem(net.pool)), 'the vault is refused');
ok(/message board/.test(await problem(net.memo!.address)), 'the memo board is refused');
ok(/token contract/.test(await problem(usdc.address)), 'a token contract is refused');
ok(/zero address/.test(await problem('0x0000000000000000000000000000000000000000')), 'the zero address is refused');
ok((await problem(to)) === '', 'a wallet is fine');
await throwsWith(() => testEngine.proveCashOut(pool, note, net.pool), /vault itself/, 'proving a cash out to the vault is refused');

// ---------------------------------------------------------------- 4. recipients and @names
ok(classifyRecipient('').kind === 'empty', 'empty');
ok(classifyRecipient(key.tag).kind === 'gloam', 'a Gloam address');
ok(classifyRecipient(`${key.tag.slice(0, 30)}`).kind === 'bad', 'a cut Gloam address is refused');
const named = classifyRecipient('  @Duke ');
ok(named.kind === 'name' && named.name === 'duke', '@Duke is duke');
ok(classifyRecipient('@ab').kind === 'bad', 'a name too short');
ok(classifyRecipient('0x2222222222222222222222222222222222222222').kind === 'address', 'a wallet address is a cash out');
ok(classifyRecipient('0x52908400098527886E0F7030069857D2E4169EE7'.toLowerCase().replace('e7', 'E7')).kind === 'bad', 'a bad checksum is refused');
ok(classifyRecipient('vitalik.eth').kind === 'bad', 'ENS: paste the address');
await throwsWith(() => resolvePayee({ kind: 'name', name: 'duke' }, async () => 'failed'), /Could not check @duke/, 'a failed name read says so');
await throwsWith(() => resolvePayee({ kind: 'name', name: 'nobody_here' }, async () => null), /No one has @nobody_here/, 'an unheld name says so');
await throwsWith(() => resolvePayee({ kind: 'address', address: to }), /cash out/, 'a wallet address is not a private payment');
const viaName = await resolvePayee({ kind: 'name', name: 'duke' }, async (n) => ({ name: n, tag: key.tag, holder: owner, expires: 0 }));
ok(viaName.tag === key.tag && viaName.label === '@duke', 'a name pays the address it points at');
const live = await lookupName('duke');
ok(live && live !== 'failed' && live.tag.startsWith('gloamr1.') && classifyRecipient(live.tag).kind === 'gloam', `@duke on the live registry: ${live && live !== 'failed' ? live.tag.slice(0, 20) : live}`);
ok((await lookupName('support')) === null, 'a blocked name is never paid');

// ---------------------------------------------------------------- 5. which note pays
const tmpl: PhoneNote = { id: 'a', chainId: 8453, pool: net.pool, asset: usdc.address, amountWei: '0', commitment: '0x01', secret: '0x02', createdAt: 0, status: 'open' };
const noteOf = (id: string, amt: bigint, extra: Partial<PhoneNote> = {}): PhoneNote => ({ ...tmpl, id, amountWei: amt.toString(), commitment: `0x${id.padStart(4, '0')}`, ...extra });
const notes = [
  noteOf('1700000000000-0xa1', 10_000_000n),
  noteOf('1700000000001-0xa2', 3_000_000n),
  noteOf('1700000000002-0xa3', 4_000_000n),
  noteOf('imp-rx-0xa4', 50_000_000n),
  noteOf('swp-1', 3_500_000n, { sweepPending: true }),
  noteOf('1700000000003-0xa5', 2_000_000n, { chainId: 1 }),
  noteOf('1700000000004-0xa6', 9_000_000n, { status: 'recovered' }),
  noteOf('pay-1', 9_000_000n),
];
const noneSpent = async () => new Set<string>();
ok((await pickNote(notes, net, usdc, 3_500_000n, noneSpent)).id === '1700000000002-0xa3', 'the smallest note that covers it');
ok((await pickNote(notes, net, usdc, 3_000_000n, noneSpent)).id === '1700000000001-0xa2', 'an exact note');
ok((await pickNote(notes, net, usdc, 3_500_000n, async () => new Set(['1700000000002-0xa3']))).id === '1700000000000-0xa1', 'a spent note is skipped');
ok(needsSecuring(notes[3]) && !needsSecuring({ ...notes[3], secured: true }), 'a received payment needs securing first');
await throwsWith(() => pickNote(notes, net, usdc, 11_000_000n, noneSpent), /more than one piece\. Send up to 10 USDC/, 'pieces: says the most one send can take');
await throwsWith(() => pickNote(notes, net, usdc, 20_000_000n, noneSpent), /Not enough private USDC on Base/, 'not enough');
await throwsWith(() => pickNote(notes, net, usdc, 0n, noneSpent), /above zero/, 'zero');

// ---------------------------------------------------------------- 6. plans: everything up to the send, read only
const mine = [{ ...tmpl, id: '1700000000009-0xff', amountWei: amount.toString(), commitment: made.commitment, secret: made.secret }];
const sendPlan = await planSend({ notes: mine, net, token: usdc, amountWei: 2_000_000n, to: key.tag, payNote: 'Lunch', owner, engine: testEngine, client, spent: noneSpent, now: 42 });
ok(sendPlan.payee.tag === key.tag && sendPlan.spends.id === '1700000000009-0xff', 'send plan: payee and note');
ok(sendPlan.change?.id === 'chg-42' && sendPlan.change.amountWei === '3000000' && sendPlan.change.from === owner, 'the change is kept like the web keeps it');
ok(!sendPlan.dryRun.ok && sendPlan.dryRun.detail, `the dry run reached the Base vault, which refuses this test's own root: ${sendPlan.dryRun.detail?.slice(0, 60)}`);
await throwsWith(() => executeSend(sendPlan, { store: null as never, keys: null as never }), /switched off/, 'sending refuses while it is off');
await throwsWith(() => relayServer.post({ action: 'transfer' }), /switched off/, 'the relay is never posted to while it is off');
await throwsWith(() => planSend({ notes: mine, net, token: usdc, amountWei: 2_000_000n, to: to, owner, engine: testEngine, client, spent: noneSpent }), /cash out/, 'a wallet address in Send goes to Cash out');

const splitPlan = await planCashOut({ notes: mine, net, token: usdc, amountWei: 1_000_000n, to, owner, engine: testEngine, client, spent: noneSpent, now: 7 });
ok(splitPlan.mode === 'split' && splitPlan.split?.piece.id === 'cut-7' && splitPlan.split.piece.amountWei === '1000000' && splitPlan.split.change?.amountWei === '4000000', 'a part of a note: split first');
ok(splitPlan.fee.bps === 50 && splitPlan.fee.fee === 5_000n && splitPlan.fee.receives === 995_000n, 'they get 0.995 USDC');
const wholePlan = await planCashOut({ notes: mine, net, token: usdc, amountWei: amount, to, owner, engine: testEngine, client, spent: noneSpent });
ok(wholePlan.mode === 'whole' && wholePlan.unshield && wholePlan.fee.receives === amount - 25_000n, 'a whole note: unshield now, they get 4.975 USDC');
await throwsWith(() => planCashOut({ notes: mine, net, token: usdc, amountWei: amount, to: net.pool, owner, engine: testEngine, client, spent: noneSpent }), /vault itself/, 'a cash out to the vault is refused before proving');
await throwsWith(() => planCashOut({ notes: mine, net, token: usdc, amountWei: amount, to: '0x123', owner, engine: testEngine, client, spent: noneSpent }), /starts with 0x/, 'a short address is refused');
await throwsWith(() => executeCashOut(wholePlan, owner, { store: null as never, keys: null as never }), /switched off/, 'cashing out refuses while sending is off');

const received: PhoneNote = { ...mine[0], id: `imp-rx-${made.commitment}`, note: 'From a friend' };
const securePlan = await planSecure({ received, net, owner, engine: testEngine, client, now: 9 });
ok(securePlan.fresh.id === 'swp-9' && securePlan.fresh.amountWei === amount.toString() && securePlan.fresh.note === 'From a friend', 'secure: the fresh note keeps the payer\'s note');
await throwsWith(() => executeSecure(securePlan, { store: null as never, keys: null as never }), /switched off/, 'securing refuses while sending is off');
ok(SpendRefused.name === 'SpendRefused', 'refusals are SpendRefused');

// ---------------------------------------------------------------- 7. what there is to spend, and the phone's own sent history
const pots = await potsOf(notes, noneSpent);
const basePot = pots.find((x) => x.net.chainId === 8453 && x.token.symbol === 'USDC');
ok(basePot && basePot.totalWei === 17_000_000n, `Base USDC: the open notes, not the recovered, pending or pay- ones (${basePot?.totalWei})`);
ok(basePot!.largestWei === 10_000_000n && basePot!.waitingWei === 50_000_000n, 'the most one send takes, and the received payment still to secure');
ok(pots[0].stable, 'stablecoins first');
ok((await potsOf(notes, async () => new Set(['1700000000000-0xa1'])))[0].largestWei === 4_000_000n, 'a spent note leaves the pot');
const rec = sentRecord('pay', net, usdc, 2_000_000n, '@duke', `0x${'ab'.repeat(32)}`, '0x0c', 1_700_000_000_000);
const recOut = sentRecord('out', net, usdc, 1_000_000n, to, `0x${'cd'.repeat(32)}`, '0x0d', 1_700_000_000_500);
ok(rec.secret === '0x' && rec.id.startsWith('pay-') && rec.status === 'recovered', 'a sent record holds no secret and never counts');
ok((await potsOf([...notes, rec, recOut], noneSpent)).find((x) => x.net.chainId === 8453)!.totalWei === 17_000_000n, 'sent records stay out of the balance');
const sent = sentMoves([rec, recOut], {});
ok(sent.length === 2 && sent[0].kind === 'cashout' && sent[0].who === 'To 0x2222…2222' && sent[1].kind === 'out' && sent[1].who === '@duke' && sent[1].usd === 2, 'history: a cash out and a payment, newest first');

// ---------------------------------------------------------------- 8. a refused relay leaves nothing behind
{
  const kept: PhoneNote[] = [];
  const store = {
    list: async () => kept,
    add: async (n: PhoneNote[]) => (kept.push(...n), n.length),
    update: async () => {},
    remove: async (id: string) => void kept.splice(kept.findIndex((n) => n.id === id), 1),
  };
  const backup = { get: async () => null, put: async () => ({ status: 200, data: null }) } as never;
  const relay = { post: async () => { throw new (await import('../src/money/spend')).RelayError('Refused', 'bad_proof'); } };
  const okPlan = { ...sendPlan, dryRun: { ok: true, detail: null } };
  // sending is off in this build, so the check stops at the switch before anything is saved
  await throwsWith(() => executeSend(okPlan, { store, keys: null as never, relay, backup }), /switched off/, 'executeSend stops at the switch');
  ok(kept.length === 0, 'nothing saved while sending is off');
}

// ---------------------------------------------------------------- 9. a claim link
const linkPay = await testEngine.proveSend(pool, 'pay', note, { amountPayWei: 1_500_000n, payNote: 'Lunch', asLink: true });
ok(linkPay.claimBody && /^[0-9A-Za-z]{20,}$/.test(linkPay.claimBody) && !linkPay.sealed, 'a link: a short base62 body, nothing sealed');
const claim = readShortClaim(linkPay.claimBody!);
ok(claim.chainId === 8453 && claim.amountWei === '1500000' && claim.pool.toLowerCase() === net.pool.toLowerCase() && claim.asset.toLowerCase() === usdc.address.toLowerCase(), 'the SDK reads the link back: chain, vault, coin, amount');
ok(claim.secret.toLowerCase() === linkPay.payment.secret.toLowerCase() && claim.note === 'Lunch', 'and the payment secret and note');
ok(claimUrl('abc') === 'https://www.gloam.trade/c#abc' || claimUrl('abc').endsWith('/c#abc'), `the short link (${claimUrl('abc')})`);
await throwsWith(() => testEngine.proveSend(pool, 'pay', note, { amountPayWei: 1n, tag: key.tag, asLink: true }), /no Gloam address/, 'a link never also pays a Gloam address');
const linkPlan = await planLink({ notes: mine, net, token: usdc, amountWei: 1_000_000n, owner, engine: testEngine, client, spent: noneSpent, now: 11 });
ok(linkPlan.link?.url.endsWith(`/c#${linkPlan.link.body}`) && linkPlan.payee.label === 'Claim link' && linkPlan.owner === owner, 'link plan: the link, no payee');
const rec2 = linkRecord(linkPlan, 12);
ok(rec2.id === 'pay-12' && rec2.secret === linkPlan.proof.payment.secret && rec2.link === linkPlan.link!.url && rec2.from === owner, 'the link record keeps the payment note, to take it back');
ok((await potsOf([...mine, rec2], noneSpent))[0].totalWei === amount, 'a sent link never counts in the balance');
ok(sentMoves([rec2], {})[0]?.who === 'Claim link', 'history shows it as a claim link');
await throwsWith(() => executeSend(linkPlan, { store: null as never, keys: null as never }), /switched off/, 'sending a link refuses while sending is off');

// ---------------------------------------------------------------- 10. claiming a link someone sent
const linkUrl = claimUrl(linkPay.claimBody!);
const info = await readClaimLink(`Here you go: ${linkUrl} enjoy`, owner, testEngine, client, 21);
ok(info.net.chainId === 8453 && info.token?.symbol === 'USDC' && info.amountWei === 1_500_000n && info.note === 'Lunch', 'a pasted link reads back: Base, USDC, 1.5, its note');
ok(info.received.secret.toLowerCase() === linkPay.payment.secret.toLowerCase() && info.received.id.startsWith('imp-lnk-'), 'the payment as a note to secure');
ok(info.state === 'pending', `checked on the live Base vault: this test payment never landed (${info.state})`);
await throwsWith(() => planClaim(info, owner, testEngine, client), /hasn't landed/, 'claiming before it lands says so');
const landed = { ...info, state: 'ready' as const };
// The link's payment as a leaf of this test's own tree, so the claim proves over its path.
const li = await tree.insert(hexToField(linkPay.payment.commitment));
const lp = await tree.path(li);
const linkPath = { leafIndex: lp.leafIndex, leaf: lp.leaf.toString(), pathElements: lp.pathElements.map(String), pathIndices: lp.pathIndices.map(String), root: lp.root.toString() };
const claimEngine: SpendEngine = {
  ...testEngine,
  proveSend: (pr, kind: SendKind, n) => ask({ op: 'proveSend', ...pr, kind, note: n, path: linkPath, files: CIRCUITS.transfer }),
};
const claimPlan = await planClaim(landed, owner, claimEngine, client, 22);
ok(claimPlan.fresh.id === 'swp-22' && claimPlan.fresh.amountWei === '1500000' && claimPlan.fresh.secret !== info.received.secret, 'claiming moves all of it to a fresh note only this account knows');
await throwsWith(() => planClaim({ ...info, state: 'claimed' }, owner, testEngine, client), /already claimed/, 'a claimed link says so');
// Older long links (#claim=gloam1=..., escapes =1 =2 =3), the oldest dash form, and a code pasted on its own.
const oldCode = encodeNotePackage({ pool: net.pool, asset: usdc.address, amountWei: '1500000', secret: linkPay.payment.secret, commitment: linkPay.payment.commitment, chainId: 8453, note: 'Lunch' });
const escaped = 'gloam1=' + oldCode.slice('gloam1.'.length).replace(/[-_.]/g, (c) => ({ '-': '=1', _: '=2', '.': '=3' })[c]!);
const longInfo = await readClaimLink(`https://www.gloam.trade/claim?net=base#claim=${escaped}`, owner, testEngine, client);
ok(longInfo.amountWei === 1_500_000n && longInfo.received.secret.toLowerCase() === linkPay.payment.secret.toLowerCase() && longInfo.note === 'Lunch', 'an older long link reads back the same payment');
ok((await readClaimLink(oldCode, owner, testEngine, client)).received.commitment.toLowerCase() === linkPay.payment.commitment.toLowerCase(), 'a code pasted on its own reads too');
ok((await readClaimLink('https://www.gloam.trade/app/vault#claim=' + oldCode.replace('gloam1.', 'gloam1-'), owner, testEngine, client)).amountWei === 1_500_000n, 'the oldest dash form reads too');
const noChain = encodeNotePackage({ pool: net.pool, asset: usdc.address, amountWei: '1500000', secret: linkPay.payment.secret, commitment: linkPay.payment.commitment });
await throwsWith(() => readClaimLink(noChain, owner, testEngine, client), /doesn't say its network/, 'a code that names no chain goes to gloam.trade');
await throwsWith(() => readClaimLink('https://www.gloam.trade/claim#claim=gloam1=abc', owner, testEngine, client), /cut off or damaged/, 'a damaged long link says so');
await throwsWith(() => readClaimLink('https://www.gloam.trade/claim#claim=gloam1e=abc', owner, testEngine, client), /locked or sealed/, 'a locked or sealed link goes to gloam.trade');
await throwsWith(() => readClaimLink('hello', owner, testEngine, client), /isn't a Gloam claim link/, 'not a link');
await throwsWith(() => readClaimLink(`${linkUrl.slice(0, -4)}`, owner, testEngine, client), /cut off or damaged/, 'a cut link says so');

// ---------------------------------------------------------------- 11. a link this phone sent: its state, and taking it back
const sentState = await sentLinkState(rec2, client);
ok(sentState?.state === 'pending' && sentState.url === rec2.link, `a sent link reads its state from the live Base vault (${sentState?.state})`);
ok((await sentLinkState({ ...rec2, secured: true }, client))?.state === 'taken', 'one taken back says so');
ok((await sentLinkState({ ...rec2, link: undefined }, client)) === null && (await sentLinkState({ ...rec2, id: 'chg-1' }, client)) === null, 'only pay- records with a link count');
await throwsWith(() => planTakeBack(sentState!, owner, testEngine, client), /hasn't landed/, 'taking back before it lands says so');
await throwsWith(() => planTakeBack({ ...sentState!, state: 'claimed' }, owner, testEngine, client), /already claimed/, 'a claimed link cannot be taken back');
const mineLink = { ...info.received, id: 'pay-30', link: linkUrl, sent: { kind: 'out' as const, to: 'Claim link' } };
const back = await planTakeBack({ note: mineLink, net, url: linkUrl, state: 'open' }, owner, claimEngine, client, 31);
ok(back.fresh.id === 'swp-31' && back.fresh.amountWei === '1500000' && back.received.id === 'pay-30', 'taking back moves all of it to a fresh note');

// ---------------------------------------------------------------- 12. payment requests
const reqUrl = await makeRequestLink({ to: key.tag, net, token: usdc, amount: '12.5', note: 'Invoice 9' }, testEngine);
ok(/\/r#[0-9A-Za-z]{20,}$/.test(reqUrl), `a short request link (${reqUrl.slice(0, 40)}…)`);
const sdkReads = decodeShortRequest(reqUrl.split('#')[1]!, () => 6);
ok(sdkReads.to === key.tag && sdkReads.chainId === 8453 && sdkReads.asset.toLowerCase() === usdc.address.toLowerCase() && sdkReads.amount === '12.5' && sdkReads.note === 'Invoice 9', 'the SDK reads it back: to, chain, coin, amount, note');
const reqInfo = await readRequestLink(`Pay me: ${reqUrl}`, testEngine);
ok(reqInfo.to === key.tag && reqInfo.net.chainId === 8453 && reqInfo.token.symbol === 'USDC' && reqInfo.amountWei === 12_500_000n && reqInfo.note === 'Invoice 9', 'Send reads a pasted request: who, coin, 12.5 USDC, note');
const open = await readRequestLink(await makeRequestLink({ to: key.tag, net, token: usdc }, testEngine), testEngine);
ok(open.amountWei === null, 'a request with no amount leaves it to the payer');
await throwsWith(() => makeRequestLink({ to: 'gloamr1.short', net, token: usdc }, testEngine), /still opening/, 'no request without a whole Gloam address');
await throwsWith(() => readRequestLink('https://www.gloam.trade/r#abcdefghij', testEngine), /cut off or damaged/, 'a damaged request says so');
await throwsWith(() => readRequestLink('hello', testEngine), /isn't a Gloam request link/, 'not a request link');

// ---------------------------------------------------------------- 13. a proof of payment (gloampay1), checked with the ceremony's final receipt key
const expiresAt = Math.floor(Date.now() / 1000) + 7 * 24 * 3600;
const payNote = { secret: linkPay.payment.secret, commitment: linkPay.payment.commitment, amountWei: '1500000', asset: usdc.address };
const proved = await ask({ op: 'provePayment', ...pool, note: payNote, path: linkPath, verifier: '  Acme   Bank ', expiresAt, reveal: false, minAmountWei: '1000000', files: CIRCUITS.receipt });
ok(proved.text.startsWith('gloampay1:') && proved.verifier === 'Acme Bank', `a gloampay1 proof for the cleaned label (files ${proved.loadMs} ms, prove ${proved.proveMs} ms)`);
const prec = JSON.parse(Buffer.from(proved.text.slice('gloampay1:'.length), 'base64').toString('utf8'));
ok(prec.v === 1 && prec.kind === 'payment' && prec.chainId === 8453 && prec.pool === net.pool && prec.verifier === 'Acme Bank' && prec.expiresAt === expiresAt, 'the record names the chain, vault, reader and expiry');
ok(prec.amount === null && prec.minAmount === '1000000' && prec.commitment.toLowerCase() === linkPay.payment.commitment.toLowerCase() && prec.asset.toLowerCase() === usdc.address.toLowerCase(), 'at least 1 USDC, amount hidden, the payment commitment');
const sig = readReceiptSignals(prec.publicSignals);
ok(sig.commitment === BigInt(linkPay.payment.commitment) && sig.minAmount === 1_000_000n && sig.reveal === 0n && sig.shownAmount === 0n, 'the signals: commitment, minimum, nothing revealed');
ok(sig.context === proofContext({ kind: 'payment', chainId: 8453, pool: net.pool, verifier: 'Acme Bank', expiresAt }), 'the reader, expiry and network are sealed into the context');
const vkeyRes = await fetch('https://www.gloam.trade/circuits/final/receipt_vkey.json');
const vkeyBuf = Buffer.from(await vkeyRes.arrayBuffer());
ok(createHash('sha256').update(vkeyBuf).digest('hex') === '2ade74728fa4a5461a170384dae26f617af40a763175742ecd1576dcafeab299', "gloam.trade's final receipt key, by fingerprint");
const vkey = JSON.parse(vkeyBuf.toString('utf8'));
ok(await snarkjs.groth16.verify(vkey, prec.publicSignals, prec.proof), "the proof checks out with the ceremony's final receipt key");
const tampered = [...prec.publicSignals];
tampered[3] = '1500000';
ok(!(await snarkjs.groth16.verify(vkey, tampered, prec.proof)), 'and not with a changed minimum');
const shown = await ask({ op: 'provePayment', ...pool, note: payNote, path: linkPath, verifier: 'Acme', expiresAt, reveal: true, files: CIRCUITS.receipt });
const shownRec = JSON.parse(Buffer.from(shown.text.slice('gloampay1:'.length), 'base64').toString('utf8'));
ok(shownRec.amount === '1500000' && shownRec.minAmount === '1500000' && readReceiptSignals(shownRec.publicSignals).shownAmount === 1_500_000n, 'revealing shows the exact amount');
await throwsWith(() => ask({ op: 'provePayment', ...pool, note: payNote, path: linkPath, verifier: '   ', expiresAt, reveal: true, files: CIRCUITS.receipt }), /Say who/, 'a proof names who it is for');
await throwsWith(() => ask({ op: 'provePayment', ...pool, note: payNote, path: linkPath, verifier: 'A', expiresAt: 1, reveal: true, files: CIRCUITS.receipt }), /expiry/, 'an expiry in the past is refused');
await throwsWith(() => ask({ op: 'provePayment', ...pool, note: payNote, path: linkPath, verifier: 'A', expiresAt, reveal: false, minAmountWei: '2000000', files: CIRCUITS.receipt }), /between zero and the payment/, 'a minimum above the payment is refused');

// ---------------------------------------------------------------- 14. which payments this phone can prove
const kept = sentRecord('pay', net, usdc, 1_500_000n, '@duke', `0x${'ef'.repeat(32)}`, linkPay.payment.commitment, 40, linkPay.payment);
ok(kept.secret === linkPay.payment.secret && kept.nullifier === linkPay.payment.nullifier, 'a sent payment keeps its own note, so it can be proven later');
ok((await potsOf([...mine, kept], noneSpent))[0].totalWei === amount, 'and still never counts in the balance');
const proveEngine = { provePayment: (pr: PoolRef, n: SpendNote, q: { verifier: string; expiresAt: number; reveal: boolean }) => ask({ op: 'provePayment', ...pr, note: n, path: linkPath, ...q, files: CIRCUITS.receipt }) };
const keptProof = await provePaymentFor(kept, { verifier: 'Auditor', expiresAt, reveal: true }, proveEngine);
ok(keptProof.text.startsWith('gloampay1:') && keptProof.url?.includes('/verify#proof=gloampay1') && keptProof.verifier === 'Auditor', 'the payer proves it: a verify link');
await throwsWith(() => provePaymentFor({ ...kept, secret: '0x' }, { verifier: 'A', expiresAt, reveal: true }, proveEngine), /key isn't on this phone/, 'without its key a payment cannot be proven here');
await throwsWith(() => provePaymentFor({ ...kept, id: 'chg-1' }, { verifier: 'A', expiresAt, reveal: true }, proveEngine), /Only payments/, 'change or a move is not a payment');
ok(verifyLinkFor('x'.repeat(5000)) === null && verifyLinkFor('gloampay1:abc')!.endsWith('/verify#proof=gloampay1%3Aabc'), 'a proof too long for a link is pasted instead');

// ---------------------------------------------------------------- 14. a proof of funds (gloamfunds1), checked with the ceremony's final funds key
{
  const madeB = await ask({ op: 'makeNote', amountWei: '7000000', asset: usdc.address });
  const ib = await tree.insert(hexToField(madeB.commitment));
  const toPath = (x: Awaited<ReturnType<typeof tree.path>>) => ({ leafIndex: x.leafIndex, leaf: x.leaf.toString(), pathElements: x.pathElements.map(String), pathIndices: x.pathIndices.map(String), root: x.root.toString() });
  const pa = await tree.path(leafIndex);
  const pb = await tree.path(ib);
  const noteB = { secret: madeB.secret, commitment: madeB.commitment, amountWei: '7000000', asset: usdc.address };
  const exp = Math.floor(Date.now() / 1000) + 7 * 24 * 3600;
  const t1 = Date.now();
  const funds = await ask({ op: 'proveFunds', ...pool, notes: [noteB, note], paths: [toPath(pb), toPath(pa)], asset: usdc.address, thresholdWei: '10000000', verifier: '  Acme   Bank ', expiresAt: exp, files: CIRCUITS.funds });
  console.log(`funds proof: files ${funds.loadMs} ms, prove ${funds.proveMs} ms (total ${Date.now() - t1} ms)`);
  ok(funds.text.startsWith('gloamfunds1:') && funds.verifier === 'Acme Bank' && funds.nullifiers.length === 2, 'a gloamfunds1 proof from two notes, for the cleaned label');
  const fr = JSON.parse(Buffer.from(funds.text.slice('gloamfunds1:'.length), 'base64').toString('utf8'));
  ok(JSON.stringify(Object.keys(fr)) === JSON.stringify(['v', 'kind', 'chainId', 'pool', 'verifier', 'expiresAt', 'asset', 'threshold', 'root', 'nullifiers', 'proof', 'publicSignals']), 'the record the web encodes, key for key');
  ok(fr.kind === 'funds' && fr.chainId === 8453 && fr.threshold === '10000000' && fr.root.toLowerCase() === fieldToHex(pb.root).toLowerCase(), 'at least 10 USDC on Base, against the tree root');
  ok(fr.nullifiers.map((x: string) => x.toLowerCase()).includes(spentNullifier.toLowerCase()), "each backing note's nullifier is public, so the reader can check none is spent");
  const fsig = readFundsSignals(fr.publicSignals);
  ok(fsig.threshold === 10_000_000n && fsig.context === proofContext({ kind: 'funds', chainId: 8453, pool: net.pool, verifier: 'Acme Bank', expiresAt: exp }), 'the threshold and the context (reader, expiry, network) are sealed in');
  const fkeyBuf = Buffer.from(await (await fetch('https://www.gloam.trade/circuits/final/funds_vkey.json')).arrayBuffer());
  ok(createHash('sha256').update(fkeyBuf).digest('hex') === 'aef4f1d41c28f9883e5c19cf40ba4cbab81af5d3abe208924afb558528f85241', "gloam.trade's final funds key, by fingerprint");
  const fkey = JSON.parse(fkeyBuf.toString('utf8'));
  ok(await snarkjs.groth16.verify(fkey, fr.publicSignals, fr.proof), "the proof checks out with the ceremony's final funds key");
  const bumped = [...fr.publicSignals];
  bumped[2] = '12000001';
  ok(!(await snarkjs.groth16.verify(fkey, bumped, fr.proof)), 'and not with a higher amount');
  await throwsWith(() => ask({ op: 'proveFunds', ...pool, notes: [noteB, note], paths: [toPath(pb), toPath(pa)], asset: usdc.address, thresholdWei: '12000001', verifier: 'A', expiresAt: exp, files: CIRCUITS.funds }), /add up to less/, 'more than the notes hold is refused');

  // which notes back it, and the mark that moves them before a whole cash out
  const tmplB = { ...mine[0], id: '1700000000010-0xb1', amountWei: '7000000', commitment: madeB.commitment, secret: madeB.secret };
  const small = { ...mine[0], id: '1700000000011-0xb2', amountWei: '1000000', commitment: '0x0b2', secret: '0x' + '22'.repeat(31) };
  const picked = fundsNotesFor([small, ...mine, tmplB], net, usdc, 10_000_000n);
  ok(picked?.map((n) => n.id).join() === [tmplB.id, mine[0].id].join(), 'the largest notes first, as few as cover it');
  ok(fundsNotesFor([small, ...mine, tmplB], net, usdc, 13_000_001n) === null, 'none when all of them fall short');
  const kept: PhoneNote[] = [{ ...tmplB }];
  const store = {
    list: async () => kept,
    add: async (n: PhoneNote[]) => (kept.push(...n), n.length),
    update: async (id: string, patch: Partial<PhoneNote>) => {
      const i = kept.findIndex((x) => x.id === id);
      if (i >= 0) kept[i] = { ...kept[i], ...patch };
    },
    remove: async () => {},
  };
  const fake = { proveFunds: async () => ({ text: 'gloamfunds1:e30=', verifier: 'Acme', nullifiers: [] as Hex[], loadMs: 0, proveMs: 0 }) };
  let backedUp: { commitment: string; fundsProofAt?: number }[] = [];
  const made2 = await proveFundsFor(
    { notes: [small, ...mine, tmplB], net, token: usdc, threshold: 10_000_000n, verifier: 'Acme', expiresAt: exp },
    { engine: fake, store, spent: noneSpent, now: 99, backup: async (m) => void (backedUp = m) },
  );
  ok(backedUp.length === 2 && backedUp.every((m) => m.fundsProofAt === 99) && backedUp.some((m) => m.commitment === mine[0].commitment), 'the backup copies get the same mark');
  ok(made2.notes === 2 && made2.url?.includes('/verify#proof=gloamfunds1'), 'two notes back it; the verify link');
  ok(kept.find((n) => n.id === tmplB.id)?.fundsProofAt === 99 && kept.find((n) => n.id === mine[0].id)?.fundsProofAt === 99, "both backing notes are marked: the phone's own, and a copy of the backup's");
  await throwsWith(() => proveFundsFor({ notes: mine, net, token: usdc, threshold: 6_000_000n, verifier: 'A', expiresAt: exp }, { engine: fake, store, spent: noneSpent }), /Up to 5 USDC/, 'more than the balance says how much can be proven');
  const markedWhole = await planCashOut({ notes: [{ ...mine[0], fundsProofAt: 99 }], net, token: usdc, amountWei: amount, to, owner, engine: testEngine, client, spent: noneSpent, now: 8 });
  ok(markedWhole.mode === 'split' && markedWhole.split?.change === null && markedWhole.split.piece.amountWei === amount.toString(), 'a whole cash out of a marked note moves it to a fresh note first');
}

// ---------------------------------------------------------------- a refused try takes back only what it added
{
  const { addFresh, postOrUndo, maybeSent, RelayError: RE } = await import('../src/money/spend');
  const mk = (id: string, c: string) => ({ id, chainId: 8453, commitment: c }) as unknown as PhoneNote;
  const kept: PhoneNote[] = [mk('earlier', '0xAA')];
  const store = {
    list: async () => kept,
    add: async (n: PhoneNote[]) => (kept.push(...n), n.length),
    update: async () => {},
    remove: async (id: string) => void (kept.findIndex((n) => n.id === id) >= 0 && kept.splice(kept.findIndex((n) => n.id === id), 1)),
  };
  const fresh = await addFresh(store, [mk('again', '0xaa'), mk('new', '0xbb')]);
  ok(fresh.length === 1 && fresh[0].id === 'new' && kept.length === 2, 'a note already held (any case) is not added twice, and not returned');
  const refuse = (code: string) => ({ post: async () => { throw new RE('No', code); } });
  const deps = { store, keys: null as never };
  for (const code of ['maybe_sent', 'rpc', 'network', 'error', 'internal', 'in_flight']) {
    await throwsWith(() => postOrUndo(refuse(code), {} as never, deps, fresh), /No/, `relay ${code}`);
    ok(kept.length === 2, `${code}: may have sent, the notes stay`);
  }
  await throwsWith(() => postOrUndo(refuse('bad_proof'), {} as never, deps, fresh), /No/, 'relay bad_proof');
  ok(kept.length === 1 && kept[0].id === 'earlier', 'a refusal takes back only the note this try added, never the earlier one');
  ok(maybeSent(new Error('boom')) && !maybeSent(new RE('No', 'relay_off')), 'an unknown failure counts as maybe sent; a named refusal does not');
}

console.log(`selftest-spend: ${checks} checks passed`);
process.exit(0);
