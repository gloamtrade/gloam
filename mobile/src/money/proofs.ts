/**
 * Proofs from the phone (web Prove): a proof of payment for a payment this phone
 * holds the note of, and a proof of funds over up to four notes. Each is for one
 * named reader until an expiry, made in the money engine, and shows only what it
 * says: a payment was made, or at least an amount was held. Never who, never the
 * balance.
 */
import type { BackupMark } from './backupWrite';
import { spendable, spentOnChain } from './balance';
import { GLOAM_ORIGIN, MONEY_NETWORKS, type MoneyNetwork, type MoneyToken } from './config';
import type { EngineAnswer, PoolRef, SpendNote } from './prover/types';
import { SpendRefused, needsSecuring, poolOf, show, spendNoteOf, type SpendEngine } from './spend';
import { markNote, type NoteStore } from './vault/notes';
import type { PhoneNote } from './vault/seal';

// ---------------------------------------------------------------- proof of payment (web Prove > Payment)

/** The verify link for a proof, or null when it is too long for a link (then the text is pasted at gloam.trade/verify). */
export function verifyLinkFor(text: string): string | null {
  const url = `${GLOAM_ORIGIN.replace(/\/+$/, '')}/verify#proof=${encodeURIComponent(text)}`;
  return url.length <= 4000 ? url : null;
}

export type PaymentProofOut = { text: string; url: string | null; verifier: string };

/**
 * A proof of payment for a payment this phone holds the note of: one it
 * received (imp-), or one it sent and kept (pay-). For one named reader until
 * an expiry; it shows the payment was made, never who made or got it.
 */
export async function provePaymentFor(
  note: PhoneNote,
  p: { verifier: string; expiresAt: number; reveal: boolean; minAmountWei?: bigint },
  engine: { provePayment: (pool: PoolRef, note: SpendNote, p: { verifier: string; expiresAt: number; reveal: boolean; minAmountWei?: bigint }) => Promise<EngineAnswer['provePayment']> },
): Promise<PaymentProofOut> {
  if (!note.secret || note.secret === '0x' || note.secret.length < 10) throw new SpendRefused("This payment's key isn't on this phone, so it can't be proven here.");
  if (!(note.id.startsWith('imp-') || note.id.startsWith('pay-'))) throw new SpendRefused('Only payments can be proven, not adds or moves.');
  const net = MONEY_NETWORKS.find((n) => n.chainId === note.chainId && n.pool.toLowerCase() === note.pool.toLowerCase());
  if (!net) throw new SpendRefused("This payment is on a network the app doesn't have yet.");
  const out = await engine.provePayment(poolOf(net), spendNoteOf(note), p);
  return { text: out.text, url: verifyLinkFor(out.text), verifier: out.verifier };
}

// ---------------------------------------------------------------- proof of funds (web Prove > Funds)

/** The most notes one proof of funds can use (the funds circuit's slots). */
export const FUNDS_MAX_NOTES = 4;

/**
 * The notes that back a proof of at least `threshold`: unspent notes of this coin
 * on this network, largest first, as few as cover it (at most four). Null when no
 * four cover it.
 */
export function fundsNotesFor(notes: PhoneNote[], net: MoneyNetwork, token: MoneyToken, threshold: bigint, spent: Set<string> = new Set()): PhoneNote[] | null {
  const mine = notes
    .filter((n) => spendable(n) && !n.sweepPending && !needsSecuring(n) && !spent.has(n.id))
    .filter((n) => n.chainId === net.chainId && n.pool.toLowerCase() === net.pool.toLowerCase() && n.asset.toLowerCase() === token.address.toLowerCase())
    .sort((a, b) => (BigInt(b.amountWei) > BigInt(a.amountWei) ? 1 : BigInt(b.amountWei) < BigInt(a.amountWei) ? -1 : 0));
  const picked: PhoneNote[] = [];
  let total = 0n;
  for (const n of mine) {
    if (total >= threshold || picked.length === FUNDS_MAX_NOTES) break;
    picked.push(n);
    total += BigInt(n.amountWei);
  }
  return total >= threshold && picked.length ? picked : null;
}

export type FundsProofOut = { text: string; url: string | null; verifier: string; notes: number };

/**
 * A proof of funds for one named reader until an expiry: it shows this account
 * held at least `threshold` of the coin, never the balance or who. The notes that
 * back it are marked, so a later cash out or swap of one moves it first.
 */
export async function proveFundsFor(
  p: { notes: PhoneNote[]; net: MoneyNetwork; token: MoneyToken; threshold: bigint; verifier: string; expiresAt: number },
  deps: {
    engine: Pick<SpendEngine, 'proveFunds'>;
    store: NoteStore;
    spent?: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>>;
    /** Puts the marks on the backup's copies too (sending on only); a failure there never fails the proof. */
    backup?: (marks: BackupMark[]) => Promise<unknown>;
    now?: number;
  },
): Promise<FundsProofOut> {
  if (!deps.engine.proveFunds) throw new SpendRefused("Proofs of funds aren't in this build yet.");
  if (p.threshold <= 0n) throw new SpendRefused('Enter an amount above zero.');
  const candidates = p.notes.filter((n) => n.chainId === p.net.chainId && n.asset.toLowerCase() === p.token.address.toLowerCase());
  const spent = await (deps.spent ?? spentOnChain)(p.net, candidates).catch(() => new Set<string>());
  const backing = fundsNotesFor(p.notes, p.net, p.token, p.threshold, spent);
  if (!backing) {
    const all = fundsNotesFor(p.notes, p.net, p.token, 1n, spent);
    const most = (all ?? []).reduce((s, n) => s + BigInt(n.amountWei), 0n);
    throw new SpendRefused(
      most > 0n ? `Up to ${show(most, p.token)} ${p.token.symbol} can be proven at once on ${p.net.name}.` : `No private ${p.token.symbol} on ${p.net.name} to prove.`,
    );
  }
  const out = await deps.engine.proveFunds(poolOf(p.net), backing.map(spendNoteOf), p.token.address, p.threshold, { verifier: p.verifier, expiresAt: p.expiresAt });
  // Marked on the phone's copy (a note from the backup gets one): the merge keeps the mark. The backup's copy too.
  const now = deps.now ?? Date.now();
  for (const n of backing) await markNote(deps.store, n, { fundsProofAt: now }).catch(() => undefined);
  await deps.backup?.(backing.map((n) => ({ chainId: n.chainId, commitment: n.commitment, fundsProofAt: now }))).catch(() => undefined);
  return { text: out.text, url: verifyLinkFor(out.text), verifier: out.verifier, notes: backing.length };
}
