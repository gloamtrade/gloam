import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import { faceFrom, faceKey } from '@/data/avatars';
import { ALL, privateNetworkNamed } from '@/data/networks';
import { stopFollowingBridge } from '@/live/followBridge';
import { load, save } from '@/storage';

/**
 * Who is signed in, and their settings. Saved on the phone so the app opens
 * where it was left. Keys never live here: Turnkey keeps its own session in the
 * Keychain or Keystore.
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
  /** The network Home is looking at, or every network. Kept while the app is open. */
  view: string;
  setView: (n: string) => void;
  /** Where Receive, Add, Send and Swap start: the network Home is on, else the default. */
  startNetwork: string;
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
  /** Where Receive, Add and Send start. */
  defaultNetwork: string;
};

// Notifications start off: turning them on is what asks the phone.
const PREFS: Prefs = { faceId: true, hideOnOpen: false, notify: false, autoLock: '1m', defaultNetwork: 'Base' };

const KEY = 'gloam.session.v1';
type Saved = { onboarded: boolean; fresh: boolean; backedUp: boolean; face: string | null; introSeen: boolean; prefs: Prefs };

const Ctx = createContext<Session>({
  onboarded: false,
  fresh: false,
  backedUp: false,
  avatar: null,
  introSeen: false,
  hidden: false,
  prefs: PREFS,
  view: ALL,
  setView: () => {},
  startNetwork: PREFS.defaultNetwork,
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
  const [view, setView] = useState(ALL);
  const [ready, setReady] = useState(false);

  // Open where it was left: signed in, same face, same settings.
  useEffect(() => {
    load<Saved>(KEY).then((s) => {
      if (s) {
        const p = { ...PREFS, ...s.prefs };
        setOnboarded(!!s.onboarded);
        setFresh(!!s.fresh);
        setBackedUp(!!s.backedUp);
        setAvatar(faceFrom(s.face));
        setIntroSeen(!!s.introSeen);
        setPrefs(p);
        setHidden(p.hideOnOpen);
      }
      setReady(true);
    });
  }, []);

  useEffect(() => {
    if (ready) save(KEY, { onboarded, fresh, backedUp, face: faceKey(avatar), introSeen, prefs } satisfies Saved);
  }, [ready, onboarded, fresh, backedUp, avatar, introSeen, prefs]);
  const value = useMemo<Session>(
    () => ({
      onboarded,
      fresh,
      backedUp,
      avatar,
      introSeen,
      hidden,
      prefs,
      view,
      setView,
      startNetwork: view === ALL ? privateNetworkNamed(prefs.defaultNetwork).name : view,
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
        // A bring-in still on the Lock Screen belongs to this account: it goes too.
        stopFollowingBridge();
        setOnboarded(false);
        setFresh(false);
        setBackedUp(false);
        setAvatar(null);
        setHidden(false);
        setPrefs(PREFS);
        setView(ALL);
      },
    }),
    [onboarded, fresh, backedUp, avatar, introSeen, hidden, prefs, view],
  );
  // Nothing renders until the saved state is back, so the app never flashes the wrong screen.
  if (!ready) return null;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession() {
  return useContext(Ctx);
}
