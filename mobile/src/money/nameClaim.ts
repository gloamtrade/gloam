/**
 * Claiming a Gloam @name from the private balance, the web's way (lib/nameClaim,
 * lib/nameClaimRun): one GLOAM note in the Robinhood Chain vault pays the names
 * registry through the registrar, in one relayed transaction, so no public wallet
 * pays and nobody can see which wallet bought the name. The holder (who may
 * re-point or hand on the name) stays public, as on any name.
 *
 *  1. Quote: the name is free for this account, not blocked, and its price for the
 *     years asked; the note it takes is the price plus the vault's cash-out fee.
 *  2. Plan: a GLOAM note of exactly that (a larger one is split first, at send time),
 *     the claim proved in the money engine (the unshield to the claim's escrow and
 *     the refund note), and the registrar's call dry-run.
 *  3. Send: the price read again (a change stops it), the refund note saved and
 *     backed up first with what finishing a refund needs, then the relay.
 *  4. A refund (someone sent the note's unshield alone) comes back on a later pass,
 *     as a swap's does; a claim that shows nothing for an hour has its note moved.
 */
import type { Address, Hex, PublicClient } from 'viem';

import { MONEY_SEND_LIVE } from '@/data/flags';

import { MONEY_NETWORKS, type MoneyNetwork, type MoneyToken } from './config';
import { clientFor, vaultAbi } from './deposit';
import { NAMES_ADDRESS, isBlockedName, tagPoint } from './names';
import type { EngineAnswer, NameClaimFields, PoolRef, SpendNote } from './prover/types';
import {
  SWAP_UNSEEN_MS,
  SpendRefused,
  cashOutFeeOf,
  dryRun as dryRunRelay,
  executeSecure,
  pickNote,
  planSecure,
  poolOf,
  readFeeBps,
  relayServer,
  saveFirst,
  spendNoteOf,
  type DryRun,
  type SpendDeps,
  type SpendEngine,
} from './spend';
import { spentOnChain } from './balance';
import type { PhoneNote } from './vault/seal';

/** The registrar on Robinhood Chain mainnet (web lib/nameClaim NAMES_REGISTRAR_ADDRESS). */
export const NAMES_REGISTRAR: Address = '0x2B28b693EA3A880085fe582E55B7f0EEC86d3EDB';
export const NAME_CLAIM_CHAIN_ID = 4663;

const namesAbi = [
  {
    type: 'function',
    name: 'available',
    stateMutability: 'view',
    inputs: [
      { name: 'name', type: 'string' },
      { name: 'account', type: 'address' },
    ],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'priceOf',
    stateMutability: 'view',
    inputs: [
      { name: 'name', type: 'string' },
      { name: 'years_', type: 'uint256' },
    ],
    outputs: [{ type: 'uint256' }],
  },
] as const;

const isSpentAbi = [{ type: 'function', name: 'isSpent', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bool' }] }] as const;
const balanceOfAbi = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] }] as const;

export type NameEngine = SpendEngine & {
  proveNameClaim?: (pool: PoolRef, note: SpendNote, claim: NameClaimFields) => Promise<EngineAnswer['proveNameClaim']>;
  proveNameRefund?: (pool: PoolRef, claim: NameClaimFields, nullifier: string, amountWei: string, refund: SpendNote) => Promise<EngineAnswer['proveNameRefund']>;
};

/** The network names live on, and GLOAM there. */
export function nameNetwork(nets: MoneyNetwork[] = MONEY_NETWORKS): { net: MoneyNetwork; gloam: MoneyToken } {
  const net = nets.find((n) => n.chainId === NAME_CLAIM_CHAIN_ID);
  const gloam = net?.priced.find((t) => t.symbol === 'GLOAM');
  if (!net || !gloam) throw new SpendRefused("Names aren't in this build yet.");
  return { net, gloam };
}

/** The smallest note whose amount after the vault's cash-out fee covers `price` (web noteForPrice). */
export function noteForPrice(price: bigint, feeBps: number): bigint {
  if (price <= 0n) return 0n;
  const bps = BigInt(feeBps);
  let a = (price * 10_000n + (10_000n - bps) - 1n) / (10_000n - bps);
  while (a - cashOutFeeOf(a, feeBps) < price) a++;
  while (a > 1n && a - 1n - cashOutFeeOf(a - 1n, feeBps) >= price) a--;
  return a;
}

/** Names are 3 to 20 lowercase letters, digits or underscores (the registry's rule). */
export function cleanName(input: string): string {
  return input.trim().replace(/^@/, '').toLowerCase();
}

export type NameQuote = { name: string; years: number; price: bigint; feeBps: number; noteWei: bigint };

