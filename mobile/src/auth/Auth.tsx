import { createContext, useContext, type ReactNode } from 'react';

import { TURNKEY_LIVE } from './config';
import type { AuthApi } from './types';

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Stands in for Turnkey on the web preview and in Expo Go: same steps, same timing, no network. */
const SAMPLE: AuthApi = {
  live: false,
  address: null,
  otp: { length: 6, letters: false },
  signedIn: null,
  startEmail: () => wait(900),
  finishEmail: async (code) => {
    await wait(700);
    if (!/^\d{6}$/.test(code)) throw new Error('Invalid code');
  },
  apple: () => wait(2200),
  google: () => wait(2200),
  signOut: () => wait(0),
  signMessage: null,
  sendTransaction: null,
  sendSponsored: null,
  deleteAccount: null,
};

const Ctx = createContext<AuthApi>(SAMPLE);

export function AuthProvider({ children }: { children: ReactNode }) {
  if (!TURNKEY_LIVE) return <Ctx.Provider value={SAMPLE}>{children}</Ctx.Provider>;
  // Required here, not imported at the top, so the kit's native modules load only in a real build.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { TurnkeyAuth } = require('./turnkey') as typeof import('./turnkey');
  return <TurnkeyAuth ctx={Ctx}>{children}</TurnkeyAuth>;
}

export function useAuth() {
  return useContext(Ctx);
}
