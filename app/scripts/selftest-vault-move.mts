/**
 * Move to the new vault (lib/vaultMove), against an in-memory chain and store:
 *  - which notes move (own, Poseidon, not busy) and which wait
 *  - one note: fresh note on disk before the send, then counted once it lands
 *  - nothing left behind: an empty note and a spent one are retired, never sent
 *  - a limit or a missing leaf holds the note; a refused send drops the fresh note,
 *    a lost one keeps it; a revert retires it; an earlier try that landed is settled
 *  - the unshield pays this move's escrow; a move whose unshield landed alone is finished
 *    into the same fresh note with no old-note proof
 *  - moveAll in order, with progress; a fee that can't be read fails every item
 *  - a moved note records where it sits in the new vault, so it reads as ready; notes moved
 *    before that was recorded find it in the new vault's tree on the next load (confirmNoteLeaves)
 *  - so does every other note counted without its place (a restore from a backup file drops it):
 *    a received payment, change, a claimed link, a swap output, in the new vault or the old one,
 *    each from its own vault's tree, each tree read once, nothing read when no note needs it,
 *    nothing written but the leaf index, and a note not in its tree yet left waiting
 * Run: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-vault-move.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { IncrementalMerkleTreePoseidon, makeBoundNotePoseidon, moveAmount } from "@gloamtrade/sdk";
import type { Address, Hex } from "viem";
import type { LocalNote } from "../src/lib/shield";
import type { MoveEscrowKey, VaultMove } from "@gloamtrade/sdk";
import type { NotePatch, MoveEnv, MoveItem, MoveStatus } from "../src/lib/vaultMove";

const { moveOne, moveAll, oldVaultNotes, oldVaultBusy, moveTotals, confirmNoteLeaves, MoveSendError } = await import("../src/lib/vaultMove");
let n = 0;
const ok = (c: unknown, m: string) => {
  assert.ok(c, m);
  n++;
};
const eq = <T,>(a: T, b: T, m: string) => {
  assert.deepEqual(a, b, m);
  n++;
};

const CHAIN = 46630;
const OLD: Address = "0x1111111111111111111111111111111111111111";
const NEW: Address = "0x2222222222222222222222222222222222222222";
const ROUTER: Address = "0x3333333333333333333333333333333333333333";
const USDG: Address = "0x4444444444444444444444444444444444444444";
const OWNER: Address = "0x5555555555555555555555555555555555555555";
const net = {
  chainId: CHAIN,
  pool: NEW,
  legacyVault: { pool: OLD, deployBlock: 1n, proofSystem: "groth16" as const },
  moveRouter: ROUTER,
  proofSystem: "pq" as const,
};

const tree = new IncrementalMerkleTreePoseidon();
await tree.insert(7n);

async function oldNote(id: string, amount: bigint, extra: Partial<LocalNote> = {}, inTree = true): Promise<LocalNote> {
  const b = await makeBoundNotePoseidon(amount, USDG);
  if (inTree) await tree.insert(b.commitmentField);
  return {
    id,
    chainId: CHAIN,
    pool: OLD,
    asset: USDG,
    amountWei: amount.toString(),
    commitment: b.commitment,
    secret: b.secret,
    nullifier: b.nullifier,
    bound: true,
    scheme: "poseidon",
    createdAt: 1,
    status: "open",
    source: "local",
    ...extra,
  };
}

/** A pretend chain, relay and store; `log` records the order things happen in. */
function world(notes: LocalNote[], opts: Partial<{
  fee: number | Error;
  limit: string | null;
  spent: Set<string>;
  send: (log: string[]) => Promise<Hex>;
  wait: "success" | "reverted" | Error;
  escrowHolds: boolean | null;
}> = {}) {
  const store = new Map(notes.map((x) => [x.id, { ...x }]));
  const spent = opts.spent ?? new Set<string>();
  const seen = new Set<string>();
  const log: string[] = [];
  const leaves = new Map<string, number>();
  // the new vault's tree: each commitment the router shielded there, in order
  const newLeaves = new Map<string, number>();
  let sends = 0;
  let proofs = 0;
  const calls: VaultMove["call"][] = [];
  const escrows: MoveEscrowKey[] = [];
  const env: MoveEnv = {
    net,
    owner: OWNER,
    feeBps: async () => {
      if (opts.fee instanceof Error) throw opts.fee;
      return opts.fee ?? 50;
    },
    depositProblem: async () => opts.limit ?? null,
    oldTree: async () => {
      // the tree as it is now: every leaf this test inserted
      const index = new Map<string, number>();
      for (let i = 0; i < tree.leaves.length; i++) index.set(`0x${tree.leaves[i]!.toString(16).padStart(64, "0")}`, i);
      for (const [c, i] of leaves) index.set(c, i);
      return { indexByCommitment: index, pathForLeaf: (i: number) => tree.path(i) };
    },
    newTree: async () => ({ indexByCommitment: new Map(newLeaves) }),
    oldSpent: async (nf) => spent.has(nf.toLowerCase()),
    newSeen: async (c) => seen.has(c.toLowerCase()),
    escrowFor: async (k) => {
      escrows.push(k);
      return `0x${k.commitment.slice(-40)}` as Address;
    },
    escrowHolds: async () => opts.escrowHolds ?? false,
    proveUnshield: async () => {
      proofs++;
      log.push("prove-unshield");
      return { proofBytes: "0x01" as Hex, publicSignals: [] };
    },
    proveShield: async () => {
      proofs++;
      log.push("prove-shield");
      return { proofBytes: "0x02" as Hex, publicSignals: [] };
    },
    send: async (call) => {
      sends++;
      calls.push(call);
      log.push(`send:${call.args[1].commitment.slice(0, 10)}`);
      if (opts.send) return opts.send(log);
      return `0x${"ab".repeat(32)}` as Hex;
    },
    wait: async (hash) => {
      log.push("wait");
      if (opts.wait instanceof Error) throw opts.wait;
      const r = opts.wait ?? "success";
      if (r === "success") {
        // the router's one transaction: the old note spent, the fresh one in the new vault
        for (const x of store.values()) {
          if (!x.sweepPending || x.txHash !== hash) continue;
          seen.add(x.commitment.toLowerCase());
          if (!newLeaves.has(x.commitment.toLowerCase())) newLeaves.set(x.commitment.toLowerCase(), newLeaves.size);
          if (x.sweptFrom) spent.add(x.sweptFrom.nullifier.toLowerCase());
        }
      }
      return r;
    },
    notes: () => [...store.values()],
    save: async (note) => {
      log.push(`save:${note.commitment.slice(0, 10)}`);
      store.set(note.id, { ...note });
    },
    update: async (id, patch: NotePatch) => {
      const x = store.get(id);
      if (x) store.set(id, { ...x, ...patch });
    },
    drop: (id) => {
      const x = store.get(id);
      if (x?.sweepPending && !x.txHash) store.delete(id);
    },
    now: () => 1_700_000_000_000 + store.size,
  };
  return { env, store, log, seen, spent, newLeaves, calls, escrows, get sends() { return sends; }, get proofs() { return proofs; } };
}

