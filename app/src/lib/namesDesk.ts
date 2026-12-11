/**
 * The names desk: turns a private payment on any chain into a Gloam name on
 * Robinhood Chain (lib/namesAnyChain). Everything it touches comes in through
 * DeskDeps, so the self-test runs it against a pretend chain and registry
 * (scripts/selftest-names-any-chain.mts); lib/namesDeskServer wires the real
 * ones. Server only.
 *
 * How a payment moves, one step per call, each saved before the next:
 *
 *   new         seen on the payment board, sealed to the desk's Gloam address.
 *               Judged against its quote: right chain, token, amount and time,
 *               and the quote not paid already. A good one claims the quote
 *               (one payment per quote, kept in the store); a wrong one is
 *               refunded; one with no quote, or too small to refund, is held.
 *   securing    The payer knows the note's secret until it is moved, so it is
 *               moved first into a note only the desk knows (sweepReceivedNote).
 *               Each fresh note is saved before its transfer is sent.
 *   secured /   The names wallet approves $GLOAM and registers the name. Each
 *   registering transaction is signed, saved, then sent; a retry sends the same
 *               signed bytes, so the name is never paid for twice.
 *   registered  The name is in the registry. From here it is never refunded.
 *               The payment goes on to Gloam's payout address, the partner's
 *               fee to the partner, in one private transfer.
 *   refunding   The whole payment goes back to the quote's Gloam address in one
 *               private transfer, from whichever note holds it.
 *
 * Never both registered and refunded: a refund starts only before any register
 * transaction exists, or after the one that exists has surely failed (reverted,
 * or its nonce used by another). Never twice: one register transaction per
 * payment, one payment per quote. A note spends once on chain, so two transfers
 * from it can't both land; every attempt is saved, and the one that landed is
 * the one that counts.
 */
import type { Address, Hex } from "viem";
import {
  NAME_LAND_MARGIN_MS,
  NAME_LAND_WINDOW_MS,
  NAME_PAY_GRACE_MS,
  NAME_QUOTE_TTL_MS,
  newQuoteId,
  nameQuoteNote,
  quoteIdInNote,
  type NameQuoteState,
  type NameQuoteView,
} from "./namesAnyChain";
import { quoteAmounts } from "./namesQuote";

// ---------------------------------------------------------------- records

/** A note the desk can spend: the payer's (until it is moved) or the desk's own. */
export type DeskNote = { secret: Hex; commitment: Hex; amountWei: string; asset: Address };

export type QuotePartner = { id: string; source: "link" | "api"; feeTo: string };

export type QuoteRecord = {
  v: 1;
  id: string;
  name: string;
  years: number;
  /** The Gloam address the name points at, and where a refund goes. */
  tag: string;
  /** The wallet that holds the name (can point it elsewhere, renew it, hand it on). */
  holder: Address;
  chainId: number;
  asset: Address;
  symbol: string;
  decimals: number;
  /** All to pay, partner fee included. */
  amountWei: string;
  feeWei: string;
  /** The registry's price when quoted, in $GLOAM wei: the most the desk pays for it. */
  gloamWei: string;
  usd: number;
  feeUsd: number;
  partner: QuotePartner | null;
  createdAt: number;
  expiresAt: number;
};

export type DeskVault = { chainId: number; pool: Address; legacy: boolean };

/** A transaction from the names wallet on Robinhood Chain, kept signed so a retry sends the same bytes. */
export type NameTx = { what: "approve" | "register" | "pq_key" | "hand_over"; hash: Hex; nonce: number; raw: Hex; at: number; sentAt: number };

/** One private transfer out (a refund or the payout), saved before it is sent. */
export type OutAttempt = {
  kind: "refund" | "payout";
  /** The note it spends. */
  from: Hex;
  commitments: [Hex, Hex];
  /** Sealed codes for the memo board: only each recipient can open theirs. */
  memos: { commitment: Hex; sealed: string; posted: boolean }[];
  hash: Hex | null;
  at: number;
};

export type PaymentPhase =
  | "new"
  | "securing"
  | "secured"
  | "registering"
  | "registered"
  | "done"
  | "refunding"
  | "refunded"
  | "taken_back"
  | "held";

export type PaymentRecord = {
  v: 1;
  /** `${chainId}:${commitment}` */
  key: string;
  rev: number;
  chainId: number;
  pool: Address;
  legacy: boolean;
  commitment: Hex;
  nullifier: Hex;
  asset: Address;
  amountWei: string;
  quoteId: string | null;
  /** When it reached the chain (the board's block time), ms. */
  at: number;
  /** When the desk first saw it, ms: the 15 minutes count from here. */
  seenAt: number;
  phase: PaymentPhase;
  why: string | null;
  /** The payer's note, as received. Sealed at rest. */
  received: DeskNote;
  /** Fresh notes the desk tried to move it into, oldest first. Sealed at rest. */
  fresh: DeskNote[];
  freshAt: number | null;
  /** The fresh note that landed. */
  secured: Hex | null;
  txs: NameTx[];
  registeredAt: number | null;
  outs: OutAttempt[];
  tries: number;
  updatedAt: number;
};

