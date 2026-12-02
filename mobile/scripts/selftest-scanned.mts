/**
 * Sorting what the camera reads (src/money/scanned.ts): Gloam links, Gloam
 * addresses and names, and the payment URIs other wallets and exchanges print.
 *
 * Run: npx tsx scripts/selftest-scanned.mts
 */
const { readScanned } = await import('../src/money/scanned');

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${name}`, detail ?? '');
  }
}
const is = (name: string, text: string, kind: string, out?: string, chainId?: number) => {
  const s = readScanned(text);
  check(name, s.kind === kind && (out === undefined || s.text === out) && (chainId === undefined || ('chainId' in s && s.chainId === chainId)), s);
};

const evm = '0x4c1D000000000000000000000000000000007e1a';
const usdc = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const sol = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const tag = 'gloamr1.MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE7x5Ag';

// Gloam's own
is('request link', 'https://www.gloam.trade/r#a8Kd93LmQ2', 'request');
is('request link without scheme', 'gloam.trade/r#a8Kd93LmQ2', 'request');
is('request link, # encoded', 'https://www.gloam.trade/r%23a8Kd93LmQ2', 'request');
is('claim link', 'https://www.gloam.trade/c#gloam1=abc', 'claim');
is('claim fragment', 'https://www.gloam.trade/#claim=gloam1=abc', 'claim');
is('bare claim code', 'gloam1=abcdef', 'claim');
is('gloam address', tag, 'to', tag);
is('gloam address, spaces around', `  ${tag}\n`, 'to', tag);
is('@name', '@Duke_01', 'to', '@duke_01');
check('a name too short is not a name', readScanned('@ab').kind === 'unknown');

// Other wallets and exchanges
is('plain 0x', evm, 'to', evm);
is('lowercase 0x', evm.toLowerCase(), 'to', evm.toLowerCase());
is('ethereum: uri', `ethereum:${evm}`, 'to', evm);
is('ethereum: uri with chain', `ethereum:${evm}@8453`, 'to', evm, 8453);
is('ethereum: pay- prefix', `ethereum:pay-${evm}@1?value=1e16`, 'to', evm, 1);
is('EIP-681 token transfer names the payee', `ethereum:${usdc}@8453/transfer?address=${evm}&uint256=2.5e6`, 'to', evm, 8453);
check('a transfer without a payee is not read', readScanned(`ethereum:${usdc}@8453/transfer?uint256=1`).kind === 'unknown');
is('solana: uri', `solana:${sol}?amount=1&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, 'to', sol);
is('plain solana address', sol, 'to', sol);

// Not payment codes
check('a website', readScanned('https://example.com/menu').kind === 'unknown');
check('a short 0x', readScanned('0x1234').kind === 'unknown');
check('wifi code', readScanned('WIFI:S:cafe;T:WPA;P:secret;;').kind === 'unknown');
check('empty', readScanned('   ').kind === 'unknown');

console.log(`scanned: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
