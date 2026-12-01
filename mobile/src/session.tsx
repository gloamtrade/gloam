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
  /** Amounts shown as dots everywhere. */
  hidden: boolean;
  prefs: Prefs;
  setHidden: (v: boolean) => void;
  setPref: <K extends keyof Prefs>(k: K, v: Prefs[K]) => void;
  finish: (opts: { fresh: boolean; backedUp: boolean }) => void;
  setBackedUp: (v: boolean) => void;
  setAvatar: (a: number) => void;
  seeIntro: () => void;
  signOut: () => void;
};

export type Prefs = {
  /** Face ID (or the phone's own lock) to open the app and to send. */
  faceId: boolean;
  /** Start every session with amounts hidden. */
  hideOnOpen: boolean;
  /** Say a payment came in, never how much. */
  notify: boolean;
  /** Lock again after this long in the background. */
  autoLock: 'now' | '1m' | '5m';
};

const PREFS: Prefs = { faceId: true, hideOnOpen: false, notify: true, autoLock: '1m' };

const Ctx = createContext<Session>({
  onboarded: false,
  fresh: false,
  backedUp: false,
  avatar: null,
  introSeen: false,
  hidden: false,
  prefs: PREFS,
  setHidden: () => {},
  setPref: () => {},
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
  const [hidden, setHidden] = useState(false);
  const [prefs, setPrefs] = useState<Prefs>(PREFS);
  const value = useMemo<Session>(
    () => ({
      onboarded,
      fresh,
      backedUp,
      avatar,
      introSeen,
      hidden,
      prefs,
      setHidden,
      setPref: (k, v) => setPrefs((x) => ({ ...x, [k]: v })),
      finish: (o) => {
        setFresh(o.fresh);
        setBackedUp(o.backedUp);
        setHidden(prefs.hideOnOpen);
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
        setHidden(false);
        setPrefs(PREFS);
      },
    }),
    [onboarded, fresh, backedUp, avatar, introSeen, hidden, prefs],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  return useContext(Ctx);
}
