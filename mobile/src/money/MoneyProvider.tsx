/**
 * The real private balance, read only, for a signed-in Gloam wallet.
 *
 * Behind MONEY_LIVE. When on: sign the web's recovery message with the Gloam
 * wallet (no prompt), rebuild the backup key, open the account's backup from
 * gloam.trade, and count its unspent notes against each vault. The notes and
 * the key stay in memory only; nothing is written to the phone yet.
 *
 * No backup is not an error: a person who never turned backup on (or only
 * used a passkey backup) simply has nothing here yet.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/auth/Auth';
import { MONEY_LIVE } from '@/data/mode';

import { readHoldings, type LiveHolding } from './balance';
import { fetchBackup, keysFromSecret, openBackup, receiveTagOf, recoveryMessageV2, secretFromSignature, type BackupNote, type RecoveryKeys } from './recovery';

export type MoneyStatus = 'off' | 'opening' | 'ready' | 'nobackup' | 'error';

export type Money = {
  status: MoneyStatus;
  holdings: LiveHolding[];
  /** gloamr1.… people pay privately, from the backup. Null until a backup is open. */
  receiveTag: string | null;
  /** The Gloam wallet's public address: where a deposit from a wallet or exchange goes first. */
  depositAddress: string | null;
  /** When the web last saved the backup (ms). */
  savedAt: number | null;
  error: string | null;
  refresh: () => void;
};

const OFF: Money = { status: 'off', holdings: [], receiveTag: null, depositAddress: null, savedAt: null, error: null, refresh: () => {} };

const Ctx = createContext<Money>(OFF);

/** How often an open app reads the vaults again. */
const EVERY_MS = 60_000;

type State = Omit<Money, 'refresh' | 'depositAddress'>;

export function MoneyProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const on = MONEY_LIVE && auth.live && auth.signedIn === true && Boolean(auth.address) && auth.signMessage !== null;
  const [state, setState] = useState<State>({ ...OFF });
  const [tick, setTick] = useState(0);
  const keys = useRef<{ address: string; keys: RecoveryKeys } | null>(null);
  const notes = useRef<BackupNote[]>([]);

  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!on || !auth.address || !auth.signMessage) return;
    let live = true;
    const address = auth.address;
    const sign = auth.signMessage;
    (async () => {
      try {
        setState((s) => (s.status === 'ready' ? s : { ...s, status: 'opening', error: null }));
        if (keys.current?.address !== address) {
          const sig = await sign(recoveryMessageV2(address));
          keys.current = { address, keys: keysFromSecret(secretFromSignature(sig.r, sig.s)) };
        }
        const remote = await fetchBackup(keys.current.keys.id);
        if (!live) return;
        if (!remote) {
          notes.current = [];
          setState({ status: 'nobackup', holdings: [], receiveTag: null, savedAt: null, error: null });
          return;
        }
        const payload = openBackup(keys.current.keys, remote.c);
        notes.current = payload.notes;
        const holdings = await readHoldings(payload.notes);
        if (!live) return;
        setState({ status: 'ready', holdings, receiveTag: receiveTagOf(payload), savedAt: payload.savedAt ?? remote.t, error: null });
      } catch (e) {
        if (!live) return;
        setState((s) => ({ ...s, status: s.status === 'ready' ? 'ready' : 'error', error: e instanceof Error ? e.message : String(e) }));
      }
    })();
    return () => {
      live = false;
    };
  }, [on, auth.address, auth.signMessage, tick]);

  // Signed out: the key and the notes leave memory.
  useEffect(() => {
    if (on) return;
    keys.current = null;
    notes.current = [];
  }, [on]);

  // Read again while the app is open, and when it comes back to the front.
  useEffect(() => {
    if (!on) return;
    const t = setInterval(refresh, EVERY_MS);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') refresh();
    });
    return () => {
      clearInterval(t);
      sub.remove();
    };
  }, [on, refresh]);

  // Signing out (or switching accounts) drops what was shown in the same render; the
  // key is rebuilt for the new address (keys.current carries the address it belongs to).
  const [was, setWas] = useState(on ? auth.address : null);
  const now = on ? auth.address : null;
  if (was !== now) {
    setWas(now);
    setState({ ...OFF });
  }

  const value = useMemo<Money>(
    () => (on ? { ...state, depositAddress: auth.address, refresh } : OFF),
    [on, state, auth.address, refresh],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMoney() {
  return useContext(Ctx);
}
