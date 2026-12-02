/**
 * Spending the private balance, the way gloam.trade does it for a Gloam wallet:
 * a private send (components/app/MoveView onPrivateSend), a cash out (MoveView,
 * lib/cashOutSplit) and securing a received payment (lib/claimSweep). Every one
 * goes through the Gloam relay, so the wallet never shows next to the payment.
 *
 *  1. Pick the note to spend: one unspent note on that network and coin that
 *     covers the amount (the web spends one note at a time), the smallest such.
 *  2. Prove in the money engine (the hidden WebView): the transfer or unshield
 *     proof over the note's path in the vault's tree, the new notes, and the
 *     relay request exactly as the web posts it (@gloamtrade/sdk relayBodyFor).
 *  3. Dry-run the call against the vault as the relay would send it (eth_call),
 *     so the review says whether it goes through before anything is sent.
 *  4. Send, only with MONEY_SEND_LIVE on: the notes it makes are saved (sealed
 *     on the phone, then in the backup) before the relay gets anything, as on
 *     the web.
 *
 * Fees, as the web shows them: a private send has no Gloam fee (the relay pays
 * the gas; lib/relay/server "The only fee on mainnet is the pool's on a cash
 * out"); a cash out pays the vault's fee, read live (withdrawFeeBps, 0.5%).
 */
import { encodeFunctionData, getAddress, isAddress, parseUnits, type Address, type Hex, type PublicClient } from 'viem';

import { MONEY_SEND_LIVE } from '@/data/flags';

import { addNotesToBackup, type BackupMark, type BackupServer } from './backupWrite';
import { spendable, spentOnChain } from './balance';
import { GLOAM_ORIGIN, MONEY_NETWORKS, type MoneyNetwork, type MoneyToken } from './config';
import { clientFor, vaultAbi } from './deposit';
import type { EngineAnswer, MadeNote, PoolRef, RelayBody, SendKind, SpendNote, SwapStop } from './prover/types';
import { lookupName, nameFromPayInput, tagPoint, type NameRecord } from './names';
import type { RecoveryKeys } from './recovery';
import { markNote, type NoteStore } from './vault/notes';
import type { PhoneNote } from './vault/seal';

// ---------------------------------------------------------------- the vault calls the relay sends

export const spendAbi = [
  {
    type: 'function',
    name: 'transfer',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'proof', type: 'bytes' },
      { name: 'root', type: 'bytes32' },
      { name: 'nullifier', type: 'bytes32' },
      { name: 'newCommitments', type: 'bytes32[2]' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'unshield',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'proof', type: 'bytes' },
      { name: 'root', type: 'bytes32' },
      { name: 'nullifier', type: 'bytes32' },
      { name: 'asset', type: 'address' },
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [],
  },
  { type: 'function', name: 'withdrawFeeBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint16' }] },
] as const;

/** The vault call a relay request becomes, encoded. */
export function relayCallData(body: RelayBody): Hex {
  if (body.action === 'transfer') {
    return encodeFunctionData({ abi: spendAbi, functionName: 'transfer', args: [body.proof, body.root, body.nullifier, body.commitments] });
  }
  return encodeFunctionData({ abi: spendAbi, functionName: 'unshield', args: [body.proof, body.root, body.nullifier, body.asset, body.to, BigInt(body.amount)] });
}

export type DryRun = { ok: boolean; detail: string | null };

/** Runs the relay's call against the vault as it is now, read only. The proof is the authorization, so any sender gives the same answer. */
export async function dryRun(client: PublicClient, pool: Address, body: RelayBody, from: Address): Promise<DryRun> {
  try {
    await client.call({ account: from, to: pool, data: relayCallData(body) });
    return { ok: true, detail: null };
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).split('\n')[0];
    return { ok: false, detail: msg };
  }
}

// ---------------------------------------------------------------- fees (web lib/shield withdrawFeeOf)

/** The vault keeps bps / 10,000 of a cash out, rounded down; the address gets the rest. */
export function cashOutFeeOf(amount: bigint, bps: number): bigint {
  if (!Number.isInteger(bps) || bps <= 0) return 0n;
  return (amount * BigInt(bps)) / 10_000n;
}

/** "0.5%" for 50 bps, "0.25%" for 25, "1%" for 100 (web formatFeePercent). */
export function feePercent(bps: number): string {
  return `${(bps / 100).toFixed(2).replace(/\.?0+$/, '')}%`;
}

export async function readFeeBps(client: PublicClient, pool: Address): Promise<number> {
  const raw = await client.readContract({ address: pool, abi: spendAbi, functionName: 'withdrawFeeBps' });
  const bps = Number(raw);
  if (!Number.isInteger(bps) || bps < 0 || bps > 10_000) throw new Error(`The vault answered a fee of ${String(raw)}, which is not a fee.`);
  return bps;
}

// ---------------------------------------------------------------- who a payment goes to (web lib/payRecipient)

export type Recipient =
  | { kind: 'empty' }
  /** A Gloam address: paid privately. */
  | { kind: 'gloam'; tag: string }
  /** An @name: paid privately to the address it points at, read again right before sealing. */
  | { kind: 'name'; name: string }
  /** A wallet address: that is a cash out, not a private payment (web isWalletRecipient). */
  | { kind: 'address'; address: Address }
  | { kind: 'bad'; why: string };

const HEX_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function classifyRecipient(input: string): Recipient {
  const text = input.trim();
  if (!text) return { kind: 'empty' };
  if (text.startsWith('gloamr1')) {
    return tagPoint(text) ? { kind: 'gloam', tag: text } : { kind: 'bad', why: 'That Gloam address is incomplete or mistyped. Copy it again from their Receive page.' };
  }
  const name = nameFromPayInput(text);
  if (name) return { kind: 'name', name };
  if (text.startsWith('@')) return { kind: 'bad', why: 'A Gloam name is 3 to 20 letters, digits or underscores.' };
  if (isAddress(text)) return { kind: 'address', address: getAddress(text) };
  if (HEX_ADDRESS.test(text)) return { kind: 'bad', why: "That address doesn't check out. Copy it again." };
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/i.test(text)) return { kind: 'bad', why: 'Paste the wallet address the ENS name points to.' };
  return { kind: 'bad', why: 'Paste their Gloam address (it starts with gloamr1) or their @name.' };
}

/** The Gloam address a private payment seals to, or why it can't be paid (web onPrivateSend's checks). */
export async function resolvePayee(r: Recipient, read: (name: string) => Promise<NameRecord | null | 'failed'> = lookupName): Promise<{ tag: string; label: string }> {
  if (r.kind === 'gloam') return { tag: r.tag, label: `${r.tag.slice(0, 14)}…${r.tag.slice(-6)}` };
  if (r.kind === 'name') {
    const rec = await read(r.name);
    if (rec === 'failed') throw new SpendRefused(`Could not check @${r.name} just now. Try again in a moment.`);
    if (!rec) throw new SpendRefused(`No one has @${r.name} yet. Check the spelling, or paste their Gloam address.`);
    return { tag: rec.tag, label: `@${r.name}` };
  }
  if (r.kind === 'address') throw new SpendRefused('That is a wallet address. Sending there is a cash out, which is public.');
  if (r.kind === 'bad') throw new SpendRefused(r.why);
  throw new SpendRefused('Who is this payment for?');
}

