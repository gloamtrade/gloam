/**
 * Bringing money over from another chain with a deposit address (src/money/bridgeIn.ts).
 *
 *  - the source chains, their coins and the landing networks match gloam.trade's
 *    own lists (app/src/lib/bridge.ts BRIDGE_CHAINS and BRIDGE_DESTINATIONS,
 *    app/src/lib/networks.ts keys), and each landing coin is one the phone counts
 *  - refund addresses and amounts are checked the way the server checks them
 *  - an answer that differs from the order in any way the phone can see is refused
 *  - with LIVE=1: one real order from gloam.trade (Arbitrum USDC into Base, landing
 *    on the burn address, so a stray payment can't reach anyone's wallet), checked
 *    by quoteProblem, then its status reads "waiting"
 *
 * Nothing is sent. Run: npx tsx scripts/selftest-bridge-in.mts  (LIVE=1 for the live order)
 */
import { readFileSync } from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The app's chain logos are images; here they only need to load.
const req = createRequire(import.meta.url);
(Module as unknown as { _extensions: Record<string, (m: { exports: unknown }) => void> })._extensions['.png'] = (m) => {
  m.exports = 1;
};
void req;

const here = path.dirname(fileURLToPath(import.meta.url));
const web = (p: string) => readFileSync(path.join(here, '../../app/src/lib', p), 'utf8');

const {
  amountProblem,
  BRIDGE_LANDS,
  BRIDGE_SOURCES,
  bridgeStatus,
  landFor,
  OPEN_BRIDGE_TTL_MS,
  openFor,
  quoteProblem,
  requestBridgeQuote,
  validSourceAddress,
} = await import('../src/money/bridgeIn');
const { MONEY_NETWORKS } = await import('../src/money/config');

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${name}`, detail ?? '');
  }
}

// --- Parity with gloam.trade ---------------------------------------------------
const bridgeTs = web('bridge.ts');
for (const s of BRIDGE_SOURCES) {
  const line = bridgeTs.split('\n').find((l) => l.includes(`{ id: ${s.id}, name: "${s.name}", kind: "${s.kind}"`));
  check(`web lists ${s.name} (${s.id}, ${s.kind})`, !!line);
  for (const c of s.coins) {
    const m = line?.match(new RegExp(`symbol: "${c.symbol.replace('.', '\\.')}", address: "[^"]+", decimals: (\\d+)[^}]*?(stable: true)?\\s*}`));
    check(`${s.name} ${c.symbol} on the web`, !!m, line?.slice(0, 80));
    if (m) {
      check(`${s.name} ${c.symbol} decimals`, Number(m[1]) === c.decimals, [m[1], c.decimals]);
      check(`${s.name} ${c.symbol} stable`, Boolean(m[2]) === c.stable, [m[2], c.stable]);
    }
  }
}
const networksTs = web('networks.ts');
const destBlock = bridgeTs.slice(bridgeTs.indexOf('export const BRIDGE_DESTINATIONS'), bridgeTs.indexOf('export function bridgeSources'));
for (const l of BRIDGE_LANDS) {
  check(`web network key ${l.key}`, networksTs.includes(`key: "${l.key}"`));
  const net = MONEY_NETWORKS.find((n) => n.chainId === l.chainId);
  check(`${l.name} is a money network`, net?.name === l.name, net?.name);
  check(`${l.name} lands as a coin the phone counts`, !!net?.stables.some((t) => t.address.toLowerCase() === l.token.toLowerCase()));
  // Elysium's coin comes from the SDK on the web, so only the literal ones are compared.
  if (l.name !== 'Elysium') {
    check(`${l.name} lands as the web's coin`, destBlock.toLowerCase().includes(`address: "${l.token.toLowerCase()}"`), l.token);
    check(`${l.name} chain name as the server writes it`, destBlock.includes(`chain: "${l.name}"`));
  }
}
check('landFor keeps a landing network', landFor('Robinhood Chain').chainId === 4663);
check('landFor falls back to Base', landFor('Solana').chainId === 8453 && landFor('All networks').chainId === 8453);

