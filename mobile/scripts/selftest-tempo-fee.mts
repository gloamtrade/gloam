/**
 * Tempo fees (src/money/tempoFee.ts): which stablecoin a Gloam wallet's fee comes
 * from, read live from Tempo mainnet for real addresses (read only), plus the
 * budget math. Run: npx tsx scripts/selftest-tempo-fee.mts
 */
import { createPublicClient, decodeFunctionData, fallback, http, type Address } from 'viem';

import { MONEY_NETWORKS } from '../src/money/config';
import { FEE_MANAGER, PATH_USD, feeBudget, feeManagerAbi, planFeeToken, setFeeTokenData } from '../src/money/tempoFee';

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

ok(feeBudget(0n) === 10_000n, 'at least one cent');
ok(feeBudget(20_000_000_000n) === 200_000n, '5M gas at twice 20 gwei-dollars is 0.20');
const data = setFeeTokenData(PATH_USD);
const d = decodeFunctionData({ abi: feeManagerAbi, data });
ok(d.functionName === 'setUserToken' && d.args[0].toLowerCase() === PATH_USD, 'setUserToken(token) calldata');

const tempo = MONEY_NETWORKS.find((n) => n.chainId === 4217)!;
const client = createPublicClient({ transport: fallback(tempo.rpc.map((u) => http(u))) });
// An address that never sent anything: no preference, no balance.
const empty = '0x5c1d9a0b7e3f4a26c8b9d0e1f2a3b4c5d6e7f809' as Address;
const plan = await planFeeToken(client, empty, tempo.stables);
ok(plan.action === 'none' && plan.reason === 'no-funds', `an empty wallet can't pay a Tempo fee (${JSON.stringify(plan)})`);
// The vault holds stablecoins and never set a preference: the first listed one that covers the budget.
const vault = await planFeeToken(client, tempo.pool, tempo.stables);
ok(vault.action === 'set' || (vault.action === 'none' && vault.reason !== 'no-funds'), `a funded account gets a fee token (${JSON.stringify(vault)})`);

console.log(`selftest-tempo-fee: ${checks} checks passed`);
process.exit(0);
