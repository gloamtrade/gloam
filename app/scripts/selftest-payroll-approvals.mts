/**
 * Self-test: payroll approvals (lib/payrollApproval), a second person approving
 * a run before the payer's device proves or sends any of it.
 *
 * Covers: the signed run (any change to a run, its lines or its order makes
 * the approval stale); expiry and dates a wallet can't have meant; a signer who
 * is not listed, the payer approving their own run, a Gloam name approver whose
 * name moved or can't be read, and a forged signature; rejections and their
 * reasons; the plain-text and chain-domain forms wallets fall back to; the wait
 * on a change to the approvers; the request and reply links (a line changed in
 * a link is caught); the engine refusing to prove or send a run without a
 * valid approval while still settling a payment already on record; a scheduled
 * run through the relay sending nothing without an approval, and the relay
 * getting the same request as before with one; and the flag off changing
 * nothing.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-payroll-approvals.mts
 */
import assert from "node:assert/strict";
import "./browser-shim.mjs";
import type { Address, Hex, PublicClient } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  IncrementalMerkleTreePoseidon,
  fieldToHex,
  hexToField,
  noteCommitmentPoseidon,
  noteNullifierPoseidon,
  randomSecretField,
} from "@gloamtrade/sdk";

const { getActiveNetwork } = await import("../src/lib/networks");
const { saveLocalNote } = await import("../src/lib/shield");
const { loadBatches, newBatch, runPayroll, saveBatch } = await import("../src/lib/payroll");
const { attachApproval } = await import("../src/lib/payrollStore");
const { relayTransfer } = await import("../src/lib/relay/client");
const A = await import("../src/lib/payrollApproval");
const { payrollApprovalsFrom } = await import("../src/lib/payrollApprovalsFlag");
const Store = await import("../src/lib/payrollApprovalStore");
type LocalNote = import("../src/lib/shield").LocalNote;
type PayrollBatch = import("../src/lib/payroll").PayrollBatch;
type PayrollEngineDeps = import("../src/lib/payroll").PayrollEngineDeps;
type SyncedTree = import("../src/lib/treeSync").SyncedTree;
type Approver = import("../src/lib/payrollApproval").Approver;
type StoredApproval = import("../src/lib/payrollApproval").StoredApproval;
type ApprovalMessage = import("../src/lib/payrollApproval").ApprovalMessage;

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log(`ok  ${name}`);
}

const net = getActiveNetwork();
const POOL = net.pool as Address;
const ASSET = "0x00000000000000000000000000000000000000ee" as Address;
const lc = (h: string) => h.toLowerCase();
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

// ------------------------------------------------------------------ wallets

const wallet = () => privateKeyToAccount(generatePrivateKey());
const payer = wallet();
const approver = wallet();
const stranger = wallet();
const listed: Approver[] = [{ kind: "wallet", address: approver.address }];

/**
 * A run of `amounts`. The checks on the signed run mix Gloam addresses and claim links;
 * the engine tests pay claim links only (`links`), since a made-up Gloam address can't be sealed to.
 */
function runFor(
  employer: Address,
  amounts: bigint[],
  extra: { schedule?: { id: string; payday: string }; title?: string; links?: boolean } = {}
): PayrollBatch {
  return newBatch({
    title: extra.title ?? "December",
    chainId: net.chainId,
    pool: POOL,
    asset: ASSET,
    employer,
    relay: true,
    schedule: extra.schedule,
    rows: amounts.map((amount, i) => ({
      line: i + 1,
      name: `Person ${i + 1}`,
      recipient: i % 2 || extra.links ? "" : `gloamr1.person-${i + 1}-${"x".repeat(120)}`,
      kind: i % 2 || extra.links ? ("link" as const) : ("gloam" as const),
      amountInput: amount.toString(),
      amount,
      note: i === 0 ? "December salary" : "",
      error: null,
    })),
  });
}

type Signer = ReturnType<typeof wallet>;