// ---------------------------------------------------------------- which note pays

export class SpendRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpendRefused';
  }
}

/** A received payment whose payer still knows its secret: secured first (moved to a note only this account knows). */
export const needsSecuring = (n: PhoneNote) => n.id.startsWith('imp-') && !n.secured && n.status !== 'recovered';

/**
 * The note that pays `amount` of `token` on `net`: unspent on the vault, the
 * smallest that covers it. One note per spend, as on the web.
 */
export async function pickNote(
  notes: PhoneNote[],
  net: MoneyNetwork,
  token: MoneyToken,
  amount: bigint,
  spent: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>> = spentOnChain,
): Promise<PhoneNote> {
  if (amount <= 0n) throw new SpendRefused('Enter an amount above zero.');
  const mine = notes.filter(
    (n) =>
      n.chainId === net.chainId &&
      n.pool.toLowerCase() === net.pool.toLowerCase() &&
      n.asset.toLowerCase() === token.address.toLowerCase() &&
      spendable(n) &&
      !n.sweepPending &&
      !needsSecuring(n),
  );
  const gone = await spent(net, mine);
  const live = mine.filter((n) => !gone.has(n.id));
  const covers = live.filter((n) => BigInt(n.amountWei) >= amount).sort((a, b) => (BigInt(a.amountWei) < BigInt(b.amountWei) ? -1 : 1));
  if (covers[0]) return covers[0];
  const total = live.reduce((s, n) => s + BigInt(n.amountWei), 0n);
  if (total >= amount) {
    const most = live.reduce((m, n) => (BigInt(n.amountWei) > m ? BigInt(n.amountWei) : m), 0n);
    throw new SpendRefused(`Your ${token.symbol} on ${net.name} is in more than one piece. Send up to ${show(most, token)} at a time.`);
  }
  throw new SpendRefused(`Not enough private ${token.symbol} on ${net.name}.`);
}

/** What one network and coin holds privately: the total, the most one spend can take, and payments still to secure. */
export type Pot = { net: MoneyNetwork; token: MoneyToken; stable: boolean; totalWei: bigint; largestWei: bigint; waitingWei: bigint };

/** Every coin there is private money in, stablecoins first, biggest first. Spent notes are read from each vault. */
export async function potsOf(notes: PhoneNote[], spent: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>> = spentOnChain): Promise<Pot[]> {
  const perNet = await Promise.all(
    MONEY_NETWORKS.map(async (net) => {
      const here = notes.filter((n) => n.chainId === net.chainId && n.pool.toLowerCase() === net.pool.toLowerCase() && spendable(n) && !n.sweepPending);
      if (!here.length) return [];
      const gone = await spent(net, here);
      const live = here.filter((n) => !gone.has(n.id));
      const pots: Pot[] = [];
      for (const [token, stable] of [...net.stables.map((t) => [t, true] as const), ...net.priced.map((t) => [t, false] as const)]) {
        const mine = live.filter((n) => n.asset.toLowerCase() === token.address.toLowerCase());
        if (!mine.length) continue;
        const ready = mine.filter((n) => !needsSecuring(n)).map((n) => BigInt(n.amountWei));
        const waiting = mine.filter(needsSecuring).reduce((s, n) => s + BigInt(n.amountWei), 0n);
        const total = ready.reduce((s, v) => s + v, 0n);
        if (total === 0n && waiting === 0n) continue;
        pots.push({ net, token, stable, totalWei: total, largestWei: ready.reduce((m, v) => (v > m ? v : m), 0n), waitingWei: waiting });
      }
      return pots;
    }),
  );
  const units = (p: Pot) => Number(p.totalWei) / 10 ** p.token.decimals;
  return perNet.flat().sort((a, b) => (a.stable !== b.stable ? (a.stable ? -1 : 1) : units(b) - units(a)));
}

const show = (v: bigint, t: MoneyToken) => {
  const s = (Number(v) / 10 ** t.decimals).toLocaleString('en-US', { maximumFractionDigits: 2 });
  return `${s} ${t.symbol}`;
};

export const poolOf = (net: MoneyNetwork): PoolRef => ({ chainId: net.chainId, pool: net.pool, rpc: net.rpc });
export const spendNoteOf = (n: PhoneNote): SpendNote => ({ secret: n.secret, commitment: n.commitment, amountWei: n.amountWei, asset: n.asset });

/** The engine calls a spend needs (src/money/engine.ts). */
export type SpendEngine = {
  proveSend: (pool: PoolRef, kind: SendKind, note: SpendNote, opts?: { amountPayWei?: bigint; tag?: string; payNote?: string; asLink?: boolean }) => Promise<EngineAnswer['proveSend']>;
  proveCashOut: (pool: PoolRef, note: SpendNote, to: string, extra?: { tokens?: string[]; payMemo?: string | null }) => Promise<EngineAnswer['proveCashOut']>;
  cashOutCheck: (pool: PoolRef, to: string, extra?: { tokens?: string[]; payMemo?: string | null }) => Promise<EngineAnswer['cashOutCheck']>;
  leafOf: (pool: PoolRef, commitment: string) => Promise<EngineAnswer['leafOf']>;
  readClaim?: (text: string) => Promise<EngineAnswer['readClaim']>;
  requestLink?: (r: { to: string; chainId: number; asset: string; decimals: number; amount?: string; note?: string }) => Promise<EngineAnswer['requestLink']>;
  readRequest?: (text: string, tokens: { chainId: number; asset: string; decimals: number }[]) => Promise<EngineAnswer['readRequest']>;
  proveFunds?: (pool: PoolRef, notes: SpendNote[], asset: string, thresholdWei: bigint, p: { verifier: string; expiresAt: number }) => Promise<EngineAnswer['proveFunds']>;
  swapAssets?: (chainId: number) => Promise<EngineAnswer['swapAssets']>;
  swapQuote?: (pool: PoolRef, assetIn: string, assetOut: string, amountIn: bigint) => Promise<EngineAnswer['swapQuote']>;
  proveSwap?: (pool: PoolRef, note: SpendNote, assetOut: string, quoteId?: string) => Promise<EngineAnswer['proveSwap']>;
  swapOutcome?: (recovery: unknown, rpc: string[]) => Promise<EngineAnswer['swapOutcome']>;
  proveSwapRefund?: (pool: PoolRef, recovery: unknown) => Promise<EngineAnswer['proveSwapRefund']>;
};

/** A note a spend made, kept the way the web keeps it (LocalNote). */
function keepNote(made: MadeNote, net: MoneyNetwork, id: string, owner: Address, now: number, extra: Partial<PhoneNote> = {}): PhoneNote {
  return {
    id,
    chainId: net.chainId,
    pool: net.pool,
    asset: made.asset,
    amountWei: made.amountWei,
    commitment: made.commitment,
    secret: made.secret,
    nullifier: made.nullifier,
    bound: true,
    scheme: 'poseidon',
    from: owner,
    createdAt: now,
    status: 'open',
    source: 'local',
    ...extra,
  };
}