const fresh = (w: { store: Map<string, LocalNote> }) => [...w.store.values()].filter((x) => x.pool === NEW);

// ------------------------------------------------------------------ which notes
{
  const a = await oldNote("a", 1_000_000n);
  const notes: LocalNote[] = [
    a,
    { ...a, id: "other-chain", chainId: 4663 },
    { ...a, id: "new-vault", pool: NEW },
    { ...a, id: "no-secret", secret: "0x" as Hex },
    { ...a, id: "keccak", scheme: "keccak" },
    { ...a, id: "spent", status: "recovered" },
    { ...a, id: "pay-1" },
    { ...a, id: "pending", sweepPending: true },
    { ...a, id: "unfunded", unfunded: true },
    { ...a, id: "scheduled", cashOut: { at: 1 } as unknown as LocalNote["cashOut"] },
    { ...a, id: "proof-out", proofOutAt: 5 },
  ];
  eq(oldVaultNotes(notes, net).map((x) => x.id), ["a"], "only this account's own old-vault notes that wait on nothing move");
  eq(oldVaultBusy(notes, net).map((x) => x.id).sort(), ["keccak", "proof-out", "scheduled", "unfunded"], "the busy ones are listed, not lost");
  eq(oldVaultNotes(notes, { chainId: CHAIN, legacyVault: null }), [], "a network that has not moved has nothing to move");
  const t = moveTotals([a, { ...a, id: "b", amountWei: "3000000" }, { ...a, id: "z", amountWei: "0" }], 50);
  const row = t.get(USDG.toLowerCase())!;
  eq([row.amount, row.moves, row.count], [4_000_000n, 3_980_000n, 2], "totals: what is there and what lands after the 0.5% fee, empty notes left out");
}