/** What the approver's page does: sign the run as summarised, return the reply. */
async function sign(
  by: Signer,
  run: PayrollBatch,
  salt: Hex,
  opts: { decision?: "approve" | "reject"; reason?: string; now?: number; tweak?: (m: ApprovalMessage) => ApprovalMessage; form?: "typed" | "text" | "chain" } = {}
) {
  let m = A.approvalMessage({
    run: A.runSummary(run, salt),
    decision: opts.decision ?? "approve",
    reason: opts.reason,
    approver: by.address,
    now: opts.now,
  });
  if (opts.tweak) m = opts.tweak(m);
  const typed = A.approvalTypedData(m);
  const signature =
    opts.form === "text"
      ? await by.signMessage({ message: A.approvalText(m) })
      : opts.form === "chain"
        ? await by.signTypedData({ ...typed, domain: { ...A.APPROVAL_DOMAIN, chainId: 4663 } })
        : await by.signTypedData(typed);
  return { v: 1 as const, ...m, signature };
}

async function approve(run: PayrollBatch, by: Signer = approver, opts: Parameters<typeof sign>[3] = {}): Promise<StoredApproval> {
  const salt = A.newSalt();
  return { salt, reply: await sign(by, run, salt, opts) };
}

const check = (run: PayrollBatch, approval: StoredApproval | undefined, approvers: Approver[] = listed, now = Date.now(), more = {}) =>
  A.checkRunApproval({ run, approval, approvers, now, ...more });

// ------------------------------------------------------------------ the signed run

await test("an approval signed over the run checks out, and the reply carries no line", async () => {
  const run = runFor(payer.address, [1_000n, 2_500n, 700n]);
  const approval = await approve(run);
  const r = await check(run, approval);
  assert.equal(r.ok, true);
  assert.equal(approval.reply.run.total, "4200");
  assert.equal(approval.reply.run.people, 3);
  const text = JSON.stringify(approval.reply);
  for (const row of run.rows) {
    assert.equal(text.includes(row.name), false, "no name in the reply");
    if (row.recipient) assert.equal(text.includes(row.recipient), false, "no Gloam address in the reply");
  }
  assert.equal(text.includes("December salary"), false, "no note in the reply");
});

await test("any change to the run after it was signed makes the approval stale", async () => {
  const base = runFor(payer.address, [1_000n, 2_500n, 700n], { schedule: { id: "ps-1", payday: "2026-12-31" } });
  const approval = await approve(base);
  assert.equal((await check(base, approval)).ok, true);
  const copy = (): PayrollBatch => structuredClone(base);
  const changes: [string, (b: PayrollBatch) => void][] = [
    ["an amount", (b) => (b.rows[1].amount = "2501")],
    ["a Gloam address", (b) => (b.rows[0].recipient = b.rows[0].recipient.replace("person-1", "person-9"))],
    ["a name", (b) => (b.rows[2].name = "Someone else")],
    ["a note", (b) => (b.rows[0].note = "Bonus")],
    ["a payee kind", (b) => (b.rows[1].kind = "gloam")],
    ["a Gloam name", (b) => (b.rows[0].payName = "ada")],
    ["one more person", (b) => b.rows.push({ ...b.rows[1], id: "extra" })],
    ["one person fewer", (b) => b.rows.pop()],
    ["the order", (b) => b.rows.reverse()],
    ["the title", (b) => (b.title = "December, again")],
    ["the asset", (b) => (b.asset = "0x00000000000000000000000000000000000000ef")],
    ["the network", (b) => (b.chainId = b.chainId + 1)],
    ["the vault", (b) => (b.pool = "0x0000000000000000000000000000000000000001")],
    ["the payer", (b) => (b.employer = stranger.address)],
    ["the schedule", (b) => (b.scheduleId = "ps-2")],
    ["the payday", (b) => (b.payday = "2027-01-31")],
    ["the run id", (b) => (b.id = "pr-other")],
  ];
  for (const [what, change] of changes) {
    const b = copy();
    change(b);
    const r = await check(b, approval);
    assert.equal(r.ok, false, `${what} changed`);
    assert.equal(!r.ok && r.code, "changed", `${what} changed`);
  }
  // A status or receipt on a row is not part of the run: a run part paid still matches.
  const going = copy();
  going.rows[0].status = "paid";
  going.rows[0].txHash = "0x01";
  going.relay = false;
  assert.equal((await check(going, approval)).ok, true, "statuses, receipts and the relay switch are not signed");
  // The reply's own copy of the run is never trusted: a signature over a changed copy fails.
  const forged = structuredClone(approval);
  forged.reply.run.total = "1";
  assert.equal((await check(base, forged)).ok, false);
});