const FINAL: ReadonlySet<PaymentPhase> = new Set(["done", "refunded", "taken_back", "held"]);

export function paymentKey(chainId: number, commitment: string): string {
  return `${chainId}:${commitment.toLowerCase()}`;
}

// ---------------------------------------------------------------- store

export interface DeskStore {
  getQuote(id: string): Promise<QuoteRecord | null>;
  addQuote(q: QuoteRecord): Promise<void>;
  /** Marks the quote paid by `key` unless another payment has: returns the key that holds it. */
  claimQuote(id: string, key: string): Promise<string>;
  /** The payment that holds the quote, or null. */
  quotePaidBy(id: string): Promise<string | null>;
  /** Payments that named the quote, newest last. */
  linkPayment(quoteId: string, key: string): Promise<number>;
  quotePayments(quoteId: string): Promise<string[]>;
  getPayment(key: string): Promise<PaymentRecord | null>;
  /** Adds a new payment (and marks it active) unless one with its key is there. */
  addPayment(p: PaymentRecord): Promise<boolean>;
  /** Saves `p` only when the stored one is at p.rev - 1. */
  savePayment(p: PaymentRecord): Promise<boolean>;
  active(): Promise<string[]>;
  settle(key: string): Promise<void>;
  cursor(v: DeskVault): Promise<bigint | null>;
  setCursor(v: DeskVault, block: bigint): Promise<void>;
  /** Sets where scanning starts, unless it is set already. */
  startCursor(v: DeskVault, block: bigint): Promise<void>;
  lock(ttlMs: number): Promise<string | null>;
  unlock(token: string): Promise<void>;
  /** Adds one to a counter for a window and returns it. */
  count(bucket: string, subject: string, windowSec: number, now: number): Promise<number>;
}

/** The store for the self-test and a local dev server: one process's memory. */
export function memoryDeskStore(): DeskStore & { dump(): { quotes: number; payments: number } } {
  const quotes = new Map<string, QuoteRecord>();
  const paid = new Map<string, string>();
  const links = new Map<string, string[]>();
  const payments = new Map<string, PaymentRecord>();
  const active = new Set<string>();
  const cursors = new Map<string, bigint>();
  const counts = new Map<string, number>();
  let lock: string | null = null;
  const vk = (v: DeskVault) => `${v.chainId}:${v.pool.toLowerCase()}`;
  const copy = <T>(x: T): T => structuredClone(x);
  return {
    async getQuote(id) {
      const q = quotes.get(id);
      return q ? copy(q) : null;
    },
    async addQuote(q) {
      if (quotes.has(q.id)) throw new Error("quote id taken");
      quotes.set(q.id, copy(q));
    },
    async claimQuote(id, key) {
      const cur = paid.get(id);
      if (cur) return cur;
      paid.set(id, key);
      return key;
    },
    async quotePaidBy(id) {
      return paid.get(id) ?? null;
    },
    async linkPayment(quoteId, key) {
      const l = links.get(quoteId) ?? [];
      if (!l.includes(key)) l.push(key);
      links.set(quoteId, l);
      return l.length;
    },
    async quotePayments(quoteId) {
      return [...(links.get(quoteId) ?? [])];
    },
    async getPayment(key) {
      const p = payments.get(key);
      return p ? copy(p) : null;
    },
    async addPayment(p) {
      if (payments.has(p.key)) return false;
      payments.set(p.key, copy(p));
      active.add(p.key);
      return true;
    },
    async savePayment(p) {
      const cur = payments.get(p.key);
      if (!cur || cur.rev !== p.rev - 1) return false;
      payments.set(p.key, copy(p));
      return true;
    },
    async active() {
      return [...active];
    },
    async settle(key) {
      active.delete(key);
    },
    async cursor(v) {
      return cursors.get(vk(v)) ?? null;
    },
    async setCursor(v, block) {
      cursors.set(vk(v), block);
    },
    async startCursor(v, block) {
      if (!cursors.has(vk(v))) cursors.set(vk(v), block);
    },
    async lock() {
      if (lock) return null;
      lock = Math.random().toString(36).slice(2);
      return lock;
    },
    async unlock(token) {
      if (lock === token) lock = null;
    },
    async count(bucket, subject, windowSec, now) {
      const k = `${bucket}|${subject}|${Math.floor(now / 1000 / windowSec)}`;
      const n = (counts.get(k) ?? 0) + 1;
      counts.set(k, n);
      return n;
    },
    dump() {
      return { quotes: quotes.size, payments: payments.size };
    },
  };
}

// ---------------------------------------------------------------- the chains