// ------------------------------------------------------------------ one note, landing
{
  const a = await oldNote("a", 1_000_000n);
  const w = world([a]);
  const seenStatus: MoveStatus[] = [];
  const r = await moveOne(w.env, a, 50, (s) => seenStatus.push(s));
  eq(r.status, "done", "the note moved");
  eq(r.movesWei, moveAmount(1_000_000n, 50).toString(), "the new note holds the amount less the old vault's fee");
  const f = fresh(w);
  eq(f.length, 1, "one fresh note in the new vault");
  ok(f[0]!.status === "open" && !f[0]!.sweepPending && f[0]!.txHash, "counted once it landed, with its hash");
  eq(f[0]!.leafIndex, 0, "with where it sits in the new vault, so it reads as ready, not confirming");
  ok(f[0]!.secret !== a.secret && f[0]!.commitment !== a.commitment, "under a fresh secret");
  eq(f[0]!.amountWei, "995000", "the fresh note's amount");
  eq(f[0]!.sweptFrom?.id, "a", "tied to the note it came from");
  eq(w.store.get("a")!.status, "recovered", "the old note leaves the balance");
  const save = w.log.findIndex((x) => x.startsWith("save:"));
  const send = w.log.findIndex((x) => x.startsWith("send:"));
  ok(save >= 0 && save < send, "the fresh note is on disk before anything is sent");
  ok(w.log.indexOf("prove-shield") < w.log.indexOf("prove-unshield"), "the new vault's proof comes first");
  eq(seenStatus, ["proving", "sending", "landing", "done"], "progress: proving, sending, landing, done");
  const [spend, dep] = w.calls[0]!.args;
  eq([spend.nullifier.toLowerCase(), spend.amount, dep.commitment, dep.amount], [a.nullifier!.toLowerCase(), 1_000_000n, f[0]!.commitment, 995_000n], "the router call spends the old note into the fresh one");
  eq(w.escrows.length, 1, "the move's escrow is read once");
  eq([w.escrows[0]!.commitment, w.escrows[0]!.amountOut, w.escrows[0]!.amountIn], [f[0]!.commitment, 995_000n, 1_000_000n], "for exactly this move");
}

// ------------------------------------------------------------------ an unshield that landed alone
{
  const a = await oldNote("alone", 1_000_000n);
  // first try: the send's reply is lost, the fresh note waits
  const w = world([a], { send: async () => { throw new MoveSendError("Could not reach the relay.", true); } });
  await moveOne(w.env, a, 50);
  const pending = fresh(w)[0]!;
  ok(pending.sweepPending, "a lost send leaves its fresh note waiting");
  // meanwhile its unshield landed on its own: the old note is spent, the money waits at the escrow
  const w2 = world([...w.store.values()], { spent: new Set([a.nullifier!.toLowerCase()]), escrowHolds: true });
  const r = await moveOne(w2.env, w2.store.get("alone")!, 50);
  eq(r.status, "done", "the next run finishes the same move");
  const [spend, dep] = w2.calls[0]!.args;
  eq([spend.proof, dep.commitment.toLowerCase(), dep.amount], ["0x", pending.commitment.toLowerCase(), 995_000n], "into the same fresh note, with no old-note proof");
  eq(w2.proofs, 1, "only the new note is proved again");
  ok(w2.store.get(pending.id)!.status === "open" && !w2.store.get(pending.id)!.sweepPending, "the fresh note is counted");
  eq(w2.store.get(pending.id)!.leafIndex, 0, "with its place in the new vault");
  eq(w2.store.get("alone")!.status, "recovered", "and the old one retired");
  // spent with an empty escrow: moved or cashed out some other way
  const w3 = world([...w.store.values()], { spent: new Set([a.nullifier!.toLowerCase()]), escrowHolds: false });
  const r3 = await moveOne(w3.env, w3.store.get("alone")!, 50);
  eq([r3.status, w3.sends], ["retired", 0], "spent and nothing waiting: retired, nothing sent");
}