await test("an approval lasts three days, and dates a wallet can't have meant are refused", async () => {
  const run = runFor(payer.address, [500n]);
  const now = Date.now();
  const approval = await approve(run, approver, { now });
  const expires = approval.reply.expiresAt * 1000;
  assert.equal(expires - Math.floor(now / 1000) * 1000, A.APPROVAL_TTL_MS);
  assert.equal((await check(run, approval, listed, expires - 1)).ok, true, "still good just before");
  const late = await check(run, approval, listed, expires);
  assert.equal(!late.ok && late.code, "expired");
  assert.equal(!late.ok && late.message, A.APPROVAL_EXPIRED);
  // signed to last longer than the longest allowed
  const long = await approve(run, approver, { tweak: (m) => ({ ...m, expiresAt: m.signedAt + 8 * 24 * 3600 }) });
  const longR = await check(run, long);
  assert.equal(!longR.ok && longR.code, "bad");
  // dated well ahead of now
  const ahead = await approve(run, approver, { now: now + HOUR });
  const aheadR = await check(run, ahead, listed, now);
  assert.equal(!aheadR.ok && aheadR.code, "bad");
  // expiring before it was signed
  const back = await approve(run, approver, { tweak: (m) => ({ ...m, expiresAt: m.signedAt - 1 }) });
  assert.equal((await check(run, back)).ok, false);
});

await test("only a listed approver counts, never the payer, never a forged signature", async () => {
  const run = runFor(payer.address, [900n, 100n]);
  const byStranger = await approve(run, stranger);
  const r = await check(run, byStranger);
  assert.equal(!r.ok && r.code, "not_listed");
  assert.match(!r.ok ? r.message : "", /not one of your approvers/);
  // the payer can't approve their own run, even if their wallet were on the list
  const own = await approve(run, payer);
  const ownR = await check(run, own, [...listed, { kind: "wallet", address: payer.address }]);
  assert.equal(!ownR.ok && ownR.code, "self");
  // a stranger signing a reply that names the listed approver
  const forged = await approve(run, stranger, { tweak: (m) => ({ ...m, approver: approver.address }) });
  const forgedR = await check(run, forged);
  assert.equal(!forgedR.ok && forgedR.code, "bad");
  // no approval at all
  const none = await check(run, undefined);
  assert.equal(!none.ok && none.code, "missing");
  // an approver taken off the list no longer counts
  const good = await approve(run);
  assert.equal((await check(run, good, [{ kind: "wallet", address: stranger.address }])).ok, false);
});

await test("a Gloam name approves through the wallet it was pinned to, while it still holds the name", async () => {
  const run = runFor(payer.address, [1_000n]);
  const byName: Approver[] = [{ kind: "name", name: "ada", holder: approver.address }];
  const approval = await approve(run);
  const held = await check(run, approval, byName, Date.now(), { readHolder: async () => approver.address });
  assert.equal(held.ok, true);
  const moved = await check(run, approval, byName, Date.now(), { readHolder: async () => stranger.address });
  assert.equal(!moved.ok && moved.code, "not_listed");
  assert.match(!moved.ok ? moved.message : "", /@ada is held by another wallet/);
  const gone = await check(run, approval, byName, Date.now(), { readHolder: async () => null });
  assert.equal(!gone.ok && gone.code, "not_listed");
  const down = await check(run, approval, byName, Date.now(), { readHolder: async () => "failed" as const });
  assert.equal(!down.ok && down.code, "name_failed");
  const threw = await check(run, approval, byName, Date.now(), {
    readHolder: async () => {
      throw new Error("rpc down");
    },
  });
  assert.equal(!threw.ok && threw.code, "name_failed");
  // whoever holds the name now can't approve with it: the pin is the wallet it had when added
  const newHolder = await approve(run, stranger);
  const nh = await check(run, newHolder, byName, Date.now(), { readHolder: async () => stranger.address });
  assert.equal(nh.ok, false);
});