export type SeenPayment = {
  commitment: Hex;
  nullifier: Hex;
  amountWei: string;
  asset: Address;
  note: string | null;
  received: DeskNote;
  /** The board's block time, ms, when read. */
  at: number | null;
};

export type SecureStatus = "swept" | "already_spent" | "not_settled" | "bad_note" | "unconfirmed" | "failed";

/** What a transfer out sends: `pay` to the first output, the rest (if any) to `rest.to`. */
export type SendPlan = {
  kind: "refund" | "payout";
  pay: { wei: bigint; to: string; note: string };
  rest: { to: string; note: string } | null;
};

export interface DeskChain {
  /** Payments sealed to the desk on one vault, from block `from` (inclusive) to the head. */
  scan(v: DeskVault, from: bigint): Promise<{ payments: SeenPayment[]; scannedTo: bigint }>;
  head(v: DeskVault): Promise<bigint>;
  spent(v: DeskVault, nullifier: Hex): Promise<boolean>;
  seen(v: DeskVault, commitment: Hex): Promise<boolean>;
  nullifierOf(note: DeskNote): Promise<Hex>;
  /** Moves the payer's note into a fresh one only the desk knows. `keep` saves the fresh note before anything is sent. */
  secure(v: DeskVault, note: DeskNote, keep: (fresh: DeskNote) => Promise<void>): Promise<{ status: SecureStatus; reason: string | null }>;
  /** Proves and sends a transfer from `note`. `keep` saves the attempt (its outputs and sealed codes) before it is sent. */
  send(v: DeskVault, note: DeskNote, plan: SendPlan, keep: (a: OutAttempt) => Promise<void>): Promise<{ hash: Hex | null; problem: string | null }>;
  postMemo(v: DeskVault, commitment: Hex, sealed: string): Promise<void>;
}

/** The names wallet on Robinhood Chain, and the registry it pays. */
export interface NamesSide {
  wallet: Address;
  /** GloamNamesPQ is set: a post-quantum address gets its ML-KEM key added before the name is handed over. */
  pq: boolean;
  /** Whether the desk can register the name now, and its price for `years`. */
  read(name: string, years: number): Promise<{ free: boolean; priceWei: bigint }>;
  allowance(): Promise<bigint>;
  funds(): Promise<{ gloamWei: bigint; gasOk: boolean }>;
  /** Signs the step's transaction (not sent). */
  sign(what: NameTx["what"], q: QuoteRecord, priceWei: bigint, now: number): Promise<NameTx>;
  /** Sends signed bytes (again). An error is not a verdict: status() decides. */
  broadcast(tx: NameTx): Promise<void>;
  /**
   * landed: its receipt succeeded. reverted: its receipt failed. dropped: no
   * receipt and the wallet's nonce has moved past it, so it can never land.
   */
  status(tx: NameTx): Promise<"landed" | "reverted" | "dropped" | "pending">;
  /** Whether the registry holds the name for `holder` at the quote's address, paid up. */
  heldFor(q: QuoteRecord, holder: Address): Promise<boolean>;
}

export type DeskDeps = {
  store: DeskStore;
  chain: DeskChain;
  names: NamesSide;
  now: () => number;
  vaults: () => DeskVault[];
  /** The least worth refunding on its own in a token, or null when it has no price. */
  refundFloor: (chainId: number, asset: Address) => Promise<bigint | null>;
  /** Gloam's own Gloam address on each chain, where the payment goes once the name landed. */
  payoutTo: string;
  /** Names registered a day, across the desk. */
  dailyCap: number;
  /** Counts the partner's fee once the payout carrying it landed. */
  countFee: (q: QuoteRecord, v: DeskVault, hash: Hex, feeWei: bigint) => Promise<void>;
  /** Whether the quote's address is post-quantum (gloamr2). */
  isPqTag: (tag: string) => boolean;
  log: (event: string, data: Record<string, unknown>) => void;
};

// ---------------------------------------------------------------- judging

export type Verdict = { kind: "pay" } | { kind: "refund"; why: string } | { kind: "hold"; why: string };

/** The most refunds one quote sends out: past it, further payments naming it are held. */
export const MAX_REFUNDS_PER_QUOTE = 3;

/**
 * What to do with a payment that names `q` (or names nothing). `taken` is the
 * key of the payment that holds the quote already, if another does.
 */
export function judgePayment(
  q: QuoteRecord | null,
  p: Pick<PaymentRecord, "key" | "chainId" | "asset" | "amountWei" | "at" | "quoteId">,
  ctx: { taken: string | null; floor: bigint | null; refundsSoFar: number }
): Verdict {
  if (!p.quoteId) return { kind: "hold", why: "no_quote" };
  if (!q) return { kind: "hold", why: "unknown_quote" };
  const refund = (why: string) => refundOrHold(why, p, ctx);
  if (p.chainId !== q.chainId) return refund("wrong_chain");
  if (p.asset.toLowerCase() !== q.asset.toLowerCase()) return refund("wrong_token");
  if (BigInt(p.amountWei) < BigInt(q.amountWei)) return refund("short");
  if (p.at > q.expiresAt + NAME_PAY_GRACE_MS) return refund("late");
  if (ctx.taken && ctx.taken !== p.key) return refund("already_paid");
  return { kind: "pay" };
}