// ------------------------------------------------------------------ nothing left behind
{
  const z = await oldNote("zero", 0n);
  const w = world([z]);
  const r = await moveOne(w.env, z, 50);
  eq([r.status, w.sends, w.proofs], ["retired", 0, 0], "an empty note is retired, nothing proved or sent");
  eq(w.store.get("zero")!.status, "recovered", "and leaves the list");
  const dust = await oldNote("dust", 1n);
  const w2 = world([dust]);
  const r2 = await moveOne(w2.env, dust, 0);
  eq(r2.status, "done", "a 1-unit note still moves when there is no fee");
  const w3 = world([dust]);
  const r3 = await moveOne(w3.env, dust, 10_000);
  eq([r3.status, w3.sends], ["retired", 0], "a note the fee would take whole is retired, never sent");
}
{
  const a = await oldNote("spent-old", 2_000_000n);
  const w = world([a], { spent: new Set([a.nullifier!.toLowerCase()]) });
  const r = await moveOne(w.env, a, 50);
  eq([r.status, w.sends, w.proofs], ["retired", 0, 0], "a note the old vault shows spent is retired, nothing proved");
  eq(w.store.get("spent-old")!.status, "recovered", "and leaves the list");
}

// ------------------------------------------------------------------ held
{
  const a = await oldNote("limit", 5_000_000n);
  const w = world([a], { limit: "Over the deposit limit on Robinhood Chain: at most 1 USDG per deposit." });
  const r = await moveOne(w.env, a, 50);
  eq([r.status, w.sends, fresh(w).length], ["held", 0, 0], "a move the new vault's limit refuses is held, nothing saved or sent");
  ok(r.reason?.includes("deposit limit"), "with the reason");
  eq(w.store.get("limit")!.status, "open", "the note stays in the old vault");
}
{
  const a = await oldNote("not-in-tree", 1_000_000n, {}, false);
  const w = world([a]);
  const r = await moveOne(w.env, a, 50);
  eq([r.status, w.sends], ["held", 0], "a note not in the old tree yet waits");
}
{
  const r = await moveOne({ ...world([]).env, net: { ...net, moveRouter: null } }, await oldNote("x", 1n), 0);
  eq(r.status, "failed", "no router: nothing moves");
  const r2 = await moveOne({ ...world([]).env, net: { ...net, proofSystem: "groth16" } }, await oldNote("y", 1n), 0);
  eq(r2.status, "failed", "a network still on Groth16: nothing moves");
}