/** The phone's own record of a payment or cash out that landed: history only, no secret, never counted. */
export function sentRecord(
  kind: 'pay' | 'out',
  net: MoneyNetwork,
  token: MoneyToken,
  amountWei: bigint,
  to: string,
  hash: Hex,
  commitment: string,
  now = Date.now(),
  /** A payment's own note: kept (sealed) so this phone can prove the payment later, as either side can on the web. */
  payment?: MadeNote,
): PhoneNote {
  return {
    id: `${kind}-${now}`,
    chainId: net.chainId,
    pool: net.pool,
    asset: token.address,
    amountWei: amountWei.toString(),
    commitment,
    secret: payment?.secret ?? '0x',
    ...(payment ? { nullifier: payment.nullifier } : {}),
    createdAt: now,
    status: 'recovered',
    source: 'local',
    txHash: hash,
    sent: { kind: kind === 'pay' ? 'out' : 'cashout', to },
  };
}

// ---------------------------------------------------------------- private send

export type SendPlan = {
  net: MoneyNetwork;
  token: MoneyToken;
  amountWei: bigint;
  payee: { tag: string; label: string };
  /** The note it spends. */
  spends: PhoneNote;
  proof: EngineAnswer['proveSend'];
  /** What comes back to this account, saved before sending; null when the note is spent exactly. */
  change: PhoneNote | null;
  /** A claim link instead of a payee: the short link anyone can open to claim it. */
  link: { body: string; url: string } | null;
  /** The Gloam wallet the notes belong to. */
  owner: Address;
  dryRun: DryRun;
};

export async function planSend(p: {
  notes: PhoneNote[];
  net: MoneyNetwork;
  token: MoneyToken;
  amountWei: bigint;
  to: string;
  payNote?: string;
  owner: Address;
  engine: SpendEngine;
  client?: PublicClient;
  read?: (name: string) => Promise<NameRecord | null | 'failed'>;
  spent?: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>>;
  now?: number;
}): Promise<SendPlan> {
  const payee = await resolvePayee(classifyRecipient(p.to), p.read);
  const spends = await pickNote(p.notes, p.net, p.token, p.amountWei, p.spent);
  const proof = await p.engine.proveSend(poolOf(p.net), 'pay', spendNoteOf(spends), { amountPayWei: p.amountWei, tag: payee.tag, payNote: p.payNote });
  const client = p.client ?? clientFor(p.net);
  const now = p.now ?? Date.now();
  const change = BigInt(proof.change.amountWei) > 0n ? keepNote(proof.change, p.net, `chg-${now}`, p.owner, now) : null;
  return { net: p.net, token: p.token, amountWei: p.amountWei, payee, spends, proof, change, link: null, owner: p.owner, dryRun: await dryRun(client, p.net.pool, proof.relay, p.owner) };
}

/** The short claim link for a body, the same as gloam.trade makes (web lib/claimLink, SDK shortClaimLink). */
export const claimUrl = (body: string) => `${GLOAM_ORIGIN.replace(/\/+$/, '')}/c#${body}`;

/**
 * A payment as a claim link: anyone who opens it claims the money into their
 * own balance. Nobody is named; the link is the payment, so it is shown only
 * once it has landed.
 */
export async function planLink(p: {
  notes: PhoneNote[];
  net: MoneyNetwork;
  token: MoneyToken;
  amountWei: bigint;
  payNote?: string;
  owner: Address;
  engine: SpendEngine;
  client?: PublicClient;
  spent?: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>>;
  now?: number;
}): Promise<SendPlan> {
  const spends = await pickNote(p.notes, p.net, p.token, p.amountWei, p.spent);
  const proof = await p.engine.proveSend(poolOf(p.net), 'pay', spendNoteOf(spends), { amountPayWei: p.amountWei, payNote: p.payNote, asLink: true });
  if (!proof.claimBody) throw new SpendRefused('This payment cannot be put in a link.');
  const client = p.client ?? clientFor(p.net);
  const now = p.now ?? Date.now();
  const change = BigInt(proof.change.amountWei) > 0n ? keepNote(proof.change, p.net, `chg-${now}`, p.owner, now) : null;
  return {
    net: p.net,
    token: p.token,
    amountWei: p.amountWei,
    payee: { tag: '', label: 'Claim link' },
    spends,
    proof,
    change,
    link: { body: proof.claimBody, url: claimUrl(proof.claimBody) },
    owner: p.owner,
    dryRun: await dryRun(client, p.net.pool, proof.relay, p.owner),
  };
}

/**
 * The phone's record of a claim link it sent: the payment's own note (so it can
 * be taken back while nobody has claimed it), out of the balance by its pay- id,
 * shown in history as a claim link. Sealed on the phone like every note.
 */
export function linkRecord(plan: SendPlan, now = Date.now()): PhoneNote {
  return {
    ...keepNote(plan.proof.payment, plan.net, `pay-${now}`, plan.owner, now),
    sent: { kind: 'out', to: 'Claim link' },
    link: plan.link!.url,
  };
}

// ---------------------------------------------------------------- the relay

export type RelayReply = { hash: Hex; memoTicket?: string | null };

/** gloam.trade's relay. Posting moves money, so it only happens with sending on. */
export type RelayServer = { post: (body: Record<string, unknown>) => Promise<RelayReply> };

export class RelayError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message);
    this.name = 'RelayError';
  }
}

export const relayServer: RelayServer = {
  post: async (body) => {
    if (!MONEY_SEND_LIVE) throw new RelayError('Sending is switched off in this build', 'off');
    let res: Response;
    try {
      res = await fetch(`${GLOAM_ORIGIN}/api/relay`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      throw new RelayError('Could not reach the relay. Check your connection.', 'network');
    }
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; hash?: Hex; memoTicket?: string | null; error?: string; code?: string };
    if (!res.ok || !json.ok || !json.hash) throw new RelayError(json.error ?? 'The relay could not submit this payment.', json.code ?? 'error');
    return { hash: json.hash, memoTicket: json.memoTicket };
  },
};

/** The relay's memo-board post for a payment that landed, tried again while the board can't see the payment yet (web relayMemo). */
async function postMemo(relay: RelayServer, body: { chainId: number; paymentCommitment: Hex; memo: Hex; ticket?: string }, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await relay.post({ action: 'memo', ...body });
    } catch (e) {
      if (!(e instanceof RelayError && e.code === 'not_seen') || attempt >= 5) throw e;
      await sleep(3_000);
    }
  }
}

export type SpendDeps = {
  store: NoteStore;
  keys: RecoveryKeys;
  relay?: RelayServer;
  backup?: BackupServer;
  client?: PublicClient;
  engine?: SpendEngine;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Posts to the relay. When it refuses outright, nothing was sent, so the notes
 * saved for it leave the phone again; when the answer was lost on the way
 * (no connection), they stay, since the payment may still land.
 */
async function postOrUndo(relay: RelayServer, body: RelayBody, deps: SpendDeps, saved: PhoneNote[]): Promise<RelayReply> {
  try {
    return await relay.post(body);
  } catch (e) {
    if (e instanceof RelayError && e.code !== 'network') for (const n of saved) await deps.store.remove(n.id).catch(() => undefined);
    throw e;
  }
}

/** Saves notes a spend makes before anything is sent: sealed on the phone, then in the backup. If the backup refuses, nothing is sent. */
export async function saveFirst(deps: SpendDeps, notes: PhoneNote[]) {
  if (!notes.length) return;
  await deps.store.add(notes);
  try {
    await addNotesToBackup(deps.keys, notes, deps.backup);
  } catch (e) {
    for (const n of notes) await deps.store.remove(n.id);
    throw e;
  }
}

async function waitLanded(client: PublicClient, hash: Hex, what: string) {
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== 'success') throw new SpendRefused(`The ${what} reverted on the network. Nothing moved.`);
}

