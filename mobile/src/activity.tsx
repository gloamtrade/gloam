import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

import { activity as seed, balance as start, type Move } from '@/data/mock';
import { useSession } from '@/session';

/**
 * The private balance and its history, shared by home, history and receipts.
 * A new wallet starts empty; an imported one shows the sample history.
 */
type Activity = {
  moves: Move[];
  balance: number;
  /** A payment made on this phone: shown at the top, taken off the balance if it went out. */
  record: (m: Move) => void;
};

type Book = { moves: Move[]; balance: number };

const Ctx = createContext<Activity>({ moves: [], balance: 0, record: () => {} });

function opening(empty: boolean): Book {
  return empty ? { moves: [], balance: 0 } : { moves: seed, balance: start };
}

export function ActivityProvider({ children }: { children: ReactNode }) {
  const { onboarded, fresh } = useSession();
  const empty = !onboarded || fresh;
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
      const out = m.kind === 'out' || m.kind === 'cashout';
      return { moves: [m, ...b.moves], balance: Math.max(0, out ? b.balance - m.usd : b.balance + m.usd) };
    });
  }, []);

  const value = useMemo(() => ({ moves: book.moves, balance: book.balance, record }), [book, record]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useActivity() {
  return useContext(Ctx);
}
