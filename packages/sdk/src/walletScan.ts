/**
 * Wallet notes, the finding side: rebuild a private balance from the chain with
 * nothing but the wallet's keys (walletNotes).
 *
 * A note's amount is hidden once it is made by a private send, so a secret alone
 * does not find it: the scan has to learn each amount from something public, and
 * checks every amount it learns against the note's commitment before it counts.
 *
 *   deposits   Shielded events show the amount and asset. Deposit secrets are
 *              tried by index on the deposits the given addresses made (the
 *              wallet by default), stopping `depositGap` indices past the last
 *              one used, like an HD wallet's gap limit.
 *   received   Payments sealed to the derived Gloam addresses, read off the
 *              payment-message board (receive keys tried up to `receiveGap`
 *              past the last one used).
 *   spends     A found note's nullifier names its spend. A private send's two
 *              outputs come from (that nullifier, k), so their secrets are
 *              known and their nullifiers too, amount or not. Their amounts:
 *               - the change, from the IV of the payment's ticket on the board
 *                 (changeMemoIv), when the payment went to a Gloam address
 *               - an output later cashed out, from its Unshielded event
 *               - the parent's amount less the other output, or all of it
 *                 (a sweep, a move), or nothing (no change)
 *               - both outputs known: the parent's amount is their sum
 *              A swap's refund and output notes (k 2 and 3) are shielded back
 *              with their amounts public.
 *
 * What a scan can't read is listed in `unread`: the change of a payment sent as
 * a claim link (no ticket on the board), or of a note spent on a device without
 * wallet notes. The device's own notes and the backup still hold those.
 *
 * Pure apart from readWalletScanEvents, which reads the logs: scanWalletNotes
 * takes them as data, so a test or a server can feed it any chain.
 */

import { decodeEventLog, parseAbi, toEventSelector, type Address, type Hex, type Log, type PublicClient } from "viem";
import { noteCommitmentPoseidon, noteNullifierPoseidon } from "./note.js";
import { fieldToHex, getPoseidon, hexToField } from "./poseidon.js";
import { decodeNotePackage, openSealedTicket, sealedTicketIv } from "./receiveTag.js";
import { readPayMemos, type PayMemoBoard } from "./incoming.js";
import { readAllPoolLogs } from "./sync.js";
import { changeFromMemoIv, type WalletNoteKeys } from "./walletNotes.js";

/** Deposit indices tried past the last one used. */
export const WALLET_DEPOSIT_GAP = 20;
/** Receive keys tried past the last one used. */
export const WALLET_RECEIVE_GAP = 3;

export interface ShieldEvent {
  commitment: Hex;
  asset: Address;
  amount: bigint;
  leafIndex: number;
  from: Address;
  tx?: Hex;
  block?: bigint;
  logIndex?: number;
}
export interface TransferEvent {
  nullifier: Hex;
  commitments: readonly [Hex, Hex];
  tx?: Hex;
  block?: bigint;
  logIndex?: number;
}
export interface UnshieldEvent {
  nullifier: Hex;
  asset: Address;
  to: Address;
  amount: bigint;
  tx?: Hex;
  block?: bigint;
  logIndex?: number;
}
export interface MemoEvent {
  commitment: Hex;
  /** The message as text (a sealed gloam2t. code). */
  memo: string;
  tx?: Hex | null;
  block?: bigint | null;
}
export interface WalletScanEvents {
  shields: ShieldEvent[];
  transfers: TransferEvent[];
  unshields: UnshieldEvent[];
  memos?: MemoEvent[];
  /** The retired sealed trade's spends (old vaults): they spend a note and insert two leaves. */
  sealedSwaps?: TransferEvent[];
}