await test("a rejection stops the run and says why, in one clean line", async () => {
  const run = runFor(payer.address, [1_000n]);
  const salt = A.newSalt();
  const reply = await sign(approver, run, salt, { decision: "reject", reason: "  Bonus line\nis too high\u202e " });
  assert.equal(reply.reason, "Bonus line is too high");
  const r = await check(run, { salt, reply });
  assert.equal(!r.ok && r.code, "rejected");
  assert.match(!r.ok ? r.message : "", /Rejected by 0x.{4}….{4}: Bonus line is too high/);
  assert.equal(A.cleanReason("x".repeat(500)).length, A.REASON_MAX);
  // a rejection signed by someone off the list says nothing
  const fake = await sign(stranger, run, salt, { decision: "reject", reason: "no" });
  const f = await check(run, { salt, reply: fake });
  assert.equal(!f.ok && f.code, "not_listed");
  // an approval never carries a reason
  assert.equal(A.isReply({ ...(await sign(approver, run, salt)), reason: "sneaky" }), false);
});

await test("the forms wallets fall back to (plain text, a chainId in the domain) and smart wallets", async () => {
  const run = runFor(payer.address, [42n]);
  assert.equal((await check(run, await approve(run, approver, { form: "text" }))).ok, true, "plain text");
  assert.equal((await check(run, await approve(run, approver, { form: "chain" }))).ok, true, "chainId in the domain");
  // A smart-wallet approver: its signature doesn't recover, the on-chain check decides.
  const safe = "0x00000000000000000000000000000000005afe00" as Address;
  const salt = A.newSalt();
  const m = A.approvalMessage({ run: A.runSummary(run, salt), decision: "approve", approver: safe });
  const reply = { v: 1 as const, ...m, signature: "0x1234" as Hex };
  const seen: Address[] = [];
  const yes = await check(run, { salt, reply }, [{ kind: "wallet", address: safe }], Date.now(), {
    contractCheck: async (a: { signer: Address; chainId: number }) => {
      seen.push(a.signer);
      assert.equal(a.chainId, run.chainId, "checked on the run's own chain");
      return true;
    },
  });
  assert.equal(yes.ok, true);
  assert.deepEqual(seen, [A.approvalMessage({ run: A.runSummary(run, salt), decision: "approve", approver: safe }).approver]);
  const no = await check(run, { salt, reply }, [{ kind: "wallet", address: safe }], Date.now(), { contractCheck: async () => false });
  assert.equal(!no.ok && no.code, "bad");
});

// ------------------------------------------------------------------ approvers

await test("approvers: on at once from none, every later change waits a day", async () => {
  const t0 = Date.UTC(2026, 11, 1);
  const a: Approver = { kind: "wallet", address: approver.address };
  const b: Approver = { kind: "name", name: "ada", holder: stranger.address };
  const on = A.changePolicy(null, [a], t0);
  assert.deepEqual(A.approversNow(on, t0), [a], "turning it on is at once");
  assert.equal(on.pending, undefined);
  const off = A.changePolicy(on, [], t0 + HOUR);
  assert.deepEqual(A.approversNow(off, t0 + HOUR), [a], "turning it off waits");
  assert.deepEqual(A.approversNext(off, t0 + HOUR), []);
  assert.deepEqual(A.approversNow(off, t0 + HOUR + A.POLICY_DELAY_MS - 1), [a]);
  assert.deepEqual(A.approversNow(off, t0 + HOUR + A.POLICY_DELAY_MS), [], "and applies once the day is up");
  const added = A.changePolicy(on, [a, b], t0 + HOUR);
  assert.deepEqual(A.approversNow(added, t0 + 2 * HOUR), [a], "adding one waits too (no quick self-approver)");
  const again = A.changePolicy(added, [b], t0 + 5 * HOUR);
  assert.equal(again.pending?.at, t0 + 5 * HOUR + A.POLICY_DELAY_MS, "a second change restarts the wait");
  const cancel = A.changePolicy(again, [a], t0 + 6 * HOUR);
  assert.equal(cancel.pending, undefined, "asking for what is in force cancels the change");
  assert.deepEqual(A.approversNow(cancel, t0 + 3 * DAY), [a]);
  assert.deepEqual(A.parseApproverInput("@Ada"), { kind: "name", name: "ada" });
  assert.equal("error" in A.parseApproverInput("0x1234"), true);
  assert.deepEqual(A.parseApproverInput(approver.address.toLowerCase()), { kind: "wallet", address: approver.address });
  assert.equal("error" in A.parseApproverInput("a"), true);
});