function mustSend() {
  if (!MONEY_SEND_LIVE) throw new SpendRefused('Sending is switched off in this build. Everything up to the send was checked.');
}

/**
 * Sends a planned payment: save the change first, the relay sends the
 * transfer, then the sealed message goes on the memo board so the payee finds
 * it with their Gloam address.
 */
export async function executeSend(plan: SendPlan, deps: SpendDeps): Promise<{ hash: Hex }> {
  mustSend();
  if (!plan.dryRun.ok) throw new SpendRefused(plan.dryRun.detail ?? 'The payment would fail.');
  const relay = deps.relay ?? relayServer;
  const client = deps.client ?? clientFor(plan.net);
  const pending = plan.change ? [{ ...plan.change, sweepPending: true }] : [];
  await saveFirst(deps, pending);
  // A link's payment is kept on the phone before anything is sent, so the link is never lost.
  const link = plan.link ? linkRecord(plan) : null;
  if (link) await deps.store.add([link]);
  const reply = await postOrUndo(relay, plan.proof.relay, deps, [...pending, ...(link ? [link] : [])]);
  await waitLanded(client, reply.hash, 'payment');
  if (plan.change) await deps.store.update(plan.change.id, { sweepPending: false, txHash: reply.hash });
  await markNote(deps.store, plan.spends, { status: 'recovered' });
  if (link) await deps.store.update(link.id, { txHash: reply.hash });
  else
    await deps.store
      .add([sentRecord('pay', plan.net, plan.token, plan.amountWei, plan.payee.label.startsWith('@') ? plan.payee.label : plan.payee.tag, reply.hash, plan.proof.paymentCommitment, Date.now(), plan.proof.payment)])
      .catch(() => 0);
  if (plan.proof.memo) {
    // The payment already landed; a failed heads-up leaves it findable from the payee's side later.
    await postMemo(relay, { chainId: plan.net.chainId, paymentCommitment: plan.proof.paymentCommitment, memo: plan.proof.memo, ...(reply.memoTicket ? { ticket: reply.memoTicket } : {}) }, deps.sleep).catch(() => undefined);
  }
  return { hash: reply.hash };
}

// ---------------------------------------------------------------- cash out

export type CashOutPlan = {
  net: MoneyNetwork;
  token: MoneyToken;
  amountWei: bigint;
  to: Address;
  spends: PhoneNote;
  fee: { bps: number; fee: bigint; receives: bigint };
  /**
   * "whole": the note is exactly the amount, so the unshield is proved now.
   * "split": the amount is set aside first as its own note (a private send to
   * this account), and the unshield of that piece is proved once it lands.
   */
  mode: 'whole' | 'split';
  unshield: EngineAnswer['proveCashOut'] | null;
  split: { proof: EngineAnswer['proveSend']; piece: PhoneNote; change: PhoneNote | null } | null;
  dryRun: DryRun;
};

/** The tokens a cash out must never be sent to on this network (the coins Gloam lists there). */
const tokensOn = (net: MoneyNetwork) => [...net.stables, ...net.priced].map((t) => t.address).filter((a) => a !== '0x0000000000000000000000000000000000000000');

export async function planCashOut(p: {
  notes: PhoneNote[];
  net: MoneyNetwork;
  token: MoneyToken;
  amountWei: bigint;
  to: string;
  owner: Address;
  engine: SpendEngine;
  client?: PublicClient;
  spent?: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>>;
  now?: number;
}): Promise<CashOutPlan> {
  const extra = { tokens: tokensOn(p.net), payMemo: p.net.memo?.address ?? null };
  const target = p.to.trim();
  if (!isAddress(target)) throw new SpendRefused(HEX_ADDRESS.test(target) ? "That address doesn't check out. Copy it again." : 'Paste the wallet address to cash out to. It starts with 0x.');
  const problem = (await p.engine.cashOutCheck(poolOf(p.net), target, extra)).problem;
  if (problem) throw new SpendRefused(problem);
  const to = getAddress(target);
  const spends = await pickNote(p.notes, p.net, p.token, p.amountWei, p.spent);
  const client = p.client ?? clientFor(p.net);
  const now = p.now ?? Date.now();
  if (BigInt(spends.amountWei) === p.amountWei && !spends.fundsProofAt) {
    const unshield = await p.engine.proveCashOut(poolOf(p.net), spendNoteOf(spends), to, extra);
    const fee = { bps: unshield.fee.bps, fee: BigInt(unshield.fee.fee), receives: BigInt(unshield.fee.receives) };
    return { net: p.net, token: p.token, amountWei: p.amountWei, to, spends, fee, mode: 'whole', unshield, split: null, dryRun: await dryRun(client, p.net.pool, unshield.relay, p.owner) };
  }
  const bps = await readFeeBps(client, p.net.pool);
  const fee = cashOutFeeOf(p.amountWei, bps);
  const proof = await p.engine.proveSend(poolOf(p.net), 'self', spendNoteOf(spends), { amountPayWei: p.amountWei });
  const piece = keepNote(proof.payment, p.net, `cut-${now}`, p.owner, now);
  const change = BigInt(proof.change.amountWei) > 0n ? keepNote(proof.change, p.net, `chg-${now}`, p.owner, now) : null;
  return {
    net: p.net,
    token: p.token,
    amountWei: p.amountWei,
    to,
    spends,
    fee: { bps, fee, receives: p.amountWei - fee },
    mode: 'split',
    unshield: null,
    split: { proof, piece, change },
    dryRun: await dryRun(client, p.net.pool, proof.relay, p.owner),
  };
}

/** gloam.trade's screening for a cash out (lib/screeningClient): the address it goes to, and the wallet. */
async function screenCashOut(plan: CashOutPlan, owner: Address) {
  const res = await fetch(`${GLOAM_ORIGIN}/api/screen`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ addresses: [plan.to, owner], chainId: plan.net.chainId, asset: plan.token.address, flow: 'cashout' }),
  });
  const verdict = (await res.json().catch(() => null)) as { allowed?: boolean; message?: string } | null;
  if (verdict?.allowed === false) throw new SpendRefused(verdict.message ?? "This cash out can't go to that address.");
}