export interface WalletScanParams {
  keys: WalletNoteKeys;
  chainId: number;
  pool: Address;
  events: WalletScanEvents;
  /** Whose deposits to try deposit secrets on: these addresses (default: the account), or "any" (every deposit: slow on a busy vault). */
  depositors?: readonly string[] | "any";
  depositGap?: number;
  /** 0 skips the board. */
  receiveGap?: number;
  /**
   * Try round amounts for a change no ticket carries (a claim-link payment):
   * the payment as a whole multiple of a power of ten, at most this many
   * hashes per change. 0 (default) skips it.
   */
  amountSearch?: number;
  /**
   * Notes the account already holds (random ones from before wallet notes, on
   * the device or in the backup). Their spends are followed like a found note's,
   * so a derived change made from a random note is found too. A known note
   * spent before wallet notes were on has a random change, which the scan can't
   * tell from an unread derived one: it shows in `unread`, so drop the ones you
   * hold.
   */
  known?: readonly { secret: Hex; amount: bigint; asset: Address }[];
  /**
   * Also try every payment on the board as one of the account's: its change,
   * read from the ticket's IV, opens with the account's keys whatever note it
   * came from. Finds change made from a random note the scan was not given.
   * Costs two HKDFs and a hash per payment on the board.
   */
  orphans?: boolean;
  /** Where a private swap's notes come back from (the swap routers): shields from these are tried as a swap's refund and output. */
  routers?: readonly string[];
}

export interface FoundNote {
  commitment: Hex;
  secret: Hex;
  nullifier: Hex;
  amount: bigint;
  asset: Address;
  leafIndex: number | null;
  /** deposit: a deposit secret. output: from a spend. received: a payment to a derived Gloam address (the payer made its secret). known: given to the scan. */
  origin: "deposit" | "output" | "received" | "known";
  /** A deposit's index. */
  index?: number;
  /** An output's spend (the spent note's nullifier) and k. */
  from?: { spent: Hex; k: number };
  /** A received payment: the receive key that opened it, and the payer's note. */
  receive?: { index: number; note?: string };
  spent: boolean;
  spentBy?: "transfer" | "unshield";
  spentTx?: Hex;
  tx?: Hex;
}

/** A note of the account's that the scan found but could not read the amount of. */
export interface UnreadNote {
  commitment: Hex;
  secret: Hex;
  nullifier: Hex;
  asset: Address;
  /** The spend it came from. */
  from: { spent: Hex; k: number };
  /** What the spent note held, when known: this note holds at most that. */
  atMost: bigint | null;
  tx?: Hex;
}

export interface WalletScanResult {
  /** Every note found, spent or not, oldest first where the chain order is known. */
  notes: FoundNote[];
  /** Notes not yet spent and not empty: the balance. */
  unspent: FoundNote[];
  /** Change the scan found but could not read (see the module notes). */
  unread: UnreadNote[];
  /** The next deposit index nothing on chain uses (at least the last used + 1). */
  nextDepositIndex: number;
  /** The next receive key index nothing on chain was sealed to. */
  nextReceiveIndex: number;
  /** Unspent totals by asset (lowercase address). */
  balances: Record<string, bigint>;
}

const AMOUNT_LIMIT = 1n << 128n;

type Rec = {
  commitment: Hex;
  key: string;
  secret: bigint;
  nullifier: bigint;
  asset: Address;
  amount: bigint | null;
  origin: FoundNote["origin"];
  index?: number;
  from?: { spent: Hex; k: number };
  receive?: { index: number; note?: string };
  spentBy?: "transfer" | "unshield";
  spentTx?: Hex;
  tx?: Hex;
  order: number;
};

type Split = { parent: Rec; outs: [Rec, Rec]; memos: MemoEvent[]; tx?: Hex };

const low = (s: string) => s.toLowerCase();