/** Whether `name` can be this account's, and what it takes: refused with words fit to show otherwise. */
export async function quoteName(input: string, years: number, holder: Address, client: PublicClient = clientFor(nameNetwork().net)): Promise<NameQuote> {
  const name = cleanName(input);
  if (!/^[a-z0-9_]{3,20}$/.test(name)) throw new SpendRefused('3 to 20 letters, numbers or underscores.');
  if (isBlockedName(name)) throw new SpendRefused("That name can't be claimed.");
  if (!Number.isInteger(years) || years < 1 || years > 10) throw new SpendRefused('Between 1 and 10 years.');
  const { net } = nameNetwork();
  let available: boolean;
  let price: bigint;
  let feeBps: number;
  try {
    [available, price, feeBps] = await Promise.all([
      client.readContract({ address: NAMES_ADDRESS, abi: namesAbi, functionName: 'available', args: [name, holder] }),
      client.readContract({ address: NAMES_ADDRESS, abi: namesAbi, functionName: 'priceOf', args: [name, BigInt(years)] }),
      readFeeBps(client, net.pool),
    ]);
  } catch {
    throw new SpendRefused("Couldn't check that name right now. Try again.");
  }
  if (!available) throw new SpendRefused(`@${name} is taken.`);
  return { name, years, price, feeBps, noteWei: noteForPrice(price, feeBps) };
}

export type NamePlan = {
  net: MoneyNetwork;
  gloam: MoneyToken;
  quote: NameQuote;
  claim: NameClaimFields;
  spends: PhoneNote;
  mode: 'whole' | 'split';
  proof: EngineAnswer['proveNameClaim'] | null;
  split: { proof: EngineAnswer['proveSend']; piece: PhoneNote; change: PhoneNote | null } | null;
  owner: Address;
  dryRun: DryRun;
};