/** A refund, unless the quote has had its share of refunds or the payment is too small to be worth one: then it is held. */
export function refundOrHold(why: string, p: Pick<PaymentRecord, "amountWei">, ctx: { floor: bigint | null; refundsSoFar: number }): Verdict {
  if (ctx.refundsSoFar >= MAX_REFUNDS_PER_QUOTE) return { kind: "hold", why: `${why}:too_many` };
  if (ctx.floor === null || BigInt(p.amountWei) < ctx.floor) return { kind: "hold", why: `${why}:too_small` };
  return { kind: "refund", why };
}

/** Whether a registration may still start for a payment first seen at `seenAt`. */
export function mayStartRegister(seenAt: number, now: number): boolean {
  return now < seenAt + NAME_LAND_WINDOW_MS - NAME_LAND_MARGIN_MS;
}

/** Whether the payment's window to land a name has run out. */
export function landWindowOver(seenAt: number, now: number): boolean {
  return now >= seenAt + NAME_LAND_WINDOW_MS;
}

// ---------------------------------------------------------------- quotes

export type QuoteRequest = {
  name: string;
  years: number;
  tag: string;
  holder: Address;
  chainId: number;
  asset: Address;
  partner: (QuotePartner & { feeCents: number }) | null;
};

export type QuoteDeps = {
  store: DeskStore;
  names: Pick<NamesSide, "read" | "funds">;
  now: () => number;
  gloamUsd: () => Promise<number | null>;
  /** The token on the chain the desk takes, with its price, or a reason it does not. */
  token: (chainId: number, asset: Address) => Promise<{ symbol: string; decimals: number; stable: boolean; usd: number | null } | { problem: string }>;
  /** Vaults on the chain the desk scans (to start their scans at this block). */
  vaultsOn: (chainId: number) => DeskVault[];
  head: (v: DeskVault) => Promise<bigint>;
};

export class QuoteRefused extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = "refused"
  ) {
    super(message);
  }
}

/** Makes and keeps a quote. Throws QuoteRefused with a plain reason when it can't. */
export async function createQuote(d: QuoteDeps, r: QuoteRequest): Promise<QuoteRecord> {
  const t = await d.token(r.chainId, r.asset);
  if ("problem" in t) throw new QuoteRefused(t.problem, 400, "token");
  const reg = await d.names.read(r.name, r.years);
  if (!reg.free) throw new QuoteRefused(`@${r.name} isn't available.`, 409, "taken");
  const funds = await d.names.funds();
  if (!funds.gasOk || funds.gloamWei < reg.priceWei) {
    throw new QuoteRefused("Names from other chains are paused for a moment. Try again later.", 503, "desk_short");
  }
  const gloamUsd = await d.gloamUsd();
  const a = quoteAmounts({
    gloamWei: reg.priceWei,
    gloamUsd: gloamUsd ?? NaN,
    assetUsd: t.usd ?? NaN,
    decimals: t.decimals,
    stable: t.stable,
    feeCents: r.partner?.feeCents ?? 0,
  });
  if ("problem" in a) throw new QuoteRefused(a.problem, 503, "no_price");
  // scanning starts no later than now on the chain it is paid on
  for (const v of d.vaultsOn(r.chainId)) await d.store.startCursor(v, await d.head(v));
  const now = d.now();
  const q: QuoteRecord = {
    v: 1,
    id: newQuoteId(),
    name: r.name,
    years: r.years,
    tag: r.tag,
    holder: r.holder,
    chainId: r.chainId,
    asset: r.asset,
    symbol: t.symbol,
    decimals: t.decimals,
    amountWei: a.amountWei.toString(),
    feeWei: a.feeWei.toString(),
    gloamWei: reg.priceWei.toString(),
    usd: a.usd,
    feeUsd: a.feeWei > 0n ? a.feeUsd : 0,
    partner: r.partner && a.feeWei > 0n ? { id: r.partner.id, source: r.partner.source, feeTo: r.partner.feeTo } : null,
    createdAt: now,
    expiresAt: now + NAME_QUOTE_TTL_MS,
  };
  await d.store.addQuote(q);
  return q;
}