// ------------------------------------------------------------------ send fails
{
  const a = await oldNote("refused", 1_000_000n);
  const w = world([a], { send: async () => { throw new MoveSendError("The relay is busy. Try again.", false); } });
  const r = await moveOne(w.env, a, 50);
  eq([r.status, fresh(w).length], ["failed", 0], "a send that surely did not go out drops its fresh note");
  eq(r.reason, "The relay is busy. Try again.", "with the relay's words");
  eq(w.store.get("refused")!.status, "open", "the old note is untouched, ready to try again");
  const again = await moveOne(world([a]).env, a, 50);
  eq(again.status, "done", "and a retry moves it");
}
{
  const a = await oldNote("lost", 1_000_000n);
  const w = world([a], { send: async () => { throw new MoveSendError("Could not reach the relay.", true); } });
  const r = await moveOne(w.env, a, 50);
  eq([r.status, fresh(w).length], ["failed", 1], "a send that may have gone out keeps its fresh note");
  ok(fresh(w)[0]!.sweepPending, "pending, out of the balance until it lands");
  const w2 = world([a], { send: async () => { throw new Error("boom"); } });
  await moveOne(w2.env, a, 50);
  eq(fresh(w2).length, 1, "an unknown error counts as maybe sent");
}
{
  const a = await oldNote("reverted", 1_000_000n);
  const w = world([a], { wait: "reverted" });
  const r = await moveOne(w.env, a, 50);
  eq(r.status, "failed", "a move that reverted failed");
  ok(r.reason?.includes("Nothing moved"), "and says nothing moved");
  ok(fresh(w)[0]!.status === "recovered" && !fresh(w)[0]!.sweepPending, "its fresh note can never land: retired");
  eq(w.store.get("reverted")!.status, "open", "the old note stays");
}
{
  const a = await oldNote("slow", 1_000_000n);
  const w = world([a], { wait: new Error("timeout") });
  const r = await moveOne(w.env, a, 50);
  eq(r.status, "failed", "a move that has not landed yet is not called done");
  ok(r.reason?.includes("Still landing"), "it says it is still landing");
  ok(fresh(w)[0]!.sweepPending && fresh(w)[0]!.txHash, "its fresh note waits with its hash");
  // the next try settles it from the chain, without proving or sending again
  w.seen.add(fresh(w)[0]!.commitment.toLowerCase());
  w.newLeaves.set(fresh(w)[0]!.commitment.toLowerCase(), 3);
  const before = w.sends;
  const r2 = await moveOne(w.env, w.store.get("slow")!, 50);
  eq([r2.status, w.sends - before], ["done", 0], "a later try finds it landed: done, nothing sent again");
  eq(w.store.get("slow")!.status, "recovered", "the old note retired");
  eq(fresh(w)[0]!.leafIndex, 3, "and the fresh note records its place in the new vault");
}
{
  const a = await oldNote("hash-wait", 1_000_000n);
  const w = world([a], { wait: new Error("timeout") });
  await moveOne(w.env, a, 50);
  // now the receipt comes back fine
  const w2 = world([...w.store.values()]);
  const before = w2.sends;
  const r = await moveOne(w2.env, w2.store.get("hash-wait")!, 50);
  eq([r.status, w2.sends - before], ["done", 0], "an earlier send with a hash is waited on, not sent again");
}

// ------------------------------------------------------------------ all of them
{
  const a = await oldNote("m1", 1_000_000n);
  const b = await oldNote("m2", 0n);
  const c = await oldNote("m3", 2_000_000n);
  const w = world([a, b, c]);
  const seen: [number, MoveStatus][] = [];
  const items = await moveAll(w.env, [a, b, c], (it: MoveItem, i: number) => seen.push([i, it.status]));
  eq(items.map((x) => x.status), ["done", "retired", "done"], "every note: moved or retired");
  ok(seen[0]![0] === 0 && seen.findIndex(([i]) => i === 2) > seen.findIndex(([i, s]) => i === 0 && s === "done"), "one after another");
  eq(fresh(w).filter((x) => x.status === "open" && !x.sweepPending).length, 2, "two fresh notes counted");
  ok([a, b, c].every((x) => w.store.get(x.id)!.status === "recovered"), "nothing left in the old vault");
  eq(fresh(w).map((x) => x.leafIndex).sort(), [0, 1], "each fresh note with its own place in the new vault");
  const w2 = world([a], { fee: new Error("rpc down") });
  const failed = await moveAll(w2.env, [a]);
  eq([failed[0]!.status, w2.sends], ["failed", 0], "a fee that can't be read stops before anything is proved");
}

