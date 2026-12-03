/**
 * The real private balance for a signed-in Gloam wallet.
 *
 * Behind MONEY_LIVE. When on: sign the web's recovery message with the Gloam
 * wallet (no prompt), rebuild the backup key, open the account's backup from
 * gloam.trade, add the notes this phone made or opened (sealed at rest,
 * vault/notes.ts), and count the unspent ones against each vault. Payments found
 * on the board are opened in the money engine and kept. A deposit sent from the
 * phone settles once the vault shows it.
 *
 * Writing the backup and sending anything happen only with MONEY_SEND_LIVE on.
 *
 * No backup is not an error: a person who never turned backup on (or only
 * used a passkey backup) simply has nothing here yet.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { useAuth } from '@/auth/Auth';
import { notifyArrived } from '@/notify';
import { useSession } from '@/session';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { MONEY_LIVE } from '@/data/mode';

import type { Move } from '@/data/mock';

import type { Address, Hex } from 'viem';

import { startBackup } from './backupCreate';
import { addNotesToBackup, markBackupNotes, type BackupMark } from './backupWrite';
import { pricesFor, readHoldings, tokenOf, type LiveHolding } from './balance';
import { MONEY_NETWORKS, type MoneyToken } from './config';
import type { SwapStop } from './prover/types';
import { executeNameClaim, finishNameRefunds, heldNameRefund, planNameClaim, quoteName, type NamePlan, type NameQuote, type NameResult } from './nameClaim';
import { clientFor, depositTokens, executeDeposit, planDeposit, vaultAbi, type DepositPlan } from './deposit';
import { engine } from './engine';
import { coinFamily, heldRefundMoves, movesFromNotes, nameMoves, sentMoves, swapMoves } from './history';
import { resetIncoming, scanIncoming, type Incoming } from './incoming';
import { findMyName } from './names';
import { PasskeyBackupError, passkeyBackupPossible, passkeyKeys, passkeySecret } from './passkey';
import { openIncomingPayment } from './receiveOpen';
import {
  executeCashOut,
  executeSecure,
  executeSend,
  planCashOut,
  planCrossChainCashOut,
  planClaim,
  planLink,
  planTakeBack,
  planSend,
  potsOf,
  readClaimLink,
  makeRequestLink,
  readRequestLink,
  secureReceived,
  sentLinkState,
  type CashOutPlan,
  type ClaimInfo,
  type Pot,
  type SecurePlan,
  type SendPlan,
  type SentLink,
  type PaymentRequestInfo,
} from './spend';
import { proveFundsFor, provePaymentFor, type FundsProofOut, type PaymentProofOut } from './proofs';
import {
  executeSwap,
  finishHeldRefunds,
  heldRefund,
  planSwap,
  quoteSwapOf,
  swapTokensOn,
  type SwapPlan,
  type SwapQuoteView,
  type SwapResult,
} from './swap';
import { fetchBackup, keysFromSecret, openBackup, receiveTagOf, recoveryMessageV2, secretFromSignature, type BackupIdentity, type BackupNote, type RecoveryKeys } from './recovery';
import { combineNotes, createNoteStore, markNote, noteKey, type NoteStore } from './vault/notes';
import type { PhoneNote } from './vault/seal';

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
  /** When this phone last finished reading the balance (ms), success or not; 0 before the first read. */
  readAt: number;
  error: string | null;
  refresh: () => void;
  /**
   * Adding money privately from the Gloam wallet: checks, note, proof, calls and
   * their simulation, read only. Null until the account is open.
   */
  planAdd: ((chainId: number, symbol: string, amountWei: bigint) => Promise<DepositPlan>) | null;
  /** Sends a planned add. Refuses while MONEY_SEND_LIVE is off. */
  sendAdd: ((plan: DepositPlan) => Promise<{ hash: Hex }>) | null;
  /** What there is to spend, per network and coin, read fresh. Null until the account is open. */
  pots: (() => Promise<Pot[]>) | null;
  /** A private payment, proved and dry-run, read only. */
  planSend: ((p: { chainId: number; symbol: string; amountWei: bigint; to: string; payNote?: string }) => Promise<SendPlan>) | null;
  /** A payment as a claim link anyone can open, proved and dry-run, read only. Sent with `send`. */
  planLink: ((p: { chainId: number; symbol: string; amountWei: bigint; payNote?: string }) => Promise<SendPlan>) | null;
  /** Sends a planned payment or link. Refuses while MONEY_SEND_LIVE is off. */
  send: ((plan: SendPlan) => Promise<{ hash: Hex }>) | null;
  /** A cash out to a wallet, with the vault's fee read live, proved and dry-run, read only. */
  /** `land`: to another chain through Relay (money/crossChain), with `to` the address there. */
  planCashOut: ((p: { chainId: number; symbol: string; amountWei: bigint; to: string; land?: string }) => Promise<CashOutPlan>) | null;
  /** Sends a planned cash out. Refuses while MONEY_SEND_LIVE is off. */
  cashOut: ((plan: CashOutPlan) => Promise<{ hash: Hex }>) | null;
  /** Reads a pasted claim link and checks it with the vault, read only. */
  readClaim: ((text: string) => Promise<ClaimInfo>) | null;
  /** Proves claiming a link into this account, and dry-runs it, read only. */
  planClaim: ((info: ClaimInfo) => Promise<SecurePlan>) | null;
  /** Claims a planned link, or takes back a sent one. Refuses while MONEY_SEND_LIVE is off. */
  claim: ((plan: SecurePlan) => Promise<{ hash: Hex }>) | null;
  /** The claim link behind a sent move (its history id), and whether it was claimed. */
  sentLink: ((moveId: string) => Promise<SentLink | null>) | null;
  /** Proves taking back a sent link nobody claimed, and dry-runs it, read only. */
  planTakeBack: ((link: SentLink) => Promise<SecurePlan>) | null;
  /** A payment request link for this account's Gloam address. */
  makeRequest: ((r: { network: string; symbol?: string; amount?: string; note?: string }) => Promise<string>) | null;
  /** A pasted request link, read back for Send. */
  readRequest: ((text: string) => Promise<PaymentRequestInfo>) | null;
  /** A proof of payment for a move (its history id), for one named reader until an expiry. */
  provePayment: ((moveId: string, p: { verifier: string; expiresAt: number; reveal: boolean; minAmountWei?: bigint }) => Promise<PaymentProofOut>) | null;
  /** A proof of funds: at least `thresholdWei` of a coin on a network, for one named reader until an expiry. */
  proveFunds: ((q: { chainId: number; symbol: string; thresholdWei: bigint; verifier: string; expiresAt: number }) => Promise<FundsProofOut>) | null;
  /** The coins a private swap can go between on a network (none where swaps are off). */
  swapCoins: ((chainId: number) => Promise<MoneyToken[]>) | null;
  /** What a swap gives now, or why it would stop, read only. */
  quoteSwap: ((q: { chainId: number; from: string; to: string; amountWei: bigint }) => Promise<{ quote: SwapQuoteView; stop: null } | { quote: null; stop: SwapStop }>) | null;
  /** A private swap, proved and dry-run (a larger note is split first, at send time), read only. */
  planSwap: ((q: { chainId: number; from: string; to: string; amountWei: bigint; quote: SwapQuoteView }) => Promise<SwapPlan>) | null;
  /** Sends a planned swap. Refuses while MONEY_SEND_LIVE is off. */
  swap: ((plan: SwapPlan) => Promise<SwapResult>) | null;
  /** Whether a @name is free for this account and what it takes, read only. */
  quoteName: ((name: string, years: number) => Promise<NameQuote>) | null;
  /** A private name claim, proved and dry-run (a larger GLOAM note is split first, at send time), read only. */
  planName: ((quote: NameQuote) => Promise<NamePlan>) | null;
  /** Sends a planned name claim. Refuses while MONEY_SEND_LIVE is off. */
  claimName: ((plan: NamePlan) => Promise<NameResult>) | null;
  /** What opened the backup: a passkey (only the person can), or the Gloam wallet's signature (Turnkey could too). */
  backupKey: 'passkey' | 'signature' | null;
  /** This phone can make or open a passkey backup. */
  passkeyBackup: boolean;
  /**
   * With no backup yet: "create" makes a Gloam recovery passkey and starts the
   * backup with it; "use" opens the backup of a passkey made before (here or on
   * gloam.trade). Null unless the account has no backup.
   */
  backUpWithPasskey: ((mode: 'create' | 'use') => Promise<void>) | null;
  /** With no backup and no passkey backup possible: starts one with the wallet's signature, which Turnkey could open. */
  backUpWithSignature: (() => Promise<void>) | null;
};

