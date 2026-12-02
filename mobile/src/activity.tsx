import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

import { activity as seed, holdings, type Move } from '@/data/mock';
import { MONEY_LIVE } from '@/data/mode';
import { ALL } from '@/data/networks';
import { useMoney } from '@/money/MoneyProvider';
import { useSession } from '@/session';

/** The network filter's "everything" value. */
export { ALL };

/**
 * The private balance and its history, shared by home, history, receipts and
 * the network and balance trays. A new wallet starts empty; an imported one
 * shows the sample history. Every payment made here moves the coin it used.
 */
type Activity = {
  moves: Move[];
  balance: number;
  /** One coin's balance (USDC, USDT, USDG). */
  coinBalance: (symbol: string) => number;
  /** The balance on one network, or on all of them. */
  balanceOn: (net: string) => number;
  /** A payment made on this phone: shown at the top, and taken off (or added to) its coin. */
  record: (m: Move) => void;
};

type Book = { moves: Move[]; seeded: boolean; delta: Record<string, number> };

const Ctx = createContext<Activity>({ moves: [], balance: 0, coinBalance: () => 0, balanceOn: () => 0, record: () => {} });

function opening(empty: boolean): Book {
  return { moves: empty ? [] : seed, seeded: !empty, delta: {} };
}

export function ActivityProvider({ children }: { children: ReactNode }) {
  const { onboarded, fresh } = useSession();
  const money = useMoney();
  // Real money never starts from the sample history.
  const empty = MONEY_LIVE || !onboarded || fresh;
  const [book, setBook] = useState<Book>(() => opening(empty));
  const [was, setWas] = useState(empty);

  // A new sign-in (or a sign-out) starts from that wallet's own history, in the same render.
  if (was !== empty) {
    setWas(empty);
    setBook(opening(empty));
  }

  const record = useCallback((m: Move) => {
    setBook((b) => {
      if (b.moves.some((x) => x.id === m.id)) return b;
      const sign = m.kind === 'out' || m.kind === 'cashout' ? -1 : m.kind === 'swap' ? 0 : 1;
      return { ...b, moves: [m, ...b.moves], delta: { ...b.delta, [m.coin]: (b.delta?.[m.coin] ?? 0) + sign * m.usd } };
    });
  }, []);

  const value = useMemo<Activity>(() => {
    if (MONEY_LIVE) {
      // The vaults' answer (src/money): coins by symbol across networks, networks by name.
      const coinBalance = (symbol: string) => money.holdings.filter((h) => h.symbol === symbol).reduce((s, h) => s + h.usd, 0);
      const balanceOn = (net: string) => money.holdings.filter((h) => net === ALL || h.network === net).reduce((s, h) => s + h.usd, 0);
      // History from the backup (and payments on their way), with anything made on this phone on top.
      const ids = new Set(book.moves.map((m) => m.id));
      const moves = [...book.moves, ...money.moves.filter((m) => !ids.has(m.id))];
      return { moves, balance: balanceOn(ALL), coinBalance, balanceOn, record };
    }
    const coinBalance = (symbol: string) => {
      const base = book.seeded ? (holdings.find((h) => h.symbol === symbol)?.usd ?? 0) : 0;
      return Math.max(0, base + (book.delta?.[symbol] ?? 0));
    };
    const balanceOn = (net: string) => holdings.filter((h) => net === ALL || h.network === net).reduce((s, h) => s + coinBalance(h.symbol), 0);
    return { moves: book.moves, balance: balanceOn(ALL), coinBalance, balanceOn, record };
  }, [book, record, money.holdings, money.moves]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useActivity() {
  return useContext(Ctx);
}