/** Rebuild the account's notes in one vault from its events. See the module notes. */
export async function scanWalletNotes(p: WalletScanParams): Promise<WalletScanResult> {
  const { keys, chainId, pool, events } = p;
  const gap = Math.max(1, Math.floor(p.depositGap ?? WALLET_DEPOSIT_GAP));
  const rgap = Math.max(0, Math.floor(p.receiveGap ?? WALLET_RECEIVE_GAP));
  await getPoseidon();

  // ── lookups ──
  const leafOf = leafIndices(events);
  const transfersBy = new Map<string, TransferEvent>();
  for (const t of events.transfers) transfersBy.set(low(t.nullifier), t);
  const unshieldsBy = new Map<string, UnshieldEvent>();
  for (const u of events.unshields) unshieldsBy.set(low(u.nullifier), u);
  const sealedBy = new Map<string, TransferEvent>();
  for (const t of events.sealedSwaps ?? []) sealedBy.set(low(t.nullifier), t);
  const shieldsByTx = new Map<string, ShieldEvent[]>();
  const shieldsByFrom = new Map<string, ShieldEvent[]>();
  for (const s of events.shields) {
    if (s.tx) shieldsByTx.set(low(s.tx), [...(shieldsByTx.get(low(s.tx)) ?? []), s]);
    shieldsByFrom.set(low(s.from), [...(shieldsByFrom.get(low(s.from)) ?? []), s]);
  }
  const memos = events.memos ?? [];
  const memosBy = new Map<string, MemoEvent[]>();
  for (const m of memos) memosBy.set(low(m.commitment), [...(memosBy.get(low(m.commitment)) ?? []), m]);
  const assets = [...new Map(events.shields.map((s) => [low(s.asset), s.asset] as const)).values()];
  const routers = new Set((p.routers ?? []).map(low));
  const onChain = new Set<string>();
  for (const s of events.shields) onChain.add(low(s.commitment));
  for (const t of events.transfers) for (const c of t.commitments) onChain.add(low(c));

  const recs = new Map<string, Rec>();
  const queue: Rec[] = [];
  const splits: Split[] = [];
  let order = 0;
  const opens = async (secret: bigint, amount: bigint, asset: Address, commitment: Hex) =>
    amount >= 0n && amount < AMOUNT_LIMIT && (await noteCommitmentPoseidon(secret, amount, asset)) === hexToField(commitment);
  const add = async (r: Omit<Rec, "key" | "nullifier" | "order">): Promise<Rec> => {
    const key = low(r.commitment);
    const had = recs.get(key);
    if (had) return had;
    const rec: Rec = { ...r, key, nullifier: await noteNullifierPoseidon(r.secret, hexToField(r.commitment)), order: order++ };
    recs.set(key, rec);
    queue.push(rec);
    return rec;
  };

  // ── 1. deposits ──
  const who = p.depositors === "any" ? null : new Set((p.depositors ?? [keys.account]).map(low));
  const candidates = events.shields.filter((s) => !who || who.has(low(s.from)));
  const open = new Set(candidates.map((_, i) => i));
  let lastDeposit = -1;
  for (let j = 0; j <= lastDeposit + gap && open.size; j++) {
    const secret = await keys.depositSecret(chainId, pool, j);
    for (const i of [...open]) {
      const s = candidates[i]!;
      if (!(await opens(secret, s.amount, s.asset, s.commitment))) continue;
      open.delete(i);
      lastDeposit = j;
      await add({ commitment: s.commitment, secret, asset: s.asset, amount: s.amount, origin: "deposit", index: j, tx: s.tx });
    }
  }

  // ── 2. payments to the derived Gloam addresses ──
  let lastReceive = -1;
  if (memos.length && rgap > 0) {
    const unopened = new Set(memos.map((_, i) => i));
    for (let r = 0; r <= lastReceive + rgap && unopened.size; r++) {
      const key = await keys.receiveKey(r);
      for (const i of [...unopened]) {
        const m = memos[i]!;
        if (!onChain.has(low(m.commitment))) continue;
        let pack;
        try {
          pack = decodeNotePackage(await openSealedTicket(m.memo, key));
        } catch {
          continue; // sealed to someone else, or not a payment
        }
        unopened.delete(i);
        if (pack.pool && low(pack.pool) !== low(pool)) continue;
        if (pack.chainId !== undefined && pack.chainId !== chainId) continue;
        if (low(pack.commitment) !== low(m.commitment)) continue;
        const secret = hexToField(pack.secret);
        const amount = BigInt(pack.amountWei);
        if (!(await opens(secret, amount, pack.asset, m.commitment))) continue;
        lastReceive = r;
        await add({
          commitment: m.commitment,
          secret,
          asset: pack.asset,
          amount,
          origin: "received",
          receive: { index: r, ...(pack.note ? { note: pack.note } : {}) },
          tx: m.tx ?? undefined,
        });
      }
    }
  }

  // ── 2b. notes the account already holds ──
  for (const n of p.known ?? []) {
    const secret = hexToField(n.secret);
    const commitment = fieldToHex(await noteCommitmentPoseidon(secret, n.amount, n.asset));
    if (!onChain.has(low(commitment))) continue;
    await add({ commitment, secret, asset: n.asset, amount: n.amount, origin: "known" });
  }

  // ── 2c. change on the board from notes the scan doesn't hold ──
  if (p.orphans) {
    for (const t of events.transfers) {
      const change = t.commitments[1];
      if (recs.has(low(change))) continue;
      const ms = memosBy.get(low(t.commitments[0]));
      if (!ms?.length) continue;
      const spent = hexToField(t.nullifier);
      const secret = await keys.outputSecret(chainId, pool, spent, 1);
      for (const m of ms) {
        const iv = sealedTicketIv(m.memo);
        if (!iv) continue;
        const amount = await changeFromMemoIv(keys, { chainId, pool, changeCommitment: change, iv });
        if (amount >= AMOUNT_LIMIT) continue;
        // the asset is hidden: the change is in one of the vault's assets
        let hit: Address | null = null;
        for (const asset of assets) if (await opens(secret, amount, asset, change)) hit = asset;
        if (!hit) continue;
        await add({ commitment: change, secret, asset: hit, amount, origin: "output", from: { spent: t.nullifier, k: 1 }, tx: t.tx });
        break;
      }
    }
  }

  // ── 3. follow every spend ──
  while (queue.length) {
    const r = queue.shift()!;
    const nk = low(fieldToHex(r.nullifier));
    const t = transfersBy.get(nk);
    if (t) {
      r.spentBy = "transfer";
      r.spentTx = t.tx;
      const outs = (await Promise.all(
        [0, 1].map(async (k) =>
          add({
            commitment: t.commitments[k]!,
            secret: await keys.outputSecret(chainId, pool, r.nullifier, k),
            asset: r.asset, // a private send keeps its asset
            amount: null,
            origin: "output",
            from: { spent: fieldToHex(r.nullifier), k },
            tx: t.tx,
          })
        )
      )) as [Rec, Rec];
      splits.push({ parent: r, outs, memos: memosBy.get(low(t.commitments[0])) ?? [], tx: t.tx });
      continue;
    }
    const sealed = sealedBy.get(nk);
    if (sealed) {
      // spent by the retired sealed trade: its outputs were never the scan's to find
      r.spentBy = "transfer";
      r.spentTx = sealed.tx;
      continue;
    }
    const u = unshieldsBy.get(nk);
    if (u) {
      r.spentBy = "unshield";
      r.spentTx = u.tx;
      if (r.amount === null && (await opens(r.secret, u.amount, u.asset, r.commitment))) r.amount = u.amount;
      // a private swap's refund and output notes come back as deposits, amounts public
      const back = [
        ...(u.tx ? shieldsByTx.get(low(u.tx)) ?? [] : []),
        ...(shieldsByFrom.get(low(u.to)) ?? []),
        ...(routers.size && !(who?.has(low(u.to)) ?? false)
          ? [...routers].flatMap((r) => shieldsByFrom.get(r) ?? []).filter((s) => u.block === undefined || s.block === undefined || s.block >= u.block)
          : []),
      ];
      if (back.length) {
        for (const k of [2, 3]) {
          const secret = await keys.outputSecret(chainId, pool, r.nullifier, k);
          for (const s of back) {
            if (recs.has(low(s.commitment))) continue;
            if (await opens(secret, s.amount, s.asset, s.commitment)) {
              await add({ commitment: s.commitment, secret, asset: s.asset, amount: s.amount, origin: "output", from: { spent: fieldToHex(r.nullifier), k }, tx: s.tx });
            }
          }
        }
      }
    }
  }

  // ── 4. amounts ──
  const tried = new Set<string>();
  const resolve = async (o: Rec, amount: bigint): Promise<boolean> => {
    if (o.amount !== null) return o.amount === amount;
    const mark = `${o.key}:${amount}`;
    if (tried.has(mark)) return false;
    tried.add(mark);
    if (!(await opens(o.secret, amount, o.asset, o.commitment))) return false;
    o.amount = amount;
    return true;
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const sp of splits) {
      const [o0, o1] = sp.outs;
      const before = [o0.amount, o1.amount, sp.parent.amount].join();
      if (o1.amount === null) {
        for (const m of sp.memos) {
          const iv = sealedTicketIv(m.memo);
          if (!iv) continue;
          const change = await changeFromMemoIv(keys, { chainId, pool, changeCommitment: o1.commitment, iv });
          if (await resolve(o1, change)) break;
        }
      }
      const a = sp.parent.amount;
      if (a !== null) {
        if (o0.amount === null && o1.amount !== null && a >= o1.amount) await resolve(o0, a - o1.amount);
        if (o1.amount === null && o0.amount !== null && a >= o0.amount) await resolve(o1, a - o0.amount);
        if (o0.amount === null && o1.amount === null) {
          // all of it to the first output (a sweep, a move, a payment with no change)
          if (await resolve(o1, 0n)) await resolve(o0, a);
        }
      } else if (o0.amount !== null && o1.amount !== null) {
        await resolve(sp.parent, o0.amount + o1.amount);
      }
      if ([o0.amount, o1.amount, sp.parent.amount].join() !== before) changed = true;
    }
  }
  if (p.amountSearch && p.amountSearch > 0) {
    for (const sp of splits) {
      const [, o1] = sp.outs;
      const a = sp.parent.amount;
      if (o1.amount !== null || a === null || !ownSpend(sp.parent)) continue;
      await searchChange(o1, a, p.amountSearch, resolve);
    }
  }

  // ── results ──
  const toNote = (r: Rec): FoundNote => ({
    commitment: r.commitment,
    secret: fieldToHex(r.secret),
    nullifier: fieldToHex(r.nullifier),
    amount: r.amount!,
    asset: r.asset,
    leafIndex: leafOf.get(r.key) ?? null,
    origin: r.origin,
    ...(r.index !== undefined ? { index: r.index } : {}),
    ...(r.from ? { from: r.from } : {}),
    ...(r.receive ? { receive: r.receive } : {}),
    spent: Boolean(r.spentBy),
    ...(r.spentBy ? { spentBy: r.spentBy } : {}),
    ...(r.spentTx ? { spentTx: r.spentTx } : {}),
    ...(r.tx ? { tx: r.tx } : {}),
  });
  const byChain = (x: Rec, y: Rec) => (leafOf.get(x.key) ?? Infinity) - (leafOf.get(y.key) ?? Infinity) || x.order - y.order;
  const all = [...recs.values()].sort(byChain);
  const notes = all.filter((r) => r.amount !== null).map(toNote);
  const unspent = notes.filter((n) => !n.spent && n.amount > 0n);
  const unread: UnreadNote[] = [];
  for (const sp of splits) {
    const o1 = sp.outs[1];
    // the change of the account's own spend; a received payment spent by its payer has none of ours
    if (o1.amount !== null || o1.spentBy || !ownSpend(sp.parent)) continue;
    unread.push({
      commitment: o1.commitment,
      secret: fieldToHex(o1.secret),
      nullifier: fieldToHex(o1.nullifier),
      asset: o1.asset,
      from: o1.from!,
      atMost: sp.parent.amount,
      ...(sp.tx ? { tx: sp.tx } : {}),
    });
  }
  const balances: Record<string, bigint> = {};
  for (const n of unspent) balances[low(n.asset)] = (balances[low(n.asset)] ?? 0n) + n.amount;
  return { notes, unspent, unread, nextDepositIndex: lastDeposit + 1, nextReceiveIndex: lastReceive + 1, balances };
}