/** Where a quote is, from its record and the payments that named it. */
export async function quoteState(store: DeskStore, q: QuoteRecord, now: number): Promise<{ state: NameQuoteState; registeredAt: number | null }> {
  const holder = await store.quotePaidBy(q.id);
  const keys = holder ? [holder] : (await store.quotePayments(q.id)).slice(-1);
  const p = keys[0] ? await store.getPayment(keys[0]) : null;
  if (!p) return { state: now > q.expiresAt + NAME_PAY_GRACE_MS ? "expired" : "open", registeredAt: null };
  switch (p.phase) {
    case "new":
    case "securing":
    case "secured":
    case "registering":
      // a payment that does not hold the quote is only ever judged, then sent back or held
      return { state: holder || p.phase === "new" ? "paid" : "refunding", registeredAt: null };
    case "registered":
    case "done":
      return { state: "registered", registeredAt: p.registeredAt };
    case "refunding":
      return { state: "refunding", registeredAt: null };
    case "refunded":
      return { state: "refunded", registeredAt: null };
    case "taken_back":
      return { state: "taken_back", registeredAt: null };
    case "held":
      return { state: "held", registeredAt: null };
  }
}

export function quoteView(q: QuoteRecord, payTo: string, state: NameQuoteState, registeredAt: number | null): NameQuoteView {
  return {
    id: q.id,
    name: q.name,
    years: q.years,
    chainId: q.chainId,
    asset: q.asset,
    symbol: q.symbol,
    decimals: q.decimals,
    amountWei: q.amountWei,
    feeWei: q.feeWei,
    payTo,
    note: nameQuoteNote(q.name, q.id),
    expiresAt: q.expiresAt,
    state,
    registeredAt,
  };
}

// ---------------------------------------------------------------- the run

/** How long a run may hold the lock: past it another run may start. */
export const RUN_LOCK_MS = 280_000;
/** Steps one payment may take in one run. */
const STEPS_PER_RUN = 8;
/** A send that may still be on its way is waited for this long before the desk acts as if it never went. */
const OUT_SETTLE_MS = 5 * 60_000;
/** A Robinhood Chain transaction not seen this long after it was sent is sent again (the same signed bytes). */
const REBROADCAST_MS = 45_000;
/** Tries at one step after the name landed (adding the ML-KEM key, handing it over) before it is left for a person. */
const MAX_AFTER_TRIES = 3;

export type RunReport = { ran: boolean; scanned: number; found: number; advanced: number; errors: number };

export async function runDesk(d: DeskDeps, budgetMs = 240_000): Promise<RunReport> {
  const report: RunReport = { ran: false, scanned: 0, found: 0, advanced: 0, errors: 0 };
  const token = await d.store.lock(RUN_LOCK_MS);
  if (!token) return report;
  report.ran = true;
  const started = d.now();
  try {
    for (const v of d.vaults()) {
      try {
        const from = await d.store.cursor(v);
        if (from === null) continue;
        const { payments, scannedTo } = await d.chain.scan(v, from + 1n);
        report.scanned++;
        for (const p of payments) if (await intake(d, v, p)) report.found++;
        await d.store.setCursor(v, scannedTo);
      } catch (e) {
        report.errors++;
        d.log("names_desk_scan_failed", { chainId: v.chainId, legacy: v.legacy, error: errText(e) });
      }
    }
    for (const key of await d.store.active()) {
      if (d.now() - started > budgetMs) break;
      try {
        if (await advance(d, key)) report.advanced++;
      } catch (e) {
        report.errors++;
        d.log("names_desk_step_failed", { key, error: errText(e) });
      }
    }
  } finally {
    await d.store.unlock(token);
  }
  return report;
}

async function intake(d: DeskDeps, v: DeskVault, s: SeenPayment): Promise<boolean> {
  const key = paymentKey(v.chainId, s.commitment);
  if (await d.store.getPayment(key)) return false;
  const now = d.now();
  const rec: PaymentRecord = {
    v: 1,
    key,
    rev: 1,
    chainId: v.chainId,
    pool: v.pool,
    legacy: v.legacy,
    commitment: s.commitment,
    nullifier: s.nullifier,
    asset: s.asset,
    amountWei: s.amountWei,
    quoteId: quoteIdInNote(s.note),
    at: s.at ?? now,
    seenAt: now,
    phase: "new",
    why: null,
    received: s.received,
    fresh: [],
    freshAt: null,
    secured: null,
    txs: [],
    registeredAt: null,
    outs: [],
    tries: 0,
    updatedAt: now,
  };
  const added = await d.store.addPayment(rec);
  if (added && rec.quoteId) await d.store.linkPayment(rec.quoteId, key);
  if (added) d.log("names_desk_payment_seen", { key, quote: rec.quoteId ?? null });
  return added;
}

class Conflict extends Error {}

async function save(d: DeskDeps, rec: PaymentRecord, patch: Partial<PaymentRecord>): Promise<PaymentRecord> {
  const next: PaymentRecord = { ...rec, ...patch, rev: rec.rev + 1, updatedAt: d.now() };
  if (!(await d.store.savePayment(next))) throw new Conflict(`payment ${rec.key} changed under this run`);
  if (FINAL.has(next.phase)) await d.store.settle(next.key);
  if (patch.phase && patch.phase !== rec.phase) d.log("names_desk_phase", { key: rec.key, quote: rec.quoteId, phase: patch.phase, why: next.why });
  return next;
}

