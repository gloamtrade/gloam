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
  /** The portrait picked at sign-up, if any. */
  avatar: number | null;
  /** The first-open animation plays once. */
  introSeen: boolean;
  finish: (opts: { fresh: boolean; backedUp: boolean }) => void;
  setBackedUp: (v: boolean) => void;
  setAvatar: (a: number) => void;
  seeIntro: () => void;
  signOut: () => void;
};

const Ctx = createContext<Session>({
  onboarded: false,
  fresh: false,
  backedUp: false,
  avatar: null,
  introSeen: false,
  finish: () => {},
  setBackedUp: () => {},
  setAvatar: () => {},
  seeIntro: () => {},
  signOut: () => {},
});

export function SessionProvider({ children }: { children: ReactNode }) {
  const [onboarded, setOnboarded] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [backedUp, setBackedUp] = useState(false);
  const [avatar, setAvatar] = useState<number | null>(null);
  const [introSeen, setIntroSeen] = useState(false);
  const value = useMemo<Session>(
    () => ({
      onboarded,
      fresh,
      backedUp,
      avatar,
      introSeen,
      finish: (o) => {
        setFresh(o.fresh);
        setBackedUp(o.backedUp);
        setOnboarded(true);
      },
      setBackedUp,
      setAvatar,
      seeIntro: () => setIntroSeen(true),
      signOut: () => {
        setOnboarded(false);
        setFresh(false);
        setBackedUp(false);
        setAvatar(null);
        setIntroSeen(false);
      },
    }),
    [onboarded, fresh, backedUp, avatar, introSeen],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  return useContext(Ctx);
}