/** The phone keeps a note the way the web does (LocalNote): see spend.ts keepNote. */
function kept(made: { secret: Hex; commitment: Hex; nullifier: Hex; amountWei: string; asset: Hex }, net: MoneyNetwork, id: string, owner: Address, now: number, extra: Partial<PhoneNote> = {}): PhoneNote {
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

async function dryRunCall(client: PublicClient, to: Address, data: Hex, from: Address): Promise<DryRun> {
  try {
    await client.call({ account: from, to, data });
    return { ok: true, detail: null };
  } catch (e) {
    return { ok: false, detail: (e instanceof Error ? e.message : String(e)).split('\n')[0] };
  }
}

export async function planNameClaim(p: {
  notes: PhoneNote[];
  quote: NameQuote;
  /** This account's Gloam address: the name pays it. */
  tag: string;
  owner: Address;
  engine: NameEngine;
  nets?: MoneyNetwork[];
  client?: PublicClient;
  spent?: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>>;
  now?: number;
}): Promise<NamePlan> {
  if (!p.engine.proveNameClaim) throw new SpendRefused("Names aren't in this build yet.");
  const point = tagPoint(p.tag);
  if (!point) throw new SpendRefused("Your Gloam address didn't read right. Refresh and try again.");
  const { net, gloam } = nameNetwork(p.nets);
  const claim: NameClaimFields = { registrar: NAMES_REGISTRAR, name: p.quote.name, keyX: point.x, keyY: point.y, holder: p.owner, years: p.quote.years };
  let spends: PhoneNote;
  try {
    spends = await pickNote(p.notes, net, gloam, p.quote.noteWei, p.spent);
  } catch {
    throw new SpendRefused('No single private GLOAM balance covers this name yet. Swap into GLOAM privately, then try again.');
  }
  const client = p.client ?? clientFor(net);
  const now = p.now ?? Date.now();
  const base = { net, gloam, quote: p.quote, claim, spends, owner: p.owner };
  // A note that backed a proof of funds moves first (the split path with no change): its nullifier is in that proof.
  if (BigInt(spends.amountWei) === p.quote.noteWei && !spends.fundsProofAt) {
    const proof = await p.engine.proveNameClaim(poolOf(net), spendNoteOf(spends), claim);
    return { ...base, mode: 'whole', proof, split: null, dryRun: await dryRunCall(client, proof.wallet.to, proof.wallet.data, p.owner) };
  }
  const proof = await p.engine.proveSend(poolOf(net), 'self', spendNoteOf(spends), { amountPayWei: p.quote.noteWei });
  const piece = kept(proof.payment, net, `cut-${now}`, p.owner, now);
  const change = BigInt(proof.change.amountWei) > 0n ? kept(proof.change, net, `chg-${now}`, p.owner, now) : null;
  return { ...base, mode: 'split', proof: null, split: { proof, piece, change }, dryRun: await dryRunRelay(client, net.pool, proof.relay, p.owner) };
}

/** On a name claim's refund note (nmr- ids): the claim it was made for (web NameClaimRefundInfo), plus its escrow. */
export type NameRefundInfo = {
  registrar: Address;
  amount: string;
  name: string;
  keyX: Hex;
  keyY: Hex;
  holder: Address;
  years: string;
  escrow?: Address;
};

/** The phone's record of a name it claimed: history only, no secret, never counted. */
export function nameRecord(plan: Pick<NamePlan, 'net' | 'gloam' | 'quote'>, amountWei: bigint, hash: Hex, now = Date.now()): PhoneNote {
  return {
    id: `name-${now}`,
    chainId: plan.net.chainId,
    pool: plan.net.pool,
    asset: plan.gloam.address,
    amountWei: amountWei.toString(),
    commitment: hash,
    secret: '0x',
    createdAt: now,
    status: 'recovered',
    source: 'local',
    txHash: hash,
    claimedName: plan.quote.name,
  };
}

export type NameResult = { hash: Hex; refunded: boolean };

async function waitLanded(client: PublicClient, hash: Hex) {
  return client.waitForTransactionReceipt({ hash, timeout: 180_000 });
}

/** Moves a note whose claim proofs went public to a fresh note only this account knows (web moveRevertedNotes). */
async function retire(note: PhoneNote, net: MoneyNetwork, owner: Address, deps: SpendDeps & { engine: SpendEngine }) {
  if ((await spentOnChain(net, [note])).has(note.id)) return;
  const secure = await planSecure({ received: note, net, owner, engine: deps.engine, client: deps.client });
  if (secure.dryRun.ok) await executeSecure(secure, deps);
}

export async function executeNameClaim(plan: NamePlan, deps: SpendDeps & { engine: NameEngine }): Promise<NameResult> {
  if (!MONEY_SEND_LIVE) throw new SpendRefused('Sending is switched off in this build. Everything up to the send was checked.');
  if (!plan.dryRun.ok) throw new SpendRefused(plan.dryRun.detail ?? 'The claim would fail.');
  const relay = deps.relay ?? relayServer;
  const client = deps.client ?? clientFor(plan.net);
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let proof = plan.proof;
  let spent = plan.spends;
  if (plan.split) {
    const { proof: split, piece, change } = plan.split;
    const pending = [{ ...piece, sweepPending: true }, ...(change ? [{ ...change, sweepPending: true }] : [])];
    await saveFirst(deps, pending);
    const reply = await relay.post(split.relay);
    const r = await waitLanded(client, reply.hash);
    if (r.status !== 'success') {
      for (const n of pending) await deps.store.remove(n.id).catch(() => undefined);
      throw new SpendRefused('Setting the amount aside reverted on the network. Nothing moved.');
    }
    await deps.store.update(plan.spends.id, { status: 'recovered' });
    if (change) await deps.store.update(change.id, { sweepPending: false, txHash: reply.hash });
    await deps.store.update(piece.id, { sweepPending: false, txHash: reply.hash });
    if (!deps.engine.proveNameClaim) throw new SpendRefused('The amount is set aside privately. Claim the name from Settings.');
    for (let i = 0; i < 8 && !(await deps.engine.leafOf(poolOf(plan.net), piece.commitment)).found; i++) await sleep(2_000);
    proof = await deps.engine.proveNameClaim(poolOf(plan.net), spendNoteOf(piece), plan.claim);
    spent = piece;
  }
  if (!proof) throw new SpendRefused('The claim has no proof.');
  // The price again: the claim pays exactly what the registry asks when it lands.
  const again = await quoteName(plan.quote.name, plan.quote.years, plan.owner, client).catch((e: Error) => e);
  if (again instanceof Error) throw again;
  if (again.price !== plan.quote.price || BigInt(spent.amountWei) < again.noteWei) throw new SpendRefused('The price of this name just changed. Check it and try again.');
  const now = Date.now();
  const info: NameRefundInfo = {
    registrar: plan.claim.registrar as Address,
    amount: spent.amountWei,
    name: plan.claim.name,
    keyX: plan.claim.keyX as Hex,
    keyY: plan.claim.keyY as Hex,
    holder: plan.claim.holder as Address,
    years: String(plan.claim.years),
    escrow: proof.escrow,
  };
  const refundNote = kept(proof.refund, plan.net, `nmr-${now}`, plan.owner, now, { sweptFrom: { id: spent.id, nullifier: proof.nullifier }, sweepPending: true, nameClaim: info });
  await saveFirst(deps, [refundNote]);
  const reply = await relay.post(proof.relay);
  const receipt = await waitLanded(client, reply.hash);
  if (receipt.status !== 'success') {
    if ((await spentOnChain(plan.net, [spent]).catch(() => new Set<string>())).has(spent.id)) {
      await deps.store.update(spent.id, { status: 'recovered' });
      await deps.store.update(refundNote.id, { refundHeld: 'blocked' });
      throw new SpendRefused("The claim didn't go through. Your money is held for you and comes back to your balance on its own, less 1% in fees.");
    }
    await retire(spent, plan.net, plan.owner, deps).catch(() => undefined);
    throw new SpendRefused("The claim didn't go through, so nothing was paid. Your money is safe.");
  }
  await deps.store.update(spent.id, { status: 'recovered', txHash: reply.hash });
  const refunded = await client.readContract({ address: plan.net.pool, abi: vaultAbi, functionName: 'commitmentSeen', args: [refundNote.commitment as Hex] }).catch(() => false);
  if (refunded) {
    await deps.store.update(refundNote.id, { sweepPending: false, txHash: reply.hash });
    return { hash: reply.hash, refunded: true };
  }
  await deps.store.update(refundNote.id, { status: 'recovered', sweepPending: false });
  await deps.store.add([nameRecord(plan, BigInt(spent.amountWei), reply.hash)]).catch(() => 0);
  return { hash: reply.hash, refunded: false };
}

/** A name claim's refund note this phone made, still waiting to land. */
export const heldNameRefund = (n: PhoneNote) => n.id.startsWith('nmr-') && n.sweepPending === true && n.status !== 'recovered' && n.nameClaim != null;

/**
 * Finishes name claims whose money waits at their escrow (someone sent the note's
 * unshield alone): the same claim, sent again, puts it back as the refund note. A
 * claim that shows nothing for an hour has its note moved, ending its proofs, and a
 * claim that landed retires its refund note. Only with sending on.
 */
export async function finishNameRefunds(notes: PhoneNote[], deps: SpendDeps & { engine: NameEngine; networks?: MoneyNetwork[] }): Promise<number> {
  const { engine } = deps;
  if (!MONEY_SEND_LIVE || !engine.proveNameRefund) return 0;
  const relay = deps.relay ?? relayServer;
  let back = 0;
  for (const refund of notes.filter(heldNameRefund)) {
    const info = refund.nameClaim!;
    const net = (deps.networks ?? MONEY_NETWORKS).find((x) => x.chainId === refund.chainId && x.pool.toLowerCase() === refund.pool.toLowerCase());
    const nullifier = refund.sweptFrom?.nullifier;
    if (!net || !nullifier || !info.escrow) continue;
    const client = deps.client ?? clientFor(net);
    try {
      const [isSpent, held] = await Promise.all([
        client.readContract({ address: net.pool, abi: isSpentAbi, functionName: 'isSpent', args: [nullifier as Hex] }),
        client.readContract({ address: refund.asset as Address, abi: balanceOfAbi, functionName: 'balanceOf', args: [info.escrow] }),
      ]);
      if (!isSpent) {
        if (Date.now() - refund.createdAt < SWAP_UNSEEN_MS) continue;
        const from = notes.find((n) => n.id === refund.sweptFrom?.id);
        if (!from || !refund.from) continue;
        await retire(from, net, refund.from as Address, deps);
        if ((await spentOnChain(net, [from])).has(from.id)) await deps.store.update(refund.id, { status: 'recovered', sweepPending: false, refundHeld: undefined });
        continue;
      }
      // Spent and nothing waiting: the claim landed (or ran another way). This refund note never will.
      if (held < BigInt(refund.amountWei)) {
        await deps.store.update(refund.id, { status: 'recovered', sweepPending: false, refundHeld: undefined });
        continue;
      }
      const claim: NameClaimFields = { registrar: info.registrar, name: info.name, keyX: info.keyX, keyY: info.keyY, holder: info.holder, years: Number(info.years) };
      const call = await engine.proveNameRefund(poolOf(net), claim, nullifier, info.amount, spendNoteOf(refund));
      const dry = await dryRunCall(client, call.wallet.to, call.wallet.data, (refund.from ?? info.holder) as Address);
      if (!dry.ok) {
        await deps.store.update(refund.id, { refundHeld: 'blocked' });
        continue;
      }
      await deps.store.update(refund.id, { refundHeld: 'returning' });
      const reply = await relay.post(call.relay);
      const r = await waitLanded(client, reply.hash);
      if (r.status !== 'success') continue;
      await deps.store.update(refund.id, { sweepPending: false, refundHeld: undefined, txHash: reply.hash });
      back++;
    } catch {
      // Left for the next pass.
    }
  }
  return back;
}
