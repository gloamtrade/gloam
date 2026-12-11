/**
 * Move to the new vault: every note this account holds in a network's OLD
 * (Groth16) vault goes into its new, post-quantum vault (lib/pqVaults), one note
 * per transaction through the move router (SDK buildVaultMove):
 *
 *   old vault: unshield the whole note to this move's escrow   (Groth16 proof, as before)
 *   new vault: shieldBound what arrived, fresh secret           (post-quantum proof)
 *
 * Both happen in one transaction or neither does. The escrow is an address the
 * router derives from the whole move (router.escrowFor), so a copied proof can't
 * fund anyone else's note; if the unshield ever lands alone, the money waits
 * there and the next run finishes the same move (buildVaultMoveFinish). The relay sends it (no wallet
 * on the transaction); without the relay the wallet does. The old vault keeps
 * its cash-out fee on the way out, read live, so the new note holds the rest.
 *
 * Nothing is left behind: every note moves whole. A note of 0 holds nothing and
 * is retired. A note the old vault shows spent (moved or cashed out elsewhere)
 * is retired too. A note whose asset or amount the new vault will not take
 * stays, with the reason, and can be cashed out of the old vault instead.
 *
 * The fresh note is on disk before anything is sent (sweepPending, sweptFrom the
 * old note), so a closed tab never loses it: the next run (or the app's sync,
 * lib/claimSweep reconcileClaims) counts it once the new vault shows it.
 *
 * Once it lands, the fresh note records its leaf index in the new vault, which is
 * what makes it read as ready rather than confirming. The router shields it, so
 * the vault's Shielded log names the router as `from` and the wallet's own deposit
 * scan (lib/depositScan) never lists it: the new vault's tree is the only place to
 * find it. Notes moved before this was recorded (8-9 Dec 2026), or whose tree read
 * failed as they landed, find it on the app's next sync (confirmNoteLeaves), as
 * does any other note counted without it, in either vault.
 */
import { buildVaultMove, buildVaultMoveFinish, moveAmount, type MoveEscrowKey, type MoveEscrowReader, type Prover, type VaultMove } from "@gloamtrade/sdk";
import type { Address, Hex } from "viem";
import type { GloamNetwork } from "./networks";
import { walletDepositSecret } from "./walletNotes";
import type { LocalNote } from "./shield";
import type { PoseidonMerklePath } from "./merklePoseidon";

/** What a move changes on a saved note. */
export type NotePatch = Partial<Pick<LocalNote, "status" | "sweepPending" | "txHash" | "leafIndex">>;

/** The id of a fresh note a move saves in the new vault starts with this. */
export const MOVED_NOTE_PREFIX = "pqm-";

/** Where one note's move stands. */
export type MoveStatus = "waiting" | "proving" | "sending" | "landing" | "done" | "retired" | "held" | "failed";

export type MoveItem = {
  id: string;
  asset: Address;
  /** The old note's amount, base units. */
  amountWei: string;
  /** What lands in the new vault, base units (after the old vault's fee). */
  movesWei: string;
  status: MoveStatus;
  /** Why it is held or failed, in plain words. */
  reason?: string;
  hash?: Hex;
};

/** What a move needs from the chain, the provers, the store and the sender. Injected so tests run without a browser. */
export interface MoveEnv {
  net: Pick<GloamNetwork, "chainId" | "pool" | "legacyVault" | "moveRouter" | "proofSystem">;
  /** The account the new notes belong to (`from`). */
  owner: Address;
  /** The old vault's cash-out fee right now, in basis points. */
  feeBps(): Promise<number>;
  /** Why the new vault would refuse `amount` of `asset` now, or null. */
  depositProblem(asset: Address, amount: bigint): Promise<string | null>;
  /** The old vault's tree. */
  oldTree(): Promise<{ indexByCommitment: Map<string, number>; pathForLeaf: (i: number) => Promise<unknown> }>;
  oldSpent(nullifier: Hex): Promise<boolean>;
  newSeen(commitment: Hex): Promise<boolean>;
  /** The new vault's tree, for where a fresh note landed. */
  newTree(): Promise<{ indexByCommitment: Map<string, number> }>;
  /** router.escrowFor: where a move's unshield pays. */
  escrowFor: MoveEscrowReader;
  /** Whether a move's escrow holds its money unopened (its unshield landed alone); null when unread. */
  escrowHolds(key: MoveEscrowKey): Promise<boolean | null>;
  /** Groth16, for the old vault. */
  proveUnshield: Prover;
  /** Post-quantum, for the new vault. */
  proveShield: Prover;
  /** Sends the router call; returns its hash. Throws MoveSendError when it surely did not go out. */
  send(call: VaultMove["call"]): Promise<Hex>;
  wait(hash: Hex): Promise<"success" | "reverted">;
  /** This browser's notes, read fresh. */
  notes(): LocalNote[];
  save(note: LocalNote): Promise<void>;
  update(id: string, patch: NotePatch): Promise<void>;
  /** Drops a fresh note saved for a move that surely never went out. */
  drop(id: string): void;
  now(): number;
}

