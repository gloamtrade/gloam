/** A token's logo by its symbol, or undefined when the app has none (the screens show a monogram or nothing). */
import { coinLogo } from '@/data/mock';
import { coinFamily } from '@/money/history';

const OWN: Record<string, number> = {
  GLOAM: require('../../assets/tokens/gloam.png'),
  EURC: require('../../assets/tokens/eurc.png'),
  KNTQ: require('../../assets/tokens/kntq.png'),
  // Cloak's CLOAK on Elysium: the web's logo (app/public/brand/tokens/cloak.png, the one its token contract points at), at 96 px.
  CLOAK: require('../../assets/tokens/cloak.png'),
  PYUSD: require('../../assets/tokens/pyusd.png'),
  pathUSD: require('../../assets/tokens/pathusd.png'),
};

export function tokenLogo(symbol: string): number | undefined {
  const fam = coinFamily(symbol);
  return fam ? coinLogo[fam] : OWN[symbol];
}