// --- Addresses and amounts -------------------------------------------------------
check('solana address', validSourceAddress('svm', '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin'));
check('0x is not solana', !validSourceAddress('svm', '0x4c1D000000000000000000000000000000007e1a'));
check('tron address', validSourceAddress('tvm', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'));
check('bitcoin bech32', validSourceAddress('bvm', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'));
check('bitcoin legacy', validSourceAddress('bvm', '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2'));
check('evm address', validSourceAddress('evm', '0x4c1D000000000000000000000000000000007e1a'));
check('junk is no address', !validSourceAddress('bvm', 'hello') && !validSourceAddress('tvm', 'T123'));

const usdc = { symbol: 'USDC', decimals: 6, stable: true };
const eth = { symbol: 'ETH', decimals: 18, stable: false };
check('zero refused', amountProblem(usdc, '0') === 'Enter an amount.');
check('under $1 refused', amountProblem(usdc, '0.5')?.startsWith('Bring over $1') === true);
check('over $25,000 refused', amountProblem(usdc, '25000.01') !== null);
check('$25 fine', amountProblem(usdc, '25') === null);
check('7 decimals of USDC refused', amountProblem(usdc, '1.0000001') === 'That amount has too many decimals.');
check('a little ETH fine (priced by the server)', amountProblem(eth, '0.002') === null);

// --- Answers that don't fit the order --------------------------------------------
const arb = BRIDGE_SOURCES.find((s) => s.name === 'Arbitrum')!;
const sol = BRIDGE_SOURCES.find((s) => s.name === 'Solana')!;
const base = BRIDGE_LANDS[0];
const wallet = '0x4c1D000000000000000000000000000000007e1a';
const ask = { from: arb, coin: arb.coins[0], amount: '25', land: base, wallet };
const good = {
  requestId: `0x${'ab'.repeat(32)}`,
  depositAddress: '0x1111111111111111111111111111111111111111',
  tx: null,
  send: { amount: '25', symbol: 'USDC', chain: 'Arbitrum', chainId: 42161, usd: 25 },
  receive: { amount: '24.97', minimum: '24.9', symbol: 'USDC', chain: 'Base' },
  feeUsd: 0.03,
  appFee: null,
  timeSec: 12,
  bitcoin: false,
};
check('a fitting answer passes', quoteProblem(good, ask) === null);
const bad: [string, Partial<typeof good>][] = [
  ['short request id', { requestId: '0x1234' }],
  ['solana address for an EVM chain', { depositAddress: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin' }],
  ['the wallet itself as the deposit address', { depositAddress: wallet }],
  ['a transaction to sign', { tx: { to: wallet } as never }],
  ['another chain', { send: { ...good.send, chainId: 10 } }],
  ['another coin', { send: { ...good.send, symbol: 'USDT' } }],
  ['another amount', { send: { ...good.send, amount: '250' } }],
  ['another landing network', { receive: { ...good.receive, chain: 'Ethereum' } }],
];
for (const [name, patch] of bad) check(`refused: ${name}`, quoteProblem({ ...good, ...patch }, ask) !== null);
check(
  'solana order wants a solana deposit address',
  quoteProblem({ ...good, send: { ...good.send, chainId: sol.id }, depositAddress: '0x1111111111111111111111111111111111111111' }, { ...ask, from: sol }) !== null,
);
check(
  'solana order with a solana deposit address passes',
  quoteProblem({ ...good, send: { ...good.send, chainId: sol.id }, depositAddress: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU' }, { ...ask, from: sol }) === null,
);

// --- One real order, nothing sent -------------------------------------------------
// A kept order belongs to the wallet it lands in: another account on the phone never sees it.
{
  const mine = '0x1111111111111111111111111111111111111111';
  const other = '0x2222222222222222222222222222222222222222';
  const o = { requestId: 'r1', depositAddress: '0xd', from: 'Solana', symbol: 'USDC', amount: '5', land: 'Base', landChainId: 8453, landToken: '0xt', receiveSymbol: 'USDC', at: 1_000, wallet: mine };
  check('open: own order shows', openFor(o, mine, 2_000));
  check('open: case of the address does not matter', openFor(o, mine.toUpperCase().replace('0X', '0x'), 2_000));
  check("open: another account's order is hidden", !openFor(o, other, 2_000));
  check('open: hidden while no wallet is open', !openFor(o, null, 2_000));
  check('open: expired order is hidden', !openFor(o, mine, 1_000 + OPEN_BRIDGE_TTL_MS));
  const { wallet: _w, ...old } = o;
  void _w;
  check('open: an order kept before wallets were named still shows', openFor(old, other, 2_000));
  check('open: nothing kept', !openFor(null, mine));
}

if (process.env.LIVE === '1') {
  const burn = '0x000000000000000000000000000000000000dEaD';
  try {
    const q = await requestBridgeQuote({ from: arb, coin: arb.coins[0], amount: '5', land: base, wallet: burn });
    check('live: answer fits the order', quoteProblem(q, { from: arb, coin: arb.coins[0], amount: '5', land: base, wallet: burn }) === null);
    check('live: lands as USDC on Base', q.receive.symbol === 'USDC' && q.receive.chain === 'Base', q.receive);
    check('live: gets about what was sent', Number(q.receive.amount) > 4.5 && Number(q.receive.amount) <= 5, q.receive.amount);
    const s = await bridgeStatus(q.requestId, q.depositAddress);
    check('live: status reads waiting', s?.stage === 'waiting', s);
    console.log(`live order ${q.requestId.slice(0, 10)}… to ${q.depositAddress.slice(0, 8)}…: about ${q.receive.amount} ${q.receive.symbol}, fee $${q.feeUsd}, ${q.timeSec}s`);
  } catch (e) {
    check('live: order made', false, e instanceof Error ? e.message : e);
  }
  try {
    await requestBridgeQuote({ from: arb, coin: arb.coins[0], amount: '0.5', land: base, wallet: burn });
    check('live: under $1 refused by the server', false);
  } catch (e) {
    check('live: under $1 refused by the server', e instanceof Error && /1/.test(e.message), e instanceof Error ? e.message : e);
  }
}

console.log(`bridge-in: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