/** A send that surely did not go out (the relay refused it before the chain, the wallet was declined). */
export class MoveSendError extends Error {
  constructor(message: string, public readonly maybeSent = false) {
    super(message);
  }
}

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

function holdsSecret(n: LocalNote): boolean {
  return n.status !== "recovered" && !n.id.startsWith("pay-") && Boolean(n.secret) && n.secret !== "0x" && n.secret.length > 10;
}

/**
 * The notes of `notes` left in `net`'s old vault that this browser can move: its
 * own (with the secret), Poseidon, not waiting on anything else (a scheduled cash
 * out, a proof out, a claim not funded yet, a move of its own still landing).
 */
export function oldVaultNotes(notes: readonly LocalNote[], net: Pick<GloamNetwork, "chainId" | "legacyVault">): LocalNote[] {
  const old = net.legacyVault;
  if (!old) return [];
  return notes.filter(
    (n) =>
      n.chainId === net.chainId &&
      same(n.pool, old.pool) &&
      holdsSecret(n) &&
      n.scheme !== "keccak" &&
      !n.sweepPending &&
      !n.unfunded &&
      !n.cashOut &&
      !n.proofOutAt
  );
}

/** Notes in the old vault that wait on something before they can move (shown, not counted as left behind). */
export function oldVaultBusy(notes: readonly LocalNote[], net: Pick<GloamNetwork, "chainId" | "legacyVault">): LocalNote[] {
  const old = net.legacyVault;
  if (!old) return [];
  const ready = new Set(oldVaultNotes(notes, net).map((n) => n.id));
  return notes.filter((n) => n.chainId === net.chainId && same(n.pool, old.pool) && holdsSecret(n) && !ready.has(n.id) && !n.sweepPending);
}

/** A move of `note` saved here and not settled yet (its fresh note in the new vault). */
function pendingFreshFor(env: MoveEnv, note: LocalNote): LocalNote[] {
  return env
    .notes()
    .filter((n) => n.sweepPending && n.status !== "recovered" && n.sweptFrom?.id === note.id && same(n.pool, env.net.pool));
}

const RETIRED_EMPTY = "Holds nothing, so there is nothing to move.";
const RETIRED_SPENT = "Already moved or spent.";

/** Where `commitment` sits in the new vault's tree, or undefined when it is not there or the tree can't be read. */
async function newLeafIndex(env: Pick<MoveEnv, "newTree">, commitment: Hex): Promise<number | undefined> {
  const tree = await env.newTree().catch(() => null);
  return tree?.indexByCommitment.get(commitment.toLowerCase());
}

/** Counts a fresh note that landed, and retires the old one and any other try for it. */
async function settleLanded(env: MoveEnv, note: LocalNote, fresh: LocalNote, hash?: Hex) {
  // its place in the new vault: without it the note reads as confirming (confirmNoteLeaves finds it later)
  const leafIndex = await newLeafIndex(env, fresh.commitment);
  await env.update(fresh.id, {
    status: "open",
    sweepPending: false,
    ...(hash ? { txHash: hash } : {}),
    ...(leafIndex != null ? { leafIndex } : {}),
  });
  await env.update(note.id, { status: "recovered" });
  for (const other of pendingFreshFor(env, note)) {
    if (other.id !== fresh.id) await env.update(other.id, { status: "recovered", sweepPending: false });
  }
}

/**
 * Finishes a move whose unshield landed on its own: the router opens the escrow
 * into the same fresh note (no old-note proof needed, a new shield proof of it).
 */