await test("approvers and asks are kept sealed in this browser, per account", async () => {
  const run = runFor(payer.address, [10n]);
  await Store.setApprovers(listed);
  await Store.saveAsk({ batch: run, source: "draft", salt: A.newSalt(), askedAt: Date.now(), withLines: false });
  const raw = globalThis.localStorage.getItem(Store.STORE_KEY) ?? "";
  assert.ok(raw.length > 0, "stored");
  assert.equal(raw.includes(approver.address.slice(2)), false, "approvers are sealed");
  assert.equal(raw.includes("Person 1"), false, "names are sealed");
  const state = await Store.loadApprovals();
  assert.deepEqual(A.approversNow(state.policy, Date.now()), listed);
  assert.equal(state.asks[0].batch.id, run.id);
  const reply = (await approve(run)).reply;
  await Store.saveReply(run.id, reply);
  assert.equal((await Store.loadApprovals()).asks[0].reply?.signature, reply.signature);
  await Store.removeAsk(run.id);
  assert.equal((await Store.loadApprovals()).asks.length, 0);
  await Store.setApprovers([]);
  assert.deepEqual(A.approversNow((await Store.loadApprovals()).policy, Date.now()), listed, "turning off waits a day here too");
});

// ------------------------------------------------------------------ links

await test("request and reply links: data in the fragment only, and a changed line is caught", async () => {
  const run = runFor(payer.address, [1_000n, 2_000n, 3_000n]);
  const salt = A.newSalt();
  const summary = A.runSummary(run, salt);
  const plain = A.requestLink("https://gloam.trade", { v: 1, run: summary });
  assert.ok(plain.startsWith("https://gloam.trade/app/payroll/approve#r="), "everything after #");
  const read = A.readRequest(plain);
  assert.ok(read.ok && read.lines === null && A.sameRun(read.request.run, summary));
  assert.equal(new URL(plain).search, "", "nothing in the query string");
  for (const row of run.rows) assert.equal(decodeURIComponent(plain).includes(row.name), false, "a summary link has no names");

  const full = A.requestLink("https://gloam.trade", { v: 1, run: summary, lines: A.approvalLines(run.rows), salt });
  const withLines = A.readRequest(full);
  assert.ok(withLines.ok && withLines.lines?.length === 3);
  // the same link with one amount changed: its lines no longer hash to the run
  const payload = JSON.parse(Buffer.from(full.split("#r=")[1], "base64url").toString("utf8"));
  payload.lines[1].amount = "2001";
  const tampered = `https://gloam.trade/app/payroll/approve#r=${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  const bad = A.readRequest(tampered);
  assert.equal(bad.ok, false);
  assert.match(!bad.ok ? bad.message : "", /changed after it was made/);
  payload.lines[1].amount = "2000";
  payload.run.total = "6001";
  assert.equal(A.readRequest(`#r=${Buffer.from(JSON.stringify(payload)).toString("base64url")}`).ok, false, "total off");
  assert.equal(A.readRequest("#r=not-json").ok, false);
  assert.equal(A.readRequest("").ok, false);

  const reply = await sign(approver, run, salt);
  const back = A.replyLink("https://gloam.trade", reply);
  assert.ok(back.startsWith("https://gloam.trade/app/payroll#approval="));
  assert.ok(A.hasReply(new URL(back).hash));
  assert.deepEqual(A.readReply(back), reply, "a pasted link");
  assert.deepEqual(A.readReply(back.split("#")[1]), reply, "a pasted fragment");
  assert.deepEqual(A.readReply(back.split("#approval=")[1]), reply, "a pasted payload");
  assert.equal(A.readReply(plain), null, "a request is not a reply");
  assert.equal(A.readReply("hello"), null);
});

// ------------------------------------------------------------------ the engine

type Transfer = { root: Hex; nullifier: Hex; commitments: readonly [Hex, Hex] };

