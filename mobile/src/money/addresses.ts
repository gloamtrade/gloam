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
  // The @name comes from the names registry (src/money/names): only one that points at this address.
  return MONEY_LIVE ? { tag: money.receiveTag, name: money.name } : { tag: me.address, name: me.name };
}

/** A Gloam address cut down for a line of text: gloamr1.MFkw…x5Ag. */
export function shortTag(tag: string): string {
  return tag.length > 22 ? `${tag.slice(0, 12)}…${tag.slice(-4)}` : tag;
}

/**
 * Who is signed in, as the screens show it: the @name when there is one, else
 * the short Gloam address, else a plain word while nothing is open yet.
 */
export function useIdentity(): { name: string | null; tag: string | null; label: string; seed: string } {
  const { tag, name } = useReceiveAddress();
  const label = name ? `@${name}` : tag ? shortTag(tag) : 'Your account';
  // What the avatar's monogram is drawn from.
  return { name, tag, label, seed: name ?? tag?.slice(8, 14) ?? 'gloam' };
}

/** Where a wallet or exchange sends first on an EVM network: the Gloam wallet's own address. */
export function useDepositAddress(network: string, sample: string): string | null {
  const money = useMoney();
  if (!MONEY_LIVE) return sample;
  return MONEY_NETWORKS.some((n) => n.name === network) ? money.depositAddress : null;
}