const vaultOf = (rec: PaymentRecord): DeskVault => ({ chainId: rec.chainId, pool: rec.pool, legacy: rec.legacy });

/** Moves one payment on as far as it can go this run. True when anything changed. */
export async function advance(d: DeskDeps, key: string): Promise<boolean> {
  let rec = await d.store.getPayment(key);
  if (!rec) {
    await d.store.settle(key);
    return false;
  }
  let moved = false;
  for (let i = 0; i < STEPS_PER_RUN; i++) {
    if (FINAL.has(rec.phase)) {
      await d.store.settle(rec.key);
      return moved;
    }
    const next = await step(d, rec);
    if (!next) return moved;
    rec = next;
    moved = true;
  }
  return moved;
}

/** One step; null when it has to wait for the chain. */
async function step(d: DeskDeps, rec: PaymentRecord): Promise<PaymentRecord | null> {
  switch (rec.phase) {
    case "new":
      return judge(d, rec);
    case "securing":
      return securing(d, rec);
    case "secured":
    case "registering":
      return registering(d, rec);
    case "registered":
      return paying(d, rec, "payout");
    case "refunding":
      return paying(d, rec, "refund");
    default:
      return null;
  }
}

async function judge(d: DeskDeps, rec: PaymentRecord): Promise<PaymentRecord> {
  const q = rec.quoteId ? await d.store.getQuote(rec.quoteId) : null;
  const floor = await d.refundFloor(rec.chainId, rec.asset).catch(() => null);
  const refundsSoFar = q ? await countRefunds(d, q.id, rec.key) : 0;
  let v = judgePayment(q, rec, { taken: q ? await d.store.quotePaidBy(q.id) : null, floor, refundsSoFar });
  if (v.kind === "pay" && q) {
    const n = await d.store.count("names-desk-day", "all", 86_400, d.now());
    if (n > d.dailyCap) v = refundOrHold("busy", rec, { floor, refundsSoFar });
    else {
      const holder = await d.store.claimQuote(q.id, rec.key);
      if (holder !== rec.key) v = judgePayment(q, rec, { taken: holder, floor, refundsSoFar });
    }
  }
  if (v.kind === "pay") return save(d, rec, { phase: "securing", why: null });
  if (v.kind === "refund") return save(d, rec, { phase: "refunding", why: v.why });
  return save(d, rec, { phase: "held", why: v.why });
}

/** Payments other than `key` that named the quote and were sent back or are being. */
async function countRefunds(d: DeskDeps, quoteId: string, key: string): Promise<number> {
  let n = 0;
  for (const k of await d.store.quotePayments(quoteId)) {
    if (k === key) continue;
    const p = await d.store.getPayment(k);
    if (p && (p.phase === "refunding" || p.phase === "refunded")) n++;
  }
  return n;
}

/** The fresh note of `rec` that is in the pool, if one is. */
async function landedFresh(d: DeskDeps, rec: PaymentRecord): Promise<DeskNote | null> {
  if (rec.secured) return rec.fresh.find((f) => f.commitment === rec.secured) ?? null;
  for (const f of rec.fresh) if (await d.chain.seen(vaultOf(rec), f.commitment)) return f;
  return null;
}

async function securing(d: DeskDeps, rec: PaymentRecord): Promise<PaymentRecord | null> {
  const v = vaultOf(rec);
  const now = d.now();
  const landed = await landedFresh(d, rec);
  if (landed) return save(d, rec, { phase: "secured", secured: landed.commitment });
  const settling = rec.freshAt !== null && now - rec.freshAt < OUT_SETTLE_MS;
  if (await d.chain.spent(v, rec.nullifier)) {
    // a sweep of ours may still be on its way: its fresh note shows up once it lands
    if (settling) return null;
    return save(d, rec, { phase: "taken_back", why: "spent_before_secured" });
  }
  // past the window with nothing moved: send it straight back instead
  if (landWindowOver(rec.seenAt, now)) {
    if (settling) return null;
    return save(d, rec, { phase: "refunding", why: "not_secured_in_time" });
  }
  // the last try may still land: give it time before proving another (one that surely moved nothing is retried now)
  if (settling && rec.why !== "secure_failed") return null;
  let cur = rec;
  const r = await d.chain.secure(v, rec.received, async (fresh) => {
    cur = await save(d, cur, { fresh: [...cur.fresh, fresh], freshAt: d.now(), tries: cur.tries + 1 });
  });
  switch (r.status) {
    case "swept": {
      const f = cur.fresh[cur.fresh.length - 1]!;
      return save(d, cur, { phase: "secured", secured: f.commitment });
    }
    case "already_spent":
      return save(d, cur, { phase: "taken_back", why: "spent_before_secured" });
    case "bad_note":
      return save(d, cur, { phase: "held", why: "bad_note" });
    case "failed":
      // nothing moved: tried again on the next run, not in a loop within this one
      d.log("names_desk_secure_wait", { key: rec.key, status: r.status, reason: r.reason });
      if (cur !== rec) await save(d, cur, { why: "secure_failed" });
      return null;
    case "not_settled":
    case "unconfirmed":
    default:
      d.log("names_desk_secure_wait", { key: rec.key, status: r.status, reason: r.reason });
      return cur === rec ? null : save(d, cur, { why: null });
  }
}