/** The vault, following transfer's rules (a cut of scripts/selftest-payroll.mts mockPool). */
function mockPool() {
  const tree = new IncrementalMerkleTreePoseidon();
  const index = new Map<string, number>();
  const roots = new Set<string>();
  const spent = new Set<string>();
  const receipts = new Map<string, "success" | "reverted">();
  const held = new Map<string, Transfer>();
  let n = 0;
  const nextHash = () => `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
  async function insert(c: Hex) {
    index.set(lc(c), await tree.insert(hexToField(c)));
    roots.add(lc(fieldToHex(tree.currentRoot)));
  }
  async function apply(t: Transfer) {
    const ok = roots.has(lc(t.root)) && !spent.has(lc(t.nullifier)) && t.commitments.every((c) => !index.has(lc(c)));
    if (ok) {
      spent.add(lc(t.nullifier));
      for (const c of t.commitments) await insert(c);
    }
    return ok;
  }
  return {
    insert,
    index,
    async land(t: Transfer): Promise<Hex> {
      const hash = nextHash();
      receipts.set(hash, (await apply(t)) ? "success" : "reverted");
      return hash;
    },
    hold(t: Transfer): Hex {
      const hash = nextHash();
      held.set(hash, t);
      return hash;
    },
    async mine(hash: Hex) {
      const t = held.get(hash)!;
      held.delete(hash);
      receipts.set(hash, (await apply(t)) ? "success" : "reverted");
    },
    client: {
      getBlockNumber: async () => BigInt(1),
      readContract: async ({ functionName, args }: { functionName: string; args: [Hex] }) => {
        if (functionName === "isSpent") return spent.has(lc(args[0]));
        if (functionName === "commitmentSeen") return index.has(lc(args[0]));
        throw new Error(`unexpected read ${functionName}`);
      },
      getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
        const status = receipts.get(hash);
        if (!status) throw new Error("Transaction receipt could not be found.");
        return { status };
      },
    } as unknown as PublicClient,
    waitForTx: async (hash: Hex) => {
      const status = receipts.get(hash);
      if (!status) throw new Error("Timed out while waiting for transaction.");
      return status;
    },
    syncTree: async () =>
      ({
        scheme: "poseidon",
        leaves: [],
        root: fieldToHex(tree.currentRoot),
        leafCount: index.size,
        indexByCommitment: new Map(index),
        pathForLeaf: (i: number) => tree.path(i),
      }) as unknown as SyncedTree,
  };
}
type Pool = ReturnType<typeof mockPool>;

async function fund(pool: Pool, owner: Address, amount: bigint, id: string): Promise<LocalNote> {
  const secret = await randomSecretField();
  const commitment = fieldToHex(await noteCommitmentPoseidon(secret, amount, ASSET));
  const nullifier = fieldToHex(await noteNullifierPoseidon(secret, hexToField(commitment)));
  await pool.insert(commitment);
  const note: LocalNote = {
    id,
    chainId: net.chainId,
    pool: POOL,
    asset: ASSET,
    amountWei: amount.toString(),
    commitment,
    secret: fieldToHex(secret),
    nullifier,
    bound: true,
    scheme: "poseidon",
    from: owner,
    createdAt: Date.now(),
    status: "open",
    source: "local",
  };
  saveLocalNote(note);
  return note;
}

/** Engine deps that count every proof and every send. */
function deps(pool: Pool, send: (t: Transfer) => Promise<Hex> | Hex, gate?: PayrollEngineDeps["approval"]) {
  const seen = { proofs: 0, sends: 0 };
  const d: PayrollEngineDeps = {
    client: pool.client,
    submitTransfer: async (a) => {
      seen.sends++;
      return send({ root: a.root, nullifier: a.nullifier, commitments: a.commitments });
    },
    submitMemo: null,
    waitForTx: pool.waitForTx,
    onUpdate: () => {},
    shouldStop: () => false,
    syncTree: pool.syncTree,
    prove: async () => {
      seen.proofs++;
      return { proofBytes: "0xdeadbeef" };
    },
    ...(gate ? { approval: gate } : {}),
  };
  return { d, seen };
}

async function stored(id: string): Promise<PayrollBatch> {
  const b = (await loadBatches(net.chainId, POOL)).find((x) => x.id === id);
  assert.ok(b, "the run is stored");
  return b;
}

/** A fresh payer per engine test, so each sees only its own notes. */
let payers = 0;
const freshPayer = () => `0x${(++payers).toString(16).padStart(40, "b")}` as Address;

await test("the payer's device refuses to prove or send a run without a valid approval", async () => {
  const pool = mockPool();
  const me = freshPayer();
  await fund(pool, me, 10_000n, `ap-dep-${me}`);
  const gate = A.approvalGate({ on: true, approvers: listed });
  assert.ok(gate);

  for (const [what, approval] of [
    ["no approval", undefined],
    ["a stranger's", await approve(runFor(me, [1_000n, 2_000n], { links: true }), stranger)],
  ] as const) {
    const run = runFor(me, [1_000n, 2_000n], { links: true });
    if (approval) run.approval = { salt: approval.salt, reply: await sign(stranger, run, approval.salt) };
    await saveBatch(run);
    const { d, seen } = deps(pool, (t) => pool.land(t), gate);
    await assert.rejects(runPayroll(run, d), (e: Error) => /approval|approvers/.test(e.message), what);
    assert.deepEqual(seen, { proofs: 0, sends: 0 }, `${what}: nothing proven, nothing sent`);
    assert.equal(run.status, "paused");
    assert.ok(run.rows.every((r) => r.status === "queued" && !r.spendNullifier), `${what}: every row still queued`);
    assert.equal((await stored(run.id)).status, "paused");
  }

  // Approved, then changed in storage (another tab, a hand edit): refused too.
  const run = runFor(me, [1_000n, 2_000n], { links: true });
  run.approval = await approve(run);
  run.rows[1].amount = "2100";
  await saveBatch(run);
  const changed = deps(pool, (t) => pool.land(t), gate);
  await assert.rejects(runPayroll(run, changed.d), (e: Error) => e.message === A.APPROVAL_CHANGED);
  assert.deepEqual(changed.seen, { proofs: 0, sends: 0 });
});

await test("with a valid approval the run pays as before, and an approval saved elsewhere is picked up", async () => {
  const pool = mockPool();
  const me = freshPayer();
  await fund(pool, me, 10_000n, `ap-dep-${me}`);
  const gate = A.approvalGate({ on: true, approvers: listed });
  const run = runFor(me, [1_000n, 2_000n], { links: true });
  await saveBatch(run);
  // The reply arrives while this copy of the run (no approval on it) is open: it is kept with the stored run.
  const approval = await approve(run);
  assert.equal(await attachApproval(run.id, approval), true);
  assert.equal(run.approval, undefined, "this copy never saw it");
  const { d, seen } = deps(pool, (t) => pool.land(t), gate);
  await runPayroll(run, d);
  assert.equal(run.status, "done");
  assert.ok(run.rows.every((r) => r.status === "paid"));
  assert.equal(seen.proofs, 2);
  assert.equal(seen.sends, 2);
  assert.equal((await stored(run.id)).approval?.reply.signature, approval.reply.signature, "kept with the run");
  assert.equal(await attachApproval("pr-nowhere", approval), false);
});

await test("a payment already on record still settles without an approval; nothing new is built", async () => {
  const pool = mockPool();
  const me = freshPayer();
  await fund(pool, me, 10_000n, `ap-dep-${me}`);
  const run = runFor(me, [1_000n, 2_000n], { links: true });
  run.approval = await approve(run);
  await saveBatch(run);
  // Approved: the first payment goes out and is not mined yet, so the run pauses.
  let first: Hex | undefined;
  const one = deps(pool, (t) => (first = pool.hold(t)), A.approvalGate({ on: true, approvers: listed }));
  await runPayroll(run, one.d);
  assert.equal(run.rows[0].status, "unconfirmed");
  assert.equal(one.seen.sends, 1);
  // Days later the approval has expired. The payment that went out lands and settles; the next one is refused.
  await pool.mine(first!);
  const later = await stored(run.id);
  const gate = A.approvalGate({ on: true, approvers: listed, now: () => Date.now() + 4 * DAY });
  const two = deps(pool, async () => assert.fail("nothing new is sent"), gate);
  await assert.rejects(runPayroll(later, two.d), (e: Error) => e.message === A.APPROVAL_EXPIRED);
  assert.equal(later.rows[0].status, "paid", "the payment on record settled");
  assert.equal(later.rows[1].status, "queued");
  assert.deepEqual(two.seen, { proofs: 0, sends: 0 });
  assert.equal(later.status, "paused");
});

await test("a scheduled run through the relay: nothing reaches the relay without an approval, the same request with one", async () => {
  const pool = mockPool();
  const me = freshPayer();
  await fund(pool, me, 10_000n, `ap-dep-${me}`);
  const bodies: Record<string, unknown>[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    assert.equal(url, "/api/relay");
    const body = JSON.parse(init?.body ?? "{}");
    bodies.push(body);
    const hash = await pool.land({ root: body.root, nullifier: body.nullifier, commitments: body.commitments });
    return new Response(JSON.stringify({ ok: true, hash }), { status: 200 });
  }) as typeof fetch;
  try {
    const viaRelay = (gate?: PayrollEngineDeps["approval"]) =>
      deps(pool, () => assert.fail("the relay path is used"), gate).d;
    const relayDeps = (gate?: PayrollEngineDeps["approval"]): PayrollEngineDeps => ({
      ...viaRelay(gate),
      submitTransfer: (a) => relayTransfer({ chainId: net.chainId, ...a }),
    });
    const gate = A.approvalGate({ on: true, approvers: listed });
    const schedule = { id: "ps-monthly", payday: "2026-12-31" };

    const blocked = runFor(me, [1_000n], { schedule, links: true });
    await saveBatch(blocked);
    await assert.rejects(runPayroll(blocked, relayDeps(gate)), (e: Error) => e.message === A.APPROVAL_MISSING);
    assert.equal(bodies.length, 0, "no request reached the relay");

    // Flag off: the same kind of run, as it was before approvals.
    const before = runFor(me, [1_000n], { schedule, links: true });
    await saveBatch(before);
    await runPayroll(before, relayDeps(undefined));
    assert.equal(before.status, "done");
    assert.equal(bodies.length, 1);
    const keysBefore = Object.keys(bodies[0]).sort();

    const approved = runFor(me, [1_000n], { schedule, links: true });
    approved.approval = await approve(approved);
    await saveBatch(approved);
    await runPayroll(approved, relayDeps(gate));
    assert.equal(approved.status, "done");
    assert.equal(bodies.length, 2);
    assert.deepEqual(Object.keys(bodies[1]).sort(), keysBefore, "the relay gets the same fields as before");
    assert.deepEqual(keysBefore, ["action", "chainId", "commitments", "nullifier", "proof", "root"]);
    const sent = JSON.stringify(bodies[1]);
    assert.equal(sent.includes(approver.address.slice(2).toLowerCase()), false, "no approver");
    assert.equal(sent.toLowerCase().includes(approver.address.slice(2).toLowerCase()), false);
    assert.equal(sent.includes(approved.approval.reply.signature.slice(2)), false, "no signature");
    assert.equal(sent.includes(approved.id), false, "no run id");
  } finally {
    globalThis.fetch = realFetch;
  }
});

await test("flag off: nothing is gated and a run is shaped as before", async () => {
  for (const raw of [undefined, "", "0", "false", "off", "no", "nope", " 2 "]) assert.equal(payrollApprovalsFrom(raw), false, String(raw));
  for (const raw of ["1", "true", "TRUE", "on", " yes "]) assert.equal(payrollApprovalsFrom(raw), true, raw);
  assert.equal(A.approvalGate({ on: false, approvers: listed }), undefined, "off: no gate even with approvers kept");
  assert.equal(A.approvalGate({ on: true, approvers: [] }), undefined, "on with no approvers: no gate");
  const run = runFor(payer.address, [5n]);
  assert.equal("approval" in run, false, "a new run carries no approval field");

  const pool = mockPool();
  const me = freshPayer();
  await fund(pool, me, 10_000n, `ap-dep-${me}`);
  const plain = runFor(me, [1_000n, 2_000n], { links: true });
  await saveBatch(plain);
  const { d, seen } = deps(pool, (t) => pool.land(t), A.approvalGate({ on: false, approvers: listed }));
  assert.equal("approval" in d, false, "the engine gets no gate");
  await runPayroll(plain, d);
  assert.equal(plain.status, "done");
  assert.equal(seen.sends, 2);
  assert.equal("approval" in (await stored(plain.id)), false, "the stored run is as before");
});

console.log(`\n${passed} checks passed`);