async function finishWaiting(
  env: MoveEnv,
  note: LocalNote,
  fresh: LocalNote,
  key: MoveEscrowKey,
  end: (status: MoveStatus, extra?: Partial<MoveItem>) => MoveItem,
  onStatus: (s: MoveStatus) => void
): Promise<MoveItem> {
  onStatus("proving");
  const fin = await buildVaultMoveFinish({
    router: env.net.moveRouter!,
    nullifier: key.nullifier,
    asset: key.asset,
    amountIn: key.amountIn,
    fresh: { secretHex: fresh.secret, amount: key.amountOut },
    proveShield: env.proveShield,
  });
  if (fin.commitment.toLowerCase() !== fresh.commitment.toLowerCase()) return end("failed", { reason: "This move's new balance does not open. Try again." });
  onStatus("sending");
  let hash: Hex;
  try {
    hash = await env.send(fin.call);
  } catch (e) {
    return end("failed", { reason: e instanceof Error && e.message ? e.message : "Could not send this move. Try again." });
  }
  await env.update(fresh.id, { txHash: hash });
  onStatus("landing");
  const r = await env.wait(hash).catch(() => null);
  if (r === "success" && (await env.newSeen(fresh.commitment))) {
    await settleLanded(env, note, fresh, hash);
    return end("done", { hash, movesWei: fresh.amountWei });
  }
  return end("failed", { hash, reason: r === "reverted" ? "The move did not go through. Try again." : "Still landing. Check again in a minute." });
}

/**
 * Moves one note. Never throws: the item says how it ended. A note already on its
 * way (a fresh note saved by an earlier try) is settled from the chain first.
 */
