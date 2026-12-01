import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

/**
 * Who is signed in, for the sample build. Kept in memory only: a real build
 * keeps keys in the Keychain or Keystore and never here.
 */
type Session = {
  onboarded: boolean;
  /** A brand new wallet: home starts empty. An imported one shows its history. */
  fresh: boolean;
  backedUp: boolean;
  finish: (opts: { fresh: boolean; backedUp: boolean }) => void;
  setBackedUp: (v: boolean) => void;
  signOut: () => void;
};

const Ctx = createContext<Session>({
  onboarded: false,
  fresh: false,
  backedUp: false,
  finish: () => {},
  setBackedUp: () => {},
  signOut: () => {},
});

export function SessionProvider({ children }: { children: ReactNode }) {
  const [onboarded, setOnboarded] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [backedUp, setBackedUp] = useState(false);
  const value = useMemo<Session>(
    () => ({
      onboarded,
      fresh,
      backedUp,
      finish: (o) => {
        setFresh(o.fresh);
        setBackedUp(o.backedUp);
        setOnboarded(true);
      },
      setBackedUp,
      signOut: () => {
        setOnboarded(false);
        setFresh(false);
        setBackedUp(false);
      },
    }),
    [onboarded, fresh, backedUp],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  return useContext(Ctx);
}