const OFF: Money = {
  status: 'off',
  holdings: [],
  receiveTag: null,
  name: null,
  moves: [],
  depositAddress: null,
  savedAt: null,
  readAt: 0,
  error: null,
  refresh: () => {},
  planAdd: null,
  sendAdd: null,
  pots: null,
  planSend: null,
  planLink: null,
  send: null,
  planCashOut: null,
  cashOut: null,
  readClaim: null,
  planClaim: null,
  claim: null,
  sentLink: null,
  planTakeBack: null,
  makeRequest: null,
  readRequest: null,
  provePayment: null,
  proveFunds: null,
  swapCoins: null,
  quoteSwap: null,
  planSwap: null,
  swap: null,
  quoteName: null,
  planName: null,
  claimName: null,
  backupKey: null,
  passkeyBackup: false,
  backUpWithPasskey: null,
  backUpWithSignature: null,
};

/** Writes notes to the backup when sending is on; otherwise they wait on the phone (sealed) for the next pass. */
async function backUp(keys: RecoveryKeys, notes: PhoneNote[]) {
  if (!MONEY_SEND_LIVE || !notes.length) return;
  await addNotesToBackup(keys, notes).catch(() => undefined);
}

/** Puts what this phone learned (landed, proven) on the backup's own copies, so the web and a new phone see it too. Sending on only. */
async function markInBackup(keys: RecoveryKeys, marks: BackupMark[]) {
  if (!MONEY_SEND_LIVE || !marks.length) return;
  await markBackupNotes(keys, marks).catch(() => undefined);
}