/**
 * A spend the account made itself, so its change is the account's: a deposit's
 * or an output's. A received payment may have been spent by its payer instead;
 * when the account swept it, its outputs resolve as a whole move anyway.
 */
function ownSpend(r: Rec): boolean {
  return r.origin !== "received";
}

/** Try the payment as k × 10^e (largest steps first) until `budget` hashes; resolve the change if one opens it. */
async function searchChange(o1: Rec, total: bigint, budget: number, resolve: (o: Rec, a: bigint) => Promise<boolean>): Promise<void> {
  let left = budget;
  let e = total.toString().length - 1;
  for (; e >= 0 && left > 0; e--) {
    const step = 10n ** BigInt(e);
    const count = total / step;
    if (count > BigInt(left)) break;
    for (let m = 1n; m <= count; m++) {
      if (e < total.toString().length - 1 && m % 10n === 0n) continue; // tried at the larger step
      left--;
      if (await resolve(o1, total - m * step)) return;
    }
  }
}

/** Leaf index of every commitment the events insert, when the events carry their chain order. */
function leafIndices(events: WalletScanEvents): Map<string, number> {
  const out = new Map<string, number>();
  type Ins = { block: bigint; li: number; shield?: ShieldEvent; transfer?: TransferEvent };
  const ins: Ins[] = [];
  for (const s of events.shields) {
    out.set(low(s.commitment), s.leafIndex);
    if (s.block !== undefined && s.logIndex !== undefined) ins.push({ block: s.block, li: s.logIndex, shield: s });
  }
  const pairs = [...events.transfers, ...(events.sealedSwaps ?? [])];
  if (pairs.some((t) => t.block === undefined || t.logIndex === undefined)) return out;
  for (const t of pairs) ins.push({ block: t.block!, li: t.logIndex!, transfer: t });
  ins.sort((a, b) => (a.block === b.block ? a.li - b.li : a.block < b.block ? -1 : 1));
  let next: number | null = ins.length && ins[0]!.transfer ? null : 0;
  for (const i of ins) {
    if (i.shield) next = i.shield.leafIndex + 1;
    else if (next !== null) {
      out.set(low(i.transfer!.commitments[0]), next);
      out.set(low(i.transfer!.commitments[1]), next + 1);
      next += 2;
    }
  }
  return out;
}