/** Whose name it is on the registry while the desk works: the desk's wallet when it still has to add the ML-KEM key. */
export function registerHolder(d: Pick<DeskDeps, "names" | "isPqTag">, q: QuoteRecord): Address {
  return d.names.pq && d.isPqTag(q.tag) ? d.names.wallet : q.holder;
}

/** The step after `what` once the name is in the registry, or null when the name work is done. */
function afterRegister(d: Pick<DeskDeps, "names" | "isPqTag">, q: QuoteRecord, what: NameTx["what"]): NameTx["what"] | null {
  const viaDesk = registerHolder(d, q).toLowerCase() === d.names.wallet.toLowerCase() && q.holder.toLowerCase() !== d.names.wallet.toLowerCase();
  if (!viaDesk) return null;
  if (what === "register") return "pq_key";
  if (what === "pq_key") return "hand_over";
  return null;
}

async function registering(d: DeskDeps, rec: PaymentRecord): Promise<PaymentRecord | null> {
  const q = rec.quoteId ? await d.store.getQuote(rec.quoteId) : null;
  if (!q) return save(d, rec, { phase: "held", why: "quote_gone" });
  const now = d.now();
  const last = rec.txs[rec.txs.length - 1];
  if (last) {
    let st = await d.names.status(last);
    if (st === "pending") {
      if (now - last.sentAt < REBROADCAST_MS) return null;
      await d.names.broadcast(last).catch((e) => d.log("names_desk_rebroadcast_failed", { key: rec.key, what: last.what, error: errText(e) }));
      return save(d, rec, { txs: [...rec.txs.slice(0, -1), { ...last, sentAt: now }] });
    }
    // A register with no receipt whose nonce moved on can't land. Read the registry before believing
    // it: if the name is there for this quote, it is treated as landed and never refunded.
    if (st === "dropped" && last.what === "register" && (await d.names.heldFor(q, registerHolder(d, q)))) {
      d.log("names_desk_register_seen_in_registry", { key: rec.key, quote: q.id });
      st = "landed";
    }
    if (st !== "landed") {
      if (rec.registeredAt === null) {
        // approve or register surely did not go through: nothing was registered, so the payment goes back
        return save(d, rec, { phase: "refunding", why: `${last.what}_failed` });
      }
      const tries = rec.txs.filter((t) => t.what === last.what).length;
      if (tries < MAX_AFTER_TRIES) return signAndSend(d, rec, q, last.what, 0n);
      d.log("names_desk_after_step_stuck", { key: rec.key, quote: q.id, what: last.what });
      const skip = afterRegister(d, q, last.what);
      if (skip) return signAndSend(d, rec, q, skip, 0n);
      return save(d, rec, { phase: "registered", why: `${last.what}_stuck` });
    }
    if (last.what === "register" && rec.registeredAt === null) {
      return save(d, rec, { phase: "registering", registeredAt: now });
    }
    if (rec.registeredAt !== null) {
      // in the registry: add the ML-KEM key and hand the name over when the desk's wallet holds it
      const next = afterRegister(d, q, last.what);
      if (next) return signAndSend(d, rec, q, next, 0n);
      return save(d, rec, { phase: "registered" });
    }
  }
  // nothing registered yet
  if (!mayStartRegister(rec.seenAt, now)) return save(d, rec, { phase: "refunding", why: "too_late" });
  const reg = await d.names.read(q.name, q.years);
  if (!reg.free) return save(d, rec, { phase: "refunding", why: "taken" });
  if (reg.priceWei > BigInt(q.gloamWei)) return save(d, rec, { phase: "refunding", why: "price_rose" });
  const funds = await d.names.funds();
  if (!funds.gasOk || funds.gloamWei < reg.priceWei) {
    d.log("names_desk_wallet_short", { gloamWei: funds.gloamWei.toString(), gasOk: funds.gasOk });
    return save(d, rec, { phase: "refunding", why: "desk_short" });
  }
  if ((await d.names.allowance()) < reg.priceWei) {
    // one approval per payment: a second short allowance means something else is wrong
    if (rec.txs.some((t) => t.what === "approve")) return save(d, rec, { phase: "refunding", why: "approve_short" });
    return signAndSend(d, rec, q, "approve", reg.priceWei);
  }
  return signAndSend(d, rec, q, "register", reg.priceWei);
}

