/**
 * Private swaps from the phone, the web's way (lib/vaultSwapRun, SDK swapIntent):
 * the coins and a quote, a plan (a split first when the note is larger than the
 * amount), the swap through the Gloam relay only, and the pass that brings a
 * swap's money back from its escrow when someone sent the note's unshield alone
 * (web claimSweep finishHeldRefund). Built on spend.ts: the same notes, relay,
 * save-first rule and engine.
 */
import type { Address, Hex, PublicClient } from 'viem';

import { MONEY_SEND_LIVE } from '@/data/flags';

import { spentOnChain } from './balance';
import { MONEY_NETWORKS, type MoneyNetwork, type MoneyToken } from './config';
import { clientFor, vaultAbi } from './deposit';
import type { EngineAnswer, SwapStop } from './prover/types';
import {
  SpendRefused,
  dryRun,
  keepNote,
  mustSend,
  pickNote,
  poolOf,
  postOrUndo,
  relayServer,
  retireNote,
  saveFirst,
  spendNoteOf,
  waitLanded,
  type DryRun,
  type SpendDeps,
  type SpendEngine,
} from './spend';
import { markNote } from './vault/notes';
import type { PhoneNote } from './vault/seal';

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
    const added = await saveFirst(deps, pending);
    const reply = await postOrUndo(relay, proof.relay, deps, added);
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
    await retireNote(spent, plan.net, plan.owner, deps).catch(() => undefined);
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
        if (!(await retireNote(from, net, refund.from as Address, deps))) continue;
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