export async function executeCashOut(plan: CashOutPlan, owner: Address, deps: SpendDeps): Promise<{ hash: Hex }> {
  mustSend();
  if (!plan.dryRun.ok) throw new SpendRefused(plan.dryRun.detail ?? 'The cash out would fail.');
  await screenCashOut(plan, owner);
  const relay = deps.relay ?? relayServer;
  const client = deps.client ?? clientFor(plan.net);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let unshield = plan.unshield;
  let spent: PhoneNote = plan.spends;
  if (plan.split) {
    const { proof, piece, change } = plan.split;
    // Both new notes are this account's: saved before the relay gets the split.
    const pending = [{ ...piece, sweepPending: true }, ...(change ? [{ ...change, sweepPending: true }] : [])];
    await saveFirst(deps, pending);
    const reply = await postOrUndo(relay, proof.relay, deps, pending);
    await waitLanded(client, reply.hash, 'split');
    await markNote(deps.store, plan.spends, { status: 'recovered' });
    if (change) await deps.store.update(change.id, { sweepPending: false, txHash: reply.hash });
    await deps.store.update(piece.id, { sweepPending: false, txHash: reply.hash });
    const engine = deps.engine;
    if (!engine) throw new SpendRefused('The amount is set aside privately. Finish the cash out from your balance.');
    // The piece is a leaf once the tree shows it; the unshield proves over its path.
    for (let i = 0; i < 8 && !(await engine.leafOf(poolOf(plan.net), piece.commitment)).found; i++) await sleep(2_000);
    unshield = await engine.proveCashOut(poolOf(plan.net), spendNoteOf(piece), plan.to, { tokens: tokensOn(plan.net), payMemo: plan.net.memo?.address ?? null });
    spent = piece;
  }
  if (!unshield) throw new SpendRefused('The cash out has no proof.');
  const reply = await relay.post(unshield.relay);
  await waitLanded(client, reply.hash, 'cash out');
  await markNote(deps.store, spent, { status: 'recovered' });
  await deps.store.add([sentRecord('out', plan.net, plan.token, plan.amountWei, plan.to, reply.hash, reply.hash)]).catch(() => 0);
  return { hash: reply.hash };
}

// ---------------------------------------------------------------- securing a received payment

export type SecurePlan = { net: MoneyNetwork; received: PhoneNote; proof: EngineAnswer['proveSend']; fresh: PhoneNote; dryRun: DryRun };

/**
 * Moves a received payment into a fresh note only this account knows (web
 * secureClaim, SDK sweepReceivedNote): all of it, zero change. Until it lands
 * the payer could still spend it back.
 */
export async function planSecure(p: { received: PhoneNote; net: MoneyNetwork; owner: Address; engine: SpendEngine; client?: PublicClient; now?: number }): Promise<SecurePlan> {
  const proof = await p.engine.proveSend(poolOf(p.net), 'sweep', spendNoteOf(p.received));
  const now = p.now ?? Date.now();
  const fresh = keepNote(proof.payment, p.net, `swp-${now}`, p.owner, now, p.received.note ? { note: p.received.note } : {});
  const client = p.client ?? clientFor(p.net);
  return { net: p.net, received: p.received, proof, fresh, dryRun: await dryRun(client, p.net.pool, proof.relay, p.owner) };
}

export async function executeSecure(plan: SecurePlan, deps: SpendDeps): Promise<{ hash: Hex }> {
  mustSend();
  if (!plan.dryRun.ok) throw new SpendRefused(plan.dryRun.detail ?? 'Securing it would fail.');
  const relay = deps.relay ?? relayServer;
  const client = deps.client ?? clientFor(plan.net);
  const pending = [{ ...plan.fresh, sweepPending: true }];
  await saveFirst(deps, pending);
  const reply = await postOrUndo(relay, plan.proof.relay, deps, pending);
  await waitLanded(client, reply.hash, 'move');
  await deps.store.update(plan.fresh.id, { sweepPending: false, txHash: reply.hash });
  await markNote(deps.store, plan.received, { status: 'recovered', secured: true });
  return { hash: reply.hash };
}

/**
 * Secures every received payment still waiting (web auto-receive): one at a
 * time, skipping any the vault already shows spent (secured elsewhere, or taken
 * back by the payer). Only with sending on. Returns how many moved.
 */
export async function secureReceived(notes: PhoneNote[], owner: Address, deps: SpendDeps & { engine: SpendEngine }): Promise<number> {
  if (!MONEY_SEND_LIVE) return 0;
  let moved = 0;
  for (const received of notes.filter((n) => needsSecuring(n) && !n.sweepPending)) {
    const net = MONEY_NETWORKS.find((x) => x.chainId === received.chainId && x.pool.toLowerCase() === received.pool.toLowerCase());
    if (!net) continue;
    try {
      if ((await spentOnChain(net, [received])).has(received.id)) continue;
      const plan = await planSecure({ received, net, owner, engine: deps.engine, client: deps.client });
      if (!plan.dryRun.ok) continue;
      await executeSecure(plan, deps);
      moved++;
    } catch {
      // Left for the next pass.
    }
  }
  return moved;
}

// ---------------------------------------------------------------- claiming a link someone sent

export type ClaimState = 'ready' | 'claimed' | 'pending';

export type ClaimInfo = {
  net: MoneyNetwork;
  /** The coin, when the app lists it on that network. */
  token: MoneyToken | null;
  amountWei: bigint;
  note?: string;
  /** The link's payment as a note this phone could secure. */
  received: PhoneNote;
  /** ready: landed and unclaimed. claimed: someone (maybe the sender) already moved it. pending: not in the vault yet. */
  state: ClaimState;
};

/**
 * Reads a pasted claim link and checks it against the vault: which network and
 * coin, how much, and whether it can still be claimed. Read only.
 */
export async function readClaimLink(text: string, owner: Address, engine: SpendEngine, client?: PublicClient, now = Date.now()): Promise<ClaimInfo> {
  if (!engine.readClaim) throw new SpendRefused('Claiming links is not available in this build.');
  let f: EngineAnswer['readClaim'];
  try {
    f = await engine.readClaim(text);
  } catch (e) {
    throw new SpendRefused(e instanceof Error ? e.message : String(e));
  }
  const net = MONEY_NETWORKS.find((n) => n.chainId === f.chainId && n.pool.toLowerCase() === f.pool.toLowerCase());
  if (!net) throw new SpendRefused("This link is for a network the app doesn't have yet. Open it on gloam.trade.");
  const token = [...net.stables, ...net.priced].find((t) => t.address.toLowerCase() === f.asset.toLowerCase()) ?? null;
  const received: PhoneNote = {
    id: `imp-lnk-${f.commitment.toLowerCase()}`,
    chainId: net.chainId,
    pool: net.pool,
    asset: f.asset,
    amountWei: f.amountWei,
    commitment: f.commitment,
    secret: f.secret,
    nullifier: f.nullifier,
    bound: true,
    scheme: 'poseidon',
    from: owner,
    createdAt: now,
    status: 'open',
    source: 'local',
    ...(f.note ? { note: f.note } : {}),
  };
  const c = client ?? clientFor(net);
  const [spent, seen] = await Promise.all([
    spentOnChain(net, [received]),
    c.readContract({ address: net.pool, abi: vaultAbi, functionName: 'commitmentSeen', args: [f.commitment] }).catch(() => null),
  ]);
  const state: ClaimState = spent.has(received.id) ? 'claimed' : seen === false ? 'pending' : 'ready';
  return { net, token, amountWei: BigInt(f.amountWei), ...(f.note ? { note: f.note } : {}), received, state };
}

/** Claims a link: all of it to a fresh note only this account knows (the same move as securing a received payment). */
export async function planClaim(info: ClaimInfo, owner: Address, engine: SpendEngine, client?: PublicClient, now?: number): Promise<SecurePlan> {
  if (info.state === 'claimed') throw new SpendRefused('This link was already claimed.');
  if (info.state === 'pending') throw new SpendRefused("This payment hasn't landed yet. Try again in a minute.");
  return planSecure({ received: info.received, net: info.net, owner, engine, client, now });
}

// ---------------------------------------------------------------- a link this phone sent: claimed yet, and taking it back

export type SentLinkState = 'open' | 'claimed' | 'taken' | 'pending';

