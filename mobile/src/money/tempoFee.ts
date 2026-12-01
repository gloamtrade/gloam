/**
 * Fees on Tempo, which has no gas coin: every fee is paid in a USD stablecoin
 * (app/src/lib/feeSponsor.ts, the browser-wallet path, ported). Tempo charges
 * the account's chosen fee token (FeeManager setUserToken), else pathUSD. A
 * Gloam wallet with no choice set and not enough pathUSD first sets one of the
 * stablecoins it holds; that one call pays its own fee in the token it sets, so
 * it works with zero pathUSD.
 */
import { encodeFunctionData, isAddressEqual, zeroAddress, type Address, type Hex, type PublicClient } from 'viem';

import type { MoneyToken } from './config';

/** Tempo's FeeManager precompile (fee token preferences). */
export const FEE_MANAGER: Address = '0xfeec000000000000000000000000000000000000';
export const PATH_USD: Address = '0x20c0000000000000000000000000000000000000';

export const feeManagerAbi = [
  { name: 'userTokens', type: 'function', stateMutability: 'view', inputs: [{ type: 'address', name: 'user' }], outputs: [{ type: 'address' }] },
  { name: 'setUserToken', type: 'function', stateMutability: 'nonpayable', inputs: [{ type: 'address', name: 'token' }], outputs: [] },
] as const;

const balanceOfAbi = [{ name: 'balanceOf', type: 'function', stateMutability: 'view', inputs: [{ type: 'address', name: 'account' }], outputs: [{ type: 'uint256' }] }] as const;

/**
 * A generous fee budget: 5M gas at twice the current price, at least one cent.
 * Fees are in attodollars per gas and TIP-20 units are microdollars, so
 * microdollars = gas * price / 1e12 (web feeBudget).
 */
export function feeBudget(gasPrice: bigint): bigint {
  const budget = (5_000_000n * gasPrice * 2n) / 10n ** 12n;
  return budget > 10_000n ? budget : 10_000n;
}

export type FeeTokenPlan = { action: 'none'; reason: 'preference-set' | 'pathusd-covers' | 'no-funds' } | { action: 'set'; token: Address; symbol: string };

/**
 * Whether the wallet needs a fee token set before it can send on Tempo: only
 * with no preference and pathUSD that can't cover a fee. Then the first listed
 * stablecoin that covers the budget (web planFeeToken, mainnet order).
 */
export async function planFeeToken(client: PublicClient, wallet: Address, stables: MoneyToken[]): Promise<FeeTokenPlan> {
  const set = await client.readContract({ address: FEE_MANAGER, abi: feeManagerAbi, functionName: 'userTokens', args: [wallet] });
  if (!isAddressEqual(set, zeroAddress)) return { action: 'none', reason: 'preference-set' };
  const [gasPrice, ...balances] = await Promise.all([
    client.getGasPrice(),
    ...stables.map((t) => client.readContract({ address: t.address, abi: balanceOfAbi, functionName: 'balanceOf', args: [wallet] })),
  ]);
  const need = feeBudget(gasPrice);
  const pathIdx = stables.findIndex((t) => isAddressEqual(t.address, PATH_USD));
  if (pathIdx >= 0 && balances[pathIdx] >= need) return { action: 'none', reason: 'pathusd-covers' };
  for (let i = 0; i < stables.length; i++) {
    if (i !== pathIdx && balances[i] >= need) return { action: 'set', token: stables[i].address, symbol: stables[i].symbol };
  }
  return { action: 'none', reason: 'no-funds' };
}

export const setFeeTokenData = (token: Address): Hex => encodeFunctionData({ abi: feeManagerAbi, functionName: 'setUserToken', args: [token] });