async function signAndSend(d: DeskDeps, rec: PaymentRecord, q: QuoteRecord, what: NameTx["what"], priceWei: bigint): Promise<PaymentRecord> {
  const tx = await d.names.sign(what, q, priceWei, d.now());
  // kept before it is sent: a retry finds it and sends the same bytes, never a second one
  const saved = await save(d, rec, { phase: "registering", txs: [...rec.txs, tx] });
  await d.names.broadcast(tx).catch((e) => d.log("names_desk_broadcast_failed", { key: rec.key, what, error: errText(e) }));
  return saved;
}

/** Sends the payout (once the name landed) or the refund, and finishes once it is in the pool with its codes posted. */
async function paying(d: DeskDeps, rec: PaymentRecord, kind: "refund" | "payout"): Promise<PaymentRecord | null> {
  const v = vaultOf(rec);
  const now = d.now();
  const mine = rec.outs.filter((o) => o.kind === kind);
  for (const o of mine) {
    if (!(await d.chain.seen(v, o.commitments[0]))) continue;
    // landed: post the codes that tell each recipient, then finish
    const i = rec.outs.indexOf(o);
    const memos = [...o.memos];
    let failed = false;
    for (let m = 0; m < memos.length; m++) {
      if (memos[m]!.posted) continue;
      try {
        await d.chain.postMemo(v, memos[m]!.commitment, memos[m]!.sealed);
        memos[m] = { ...memos[m]!, posted: true };
      } catch (e) {
        failed = true;
        d.log("names_desk_memo_failed", { key: rec.key, kind, error: errText(e) });
        break;
      }
    }
    const outs = rec.outs.map((x, j) => (j === i ? { ...x, memos } : x));
    // a refund's code is the only way its money reaches the person: keep trying until it is posted
    if (failed) return memos.some((m, j) => m.posted !== o.memos[j]!.posted) ? save(d, rec, { outs }) : null;
    if (kind === "payout") {
      const q = rec.quoteId ? await d.store.getQuote(rec.quoteId) : null;
      if (q && q.partner && BigInt(q.feeWei) > 0n && o.hash) {
        await d.countFee(q, v, o.hash, BigInt(q.feeWei)).catch((e) => d.log("names_desk_fee_count_failed", { key: rec.key, error: errText(e) }));
      }
    }
    return save(d, rec, { outs, phase: kind === "payout" ? "done" : "refunded" });
  }
  const lastAt = mine.length ? mine[mine.length - 1]!.at : null;
  const settling = lastAt !== null && now - lastAt < OUT_SETTLE_MS;
  // which note holds the money now
  const fresh = await landedFresh(d, rec);
  let from: DeskNote | null = null;
  let fromNullifier: Hex;
  if (fresh) {
    fromNullifier = await d.chain.nullifierOf(fresh);
    if (!(await d.chain.spent(v, fromNullifier))) from = fresh;
  } else {
    fromNullifier = rec.nullifier;
    if (!(await d.chain.spent(v, rec.nullifier))) from = rec.received;
  }
  if (!from) {
    if (settling) return null;
    if (kind === "refund" && !fresh) return save(d, rec, { phase: "taken_back", why: rec.why ?? "spent_before_refund" });
    d.log("names_desk_note_spent_elsewhere", { key: rec.key, kind });
    return save(d, rec, { phase: "held", why: `${kind}_note_spent` });
  }
  if (settling) return null;
  const q = rec.quoteId ? await d.store.getQuote(rec.quoteId) : null;
  if (!q) return save(d, rec, { phase: "held", why: "quote_gone" });
  const amount = BigInt(from.amountWei);
  let plan: SendPlan;
  if (kind === "refund") {
    plan = { kind, pay: { wei: amount, to: q.tag, note: `Refund for @${q.name}` }, rest: null };
  } else {
    const fee = q.partner ? BigInt(q.feeWei) : 0n;
    plan =
      fee > 0n && fee < amount
        ? { kind, pay: { wei: amount - fee, to: d.payoutTo, note: `Name @${q.name}` }, rest: { to: q.partner!.feeTo, note: "Partner fee" } }
        : { kind, pay: { wei: amount, to: d.payoutTo, note: `Name @${q.name}` }, rest: null };
  }
  let cur = rec;
  const r = await d.chain.send(v, from, plan, async (a) => {
    cur = await save(d, cur, { outs: [...cur.outs, { ...a, from: fromNullifier }] });
  });
  if (r.hash) {
    const outs = cur.outs.map((o, i) => (i === cur.outs.length - 1 ? { ...o, hash: r.hash } : o));
    return save(d, cur, { outs });
  }
  if (r.problem) d.log("names_desk_send_failed", { key: rec.key, kind, problem: r.problem });
  return cur === rec ? null : cur;
}

function errText(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).slice(0, 300);
}