export type SentLink = { note: PhoneNote; net: MoneyNetwork; url: string; state: SentLinkState };

/**
 * Where a claim link this phone sent stands: open (landed, nobody claimed it),
 * claimed (someone moved it), taken (this phone took it back), or pending (not
 * landed yet). Read from the vault, read only.
 */
export async function sentLinkState(note: PhoneNote, client?: PublicClient): Promise<SentLink | null> {
  if (!note.link || !note.id.startsWith('pay-')) return null;
  const net = MONEY_NETWORKS.find((n) => n.chainId === note.chainId && n.pool.toLowerCase() === note.pool.toLowerCase());
  if (!net) return null;
  if (note.secured) return { note, net, url: note.link, state: 'taken' };
  const c = client ?? clientFor(net);
  const [spent, seen] = await Promise.all([
    spentOnChain(net, [note]),
    c.readContract({ address: net.pool, abi: vaultAbi, functionName: 'commitmentSeen', args: [note.commitment as Hex] }).catch(() => null),
  ]);
  const state: SentLinkState = spent.has(note.id) ? 'claimed' : seen === false ? 'pending' : 'open';
  return { note, net, url: note.link, state };
}

/** Takes back a link nobody claimed: all of it to a fresh note only this account knows (the same move as claiming it). */
export async function planTakeBack(link: SentLink, owner: Address, engine: SpendEngine, client?: PublicClient, now?: number): Promise<SecurePlan> {
  if (link.state === 'claimed') throw new SpendRefused('Someone already claimed this link.');
  if (link.state === 'taken') throw new SpendRefused('You already took this link back.');
  if (link.state === 'pending') throw new SpendRefused("This link's payment hasn't landed yet. Try again in a minute.");
  return planSecure({ received: link.note, net: link.net, owner, engine, client, now });
}

// ---------------------------------------------------------------- payment requests (web lib/paymentRequest)

/** The short request link for a body: gloam.trade/r#<body>. */
export const requestUrl = (body: string) => `${GLOAM_ORIGIN.replace(/\/+$/, '')}/r#${body}`;

/** Every coin the app lists, with its decimals, so a request's amount reads back exactly. */
export const knownTokens = () => MONEY_NETWORKS.flatMap((n) => [...n.stables, ...n.priced].map((t) => ({ chainId: n.chainId, asset: t.address, decimals: t.decimals })));

/** A request link for this account's Gloam address: the coin on a network, and an amount when one is set. */
export async function makeRequestLink(p: { to: string; net: MoneyNetwork; token: MoneyToken; amount?: string; note?: string }, engine: SpendEngine): Promise<string> {
  if (!engine.requestLink) throw new SpendRefused('Requests are not available in this build.');
  if (!tagPoint(p.to)) throw new SpendRefused('Your private address is still opening.');
  const amount = p.amount && Number(p.amount) > 0 ? p.amount : undefined;
  const { body } = await engine.requestLink({ to: p.to, chainId: p.net.chainId, asset: p.token.address, decimals: p.token.decimals, ...(amount ? { amount } : {}), ...(p.note ? { note: p.note } : {}) });
  return requestUrl(body);
}

export type PaymentRequestInfo = {
  /** The Gloam address to pay. */
  to: string;
  net: MoneyNetwork;
  token: MoneyToken;
  /** The amount asked for, when the request names one. */
  amountWei: bigint | null;
  amount?: string;
  note?: string;
};

/** A pasted request link read back for Send: who, which coin on which network, and how much. */
export async function readRequestLink(text: string, engine: SpendEngine): Promise<PaymentRequestInfo> {
  if (!engine.readRequest) throw new SpendRefused('Requests are not available in this build.');
  let r: EngineAnswer['readRequest'];
  try {
    r = await engine.readRequest(text, knownTokens());
  } catch (e) {
    throw new SpendRefused(e instanceof Error ? e.message : String(e));
  }
  if (!tagPoint(r.to)) throw new SpendRefused('This request asks to be paid to a wallet address. Use Cash out for that.');
  const net = MONEY_NETWORKS.find((n) => n.chainId === r.chainId);
  if (!net) throw new SpendRefused("This request is for a network the app doesn't have yet. Pay it on gloam.trade.");
  const token = [...net.stables, ...net.priced].find((t) => t.address.toLowerCase() === r.asset.toLowerCase());
  if (!token) throw new SpendRefused("This request asks for a coin the app doesn't list. Pay it on gloam.trade.");
  let amountWei: bigint | null = null;
  if (r.amount) {
    try {
      amountWei = parseUnits(r.amount, token.decimals);
    } catch {
      amountWei = null;
    }
  }
  return { to: r.to, net, token, amountWei, ...(r.amount ? { amount: r.amount } : {}), ...(r.note ? { note: r.note } : {}) };
}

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

// ---------------------------------------------------------------- private swaps (web lib/vaultSwapRun, SDK swapIntent)

/**
 * The coins a private swap can go between on a network: the swap router's coins
 * that the phone knows. Empty where swaps are off (Base and Ethereum until their
 * router is switched on, Elysium, BNB Chain).
 */
export async function swapTokensOn(net: MoneyNetwork, engine: Pick<SpendEngine, 'swapAssets'>): Promise<MoneyToken[]> {
  if (!engine.swapAssets) return [];
  const { assets } = await engine.swapAssets(net.chainId);
  const on = new Set(assets.map((a) => a.toLowerCase()));
  return [...net.stables, ...net.priced].filter((t) => on.has(t.address.toLowerCase()));
}

export type SwapQuoteView = {
  id: string;
  amountOut: bigint;
  feeBps: number;
  impactBps: number | null;
  pegBps: number | null;
  warnings: string[];
  routerVersion: 1 | 2 | 3;
  quotedAt: number;
};

/** What swapping `amountWei` gives now, or why it would stop (with what would pass, in the coin's base units). */
export async function quoteSwapOf(
  p: { net: MoneyNetwork; from: MoneyToken; to: MoneyToken; amountWei: bigint },
  engine: Pick<SpendEngine, 'swapQuote'>,
): Promise<{ quote: SwapQuoteView; stop: null } | { quote: null; stop: SwapStop }> {
  if (!engine.swapQuote) throw new SpendRefused('Swaps are not in this build yet.');
  if (p.from.address.toLowerCase() === p.to.address.toLowerCase()) throw new SpendRefused('Pick two different coins.');
  if (p.amountWei <= 0n) throw new SpendRefused('Enter an amount.');
  const q = await engine.swapQuote(poolOf(p.net), p.from.address, p.to.address, p.amountWei);
  if ('stop' in q && !('id' in q)) return { quote: null, stop: q.stop };
  if (!('id' in q)) throw new SpendRefused('Could not get a price right now. Try again.');
  if (q.stop) return { quote: null, stop: q.stop };
  return {
    quote: {
      id: q.id,
      amountOut: BigInt(q.amountOut),
      feeBps: q.feeBps,
      impactBps: q.impactBps,
      pegBps: q.pegBps,
      warnings: q.warnings,
      routerVersion: q.routerVersion,
      quotedAt: q.quotedAt,
    },
    stop: null,
  };
}