// ------------------------------------------------------------------ moved before the leaf was recorded
{
  // Robinhood Chain mainnet, 8-9 Dec 2026: notes moved, counted, and saved with no leaf index,
  // so Home said "Confirming..." under each one for good. The move router shielded them, so
  // the wallet's own deposit logs never list them: the new vault's tree is where they are.
  const movedNote = async (id: string, extra: Partial<LocalNote> = {}): Promise<LocalNote> => {
    const b = await makeBoundNotePoseidon(995_000n, USDG);
    return {
      id: `pqm-${id}`,
      chainId: CHAIN,
      pool: NEW,
      asset: USDG,
      amountWei: "995000",
      commitment: b.commitment,
      secret: b.secret,
      nullifier: b.nullifier,
      bound: true,
      scheme: "poseidon",
      from: OWNER,
      createdAt: 2,
      status: "open",
      source: "local",
      sweptFrom: { id: `old-${id}`, nullifier: `0x${id.padStart(64, "0")}` as Hex },
      ...extra,
    };
  };
  const a = await movedNote("1");
  const b = await movedNote("2");
  const notYet = await movedNote("3");
  const known = await movedNote("4", { leafIndex: 7 });
  const pending = await movedNote("5", { sweepPending: true });
  const gone = await movedNote("6", { status: "recovered" });
  const elsewhere = await movedNote("7", { chainId: 4663 });
  const deposit = { ...(await movedNote("8")), id: "dep-8", sweptFrom: undefined };
  const unfunded = await movedNote("9", { unfunded: true });
  // a restore keeps the id's kind, gives a new id and drops the leaf index (and the link, when it would name a note here)
  const restored = { ...(await movedNote("10")), id: "pqm-1796900000000-0a1b2c3d4e5f6071", sweptFrom: undefined };
  const w = world([a, b, notYet, known, pending, gone, elsewhere, deposit, unfunded, restored]);
  for (const x of [a, deposit, b, pending, gone, elsewhere, restored]) w.newLeaves.set(x.commitment.toLowerCase(), w.newLeaves.size);
  let reads = 0;
  const env = { ...w.env, newTree: () => { reads++; return w.env.newTree(); } };
  eq(await confirmNoteLeaves(env), true, "notes moved before the leaf was recorded are confirmed");
  eq([w.store.get(a.id)!.leafIndex, w.store.get(b.id)!.leafIndex], [0, 2], "each at its place in the new vault's tree");
  eq(w.store.get(restored.id)!.leafIndex, 6, "a moved note brought back by a restore too");
  eq(reads, 1, "one read of the new vault's tree for all of them");
  eq(w.store.get(notYet.id)!.leafIndex, undefined, "a note not in the tree yet keeps waiting");
  eq(w.store.get(known.id)!.leafIndex, 7, "a note that knows its place is left alone");
  eq(w.store.get(deposit.id)!.leafIndex, 1, "a deposit counted without its place finds it too");
  ok(
    [pending, gone, elsewhere, unfunded].every((x) => w.store.get(x.id)!.leafIndex === undefined),
    "a move still landing, a spent note, another chain's note and a note not in the vault yet are left alone"
  );
  ok(w.store.get(a.id)!.status === "open" && !w.store.get(a.id)!.sweepPending, "nothing else about them changes");
  // the next load: the one that was not in the tree yet is there now
  w.newLeaves.set(notYet.commitment.toLowerCase(), w.newLeaves.size);
  eq(await confirmNoteLeaves(env), true, "a note the tree did not have yet is confirmed on a later load");
  eq(w.store.get(notYet.id)!.leafIndex, 7, "at its place");
  reads = 0;
  eq(await confirmNoteLeaves(env), false, "then there is nothing to confirm");
  eq(reads, 0, "and nothing is read");
  const broken = world([notYet]);
  const failing = { ...broken.env, newTree: async () => { throw new Error("rpc down"); } };
  eq(await confirmNoteLeaves(failing), false, "a tree that can't be read changes nothing");
  eq(broken.store.get(notYet.id)!.leafIndex, undefined, "and the note waits for the next load");
  // a move whose tree read fails right after it lands is still counted, and confirmed on the next load
  const c = await oldNote("tree-down", 1_000_000n);
  const w3 = world([c]);
  const r = await moveOne({ ...w3.env, newTree: async () => { throw new Error("rpc down"); } }, c, 50);
  const landed = fresh(w3)[0]!;
  ok(r.status === "done" && landed.status === "open" && !landed.sweepPending, "a tree read that fails never holds up a move that landed");
  eq(landed.leafIndex, undefined, "it lands without its place");
  eq(await confirmNoteLeaves(w3.env), true, "and the next load finds it");
  eq(w3.store.get(landed.id)!.leafIndex, 0, "in the new vault's tree");
}

