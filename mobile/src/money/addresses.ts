import { me } from '@/data/mock';
import { MONEY_LIVE } from '@/data/mode';

import { MONEY_NETWORKS } from './config';
import { useMoney } from './MoneyProvider';

/**
 * Addresses a person could send real money to. With real money on, they only
 * ever come from the account (src/money); a sample address can never show.
 * Null means "not on this phone yet", and the screen says so instead.
 */
export function useReceiveAddress(): { tag: string | null; name: string | null } {
  const money = useMoney();
  // @names are looked up on the names registry later; until then none is shown for real money.
  return MONEY_LIVE ? { tag: money.receiveTag, name: null } : { tag: me.address, name: me.name };
}

/** Where a wallet or exchange sends first on an EVM network: the Gloam wallet's own address. */
export function useDepositAddress(network: string, sample: string): string | null {
  const money = useMoney();
  if (!MONEY_LIVE) return sample;
  return MONEY_NETWORKS.some((n) => n.name === network) ? money.depositAddress : null;
}