/** How long a deposit or move the vault never showed is still read for (and shown as on its way) before it is left alone. */
const WAITING_READ_MS = 14 * 24 * 60 * 60_000;
const WAITING_SHOWN_MS = 24 * 60 * 60_000;

const Ctx = createContext<Money>(OFF);

/** How often an open app reads the vaults again. */
const EVERY_MS = 60_000;

type State = Omit<Money, 'refresh' | 'depositAddress' | 'name' | 'moves' | 'planAdd' | 'sendAdd' | 'pots' | 'planSend' | 'planLink' | 'send' | 'planCashOut' | 'cashOut' | 'readClaim' | 'planClaim' | 'claim' | 'sentLink' | 'planTakeBack' | 'makeRequest' | 'readRequest' | 'provePayment' | 'proveFunds' | 'swapCoins' | 'quoteSwap' | 'planSwap' | 'swap' | 'quoteName' | 'planName' | 'claimName' | 'passkeyBackup' | 'backUpWithPasskey' | 'backUpWithSignature'> & { history: Move[] };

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
  const keys = useRef<{ address: string; keys: RecoveryKeys; source: 'passkey' | 'signature' } | null>(null);
  const notes = useRef<BackupNote[]>([]);
  /** Every note the account has: the backup's, then the phone's own. */
  const allNotes = useRef<PhoneNote[]>([]);
  const securing = useRef(false);
  // Payments in (Settings): read when a scan lands, without making the open effect depend on it.
  const { prefs } = useSession();
  const notifyOn = useRef(prefs.notify);
  useEffect(() => {
    notifyOn.current = prefs.notify;
  }, [prefs.notify]);
  const warmed = useRef(false);
  const store = useRef<{ address: string; store: NoteStore } | null>(null);
  const storeFor = useCallback((address: string) => {
    if (store.current?.address !== address) store.current = { address, store: createNoteStore(address) };
    return store.current.store;
  }, []);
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
        const signed = async () => {
          const sig = await sign(recoveryMessageV2(address));
          return { address, keys: keysFromSecret(secretFromSignature(sig.r, sig.s)), source: 'signature' as const };
        };
        if (keys.current?.address !== address) {
          // A passkey backup this phone opened before comes first; then the one under the wallet's signature.
          const kept = await passkeyKeys.get(address);
          keys.current = kept ? { address, keys: keysFromSecret(kept), source: 'passkey' } : await signed();
        }
        let remote = await fetchBackup(keys.current.keys.id);
        if (!remote && keys.current.source === 'passkey') {
          // That passkey's backup was deleted (turned off on gloam.trade): look for the signature's.
          keys.current = await signed();
          remote = await fetchBackup(keys.current.keys.id);
        }
        if (!live) return;
        if (!remote) {
          notes.current = [];
          setState({ status: 'nobackup', holdings: [], receiveTag: null, savedAt: null, readAt: Date.now(), error: null, history: [], backupKey: null });
          return;
        }
        const payload = openBackup(keys.current.keys, remote.c);
        notes.current = payload.notes;
        const phoneNotes = storeFor(address);
        let mine: PhoneNote[] = [];
        let phoneProblem: string | null = null;
        try {
          mine = await phoneNotes.list();
        } catch (e) {
          phoneProblem = e instanceof Error ? e.message : String(e);
        }
        // A deposit or move counts once the vault shows its commitment: every note still waiting, the
        // phone's and the backup's (one saved from another device, or from this phone before a reinstall).
        const settled: PhoneNote[] = [];
        const now = Date.now();
        for (const n of combineNotes(payload.notes, mine)) {
          if (!n.sweepPending || n.status === 'recovered' || now - n.createdAt > WAITING_READ_MS) continue;
          const net = MONEY_NETWORKS.find((x) => x.chainId === n.chainId && x.pool.toLowerCase() === n.pool.toLowerCase());
          if (!net) continue;
          const seen = await clientFor(net)
            .readContract({ address: net.pool, abi: vaultAbi, functionName: 'commitmentSeen', args: [n.commitment as Hex] })
            .catch(() => false);
          if (!seen) continue;
          if (!phoneProblem) await markNote(phoneNotes, n, { sweepPending: false, refundHeld: undefined }).catch(() => undefined);
          settled.push({ ...n, sweepPending: false, refundHeld: undefined });
        }
        if (settled.length && !phoneProblem) mine = await phoneNotes.list().catch(() => mine);
        const marks = settled.map((n) => ({ chainId: n.chainId, commitment: n.commitment, landed: { txHash: n.txHash } }));
        const backupKeys = keys.current.keys;
        void backUp(backupKeys, settled).then(() => markInBackup(backupKeys, marks));
        // Settled here even when the phone's store can't be written: this read already saw them land.
        const landed = new Set(settled.map(noteKey));
        const all = combineNotes(payload.notes, mine).map((n) => (landed.has(noteKey(n)) && n.sweepPending ? { ...n, sweepPending: false, refundHeld: undefined } : n));
        allNotes.current = all;
        const counted = all.filter((n) => !n.sweepPending);
        const prices = await pricesFor(all);
        const holdings = await readHoldings(counted, prices);
        if (!live) return;
        const tag = receiveTagOf(payload);
        const pendingIds = new Set(all.filter((n) => n.sweepPending).map((n) => n.id));
        // One the vault never showed in a day (a send refused after it was saved) stays out of view; it is still read for two weeks.
        const stale = new Set(all.filter((n) => n.sweepPending && now - n.createdAt > WAITING_SHOWN_MS).map((n) => n.id));
        const history = [
          ...movesFromNotes(all, prices)
            .filter((m) => !stale.has(m.id))
            .map((m) => (pendingIds.has(m.id) ? { ...m, state: 'arriving' as const, eta: 'Making it private' } : m)),
          ...sentMoves(mine, prices),
          ...swapMoves(mine, prices),
          ...heldRefundMoves(all, prices),
          ...nameMoves(mine, prices),
        ].sort((a, b) => b.at - a.at);
        setState({ status: 'ready', holdings, receiveTag: tag, savedAt: payload.savedAt ?? remote.t, readAt: Date.now(), error: phoneProblem, history, backupKey: keys.current.source });
        // Payments received here move to a note only this account knows, as on the web (sending on only).
        if (MONEY_SEND_LIVE && !phoneProblem && !securing.current) {
          securing.current = true;
          const passDeps = { store: phoneNotes, keys: keys.current.keys, engine };
          // Received payments move to fresh notes; swap and name refunds waiting at an escrow come back.
          // Every note, not only the phone's: the one a refund was made from may be the backup's.
          secureReceived(all, address as Address, passDeps)
            .then(async (moved) => moved + (all.some(heldRefund) ? await finishHeldRefunds(all, passDeps) : 0))
            .then(async (moved) => moved + (all.some(heldNameRefund) ? await finishNameRefunds(all, passDeps) : 0))
            .then((moved) => moved > 0 && refresh())
            .finally(() => {
              securing.current = false;
            });
        }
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
        const known = new Set(all.map((n) => n.commitment).filter(Boolean));
        scanIncoming(ids, known)
          .then(async (list) => {
            // Each payment that checks out in the engine becomes a note (the web's imp-rx- note); the rest stay "Arriving".
            const opened: PhoneNote[] = [];
            for (const item of list) {
              const note = await openIncomingPayment(item, address, engine).catch(() => null);
              if (note) opened.push(note);
            }
            const added = opened.length && !phoneProblem ? await phoneNotes.add(opened).catch(() => 0) : 0;
            if (!live) return;
            const openedSet = new Set(opened.map((n) => n.commitment.toLowerCase()));
            setIncoming(list.filter((i) => !openedSet.has(i.commitment.toLowerCase())));
            if (added) {
              void backUp(backupKeys, opened);
              // One quiet heads-up per scan: never the amount, never who.
              if (notifyOn.current) void notifyArrived();
              refresh();
            }
          })
          .catch(() => {});
      } catch (e) {
        if (!live) return;
        setState((s) => ({ ...s, status: s.status === 'ready' ? 'ready' : 'error', readAt: Date.now(), error: e instanceof Error ? e.message : String(e) }));
      }
    })();
    return () => {
      live = false;
    };
  }, [on, auth.address, auth.signMessage, tick, storeFor, refresh]);

  // Once the balance is open, the circuit files load in the background so the first send or add doesn't wait for them.
  useEffect(() => {
    if (state.status !== 'ready' || warmed.current) return;
    warmed.current = true;
    const t = setTimeout(() => {
      engine.warm().catch(() => {
        warmed.current = false;
      });
    }, 4_000);
    return () => clearTimeout(t);
  }, [state.status]);

  // Signed out: the key and the notes leave memory.
  useEffect(() => {
    if (on) return;
    keys.current = null;
    notes.current = [];
    allNotes.current = [];
    store.current = null;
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

  const sendTx = auth.sendTransaction;
  const sponsorTx = auth.sendSponsored;
  const value = useMemo<Money>(() => {
    if (!on) return OFF;
    const { history, ...rest } = state;
    const moves = [...incoming.map(arrivingMove), ...history];
    const address = auth.address as Address;
    const ready = state.status === 'ready';
    const planAdd = ready
      ? (chainId: number, symbol: string, amountWei: bigint) => {
          const net = MONEY_NETWORKS.find((n) => n.chainId === chainId);
          const token = net ? depositTokens(net).find((t) => t.symbol === symbol) : undefined;
          if (!net || !token) return Promise.reject(new Error(`${symbol} can't be added on that network`));
          return planDeposit(net, token, amountWei, address, engine);
        }
      : null;
    const sendAdd =
      ready && sendTx
        ? async (plan: DepositPlan) => {
            const k = keys.current?.keys;
            if (!k) throw new Error('Your private balance is still opening');
            const out = await executeDeposit(plan, { store: storeFor(address), keys: k, sendTx, sendSponsored: sponsorTx });
            refresh();
            return out;
          }
        : null;
    const tokenOn = (chainId: number, symbol: string) => {
      const net = MONEY_NETWORKS.find((n) => n.chainId === chainId);
      const token = net ? [...net.stables, ...net.priced].find((t) => t.symbol === symbol) : undefined;
      if (!net || !token) throw new Error(`${symbol} isn't on that network`);
      return { net, token };
    };
    const deps = () => {
      const k = keys.current?.keys;
      if (!k) throw new Error('Your private balance is still opening');
      return { store: storeFor(address), keys: k, engine };
    };
    const after = <T,>(p: Promise<T>) =>
      p.finally(() => {
        refresh();
      });
    const pots = ready ? () => potsOf(allNotes.current) : null;
    const planSendFn = ready
      ? async (q: { chainId: number; symbol: string; amountWei: bigint; to: string; payNote?: string }) => {
          const { net, token } = tokenOn(q.chainId, q.symbol);
          return planSend({ notes: allNotes.current, net, token, amountWei: q.amountWei, to: q.to, payNote: q.payNote, owner: address, engine });
        }
      : null;
    const planLinkFn = ready
      ? async (q: { chainId: number; symbol: string; amountWei: bigint; payNote?: string }) => {
          const { net, token } = tokenOn(q.chainId, q.symbol);
          return planLink({ notes: allNotes.current, net, token, amountWei: q.amountWei, payNote: q.payNote, owner: address, engine });
        }
      : null;
    const send = ready ? (plan: SendPlan) => after(executeSend(plan, deps())) : null;
    const planCashOutFn = ready
      ? async (q: { chainId: number; symbol: string; amountWei: bigint; to: string; land?: string }) => {
          const { net, token } = tokenOn(q.chainId, q.symbol);
          if (q.land) {
            return planCrossChainCashOut({ notes: allNotes.current, net, token, amountWei: q.amountWei, destination: q.land, recipient: q.to, owner: address, engine });
          }
          return planCashOut({ notes: allNotes.current, net, token, amountWei: q.amountWei, to: q.to, owner: address, engine });
        }
      : null;
    const cashOut = ready ? (plan: CashOutPlan) => after(executeCashOut(plan, address, deps())) : null;
    const readClaim = ready ? (text: string) => readClaimLink(text, address, engine) : null;
    const planClaimFn = ready ? (info: ClaimInfo) => planClaim(info, address, engine) : null;
    // The received payment is kept first, so history shows it and an interrupted claim is finished by the next pass.
    const claim = ready
      ? (plan: SecurePlan) =>
          after(
            (async () => {
              const d = deps();
              await d.store.add([plan.received]).catch(() => 0);
              return executeSecure(plan, d);
            })(),
          )
      : null;
    const sentLink = ready
      ? async (moveId: string) => {
          const note = allNotes.current.find((n) => n.id === moveId);
          return note ? sentLinkState(note) : null;
        }
      : null;
    const planTakeBackFn = ready ? (link: SentLink) => planTakeBack(link, address, engine) : null;
    const tag = state.receiveTag;
    const makeRequest =
      ready && tag
        ? async (r: { network: string; symbol?: string; amount?: string; note?: string }) => {
            const net = MONEY_NETWORKS.find((n) => n.name === r.network) ?? MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
            const token = net.stables.find((t) => t.symbol === r.symbol) ?? net.stables[0];
            if (!token) throw new Error(`No stablecoin listed on ${net.name}`);
            return makeRequestLink({ to: tag, net, token, amount: r.amount, note: r.note }, engine);
          }
        : null;
    const readRequest = ready ? (text: string) => readRequestLink(text, engine) : null;
    const provePayment = ready
      ? async (moveId: string, p: { verifier: string; expiresAt: number; reveal: boolean; minAmountWei?: bigint }) => {
          const note = allNotes.current.find((n) => n.id === moveId);
          if (!note) throw new Error('This payment is not on this phone.');
          return provePaymentFor(note, p, engine);
        }
      : null;
    const netOf = (chainId: number) => {
      const net = MONEY_NETWORKS.find((n) => n.chainId === chainId);
      if (!net) throw new Error("That network isn't in the app yet");
      return net;
    };
    const swapCoins = ready ? (chainId: number) => swapTokensOn(netOf(chainId), engine) : null;
    const quoteSwap = ready
      ? async (q: { chainId: number; from: string; to: string; amountWei: bigint }) => {
          const from = tokenOn(q.chainId, q.from);
          const to = tokenOn(q.chainId, q.to);
          return quoteSwapOf({ net: from.net, from: from.token, to: to.token, amountWei: q.amountWei }, engine);
        }
      : null;
    const planSwapFn = ready
      ? async (q: { chainId: number; from: string; to: string; amountWei: bigint; quote: SwapQuoteView }) => {
          const from = tokenOn(q.chainId, q.from);
          const to = tokenOn(q.chainId, q.to);
          return planSwap({ notes: allNotes.current, net: from.net, from: from.token, to: to.token, amountWei: q.amountWei, quote: q.quote, owner: address, engine });
        }
      : null;
    const swap = ready ? (plan: SwapPlan) => after(executeSwap(plan, deps())) : null;
    const proveFundsFn = ready
      ? async (q: { chainId: number; symbol: string; thresholdWei: bigint; verifier: string; expiresAt: number }) => {
          const { net, token } = tokenOn(q.chainId, q.symbol);
          const k = keys.current?.keys;
          // The notes it used are marked here and in the backup, and the balance reads again with the marks on.
          return after(
            proveFundsFor(
              { notes: allNotes.current, net, token, threshold: q.thresholdWei, verifier: q.verifier, expiresAt: q.expiresAt },
              { engine, store: storeFor(address), ...(k ? { backup: (marks: BackupMark[]) => markInBackup(k, marks) } : {}) },
            ),
          );
        }
      : null;
    const quoteNameFn = ready ? (name: string, years: number) => quoteName(name, years, address) : null;
    const planName =
      ready && tag
        ? (quote: NameQuote) => planNameClaim({ notes: allNotes.current, quote, tag, owner: address, engine })
        : null;
    const claimName = ready ? (plan: NamePlan) => after(executeNameClaim(plan, deps())) : null;
    // No backup yet: start one (or find the passkey's), then read the balance with it.
    const noBackup = state.status === 'nobackup';
    const backUpWithPasskey = noBackup
      ? async (mode: 'create' | 'use') => {
          const secret = await passkeySecret(mode);
          const k = keysFromSecret(secret);
          if (mode === 'use') {
            if (!(await fetchBackup(k.id))) throw new PasskeyBackupError('No backup was found for that passkey. Pick the Gloam recovery passkey, or make a new backup.', 'failed');
          } else {
            await startBackup(k);
          }
          await passkeyKeys.set(address, secret);
          keys.current = { address, keys: k, source: 'passkey' };
          refresh();
        }
      : null;
    const backUpWithSignature =
      noBackup && auth.signMessage
        ? async () => {
            const sig = await auth.signMessage!(recoveryMessageV2(address));
            const k = keysFromSecret(secretFromSignature(sig.r, sig.s));
            await startBackup(k);
            keys.current = { address, keys: k, source: 'signature' };
            refresh();
          }
        : null;
    return {
      ...rest,
      moves,
      name: name && name.tag === state.receiveTag ? name.name : null,
      depositAddress: auth.address,
      refresh,
      planAdd,
      sendAdd,
      pots,
      planSend: planSendFn,
      planLink: planLinkFn,
      send,
      planCashOut: planCashOutFn,
      cashOut,
      readClaim,
      planClaim: planClaimFn,
      claim,
      sentLink,
      planTakeBack: planTakeBackFn,
      makeRequest,
      readRequest,
      provePayment,
      swapCoins,
      quoteSwap,
      planSwap: planSwapFn,
      swap,
      proveFunds: proveFundsFn,
      quoteName: quoteNameFn,
      planName,
      claimName,
      passkeyBackup: passkeyBackupPossible(),
      backUpWithPasskey,
      backUpWithSignature,
    };
  }, [on, state, incoming, name, auth.address, auth.signMessage, refresh, sendTx, sponsorTx, storeFor]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Development only: the flows rendered against a stand-in for the money layer
 * (src/app/dev-flows), for checking how they look. Nothing in it reaches a chain.
 */
export function MoneyPreview({ value, children }: { value: Partial<Money>; children: ReactNode }) {
  return <Ctx.Provider value={{ ...OFF, status: 'ready', ...value }}>{children}</Ctx.Provider>;
}

export function useMoney() {
  return useContext(Ctx);
}
