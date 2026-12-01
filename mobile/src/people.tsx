import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { useSession } from '@/session';
import { load, save } from '@/storage';

/**
 * People you've saved to pay again: an @name or a full address each. Kept on
 * this phone only, and forgotten on sign out, so the next person to sign in
 * here never sees who you pay.
 */
type People = {
  saved: string[];
  has: (to: string) => boolean;
  add: (to: string) => void;
  remove: (to: string) => void;
};

const KEY = 'gloam.people.v1';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const Ctx = createContext<People>({ saved: [], has: () => false, add: () => {}, remove: () => {} });

export function PeopleProvider({ children }: { children: ReactNode }) {
  const { onboarded } = useSession();
  const [saved, setSaved] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [was, setWas] = useState(onboarded);

  useEffect(() => {
    load<string[]>(KEY).then((s) => {
      if (Array.isArray(s)) setSaved(s.filter((x) => typeof x === 'string'));
      setReady(true);
    });
  }, []);

  // Signing out forgets them, in the same render.
  if (was !== onboarded) {
    setWas(onboarded);
    if (!onboarded) setSaved([]);
  }

  useEffect(() => {
    if (ready) save(KEY, saved);
  }, [ready, saved]);

  const value = useMemo<People>(
    () => ({
      saved,
      has: (to) => saved.some((x) => same(x, to)),
      add: (to) => setSaved((s) => (s.some((x) => same(x, to)) ? s : [to, ...s])),
      remove: (to) => setSaved((s) => s.filter((x) => !same(x, to))),
    }),
    [saved],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePeople() {
  return useContext(Ctx);
}

/** An address shown short: 0x7a3f…c21e. An @name as it is. */
export function personLabel(to: string) {
  const v = to.trim();
  if (v.startsWith('@')) return v;
  return v.length > 14 ? `${v.slice(0, 6)}…${v.slice(-4)}` : v;
}