// ------------------------------------------------------------------ restored: every kind of note, in its own vault
{
  // A restore from a backup file rebuilds each note without its leaf index (lib/shield restoredNote),
  // and on load only the wallet's own deposits got it back (the deposit scan lists the Shielded logs
  // whose `from` is the wallet). A received payment, change from a private send, a claimed link and
  // a swap output stayed on "Confirming..." for good. Each finds its place in its own vault's tree.
  const noteIn = async (id: string, pool: Address, extra: Partial<LocalNote> = {}): Promise<LocalNote> => {
    const b = await makeBoundNotePoseidon(2_000_000n, USDG);
    return {
      id,
      chainId: CHAIN,
      pool,
      asset: USDG,
      amountWei: "2000000",
      commitment: b.commitment,
      secret: b.secret,
      nullifier: b.nullifier,
      bound: true,
      scheme: "poseidon",
      from: OWNER,
      createdAt: 3,
      status: "open",
      source: "local",
      ...extra,
    };
  };
  // ids as a restore gives them: the kind kept, the rest new
  const received = await noteIn("imp-1796900000000-0a1b2c3d4e5f6071", NEW, { note: "Invoice 042" });
  const change = await noteIn("chg-1796900000000-1a1b2c3d4e5f6071", NEW);
  const swapOut = await noteIn("sw-1796900000000-2a1b2c3d4e5f6071", NEW);
  const deposit = await noteIn("1796900000000-0x3a1b2c3d4e5f6071", NEW);
  const claimedOld = await noteIn("imp-1796900000000-4a1b2c3d4e5f6071", OLD);
  const changeOld = await noteIn("chg-1796900000000-5a1b2c3d4e5f6071", OLD, { cashOut: { at: 1 } as unknown as LocalNote["cashOut"] });
  const notYetNew = await noteIn("imp-1796900000000-6a1b2c3d4e5f6071", NEW);
  const notYetOld = await noteIn("chg-1796900000000-7a1b2c3d4e5f6071", OLD);
  const spent = await noteIn("imp-1796900000000-8a1b2c3d4e5f6071", NEW, { status: "recovered", restoredSpent: true });
  const waiting = await noteIn("imp-1796900000000-9a1b2c3d4e5f6071", NEW, { unfunded: true });
  const all = [received, change, swapOut, deposit, claimedOld, changeOld, notYetNew, notYetOld, spent, waiting];
  // each vault's tree, apart: a commitment's place in one says nothing about the other
  const newIdx = new Map<string, number>();
  const oldIdx = new Map<string, number>();
  [received, change, swapOut, deposit, spent, waiting].forEach((x, i) => newIdx.set(x.commitment.toLowerCase(), 20 + i));
  [claimedOld, changeOld].forEach((x, i) => oldIdx.set(x.commitment.toLowerCase(), 40 + i));
  oldIdx.set(received.commitment.toLowerCase(), 99);
  newIdx.set(claimedOld.commitment.toLowerCase(), 98);
  const leafWorld = (notes: LocalNote[], n0: typeof net | { chainId: number; pool: Address; legacyVault: null } = net) => {
    const store = new Map(notes.map((x) => [x.id, { ...x }]));
    const patches: NotePatch[] = [];
    const reads = { new: 0, old: 0 };
    const fail = { new: false, old: false };
    const env = {
      net: n0,
      notes: () => [...store.values()],
      update: async (id: string, patch: NotePatch) => {
        patches.push(patch);
        const x = store.get(id);
        if (x) store.set(id, { ...x, ...patch });
      },
      newTree: async () => {
        reads.new++;
        if (fail.new) throw new Error("rpc down");
        return { indexByCommitment: new Map(newIdx) };
      },
      oldTree: async () => {
        reads.old++;
        if (fail.old) throw new Error("rpc down");
        return { indexByCommitment: new Map(oldIdx) };
      },
    };
    return { env, store, patches, reads, fail, at: (x: LocalNote) => store.get(x.id)!.leafIndex };
  };
  const w = leafWorld(all);
  eq(await confirmNoteLeaves(w.env), true, "restored notes counted without their place are confirmed");
  eq(
    [w.at(received), w.at(change), w.at(swapOut), w.at(deposit)],
    [20, 21, 22, 23],
    "a received payment, change, a swap output and a deposit: each at its place in the new vault's tree"
  );
  eq([w.at(claimedOld), w.at(changeOld)], [40, 41], "a claimed link and change still in the old vault: at their place in the old vault's tree");
  eq([w.reads.new, w.reads.old], [1, 1], "each vault's tree read once for all of them");
  eq([w.at(notYetNew), w.at(notYetOld)], [undefined, undefined], "a note not in its vault's tree yet keeps waiting");
  eq([w.at(spent), w.at(waiting)], [undefined, undefined], "a spent note and one not in the vault yet are left alone");
  ok(w.patches.length === 6 && w.patches.every((p) => Object.keys(p).join() === "leafIndex"), "nothing is written but the leaf index");
  ok(
    all.every((x) => {
      const { leafIndex: _, ...rest } = w.store.get(x.id)!;
      return JSON.stringify(rest) === JSON.stringify(x);
    }),
    "nothing else about any note changes"
  );
  // the next sync: the two that were not in their trees yet are there now
  newIdx.set(notYetNew.commitment.toLowerCase(), 26);
  oldIdx.set(notYetOld.commitment.toLowerCase(), 42);
  eq(await confirmNoteLeaves(w.env), true, "a note its tree did not have yet is confirmed on a later sync");
  eq([w.at(notYetNew), w.at(notYetOld), w.reads.new, w.reads.old], [26, 42, 2, 2], "each from its own vault, each tree read once more");
  eq(await confirmNoteLeaves(w.env), false, "then there is nothing to confirm");
  eq([w.reads.new, w.reads.old], [2, 2], "and nothing is read");
  // only the new vault's notes need it: the old vault's tree is never read (and the other way round)
  const onlyNew = leafWorld([received, change]);
  await confirmNoteLeaves(onlyNew.env);
  eq([onlyNew.reads.new, onlyNew.reads.old], [1, 0], "only the vault a note needs is read");
  const onlyOld = leafWorld([claimedOld]);
  await confirmNoteLeaves(onlyOld.env);
  eq([onlyOld.reads.new, onlyOld.reads.old, onlyOld.at(claimedOld)], [0, 1, 40], "the old vault alone, when only its notes need it");
  // one vault's tree that can't be read holds up nothing in the other
  const half = leafWorld([received, claimedOld]);
  half.fail.old = true;
  eq(await confirmNoteLeaves(half.env), true, "the new vault's notes are confirmed when the old vault can't be read");
  eq([half.at(received), half.at(claimedOld)], [20, undefined], "and the old vault's wait for the next sync");
  // a network that never moved: its one vault is `pool`, and there is no old one to read
  const unmoved = leafWorld([{ ...claimedOld, id: "imp-1796900000000-aa1b2c3d4e5f6071" }], { chainId: CHAIN, pool: OLD, legacyVault: null });
  newIdx.set(claimedOld.commitment.toLowerCase(), 12);
  eq(await confirmNoteLeaves(unmoved.env), true, "on a network that never moved, its vault's notes are confirmed");
  eq([unmoved.store.get("imp-1796900000000-aa1b2c3d4e5f6071")!.leafIndex, unmoved.reads.old], [12, 0], "from its own vault's tree");
  // a note in a vault this network doesn't have (an earlier deploy) is never read for
  const stray = leafWorld([{ ...received, pool: ROUTER }]);
  eq([await confirmNoteLeaves(stray.env), stray.reads.new, stray.reads.old], [false, 0, 0], "a note in a vault this network doesn't use is left alone");
}

// ------------------------------------------------------------------ copy
const lib = readFileSync(new URL("../src/lib/vaultMove.ts", import.meta.url), "utf8") + readFileSync(new URL("../src/lib/vaultMoveApp.ts", import.meta.url), "utf8");
const strings = [...lib.matchAll(/"([^"\n]{12,})"/g)].map((m) => m[1]!).filter((s) => /\s/.test(s));
ok(strings.length > 5, "the copy is read");
ok(strings.every((s) => !s.includes("—")), "no em dash in the copy");
ok(strings.every((s) => !/quantum-proof|happy to/i.test(s)), "no banned words");
ok(strings.every((s) => !/\b(Relay|Circle|NEAR)\b/.test(s)), "no infrastructure named");

console.log(`vault move: ${n} passed`);