export type SwapPlan = {
  net: MoneyNetwork;
  from: MoneyToken;
  to: MoneyToken;
  amountWei: bigint;
  quote: SwapQuoteView;
  /** The note it spends. */
  spends: PhoneNote;
  /**
   * "whole": the note is exactly the amount, so the swap is proved now.
   * "split": the amount is set aside first as its own note (a private send to
   * this account, as a partial cash out does), and the swap of that piece is
   * proved once it lands.
   */
  mode: 'whole' | 'split';
  swap: EngineAnswer['proveSwap'] | null;
  split: { proof: EngineAnswer['proveSend']; piece: PhoneNote; change: PhoneNote | null } | null;
  owner: Address;
  dryRun: DryRun;
};

/** The router's swap call, run as it is now (eth_call): the proofs are the authorization, so any sender gives the same answer. */
async function dryRunSwap(client: PublicClient, swap: EngineAnswer['proveSwap'], from: Address): Promise<DryRun> {
  try {
    await client.call({ account: from, to: swap.wallet.to, data: swap.wallet.data });
    return { ok: true, detail: null };
  } catch (e) {
    return { ok: false, detail: (e instanceof Error ? e.message : String(e)).split('\n')[0] };
  }
}

export async function planSwap(p: {
  notes: PhoneNote[];
  net: MoneyNetwork;
  from: MoneyToken;
  to: MoneyToken;
  amountWei: bigint;
  quote: SwapQuoteView;
  owner: Address;
  engine: SpendEngine;
  client?: PublicClient;
  spent?: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>>;
  now?: number;
}): Promise<SwapPlan> {
  if (!p.engine.proveSwap) throw new SpendRefused('Swaps are not in this build yet.');
  const spends = await pickNote(p.notes, p.net, p.from, p.amountWei, p.spent);
  const client = p.client ?? clientFor(p.net);
  const now = p.now ?? Date.now();
  const base = { net: p.net, from: p.from, to: p.to, amountWei: p.amountWei, quote: p.quote, spends, owner: p.owner };
  // A note that backed a proof of funds moves first (the split path with no change): its nullifier is in that proof.
  if (BigInt(spends.amountWei) === p.amountWei && !spends.fundsProofAt) {
    const swap = await p.engine.proveSwap(poolOf(p.net), spendNoteOf(spends), p.to.address, p.quote.id);
    return { ...base, mode: 'whole', swap, split: null, dryRun: await dryRunSwap(client, swap, p.owner) };
  }
  const proof = await p.engine.proveSend(poolOf(p.net), 'self', spendNoteOf(spends), { amountPayWei: p.amountWei });
  const piece = keepNote(proof.payment, p.net, `cut-${now}`, p.owner, now);
  const change = BigInt(proof.change.amountWei) > 0n ? keepNote(proof.change, p.net, `chg-${now}`, p.owner, now) : null;
  return { ...base, mode: 'split', swap: null, split: { proof, piece, change }, dryRun: await dryRun(client, p.net.pool, proof.relay, p.owner) };
}

/** The phone's record of a swap that landed: history only, no secret, never counted. */
export function swapRecord(plan: Pick<SwapPlan, 'net' | 'from' | 'to' | 'amountWei'>, landed: { amountWei: string; refunded: boolean }, hash: Hex, now = Date.now()): PhoneNote {
  return {
    id: `swap-${now}`,
    chainId: plan.net.chainId,
    pool: plan.net.pool,
    asset: plan.from.address,
    amountWei: plan.amountWei.toString(),
    commitment: hash,
    secret: '0x',
    createdAt: now,
    status: 'recovered',
    source: 'local',
    txHash: hash,
    swapped: { fromAsset: plan.from.address, fromWei: plan.amountWei.toString(), toAsset: plan.to.address, toWei: landed.amountWei, ...(landed.refunded ? { refunded: true } : {}) },
  };
}

export type SwapResult = { hash: Hex; refunded: boolean; amountOutWei: bigint };

/**
 * Sends a planned swap, the web's way (lib/vaultSwapRun):
 *  1. a split first when the note is larger than the amount (saved, sent, landed);
 *  2. the new note and the refund note saved before anything is sent, out of the
 *     balance until one lands, the refund note carrying what finishing a refund
 *     needs, so this phone or gloam.trade can put the money back if someone sends
 *     the note's unshield on its own;
 *  3. the swap through the Gloam relay only, never the wallet;
 *  4. which note landed is read from the vault. A swap that reverted made its
 *     proofs public, so its note moves to a fresh note right away.
 * The saved notes stay however the send ends: a refusal leaves them pending and
 * uncounted, which is never wrong, since only a landed one ever counts.
 */
export async function executeSwap(plan: SwapPlan, deps: SpendDeps): Promise<SwapResult> {
  mustSend();
  if (!plan.dryRun.ok) throw new SpendRefused(plan.dryRun.detail ?? 'The swap would fail.');
  const relay = deps.relay ?? relayServer;
  const client = deps.client ?? clientFor(plan.net);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let swap = plan.swap;
  let spent: PhoneNote = plan.spends;
  if (plan.split) {
    const { proof, piece, change } = plan.split;
    const pending = [{ ...piece, sweepPending: true }, ...(change ? [{ ...change, sweepPending: true }] : [])];
    await saveFirst(deps, pending);
    const reply = await postOrUndo(relay, proof.relay, deps, pending);
    await waitLanded(client, reply.hash, 'split');
    await markNote(deps.store, plan.spends, { status: 'recovered' });
    if (change) await deps.store.update(change.id, { sweepPending: false, txHash: reply.hash });
    await deps.store.update(piece.id, { sweepPending: false, txHash: reply.hash });
    const engine = deps.engine;
    if (!engine?.proveSwap) throw new SpendRefused('The amount is set aside privately. Swap it from your balance.');
    for (let i = 0; i < 8 && !(await engine.leafOf(poolOf(plan.net), piece.commitment)).found; i++) await sleep(2_000);
    swap = await engine.proveSwap(poolOf(plan.net), spendNoteOf(piece), plan.to.address, plan.quote.id);
    spent = piece;
  }
  if (!swap) throw new SpendRefused('The swap has no proof.');
  const now = Date.now();
  const from = { id: spent.id, nullifier: swap.nullifier };
  const outNote = keepNote(swap.out, plan.net, `sw-${now}`, plan.owner, now, { sweptFrom: from, sweepPending: true });
  const refundNote = keepNote(swap.refund, plan.net, `swr-${now}`, plan.owner, now, { sweptFrom: from, sweepPending: true, vaultSwap: swap.info, swapRecovery: swap.recovery });
  await saveFirst(deps, [outNote, refundNote]);
  // However this ends, both notes stay pending until one lands; a swap that shows nothing for an hour has its note moved (finishHeldRefunds).
  const reply = await relay.post(swap.relay);
  // The record carries the swap's hash (SDK recordSent), so a later pass reads a revert as one, not as a swap still waiting.
  if (swap.recovery != null) await deps.store.update(refundNote.id, { swapRecovery: withSent(swap.recovery, reply.hash, Date.now()) }).catch(() => undefined);
  const receipt = await client.waitForTransactionReceipt({ hash: reply.hash, timeout: 180_000 });
  if (receipt.status !== 'success') {
    // Someone sent the note's unshield alone and the vault won't take the refund yet: the money waits at the escrow.
    if ((await spentOnChain(plan.net, [spent]).catch(() => new Set<string>())).has(spent.id)) {
      await markNote(deps.store, spent, { status: 'recovered' });
      await deps.store.update(refundNote.id, { refundHeld: 'blocked' });
      throw new SpendRefused("The swap didn't go through. Your money is held for you and comes back to your balance on its own.");
    }
    // Its proofs are on chain now: move the note before anyone sends its unshield alone.
    await retireNote(spent, plan, deps).catch(() => undefined);
    throw new SpendRefused('The swap reverted on the network, so nothing was swapped. Your money is safe.');
  }
  const seen = (c: string) => client.readContract({ address: plan.net.pool, abi: vaultAbi, functionName: 'commitmentSeen', args: [c as Hex] }).catch(() => false);
  const [outSeen, refundSeen] = await Promise.all([seen(outNote.commitment), seen(refundNote.commitment)]);
  await markNote(deps.store, spent, { status: 'recovered', txHash: reply.hash });
  // Neither shows yet: both stay pending, and the next refresh counts whichever landed.
  if (!outSeen && !refundSeen) return { hash: reply.hash, refunded: false, amountOutWei: BigInt(swap.amountOut) };
  const refunded = !outSeen;
  const landed = refunded ? refundNote : outNote;
  const unused = refunded ? outNote : refundNote;
  await deps.store.update(landed.id, { sweepPending: false, txHash: reply.hash });
  await deps.store.update(unused.id, { status: 'recovered', sweepPending: false });
  await deps.store.add([swapRecord(plan, { amountWei: landed.amountWei, refunded }, reply.hash)]).catch(() => 0);
  return { hash: reply.hash, refunded, amountOutWei: BigInt(landed.amountWei) };
}