// ── reading the events ────────────────────────────────────────────────────────

const POOL_EVENTS_ABI = parseAbi([
  "event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)",
  "event Transferred(bytes32 indexed nullifier, bytes32[2] newCommitments)",
  "event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)",
  "event SealedSwapped(bytes32 indexed nullifier, address indexed assetIn, address indexed assetOut, bytes32 newCommitmentOut, bytes32 newCommitmentChange)",
]);
const WANTED = new Set(POOL_EVENTS_ABI.map((e) => low(toEventSelector(e))));

/** The vault's events and the board's messages a scan needs, read from chain. */
export async function readWalletScanEvents(
  client: PublicClient,
  p: { pool: Address; fromBlock?: bigint; toBlock?: bigint; board?: PayMemoBoard | null; chunkSize?: bigint; concurrency?: number }
): Promise<WalletScanEvents & { toBlock: bigint }> {
  const { logs, toBlock } = await readAllPoolLogs(client, {
    pool: p.pool,
    fromBlock: p.fromBlock,
    toBlock: p.toBlock,
    ...(p.chunkSize !== undefined ? { chunkSize: p.chunkSize } : {}),
    ...(p.concurrency !== undefined ? { concurrency: p.concurrency } : {}),
  });
  const out: WalletScanEvents & { toBlock: bigint } = { shields: [], transfers: [], unshields: [], memos: [], sealedSwaps: [], toBlock };
  for (const log of logs as Log[]) {
    if (log.removed || low(log.address ?? p.pool) !== low(p.pool)) continue;
    const t0 = log.topics?.[0];
    if (!t0 || !WANTED.has(low(t0))) continue;
    const ev = decodeEventLog({ abi: POOL_EVENTS_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]], strict: true });
    const meta = {
      ...(log.transactionHash ? { tx: log.transactionHash } : {}),
      ...(log.blockNumber !== null && log.blockNumber !== undefined ? { block: log.blockNumber } : {}),
      ...(log.logIndex !== null && log.logIndex !== undefined ? { logIndex: log.logIndex } : {}),
    };
    if (ev.eventName === "Shielded") {
      out.shields.push({ commitment: ev.args.commitment, asset: ev.args.asset, amount: ev.args.amount, leafIndex: Number(ev.args.leafIndex), from: ev.args.from, ...meta });
    } else if (ev.eventName === "Transferred") {
      out.transfers.push({ nullifier: ev.args.nullifier, commitments: [ev.args.newCommitments[0], ev.args.newCommitments[1]], ...meta });
    } else if (ev.eventName === "Unshielded") {
      out.unshields.push({ nullifier: ev.args.nullifier, asset: ev.args.asset, to: ev.args.to, amount: ev.args.amount, ...meta });
    } else if (ev.eventName === "SealedSwapped") {
      out.sealedSwaps!.push({ nullifier: ev.args.nullifier, commitments: [ev.args.newCommitmentOut, ev.args.newCommitmentChange], ...meta });
    }
  }
  if (p.board) {
    const floor = p.board.deployBlock > (p.fromBlock ?? 0n) ? p.board.deployBlock : (p.fromBlock ?? 0n);
    out.memos = (await readPayMemos(client, p.board, floor, toBlock)).map((m) => ({ commitment: m.commitment, memo: m.memo, tx: m.txHash, block: m.blockNumber }));
  }
  return out;
}