export async function moveOne(env: MoveEnv, note: LocalNote, feeBps: number, onStatus: (s: MoveStatus) => void = () => {}): Promise<MoveItem> {
  const amount = BigInt(note.amountWei);
  const out = amount > 0n ? moveAmount(amount, feeBps) : 0n;
  const item: MoveItem = { id: note.id, asset: note.asset, amountWei: note.amountWei, movesWei: out.toString(), status: "waiting" };
  const end = (status: MoveStatus, extra: Partial<MoveItem> = {}): MoveItem => {
    Object.assign(item, { status, ...extra });
    onStatus(status);
    return item;
  };
  const router = env.net.moveRouter;
  const old = env.net.legacyVault;
  if (!router || !old || !env.net.pool || env.net.proofSystem !== "pq") return end("failed", { reason: "Moving is not open on this network yet." });

  try {
    // Dust: a note of 0 (a send's empty change) holds nothing.
    if (amount <= 0n || out <= 0n) {
      await env.update(note.id, { status: "recovered" });
      return end("retired", { reason: RETIRED_EMPTY });
    }

    // An earlier try may have landed, or still be on its way.
    for (const fresh of pendingFreshFor(env, note)) {
      if (await env.newSeen(fresh.commitment)) {
        await settleLanded(env, note, fresh, fresh.txHash);
        return end("done", { hash: fresh.txHash, movesWei: fresh.amountWei });
      }
      if (fresh.txHash) {
        onStatus("landing");
        const r = await env.wait(fresh.txHash).catch(() => null);
        if (r === "success" && (await env.newSeen(fresh.commitment))) {
          await settleLanded(env, note, fresh, fresh.txHash);
          return end("done", { hash: fresh.txHash, movesWei: fresh.amountWei });
        }
        if (r === "reverted") await env.update(fresh.id, { status: "recovered", sweepPending: false });
        // still unknown: a new try is refused by the relay while the first may land, and the
        // old note's spend can land once at most, so whichever lands is the one counted
      }
    }

    const nullifier = (note.nullifier && note.nullifier !== "0x" ? note.nullifier : null) as Hex | null;
    if (nullifier && (await env.oldSpent(nullifier))) {
      // Spent by this move's own unshield, sent alone: the money waits at that move's
      // escrow, and only the same new note can take it.
      for (const fresh of pendingFreshFor(env, note).filter((f) => f.status !== "recovered")) {
        const key: MoveEscrowKey = { nullifier, asset: note.asset, amountIn: amount, commitment: fresh.commitment, amountOut: BigInt(fresh.amountWei) };
        if ((await env.escrowHolds(key)) !== true) continue;
        return await finishWaiting(env, note, fresh, key, end, onStatus);
      }
      await env.update(note.id, { status: "recovered" });
      return end("retired", { reason: RETIRED_SPENT });
    }

    const limit = await env.depositProblem(note.asset, out);
    if (limit) return end("held", { reason: limit });

    onStatus("proving");
    const tree = await env.oldTree();
    const index = tree.indexByCommitment.get(note.commitment.toLowerCase());
    if (index === undefined) return end("held", { reason: "Not in the vault yet. Wait for it to confirm, then try again." });
    const path = (await tree.pathForLeaf(index)) as PoseidonMerklePath | null;
    if (!path) return end("failed", { reason: "Could not read the old vault. Try again." });

    const move = await buildVaultMove({
      router,
      secretHex: note.secret,
      amount,
      asset: note.asset,
      path,
      feeBps,
      escrowFor: env.escrowFor,
      proveUnshield: env.proveUnshield,
      proveShield: env.proveShield,
      // wallet notes: the new note is a deposit into the new vault, made from the wallet (random otherwise)
      newSecret: await walletDepositSecret(env.net),
    });
    if (nullifier === null && (await env.oldSpent(move.nullifier))) {
      await env.update(note.id, { status: "recovered" });
      return end("retired", { reason: RETIRED_SPENT });
    }

    // On disk before anything is sent: if this tab closes, this is the only copy of the new note.
    const fresh: LocalNote = {
      id: `${MOVED_NOTE_PREFIX}${env.now()}-${note.id.slice(-8)}`,
      chainId: note.chainId,
      pool: env.net.pool,
      asset: note.asset,
      amountWei: move.newNote.amount.toString(),
      commitment: move.newNote.commitment,
      secret: move.newNote.secret,
      nullifier: move.newNote.nullifier,
      bound: true,
      scheme: "poseidon",
      from: env.owner,
      createdAt: env.now(),
      status: "open",
      source: "local",
      sweptFrom: { id: note.id, nullifier: move.nullifier },
      sweepPending: true,
      ...(note.note ? { note: note.note } : {}),
    };
    await env.save(fresh);

    onStatus("sending");
    let hash: Hex;
    try {
      hash = await env.send(move.call);
    } catch (e) {
      const maybe = !(e instanceof MoveSendError) || e.maybeSent;
      // surely not sent: the fresh note can never land
      if (!maybe) env.drop(fresh.id);
      return end("failed", { reason: e instanceof Error && e.message ? e.message : "Could not send this move. Try again." });
    }
    await env.update(fresh.id, { txHash: hash });

    onStatus("landing");
    const r = await env.wait(hash).catch(() => null);
    if (r === "success") {
      await settleLanded(env, note, fresh, hash);
      return end("done", { hash, movesWei: fresh.amountWei });
    }
    if (r === "reverted") {
      await env.update(fresh.id, { status: "recovered", sweepPending: false });
      return end("failed", { hash, reason: "The move did not go through. Nothing moved. Try again." });
    }
    return end("failed", { hash, reason: "Still landing. Check again in a minute." });
  } catch (e) {
    return end("failed", { reason: e instanceof Error && e.message ? e.message : "Something went wrong. Try again." });
  }
}

/**
 * Moves every note in `notes`, one after another (each proof takes seconds of
 * CPU), reporting each item as it changes. Returns the items; run it again
 * with the ones that failed to retry.
 */
export async function moveAll(env: MoveEnv, notes: readonly LocalNote[], onItem: (item: MoveItem, index: number) => void = () => {}): Promise<MoveItem[]> {
  const items: MoveItem[] = [];
  let feeBps: number;
  try {
    feeBps = await env.feeBps();
  } catch {
    const reason = "Could not read the old vault. Try again.";
    return notes.map((n, i) => {
      const item: MoveItem = { id: n.id, asset: n.asset, amountWei: n.amountWei, movesWei: "0", status: "failed", reason };
      onItem(item, i);
      return item;
    });
  }
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i]!;
    const amount = BigInt(n.amountWei);
    const live: MoveItem = { id: n.id, asset: n.asset, amountWei: n.amountWei, movesWei: (amount > 0n ? moveAmount(amount, feeBps) : 0n).toString(), status: "waiting" };
    onItem({ ...live }, i);
    const done = await moveOne(env, n, feeBps, (status) => onItem({ ...live, status }, i));
    onItem({ ...done }, i);
    items.push(done);
  }
  return items;
}