/**
 * Moves a note whose swap proofs went public to a fresh note only this account
 * knows (web claimSweep moveRevertedNotes). True only when this move landed: a
 * note already spent may have been spent by the swap itself, landing late.
 */
async function retireNote(note: PhoneNote, plan: Pick<SwapPlan, 'net' | 'owner'>, deps: SpendDeps): Promise<boolean> {
  if (!deps.engine) return false;
  if ((await spentOnChain(plan.net, [note])).has(note.id)) return false;
  const secure = await planSecure({ received: note, net: plan.net, owner: plan.owner, engine: deps.engine, client: deps.client });
  if (!secure.dryRun.ok) return false;
  await executeSecure(secure, deps);
  return true;
}

/** The SDK recovery record with the swap's transaction in it (SDK recordSent: info.sent). Anything else comes back as it was. */
export function withSent(recovery: unknown, hash: string, at: number): unknown {
  if (!recovery || typeof recovery !== 'object') return recovery;
  const r = recovery as { info?: unknown };
  if (!r.info || typeof r.info !== 'object') return recovery;
  return { ...r, info: { ...(r.info as object), sent: { hash, at } } };
}

// ---------------------------------------------------------------- a swap's refund, finished from the phone (web claimSweep finishHeldRefund)

/** How long a swap may show nothing before its note is moved, ending its proofs (web claimSweep SWAP_UNSEEN_MS). */
export const SWAP_UNSEEN_MS = 60 * 60 * 1000;

/** A swap's refund note this phone made, still waiting to land: it keeps the SDK's recovery record. */
export const heldRefund = (n: PhoneNote) => n.id.startsWith('swr-') && n.sweepPending === true && n.status !== 'recovered' && n.swapRecovery != null;

const netOfNote = (n: PhoneNote, nets: MoneyNetwork[] = MONEY_NETWORKS) => nets.find((x) => x.chainId === n.chainId && x.pool.toLowerCase() === n.pool.toLowerCase());

/**
 * Finishes the swaps whose money waits at their escrow (someone sent the note's
 * unshield alone): the same router call puts it back as the refund note, through
 * the relay. A refund the vault has no room for is marked held and tried again on
 * the next pass; a swap that landed after all retires its refund note. Only with
 * sending on. Returns how many came back.
 */
export async function finishHeldRefunds(notes: PhoneNote[], deps: SpendDeps & { engine: SpendEngine; networks?: MoneyNetwork[] }): Promise<number> {
  const { engine } = deps;
  if (!MONEY_SEND_LIVE || !engine.swapOutcome || !engine.proveSwapRefund) return 0;
  const relay = deps.relay ?? relayServer;
  let back = 0;
  for (const refund of notes.filter(heldRefund)) {
    const net = netOfNote(refund, deps.networks);
    if (!net) continue;
    try {
      const out = await engine.swapOutcome(refund.swapRecovery, net.rpc);
      // The swap landed, or its escrow was emptied another way: this refund note never will.
      if (out.state === 'swapped' || out.state === 'closed') {
        await markNote(deps.store, refund, { status: 'recovered', sweepPending: false, refundHeld: undefined });
        continue;
      }
      // Never went, reverted or ran out of time, with the note unspent: its proofs could still land later, so after an
      // hour (at once once it reverted) the note moves to a fresh one, which ends them, and both swap notes retire.
      if (out.state === 'pending' || out.state === 'reverted' || out.state === 'expired') {
        if (out.state === 'pending' && Date.now() - refund.createdAt < SWAP_UNSEEN_MS) continue;
        const from = notes.find((n) => n.id === refund.sweptFrom?.id);
        if (!from || !refund.from) continue;
        // Only this move ends the swap's proofs for sure; a note found spent may be the swap landing late, read again next pass.
        if (!(await retireNote(from, { net, owner: refund.from as Address }, deps))) continue;
        for (const n of notes) if ((n.id.startsWith('sw-') || n.id.startsWith('swr-')) && n.sweptFrom?.nullifier === refund.sweptFrom?.nullifier) await markNote(deps.store, n, { status: 'recovered', sweepPending: false, refundHeld: undefined });
        continue;
      }
      // exit_ready (the money waits at the escrow but less than the refund note): its way back is the v3 router's exit, not here yet.
      if (out.state !== 'refund_ready') continue;
      const call = await engine.proveSwapRefund(poolOf(net), refund.swapRecovery);
      if ('stop' in call) {
        if (call.stop.code === 'refund_wont_fit') await markNote(deps.store, refund, { refundHeld: 'blocked' });
        continue;
      }
      await markNote(deps.store, refund, { refundHeld: 'returning' });
      const reply = await relay.post(call.relay);
      const client = deps.client ?? clientFor(net);
      await waitLanded(client, reply.hash, 'refund');
      await markNote(deps.store, refund, { sweepPending: false, refundHeld: undefined, txHash: reply.hash });
      for (const n of notes) if (n.id.startsWith('sw-') && n.sweptFrom?.nullifier === refund.sweptFrom?.nullifier) await markNote(deps.store, n, { status: 'recovered', sweepPending: false });
      const info = refund.vaultSwap;
      const tokens = [...net.stables, ...net.priced];
      const from = tokens.find((t) => t.address.toLowerCase() === refund.asset.toLowerCase());
      const to = info ? tokens.find((t) => t.address.toLowerCase() === info.out.asset.toLowerCase()) : undefined;
      if (info && from && to) await deps.store.add([swapRecord({ net, from, to, amountWei: BigInt(info.amountIn) }, { amountWei: refund.amountWei, refunded: true }, reply.hash)]).catch(() => 0);
      back++;
    } catch {
      // Left for the next pass.
    }
  }
  return back;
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
