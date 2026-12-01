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

import type { Move } from '@/data/mock';

import { pricesFor, readHoldings, tokenOf, type LiveHolding } from './balance';
import { MONEY_NETWORKS } from './config';
import { coinFamily, movesFromNotes } from './history';
import { resetIncoming, scanIncoming, type Incoming } from './incoming';
import { findMyName } from './names';
import { fetchBackup, keysFromSecret, openBackup, receiveTagOf, recoveryMessageV2, secretFromSignature, type BackupIdentity, type BackupNote, type RecoveryKeys } from './recovery';

export type MoneyStatus = 'off' | 'opening' | 'ready' | 'nobackup' | 'error';

export type Money = {
  status: MoneyStatus;
  holdings: LiveHolding[];
  /** gloamr1.… people pay privately, from the backup. Null until a backup is open. */
  receiveTag: string | null;
  /** The account's @name from the names registry, when one points at this Gloam address. */
  name: string | null;
  /** Money in from the backup, plus payments on their way, newest first. */
  moves: Move[];
  /** The Gloam wallet's public address: where a deposit from a wallet or exchange goes first. */
  depositAddress: string | null;
  /** When the web last saved the backup (ms). */
  savedAt: number | null;
  error: string | null;
  refresh: () => void;
};

const OFF: Money = { status: 'off', holdings: [], receiveTag: null, name: null, moves: [], depositAddress: null, savedAt: null, error: null, refresh: () => {} };

const Ctx = createContext<Money>(OFF);

/** How often an open app reads the vaults again. */
const EVERY_MS = 60_000;

type State = Omit<Money, 'refresh' | 'depositAddress' | 'name' | 'moves'> & { history: Move[] };

/** A payment on its way as a row: no amount until it is secured and opened. */
function arrivingMove(i: Incoming): Move {
  const net = MONEY_NETWORKS.find((n) => n.chainId === i.chainId);
  const symbol = net ? tokenOf(net, i.asset)?.token.symbol : undefined;
  return {
    id: `rx-${i.commitment}`,
    kind: 'in',
    who: 'Private payment',
    at: i.at,
    usd: 0,
    state: 'arriving',
    eta: 'Waiting to be secured',
    hiddenAmount: true,
    coin: (symbol && coinFamily(symbol)) || 'USDC',
    network: i.network,
    ...(symbol ? { symbol } : {}),
    ...(i.note ? { note: i.note } : {}),
  };
}

export function MoneyProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const on = MONEY_LIVE && auth.live && auth.signedIn === true && Boolean(auth.address) && auth.signMessage !== null;
  const [state, setState] = useState<State>({ ...OFF, history: [] });
  const [name, setName] = useState<{ tag: string; name: string | null } | null>(null);
  const [incoming, setIncoming] = useState<Incoming[]>([]);
  const [tick, setTick] = useState(0);
  const keys = useRef<{ address: string; keys: RecoveryKeys } | null>(null);
  const notes = useRef<BackupNote[]>([]);
  const nameTried = useRef<string | null>(null);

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
          setState({ status: 'nobackup', holdings: [], receiveTag: null, savedAt: null, error: null, history: [] });
          return;
        }
        const payload = openBackup(keys.current.keys, remote.c);
        notes.current = payload.notes;
        const prices = await pricesFor(payload.notes);
        const holdings = await readHoldings(payload.notes, prices);
        if (!live) return;
        const tag = receiveTagOf(payload);
        setState({ status: 'ready', holdings, receiveTag: tag, savedAt: payload.savedAt ?? remote.t, error: null, history: movesFromNotes(payload.notes, prices) });
        // The rest is slower and optional: the @name, and payments the web hasn't saved yet.
        // The name is read once per Gloam address (again only after a failed read).
        if (tag && nameTried.current !== tag) {
          nameTried.current = tag;
          findMyName(tag)
            .then((n) => setName({ tag, name: n }))
            .catch(() => {
              nameTried.current = null;
            });
        }
        const ids: BackupIdentity[] = [payload.receive?.current, ...(payload.receive?.previous ?? [])].filter((k): k is BackupIdentity => Boolean(k?.privateJwk));
        const known = new Set(payload.notes.map((n) => n.commitment).filter(Boolean));
        scanIncoming(ids, known)
          .then((list) => live && setIncoming(list))
          .catch(() => {});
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
    resetIncoming();
    nameTried.current = null;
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
    setState({ ...OFF, history: [] });
    setName(null);
    setIncoming([]);
  }

  const value = useMemo<Money>(() => {
    if (!on) return OFF;
    const { history, ...rest } = state;
    const moves = [...incoming.map(arrivingMove), ...history];
    return { ...rest, moves, name: name && name.tag === state.receiveTag ? name.name : null, depositAddress: auth.address, refresh };
  }, [on, state, incoming, name, auth.address, refresh]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMoney() {
  return useContext(Ctx);
}