/**
 * Notes in `net`'s vaults (its own, `pool`, and on a network that moved its old
 * one too) counted without their leaf index, which read as confirming for good:
 * nothing else gives it back. A restore from a backup file rebuilds every note
 * without it (lib/shield restoredNote), and on load only the wallet's own deposits
 * get theirs from the deposit scan (Shielded logs whose `from` is the wallet), so a
 * received payment, change, a claimed link, a swap output or a moved note (the
 * router shields it) never does. This browser's own with the secret, not spent,
 * not still landing (lib/claimSweep reconcileClaims settles those) and not waiting
 * to show in the vault (reconcileUnfunded).
 */
export function notesToConfirm(notes: readonly LocalNote[], net: Pick<GloamNetwork, "chainId" | "pool" | "legacyVault">): LocalNote[] {
  return notes.filter(
    (n) =>
      n.chainId === net.chainId &&
      (same(n.pool, net.pool) || same(n.pool, net.legacyVault?.pool)) &&
      holdsSecret(n) &&
      !n.sweepPending &&
      !n.unfunded &&
      n.leafIndex == null
  );
}

/** What confirmNoteLeaves reads and writes. A MoveEnv is one. */
export interface LeafEnv {
  net: Pick<GloamNetwork, "chainId" | "pool" | "legacyVault">;
  /** This browser's notes, read fresh. */
  notes(): LocalNote[];
  /** Only ever given a leaf index. */
  update(id: string, patch: { leafIndex: number }): Promise<void>;
  /** The tree of `net`'s own vault (`pool`). */
  newTree(): Promise<{ indexByCommitment: Map<string, number> }>;
  /** The tree of `net`'s old vault (`legacyVault`); only read for a note there. */
  oldTree(): Promise<{ indexByCommitment: Map<string, number> }>;
}

/**
 * Gives each note counted without its leaf index (notesToConfirm) its place in
 * its own vault's tree: `pool`'s, or the old vault's for a note still there. Each
 * tree is read at most once, only when a note in it needs it, so nothing is read
 * when none does. Only the leaf index is written, and only for a note whose
 * commitment is in the tree: one that is not there yet keeps waiting. True when a
 * note changed; a tree that can't be read changes nothing in it, and the next
 * sync tries again.
 */
export async function confirmNoteLeaves(env: LeafEnv): Promise<boolean> {
  const todo = notesToConfirm(env.notes(), env.net);
  if (todo.length === 0) return false;
  const vaults = [
    { notes: todo.filter((n) => same(n.pool, env.net.pool)), read: () => env.newTree() },
    { notes: todo.filter((n) => !same(n.pool, env.net.pool)), read: () => env.oldTree() },
  ].filter((v) => v.notes.length > 0);
  const trees = await Promise.all(vaults.map((v) => v.read().catch(() => null)));
  let changed = false;
  for (const [i, v] of vaults.entries()) {
    const tree = trees[i];
    if (!tree) continue;
    for (const n of v.notes) {
      const leafIndex = tree.indexByCommitment.get(n.commitment.toLowerCase());
      if (leafIndex == null) continue;
      await env.update(n.id, { leafIndex });
      changed = true;
    }
  }
  return changed;
}

/** Totals per asset of what is left in the old vault and what moving it lands, for the summary line. */
export function moveTotals(notes: readonly LocalNote[], feeBps: number): Map<string, { asset: Address; amount: bigint; moves: bigint; count: number }> {
  const out = new Map<string, { asset: Address; amount: bigint; moves: bigint; count: number }>();
  for (const n of notes) {
    const amount = BigInt(n.amountWei);
    if (amount <= 0n) continue;
    const key = n.asset.toLowerCase();
    const t = out.get(key) ?? { asset: n.asset, amount: 0n, moves: 0n, count: 0 };
    out.set(key, { asset: n.asset, amount: t.amount + amount, moves: t.moves + moveAmount(amount, feeBps), count: t.count + 1 });
  }
  return out;
}
