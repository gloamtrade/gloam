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
 * Run: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-vault-move.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { IncrementalMerkleTreePoseidon, makeBoundNotePoseidon, moveAmount } from "@gloamtrade/sdk";
import type { Address, Hex } from "viem";
import type { LocalNote } from "../src/lib/shield";
import type { MoveEscrowKey, VaultMove } from "@gloamtrade/sdk";
import type { NotePatch, MoveEnv, MoveItem, MoveStatus } from "../src/lib/vaultMove";

const { moveOne, moveAll, oldVaultNotes, oldVaultBusy, moveTotals, MoveSendError } = await import("../src/lib/vaultMove");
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
  return { env, store, log, seen, spent, calls, escrows, get sends() { return sends; }, get proofs() { return proofs; } };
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
  const before = w.sends;
  const r2 = await moveOne(w.env, w.store.get("slow")!, 50);
  eq([r2.status, w.sends - before], ["done", 0], "a later try finds it landed: done, nothing sent again");
  eq(w.store.get("slow")!.status, "recovered", "the old note retired");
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
  const w2 = world([a], { fee: new Error("rpc down") });
  const failed = await moveAll(w2.env, [a]);
  eq([failed[0]!.status, w2.sends], ["failed", 0], "a fee that can't be read stops before anything is proved");
}

// ------------------------------------------------------------------ copy
const lib = readFileSync(new URL("../src/lib/vaultMove.ts", import.meta.url), "utf8") + readFileSync(new URL("../src/lib/vaultMoveApp.ts", import.meta.url), "utf8");
const strings = [...lib.matchAll(/"([^"\n]{12,})"/g)].map((m) => m[1]!).filter((s) => /\s/.test(s));
ok(strings.length > 5, "the copy is read");
ok(strings.every((s) => !s.includes("—")), "no em dash in the copy");
ok(strings.every((s) => !/quantum-proof|happy to/i.test(s)), "no banned words");
ok(strings.every((s) => !/\b(Relay|Circle|NEAR)\b/.test(s)), "no infrastructure named");

console.log(`vault move: ${n} passed`);
