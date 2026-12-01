/**
 * Gas-free deposits (src/money/gasStation.ts), with Turnkey faked in process:
 *
 *  - only this vault's deposit and the approve for it, on a listed token, with
 *    the vault as spender and no value, are ever sponsored
 *  - a submit Turnkey refused before any work is "not sent"; a lost answer, a
 *    5xx, an unknown code or anything after the submit is "maybe sent"
 *  - a good send polls the activity, then the status, and returns the hash
 *  - the request is the web's: caip2, from, to, data, value, sponsor true
 *
 * Nothing reaches any host. Run: npx tsx scripts/selftest-gas-station.mts
 */
import { encodeFunctionData, parseAbi, type Address, type Hex } from 'viem';

import { MONEY_NETWORKS } from '../src/money/config';
import { depositTokens } from '../src/money/deposit';
import { GasMaybeSent, GasNotSent, sendSponsored, sponsorableCall, submitRefused, type SponsorClient } from '../src/money/gasStation';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

const net = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const usdc = depositTokens(net).find((t) => t.symbol === 'USDC')!;
const targets = { vault: net.pool, tokens: depositTokens(net).filter((t) => !t.native).map((t) => t.address) };
const abi = parseAbi([
  'function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes proof)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function transfer(address to, uint256 amount) returns (bool)',
]);
const other = '0x2222222222222222222222222222222222222222' as Address;
const deposit = encodeFunctionData({ abi, functionName: 'shieldBound', args: [usdc.address, 5_000_000n, `0x${'11'.repeat(32)}`, '0x1234'] });
const approve = (spender: Address) => encodeFunctionData({ abi, functionName: 'approve', args: [spender, 5_000_000n] });

// ---------------------------------------------------------------- what may be sponsored
ok(sponsorableCall({ to: net.pool, data: deposit, value: 0n, targets }), 'the deposit into this vault');
ok(sponsorableCall({ to: usdc.address, data: approve(net.pool), value: 0n, targets }), 'the approve that lets the vault take USDC');
ok(!sponsorableCall({ to: other, data: deposit, value: 0n, targets }), 'a deposit into anything else');
ok(!sponsorableCall({ to: usdc.address, data: approve(other), value: 0n, targets }), 'an approve for another spender');
ok(!sponsorableCall({ to: other, data: approve(net.pool), value: 0n, targets }), 'an approve on a token Add does not list');
ok(!sponsorableCall({ to: usdc.address, data: approve(net.pool), value: 1n, targets }), 'an approve carrying value');
ok(!sponsorableCall({ to: usdc.address, data: encodeFunctionData({ abi, functionName: 'transfer', args: [other, 1n] }), value: 0n, targets }), 'a token transfer');
ok(!sponsorableCall({ to: net.pool, data: '0x', value: 0n, targets }), 'no data');
ok(!sponsorableCall({ to: net.pool, data: deposit, value: 0n, targets: null }), 'no vault');

// ---------------------------------------------------------------- refused vs maybe sent
ok(submitRefused(403, { turnkeyErrorCode: 'FORBIDDEN' }), 'a 403 FORBIDDEN is refused');
ok(submitRefused(400, { code: 3 }), 'a 400 InvalidArgument is refused');
ok(!submitRefused(500, { turnkeyErrorCode: 'FORBIDDEN' }), 'a 5xx is never refused');
ok(!submitRefused(400, { turnkeyErrorCode: 'SOMETHING_NEW' }), 'an unknown code is maybe sent');
ok(!submitRefused(400, null), 'a body that is not Turnkey JSON is maybe sent');

// ---------------------------------------------------------------- the send
type Answer = { status: number; body: unknown } | 'lost';
function fake(answer: Answer, polls: string[], hashes: (string | null)[]) {
  const sent: Record<string, unknown>[] = [];
  const client: SponsorClient = {
    stampEthSendTransaction: async (input) => {
      sent.push(input);
      return { body: JSON.stringify(input), stamp: { stampHeaderName: 'X-Stamp', stampHeaderValue: 's' }, url: 'https://turnkey.invalid/submit' };
    },
    getActivity: async () => ({ activity: { status: polls.shift() ?? 'ACTIVITY_STATUS_COMPLETED', result: { ethSendTransactionResult: { sendTransactionStatusId: 'st-1' } } } }),
    getSendTransactionStatus: async () => {
      const h = hashes.shift();
      return h ? { txStatus: 'INCLUDED', eth: { txHash: h } } : { txStatus: 'PENDING' };
    },
  };
  const doFetch = (async () => {
    if (answer === 'lost') throw new Error('offline');
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  }) as typeof fetch;
  return { client, sent, opts: { fetch: doFetch, sleep: async () => {}, intervalMs: 1, activityTimeoutMs: 1_000, hashTimeoutMs: 1_000 } };
}
const req = { organizationId: 'org-1', chainId: 8453, from: '0x1111111111111111111111111111111111111111' as Address, to: net.pool, data: deposit as Hex, value: 0n, coin: 'ETH' };
const kind = (e: unknown) => (e instanceof GasNotSent ? 'not' : e instanceof GasMaybeSent ? 'maybe' : 'other');

const hash = `0x${'ab'.repeat(32)}`;
const good = fake({ status: 200, body: { activity: { id: 'a1', status: 'ACTIVITY_STATUS_PENDING' } } }, ['ACTIVITY_STATUS_PENDING', 'ACTIVITY_STATUS_COMPLETED'], [null, hash]);
ok((await sendSponsored(good.client, req, good.opts)) === hash, 'a good send returns its hash');
const s = good.sent[0];
ok(s.caip2 === 'eip155:8453' && s.sponsor === true && s.from === req.from && s.to === net.pool && s.data === deposit && s.value === '0', 'the request is the web one, sponsor on');

const refusedRun = fake({ status: 403, body: { turnkeyErrorCode: 'FORBIDDEN' } }, [], []);
ok(kind(await sendSponsored(refusedRun.client, req, refusedRun.opts).catch((e) => e)) === 'not', 'refused at submit: not sent');
const lost = fake('lost', [], []);
ok(kind(await sendSponsored(lost.client, req, lost.opts).catch((e) => e)) === 'maybe', 'no answer: maybe sent');
const fiveHundred = fake({ status: 502, body: {} }, [], []);
ok(kind(await sendSponsored(fiveHundred.client, req, fiveHundred.opts).catch((e) => e)) === 'maybe', 'a 5xx: maybe sent');
const failed = fake({ status: 200, body: { activity: { id: 'a2', status: 'ACTIVITY_STATUS_FAILED' } } }, [], []);
ok(kind(await sendSponsored(failed.client, req, failed.opts).catch((e) => e)) === 'maybe', 'a failed activity: maybe sent');
const slow = fake({ status: 200, body: { activity: { id: 'a3', status: 'ACTIVITY_STATUS_COMPLETED', result: { ethSendTransactionResult: { sendTransactionStatusId: 'st' } } } } }, [], []);
let t = 0;
ok(kind(await sendSponsored(slow.client, req, { ...slow.opts, now: () => (t += 400) }).catch((e) => e)) === 'maybe', 'no hash in time: maybe sent');

console.log(`selftest-gas-station: ${checks} checks passed`);
process.exit(0);
